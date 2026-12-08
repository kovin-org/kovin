import type { KovinStore, ScheduledJobRecord } from "@kovin/core";

export interface ParsedCronExpression {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseCronField(
  raw: string,
  min: number,
  max: number,
  options?: { allowSunday7?: boolean },
): { values: Set<number>; isWildcard: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Empty cron field");
  }
  const values = new Set<number>();
  const isWildcard = trimmed === "*";

  for (const part of trimmed.split(",")) {
    const segment = part.trim();
    if (!segment) throw new Error(`Invalid cron segment in "${raw}"`);

    const [rangeStr, stepStr, extra] = segment.split("/");
    if (extra !== undefined) {
      throw new Error(`Invalid cron step syntax: "${segment}"`);
    }

    let step = 1;
    if (stepStr !== undefined) {
      if (!/^\d+$/.test(stepStr)) {
        throw new Error(`Invalid cron step value: "${stepStr}"`);
      }
      step = Number(stepStr);
      if (step < 1) {
        throw new Error(`Cron step must be >= 1: "${segment}"`);
      }
    }

    const effectiveMax = options?.allowSunday7 ? 7 : max;
    let start: number;
    let end: number;

    if (rangeStr === "*") {
      start = min;
      end = max;
    } else if (rangeStr.includes("-")) {
      const [aStr, bStr, extraDash] = rangeStr.split("-");
      if (extraDash !== undefined || !/^\d+$/.test(aStr) || !/^\d+$/.test(bStr)) {
        throw new Error(`Invalid cron range: "${rangeStr}"`);
      }
      start = Number(aStr);
      end = Number(bStr);
      if (start < min || end > effectiveMax || start > end) {
        throw new Error(`Cron range out of bounds (${min}-${effectiveMax}): "${rangeStr}"`);
      }
    } else {
      if (!/^\d+$/.test(rangeStr)) {
        throw new Error(`Invalid cron number: "${rangeStr}"`);
      }
      start = Number(rangeStr);
      if (start < min || start > effectiveMax) {
        throw new Error(`Cron value out of bounds (${min}-${effectiveMax}): "${rangeStr}"`);
      }
      end = stepStr !== undefined ? max : start;
    }

    for (let v = start; v <= end; v += step) {
      values.add(options?.allowSunday7 && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    throw new Error(`Cron field matched no values: "${raw}"`);
  }

  return { values, isWildcard };
}

/**
 * Parse a standard 5-field cron expression: `minute hour day-of-month month day-of-week`.
 * Supports `*`, `* /n`, single numbers, `a-b`, `a-b/n`, comma lists, and `7` as Sunday.
 */
export function parseCronExpression(expr: string): ParsedCronExpression {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `Invalid cron expression "${expr}": expected 5 fields (minute hour day-of-month month day-of-week).`,
    );
  }
  const minField = parseCronField(fields[0], 0, 59);
  const hourField = parseCronField(fields[1], 0, 23);
  const domField = parseCronField(fields[2], 1, 31);
  const monField = parseCronField(fields[3], 1, 12);
  const dowField = parseCronField(fields[4], 0, 6, { allowSunday7: true });

  return {
    minutes: minField.values,
    hours: hourField.values,
    daysOfMonth: domField.values,
    months: monField.values,
    daysOfWeek: dowField.values,
    domWildcard: domField.isWildcard,
    dowWildcard: dowField.isWildcard,
  };
}

export function validateTimezone(timezone: string): string {
  const tz = timezone.trim() || "Asia/Tokyo";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    throw new Error(`Invalid IANA timezone "${timezone}". Example: "Asia/Tokyo" or "UTC".`);
  }
}

export function validateCronSchedule(cronExpr: string, timezone = "Asia/Tokyo"): {
  cronExpr: string;
  timezone: string;
  nextRunAt: string;
} {
  const normalizedCron = cronExpr.trim().replace(/\s+/g, " ");
  const normalizedTz = validateTimezone(timezone);
  const nextRunAt = computeNextCronRun(normalizedCron, normalizedTz, new Date());
  return {
    cronExpr: normalizedCron,
    timezone: normalizedTz,
    nextRunAt,
  };
}

interface LocalDateParts {
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

function getLocalDateParts(formatter: Intl.DateTimeFormat, ms: number): LocalDateParts {
  const parts = formatter.formatToParts(new Date(ms));
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let weekday = 0;
  for (const p of parts) {
    if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "weekday") weekday = WEEKDAY_MAP[p.value] ?? 0;
  }
  return { month, day, hour, minute, weekday };
}

/**
 * Compute the next UTC ISO timestamp matching `cronExpr` in `timezone` strictly after `afterDate`.
 */
export function computeNextCronRun(
  cronExpr: string,
  timezone = "Asia/Tokyo",
  afterDate: Date = new Date(),
): string {
  const parsed = parseCronExpression(cronExpr);
  const tz = validateTimezone(timezone);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hourCycle: "h23",
  });

  // Start at the next whole minute strictly after afterDate
  let cursorMs = Math.floor(afterDate.getTime() / 60_000) * 60_000 + 60_000;
  // Search up to 4 years ahead (covers leap days like Feb 29)
  const limitMs = cursorMs + 4 * 366 * 24 * 60 * 60_000;

  while (cursorMs <= limitMs) {
    const p = getLocalDateParts(formatter, cursorMs);

    const monthMatches = parsed.months.has(p.month);
    const domMatches = parsed.daysOfMonth.has(p.day);
    const dowMatches = parsed.daysOfWeek.has(p.weekday);
    // Standard POSIX cron: when both DOM and DOW are restricted, either matching triggers
    const dayMatches =
      parsed.domWildcard && parsed.dowWildcard
        ? true
        : parsed.domWildcard
          ? dowMatches
          : parsed.dowWildcard
            ? domMatches
            : domMatches || dowMatches;

    if (!monthMatches || !dayMatches) {
      // Jump safely forward without ever overshooting midnight across DST shifts
      const skipMinutes = p.hour < 22 ? (22 - p.hour) * 60 - p.minute : 60 - p.minute;
      cursorMs += Math.max(1, skipMinutes) * 60_000;
      continue;
    }

    if (!parsed.hours.has(p.hour)) {
      cursorMs += Math.max(1, 60 - p.minute) * 60_000;
      continue;
    }

    if (!parsed.minutes.has(p.minute)) {
      cursorMs += 60_000;
      continue;
    }

    return new Date(cursorMs).toISOString();
  }

  throw new Error(`Cron expression "${cronExpr}" has no matching date within the next 4 years.`);
}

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

        // Advance nextRunAt BEFORE invoking onTrigger so crashes/overlaps never double-fire
        let nextRunAt: string | null = null;
        try {
          nextRunAt = computeNextCronRun(job.cronExpr, job.timezone, now);
        } catch {
          nextRunAt = null;
        }
        const updated = this.store.updateScheduledJob(job.id, { nextRunAt }) ?? job;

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
