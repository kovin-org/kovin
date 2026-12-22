import { useMemo } from "react";
import {
  buildCronFromScheduleDraft,
  computeNextCronRun,
  formatCronHumanJa,
  formatJobScheduleLabelJa,
  parseCronToScheduleDraft,
  validateOnceRunAt,
  type ScheduleDraft,
  type ScheduleDraftKind,
} from "@kovin/core/cron";
import { CalendarClock, Clock } from "lucide-react";

export const COMMON_TIMEZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "Asia/Tokyo", label: "日本時間（Asia/Tokyo）" },
  { value: "UTC", label: "協定世界時（UTC）" },
  { value: "America/Los_Angeles", label: "米国太平洋時間（America/Los_Angeles）" },
  { value: "America/New_York", label: "米国東部時間（America/New_York）" },
  { value: "Europe/London", label: "英国時間（Europe/London）" },
];

const SCHEDULE_KINDS: ReadonlyArray<{ id: ScheduleDraftKind; label: string; onceOnly?: boolean }> = [
  { id: "weekdays", label: "平日" },
  { id: "daily", label: "毎日" },
  { id: "weekly", label: "毎週" },
  { id: "interval", label: "間隔" },
  { id: "monthly", label: "毎月" },
  { id: "once", label: "1回のみ", onceOnly: true },
  { id: "custom", label: "詳細" },
];

function toDateTimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function addMinutesIso(minutes: number): string {
  const rounded = Math.ceil((Date.now() + minutes * 60_000) / 60_000) * 60_000;
  return new Date(rounded).toISOString();
}

function tomorrowMorning9Iso(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

const WEEKDAY_BUTTONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: "月" },
  { value: 2, label: "火" },
  { value: 3, label: "水" },
  { value: 4, label: "木" },
  { value: 5, label: "金" },
  { value: 6, label: "土" },
  { value: 0, label: "日" },
];

const QUICK_TIMES: ReadonlyArray<{ label: string; hour: number; minute: number }> = [
  { label: "8:30", hour: 8, minute: 30 },
  { label: "9:00", hour: 9, minute: 0 },
  { label: "12:00", hour: 12, minute: 0 },
  { label: "18:00", hour: 18, minute: 0 },
];

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const BASE_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, i) => i + 1);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatScheduleDateTime(iso?: string, timezone?: string): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ja-JP", {
      ...(timezone ? { timeZone: timezone } : {}),
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function formatCompactDateTime(iso?: string): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ja-JP", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export type SchedulePreviewResult =
  | {
      ok: true;
      scheduleKind: "cron" | "once";
      cronExpr: string;
      runAt?: string;
      human: string;
      nextRunAt: string;
    }
  | {
      ok: false;
      scheduleKind: "cron" | "once";
      cronExpr: string;
      runAt?: string;
      human: string;
      error: string;
    };

export function evaluateScheduleDraft(
  draft: ScheduleDraft,
  timezone: string,
  options?: { allowPastOnce?: boolean },
): SchedulePreviewResult {
  if (draft.kind === "once") {
    try {
      const normalized = validateOnceRunAt(draft.onceRunAt, {
        allowPast: options?.allowPastOnce,
      });
      return {
        ok: true,
        scheduleKind: "once",
        cronExpr: "",
        runAt: normalized,
        human: formatJobScheduleLabelJa({
          scheduleKind: "once",
          cronExpr: "",
          runAt: normalized,
          timezone,
        }),
        nextRunAt: normalized,
      };
    } catch (err) {
      return {
        ok: false,
        scheduleKind: "once",
        cronExpr: "",
        runAt: draft.onceRunAt,
        human: "1回のみ",
        error: err instanceof Error ? err.message : "日時を指定してください",
      };
    }
  }
  const cronExpr = buildCronFromScheduleDraft(draft);
  try {
    const nextRunAt = computeNextCronRun(cronExpr, timezone, new Date());
    return {
      ok: true,
      scheduleKind: "cron",
      cronExpr,
      human: formatCronHumanJa(cronExpr),
      nextRunAt,
    };
  } catch (err) {
    return {
      ok: false,
      scheduleKind: "cron",
      cronExpr,
      human: cronExpr,
      error: err instanceof Error ? err.message : "スケジュールの形式が正しくありません",
    };
  }
}

export interface ScheduleBuilderProps {
  draft: ScheduleDraft;
  timezone: string;
  preview: SchedulePreviewResult;
  accent?: "indigo" | "violet";
  allowOnce?: boolean;
  onChange: (updater: (prev: ScheduleDraft) => ScheduleDraft) => void;
}

export function ScheduleBuilder({
  draft,
  timezone,
  preview,
  accent = "indigo",
  allowOnce = false,
  onChange,
}: ScheduleBuilderProps) {
  const minuteOptions = useMemo(() => {
    const set = new Set<number>(BASE_MINUTES);
    if (draft.minute >= 0 && draft.minute <= 59) {
      set.add(draft.minute);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [draft.minute]);

  const switchScheduleKind = (kind: ScheduleDraftKind) => {
    onChange((prev) => {
      if (kind === "once") {
        const nextIso =
          prev.onceRunAt && Date.parse(prev.onceRunAt) > Date.now()
            ? prev.onceRunAt
            : addMinutesIso(60);
        return { ...prev, kind: "once", onceRunAt: nextIso };
      }
      if (kind === "custom") {
        const existingCron =
          prev.kind === "once" ? prev.customCron || "0 9 * * 1-5" : buildCronFromScheduleDraft(prev);
        return { ...prev, kind, customCron: existingCron };
      }
      if (prev.kind === "custom") {
        const parsed = parseCronToScheduleDraft(prev.customCron);
        return { ...parsed, kind };
      }
      return { ...prev, kind };
    });
  };

  const toggleWeekday = (day: number) => {
    onChange((prev) => {
      const exists = prev.weekdays.includes(day);
      if (exists && prev.weekdays.length <= 1) return prev;
      const nextDays = exists
        ? prev.weekdays.filter((d) => d !== day)
        : [...prev.weekdays, day];
      return { ...prev, weekdays: nextDays };
    });
  };

  const activeTabCls =
    accent === "violet"
      ? "border-violet-500/60 bg-violet-500/20 font-medium text-violet-100"
      : "border-indigo-500/60 bg-indigo-500/20 font-medium text-indigo-100";
  const activeDayCls =
    accent === "violet"
      ? "border-violet-500/60 bg-violet-500/25 text-white"
      : "border-indigo-500/60 bg-indigo-500/25 text-white";
  const activePillCls = accent === "violet" ? "bg-violet-600 text-white" : "bg-indigo-600 text-white";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-300">いつ実行するか</span>
        {preview.ok ? (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-sky-300">
            <CalendarClock className="h-3.5 w-3.5 shrink-0" />
            <span className="font-medium">{preview.human}</span>
            <span className="text-slate-500">·</span>
            <span className="text-slate-400">
              次回 {formatScheduleDateTime(preview.nextRunAt, timezone)}
            </span>
          </span>
        ) : (
          <span className="text-[11px] text-rose-300">{preview.error}</span>
        )}
      </div>

      <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
        {/* Frequency Tabs */}
        <div className="flex flex-wrap gap-1">
          {SCHEDULE_KINDS.filter((item) => allowOnce || !item.onceOnly).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => switchScheduleKind(item.id)}
              className={`shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] transition ${
                draft.kind === item.id
                  ? activeTabCls
                  : "border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Daily / Weekdays */}
        {(draft.kind === "daily" || draft.kind === "weekdays") && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label="実行時"
                value={draft.hour}
                onChange={(e) => onChange((prev) => ({ ...prev, hour: Number(e.target.value) }))}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h} className="bg-slate-900 text-slate-100">
                    {pad2(h)}
                  </option>
                ))}
              </select>
              <span className="font-mono text-slate-500">:</span>
              <select
                aria-label="実行分"
                value={draft.minute}
                onChange={(e) => onChange((prev) => ({ ...prev, minute: Number(e.target.value) }))}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {minuteOptions.map((m) => (
                  <option key={m} value={m} className="bg-slate-900 text-slate-100">
                    {pad2(m)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {QUICK_TIMES.map((qt) => {
                const active = draft.hour === qt.hour && draft.minute === qt.minute;
                return (
                  <button
                    key={qt.label}
                    type="button"
                    onClick={() =>
                      onChange((prev) => ({ ...prev, hour: qt.hour, minute: qt.minute }))
                    }
                    className={`rounded-md border px-2 py-1 font-mono text-[10px] transition ${
                      active
                        ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                        : "border-slate-800 bg-slate-900/50 text-slate-400 hover:text-white"
                    }`}
                  >
                    {qt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Weekly */}
        {draft.kind === "weekly" && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap gap-1">
              {WEEKDAY_BUTTONS.map((day) => {
                const active = draft.weekdays.includes(day.value);
                return (
                  <button
                    key={day.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleWeekday(day.value)}
                    className={`h-7 w-7 rounded-lg border text-[11px] font-medium transition ${
                      active
                        ? activeDayCls
                        : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    {day.label}
                  </button>
                );
              })}
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label="実行時"
                value={draft.hour}
                onChange={(e) => onChange((prev) => ({ ...prev, hour: Number(e.target.value) }))}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h} className="bg-slate-900 text-slate-100">
                    {pad2(h)}
                  </option>
                ))}
              </select>
              <span className="font-mono text-slate-500">:</span>
              <select
                aria-label="実行分"
                value={draft.minute}
                onChange={(e) => onChange((prev) => ({ ...prev, minute: Number(e.target.value) }))}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {minuteOptions.map((m) => (
                  <option key={m} value={m} className="bg-slate-900 text-slate-100">
                    {pad2(m)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Interval */}
        {draft.kind === "interval" && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="実行間隔"
              value={draft.intervalMode}
              onChange={(e) =>
                onChange((prev) => ({
                  ...prev,
                  intervalMode: e.target.value as ScheduleDraft["intervalMode"],
                }))
              }
              className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
            >
              <option value="30m" className="bg-slate-900">
                30分ごと
              </option>
              <option value="1h" className="bg-slate-900">
                1時間ごと
              </option>
              <option value="2h" className="bg-slate-900">
                2時間ごと
              </option>
              <option value="3h" className="bg-slate-900">
                3時間ごと
              </option>
              <option value="6h" className="bg-slate-900">
                6時間ごと
              </option>
            </select>

            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => onChange((prev) => ({ ...prev, intervalDays: "weekdays" }))}
                className={`rounded-md px-2 py-1 transition ${
                  draft.intervalDays === "weekdays"
                    ? activePillCls
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                平日のみ
              </button>
              <button
                type="button"
                onClick={() => onChange((prev) => ({ ...prev, intervalDays: "all" }))}
                className={`rounded-md px-2 py-1 transition ${
                  draft.intervalDays === "all"
                    ? activePillCls
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                毎日
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  onChange((prev) => ({
                    ...prev,
                    intervalWindow: "work",
                    intervalStartHour: 9,
                    intervalEndHour: 19,
                  }))
                }
                className={`rounded-md px-2 py-1 transition ${
                  draft.intervalWindow === "work"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                9〜19時
              </button>
              <button
                type="button"
                onClick={() => onChange((prev) => ({ ...prev, intervalWindow: "all" }))}
                className={`rounded-md px-2 py-1 transition ${
                  draft.intervalWindow === "all"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                終日
              </button>
              <button
                type="button"
                onClick={() => onChange((prev) => ({ ...prev, intervalWindow: "custom" }))}
                className={`rounded-md px-2 py-1 transition ${
                  draft.intervalWindow === "custom"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                時間帯指定
              </button>
            </div>

            {draft.intervalWindow === "custom" && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-[11px] text-white">
                <select
                  aria-label="開始時"
                  value={draft.intervalStartHour}
                  onChange={(e) => {
                    const start = Number(e.target.value);
                    onChange((prev) => ({
                      ...prev,
                      intervalStartHour: start,
                      intervalEndHour: Math.max(start, prev.intervalEndHour),
                    }));
                  }}
                  className="bg-transparent focus:outline-none"
                >
                  {HOURS.map((h) => (
                    <option key={h} value={h} className="bg-slate-900">
                      {pad2(h)}時
                    </option>
                  ))}
                </select>
                <span className="text-slate-500">〜</span>
                <select
                  aria-label="終了時"
                  value={draft.intervalEndHour}
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      intervalEndHour: Math.max(prev.intervalStartHour, Number(e.target.value)),
                    }))
                  }
                  className="bg-transparent focus:outline-none"
                >
                  {HOURS.filter((h) => h >= draft.intervalStartHour).map((h) => (
                    <option key={h} value={h} className="bg-slate-900">
                      {pad2(h)}時
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {/* Monthly */}
        {draft.kind === "monthly" && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="毎月の実行日"
              value={draft.dayOfMonth}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, dayOfMonth: Number(e.target.value) }))
              }
              className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
            >
              {DAYS_OF_MONTH.map((d) => (
                <option key={d} value={d} className="bg-slate-900">
                  毎月 {d}日
                </option>
              ))}
            </select>
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label="実行時"
                value={draft.hour}
                onChange={(e) => onChange((prev) => ({ ...prev, hour: Number(e.target.value) }))}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h} className="bg-slate-900 text-slate-100">
                    {pad2(h)}
                  </option>
                ))}
              </select>
              <span className="font-mono text-slate-500">:</span>
              <select
                aria-label="実行分"
                value={draft.minute}
                onChange={(e) => onChange((prev) => ({ ...prev, minute: Number(e.target.value) }))}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {minuteOptions.map((m) => (
                  <option key={m} value={m} className="bg-slate-900 text-slate-100">
                    {pad2(m)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* One-shot Reminder */}
        {draft.kind === "once" && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="datetime-local"
                aria-label="実行日時"
                value={toDateTimeLocalValue(draft.onceRunAt)}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  const parsed = new Date(val);
                  if (!Number.isNaN(parsed.getTime())) {
                    onChange((prev) => ({ ...prev, onceRunAt: parsed.toISOString() }));
                  }
                }}
                className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { label: "30分後", getIso: () => addMinutesIso(30) },
                  { label: "1時間後", getIso: () => addMinutesIso(60) },
                  { label: "2時間後", getIso: () => addMinutesIso(120) },
                  { label: "明日 9:00", getIso: () => tomorrowMorning9Iso() },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onChange((prev) => ({ ...prev, onceRunAt: preset.getIso() }))}
                    className="rounded-md border border-slate-800 bg-slate-900/50 px-2 py-1 text-[10px] text-slate-300 transition hover:border-violet-500/50 hover:text-white"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-[10px] text-slate-500">
              指定した日時に 1 回だけ実行され、自動で完了になります。
            </p>
          </div>
        )}

        {/* Custom Cron */}
        {draft.kind === "custom" && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label="Cron 式"
              value={draft.customCron}
              onChange={(e) => onChange((prev) => ({ ...prev, customCron: e.target.value }))}
              placeholder="0 9 * * 1-5"
              className="min-w-[180px] flex-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <span className="text-[10px] text-slate-500">分 時 日 月 曜日（5項目）</span>
          </div>
        )}
      </div>
    </div>
  );
}
