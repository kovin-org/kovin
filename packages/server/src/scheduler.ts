import {
  computeNextCronRun,
  parseCronExpression,
  validateCronSchedule,
  validateTimezone,
  type KovinStore,
  type ParsedCronExpression,
  type ScheduledJobRecord,
} from "@kovin/core";

export {
  computeNextCronRun,
  parseCronExpression,
  validateCronSchedule,
  validateTimezone,
  type ParsedCronExpression,
};

export interface KovinSchedulerOptions {
  store: KovinStore;
  onTrigger(job: ScheduledJobRecord): Promise<void>;
  tickIntervalMs?: number;
}

/**
 * Lightweight host-side cron scheduler for recurring kovin sessions.
 * Advances `nextRunAt` in SQLite before firing each job to prevent duplicate triggers.
 */
export class KovinScheduler {
  private readonly store: KovinStore;
  private readonly onTrigger: (job: ScheduledJobRecord) => Promise<void>;
  private readonly tickIntervalMs: number;
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private readonly inFlightJobs = new Set<string>();

  constructor(options: KovinSchedulerOptions) {
    this.store = options.store;
    this.onTrigger = options.onTrigger;
    this.tickIntervalMs = options.tickIntervalMs ?? 30_000;
  }

  start(): void {
    if (this.timer) return;
    // Ensure all enabled jobs have a valid nextRunAt computed on startup
    const now = new Date();
    for (const job of this.store.listScheduledJobs()) {
      if (!job.enabled) continue;
      if (!job.nextRunAt) {
        if (job.scheduleKind === "once") {
          if (job.runAt) {
            this.store.updateScheduledJob(job.id, { nextRunAt: job.runAt });
          }
          continue;
        }
        try {
          const nextRunAt = computeNextCronRun(job.cronExpr, job.timezone, now);
          this.store.updateScheduledJob(job.id, { nextRunAt });
        } catch {
          // Ignore malformed legacy cron expression
        }
      }
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Evaluate all enabled scheduled jobs against `now` and fire any whose `nextRunAt <= now`.
   * Exposed publicly so tests can drive exact cron execution deterministically.
   */
  async tick(now: Date = new Date()): Promise<string[]> {
    if (this.ticking) return [];
    this.ticking = true;
    const firedIds: string[] = [];
    try {
      const nowMs = now.getTime();
      const jobs = this.store.listScheduledJobs();
      for (const job of jobs) {
        if (!job.enabled || !job.nextRunAt) continue;
        if (this.inFlightJobs.has(job.id)) continue;
        const dueMs = Date.parse(job.nextRunAt);
        if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

        // Advance nextRunAt BEFORE invoking onTrigger so crashes/overlaps never double-fire.
        // One-shot reminders auto-disable upon firing so they run strictly once.
        let updated: ScheduledJobRecord;
        if (job.scheduleKind === "once") {
          updated =
            this.store.updateScheduledJob(job.id, { nextRunAt: null, enabled: false }) ?? job;
        } else {
          let nextRunAt: string | null = null;
          try {
            nextRunAt = computeNextCronRun(job.cronExpr, job.timezone, now);
          } catch {
            nextRunAt = null;
          }
          updated = this.store.updateScheduledJob(job.id, { nextRunAt }) ?? job;
        }

        this.inFlightJobs.add(job.id);
        firedIds.push(job.id);
        try {
          await this.onTrigger(updated);
        } finally {
          this.inFlightJobs.delete(job.id);
        }
      }
    } finally {
      this.ticking = false;
    }
    return firedIds;
  }
}
