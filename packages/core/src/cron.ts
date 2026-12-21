export interface ParsedCronExpression {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

export type ScheduleDraftKind =
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval"
  | "monthly"
  | "once"
  | "custom";

export interface ScheduleDraft {
  kind: ScheduleDraftKind;
  hour: number;
  minute: number;
  /** 0=Sun .. 6=Sat */
  weekdays: number[];
  /** For interval mode */
  intervalMode: "30m" | "1h" | "2h" | "3h" | "6h";
  intervalDays: "all" | "weekdays";
  intervalWindow: "all" | "work" | "custom";
  intervalStartHour: number;
  intervalEndHour: number;
  /** For monthly mode (1..31) */
  dayOfMonth: number;
  /** ISO timestamp for one-shot reminder mode */
  onceRunAt: string;
  /** Raw 5-field cron expression for custom mode */
  customCron: string;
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

const WEEKDAY_LABELS_JA = ["日", "月", "火", "水", "木", "金", "土"] as const;
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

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

export function validateCronSchedule(
  cronExpr: string,
  timezone = "Asia/Tokyo",
): {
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

  let cursorMs = Math.floor(afterDate.getTime() / 60_000) * 60_000 + 60_000;
  const limitMs = cursorMs + 4 * 366 * 24 * 60 * 60_000;

  while (cursorMs <= limitMs) {
    const p = getLocalDateParts(formatter, cursorMs);

    const monthMatches = parsed.months.has(p.month);
    const domMatches = parsed.daysOfMonth.has(p.day);
    const dowMatches = parsed.daysOfWeek.has(p.weekday);
    const dayMatches =
      parsed.domWildcard && parsed.dowWildcard
        ? true
        : parsed.domWildcard
          ? dowMatches
          : parsed.dowWildcard
            ? domMatches
            : domMatches || dowMatches;

    if (!monthMatches || !dayMatches) {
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

export function validateOnceRunAt(
  runAt: string,
  options?: { allowPast?: boolean; now?: Date },
): string {
  const trimmed = runAt.trim();
  if (!trimmed) {
    throw new Error("実行日時（runAt）を指定してください。");
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new Error(
      `日時の形式が正しくありません: "${trimmed}"（例: 2026-12-22T09:00:00+09:00）`,
    );
  }
  const nowMs = (options?.now ?? new Date()).getTime();
  if (!options?.allowPast && ms <= nowMs - 30_000) {
    throw new Error("現在より後の日時を指定してください。");
  }
  return new Date(ms).toISOString();
}

export function formatJobScheduleLabelJa(job: {
  scheduleKind?: "cron" | "once";
  cronExpr: string;
  runAt?: string;
  timezone?: string;
}): string {
  if (job.scheduleKind === "once") {
    if (!job.runAt) return "1回のみ";
    try {
      const formatted = new Date(job.runAt).toLocaleString("ja-JP", {
        ...(job.timezone ? { timeZone: job.timezone } : {}),
        month: "2-digit",
        day: "2-digit",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      return `1回のみ ${formatted}`;
    } catch {
      return `1回のみ ${job.runAt}`;
    }
  }
  return formatCronHumanJa(job.cronExpr);
}

export function createDefaultScheduleDraft(): ScheduleDraft {
  const oneHourLater = new Date(Math.ceil((Date.now() + 60 * 60_000) / 60_000) * 60_000);
  return {
    kind: "weekdays",
    hour: 9,
    minute: 0,
    weekdays: [1],
    intervalMode: "1h",
    intervalDays: "weekdays",
    intervalWindow: "work",
    intervalStartHour: 9,
    intervalEndHour: 19,
    dayOfMonth: 1,
    onceRunAt: oneHourLater.toISOString(),
    customCron: "0 9 * * 1-5",
  };
}

function normalizeWeekdays(days: number[]): number[] {
  const unique = new Set(days.map((d) => (d === 7 ? 0 : clampInt(d, 0, 6))));
  return WEEKDAY_ORDER.filter((d) => unique.has(d));
}

function formatWeekdaysJa(days: number[]): string {
  const ordered = normalizeWeekdays(days);
  if (ordered.length === 0 || ordered.length === 7) return "毎日";
  if (ordered.length === 5 && [1, 2, 3, 4, 5].every((d) => ordered.includes(d))) {
    return "平日";
  }
  if (ordered.length === 2 && ordered.includes(0) && ordered.includes(6)) {
    return "土日";
  }
  if (ordered.length === 1) {
    return `毎週${WEEKDAY_LABELS_JA[ordered[0]]}曜`;
  }
  return `毎週 ${ordered.map((d) => WEEKDAY_LABELS_JA[d]).join("・")}`;
}

export function buildCronFromScheduleDraft(draft: ScheduleDraft): string {
  const hour = clampInt(draft.hour, 0, 23);
  const minute = clampInt(draft.minute, 0, 59);

  switch (draft.kind) {
    case "daily":
      return `${minute} ${hour} * * *`;
    case "weekdays":
      return `${minute} ${hour} * * 1-5`;
    case "weekly": {
      const days = normalizeWeekdays(draft.weekdays);
      if (days.length === 0 || days.length === 7) {
        return `${minute} ${hour} * * *`;
      }
      if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) {
        return `${minute} ${hour} * * 1-5`;
      }
      const dowExpr = [...days].sort((a, b) => a - b).join(",");
      return `${minute} ${hour} * * ${dowExpr}`;
    }
    case "monthly": {
      const dom = clampInt(draft.dayOfMonth, 1, 31);
      return `${minute} ${hour} ${dom} * *`;
    }
    case "interval": {
      const dow = draft.intervalDays === "weekdays" ? "1-5" : "*";
      const start =
        draft.intervalWindow === "work"
          ? 9
          : clampInt(draft.intervalStartHour, 0, 23);
      const end =
        draft.intervalWindow === "work"
          ? 19
          : clampInt(Math.max(start, draft.intervalEndHour), 0, 23);
      const hourRange =
        draft.intervalWindow === "all" || (start === 0 && end === 23)
          ? "*"
          : `${start}-${end}`;

      if (draft.intervalMode === "30m") {
        return `*/30 ${hourRange} * * ${dow}`;
      }
      const step =
        draft.intervalMode === "1h"
          ? 1
          : draft.intervalMode === "2h"
            ? 2
            : draft.intervalMode === "3h"
              ? 3
              : 6;
      const hourExpr = step === 1 ? hourRange : `${hourRange}/${step}`;
      return `0 ${hourExpr} * * ${dow}`;
    }
    case "once":
      return "";
    case "custom":
    default:
      return draft.customCron.trim().replace(/\s+/g, " ");
  }
}

export function parseCronToScheduleDraft(cronExpr: string): ScheduleDraft {
  const base = createDefaultScheduleDraft();
  const normalized = cronExpr.trim().replace(/\s+/g, " ");
  base.customCron = normalized || "0 9 * * 1-5";

  const fields = normalized.split(" ");
  if (fields.length !== 5) {
    return { ...base, kind: "custom" };
  }
  const [minF, hourF, domF, monF, dowF] = fields;
  if (monF !== "*") {
    return { ...base, kind: "custom" };
  }

  const singleMin = /^\d+$/.test(minF) ? Number(minF) : null;
  const singleHour = /^\d+$/.test(hourF) ? Number(hourF) : null;
  const singleDom = /^\d+$/.test(domF) ? Number(domF) : null;

  // Fixed time patterns (daily / weekdays / weekly / monthly)
  if (
    singleMin !== null &&
    singleMin >= 0 &&
    singleMin <= 59 &&
    singleHour !== null &&
    singleHour >= 0 &&
    singleHour <= 23
  ) {
    if (domF === "*" && dowF === "*") {
      return { ...base, kind: "daily", hour: singleHour, minute: singleMin };
    }
    if (domF === "*" && dowF === "1-5") {
      return { ...base, kind: "weekdays", hour: singleHour, minute: singleMin };
    }
    if (domF === "*" && /^[0-7,\-]+$/.test(dowF)) {
      try {
        const parsedDow = parseCronField(dowF, 0, 6, { allowSunday7: true });
        const days = normalizeWeekdays(Array.from(parsedDow.values));
        if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) {
          return { ...base, kind: "weekdays", hour: singleHour, minute: singleMin };
        }
        if (days.length === 7) {
          return { ...base, kind: "daily", hour: singleHour, minute: singleMin };
        }
        return {
          ...base,
          kind: "weekly",
          hour: singleHour,
          minute: singleMin,
          weekdays: days,
        };
      } catch {
        return { ...base, kind: "custom" };
      }
    }
    if (singleDom !== null && singleDom >= 1 && singleDom <= 31 && dowF === "*") {
      return {
        ...base,
        kind: "monthly",
        dayOfMonth: singleDom,
        hour: singleHour,
        minute: singleMin,
      };
    }
  }

  // Interval patterns (*/30 or hourly/multi-hourly)
  if (domF === "*" && (dowF === "*" || dowF === "1-5")) {
    const intervalDays = dowF === "1-5" ? "weekdays" : "all";
    const parseHourWindow = (
      rawRange: string,
    ): { window: "all" | "work" | "custom"; start: number; end: number } | null => {
      if (rawRange === "*") {
        return { window: "all", start: 0, end: 23 };
      }
      const m = rawRange.match(/^(\d+)-(\d+)$/);
      if (!m) return null;
      const start = Number(m[1]);
      const end = Number(m[2]);
      if (start < 0 || end > 23 || start > end) return null;
      if (start === 9 && end === 19) return { window: "work", start, end };
      return { window: "custom", start, end };
    };

    if (minF === "*/30" || minF === "0,30") {
      const win = parseHourWindow(hourF);
      if (win) {
        return {
          ...base,
          kind: "interval",
          intervalMode: "30m",
          intervalDays,
          intervalWindow: win.window,
          intervalStartHour: win.start,
          intervalEndHour: win.end,
        };
      }
    }

    if (minF === "0") {
      const [rawRange, rawStep, extra] = hourF.split("/");
      if (extra === undefined) {
        const win = parseHourWindow(rawRange);
        const step = rawStep === undefined ? 1 : /^\d+$/.test(rawStep) ? Number(rawStep) : -1;
        if (win && (step === 1 || step === 2 || step === 3 || step === 6)) {
          const intervalMode =
            step === 1 ? "1h" : step === 2 ? "2h" : step === 3 ? "3h" : "6h";
          return {
            ...base,
            kind: "interval",
            intervalMode,
            intervalDays,
            intervalWindow: win.window,
            intervalStartHour: win.start,
            intervalEndHour: win.end,
          };
        }
      }
    }
  }

  return { ...base, kind: "custom" };
}

/**
 * Format common 5-field cron expressions into concise, natural Japanese.
 * Falls back to the raw expression for complex custom schedules.
 */
export function formatCronHumanJa(cronExpr: string): string {
  const normalized = cronExpr.trim().replace(/\s+/g, " ");
  if (!normalized) return "";
  const draft = parseCronToScheduleDraft(normalized);
  const timeStr = `${pad2(draft.hour)}:${pad2(draft.minute)}`;

  switch (draft.kind) {
    case "daily":
      return `毎日 ${timeStr}`;
    case "weekdays":
      return `平日 ${timeStr}`;
    case "weekly":
      return `${formatWeekdaysJa(draft.weekdays)} ${timeStr}`;
    case "monthly":
      return `毎月${draft.dayOfMonth}日 ${timeStr}`;
    case "interval": {
      const unit =
        draft.intervalMode === "30m"
          ? "30分ごと"
          : draft.intervalMode === "1h"
            ? "毎時"
            : draft.intervalMode === "2h"
              ? "2時間ごと"
              : draft.intervalMode === "3h"
                ? "3時間ごと"
                : "6時間ごと";
      const prefix = draft.intervalDays === "weekdays" ? "平日 " : "";
      const range =
        draft.intervalWindow === "all"
          ? ""
          : ` (${draft.intervalStartHour}〜${draft.intervalEndHour}時)`;
      return `${prefix}${unit}${range}`;
    }
    case "once":
      return "1回のみ";
    case "custom": {
      // Handle a few extra simple step expressions (e.g. */15 * * * *, 0 */4 * * *)
      const fields = normalized.split(" ");
      if (fields.length === 5) {
        const [minF, hourF, domF, monF, dowF] = fields;
        if (domF === "*" && monF === "*" && (dowF === "*" || dowF === "1-5")) {
          const prefix = dowF === "1-5" ? "平日 " : "";
          const minStep = minF.match(/^\*\/(\d+)$/);
          if (minStep && hourF === "*") {
            return `${prefix}${minStep[1]}分ごと`;
          }
          const hourStep = hourF.match(/^\*\/(\d+)$/);
          if (minF === "0" && hourStep) {
            return `${prefix}${hourStep[1]}時間ごと`;
          }
        }
      }
      return normalized;
    }
  }
}
