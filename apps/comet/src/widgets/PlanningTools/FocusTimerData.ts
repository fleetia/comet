import { number, record, rows, text, type DataRecord } from "../toolData";
import { dayDate, moveDay, movePeriod, periodAnchor, WEEKDAYS } from "../Planner/plannerData";

export type FocusSegment = { startAt: number; endAt: number };
export type FocusUsageTarget = { id: string; name: string };
export type FocusAppUsage = {
  target: FocusUsageTarget;
  elapsedMs: number;
  status: string;
};
export type FocusSession = {
  id: string;
  title: string;
  todoId?: string;
  startedAt: number;
  endedAt: number;
  elapsedMs: number;
  outcome: string;
  memo: string;
  eventRef: DataRecord;
  noteRef: DataRecord;
  segments: FocusSegment[];
  appUsage?: FocusAppUsage;
  recordTimeline?: boolean;
  includesAwayTime?: boolean;
  active?: boolean;
};
export type FocusPeriod = "day" | "week" | "month" | "year";
export type FocusBucket = {
  key: string;
  label: string;
  startAt: number;
  endAt: number;
  elapsedMs: number;
  sessions: FocusSession[];
};

/** A task launch starts a new context, unlike continuing the timer's current work. */
export function taskFocusInput(item: DataRecord): DataRecord {
  return {
    durationMs: 1500000,
    title: text(item.title),
    todoId: text(item.id),
    eventRef: null,
    noteRef: null,
    // Task descriptions stay on the task; this memo belongs to the new focus session.
    memo: "",
  };
}

export function focusSessions(data: DataRecord, now: number): FocusSession[] {
  const saved = rows(data.sessions).map((session) => readSession(session));
  const current = record(data.activeSession);
  if (!text(current.id)) return saved;
  const active = readSession(current);
  const runningSince = number(current.runningSince);
  const endAt = Math.min(now, number(data.deadline) || now);
  const segments = [...active.segments];
  if (
    data.status === "running" &&
    data.mode !== "rest" &&
    runningSince > 0 &&
    endAt > runningSince
  ) {
    segments.push({ startAt: runningSince, endAt });
  }
  return [
    ...saved,
    {
      ...active,
      active: true,
      endedAt: now,
      segments,
      elapsedMs: segments.reduce((sum, segment) => sum + segment.endAt - segment.startAt, 0),
    },
  ];
}

function readSession(session: DataRecord): FocusSession {
  return {
    id: text(session.id),
    todoId: text(session.todoId).trim() || undefined,
    title: text(session.title) || "집중",
    startedAt: number(session.startedAt),
    endedAt: number(session.endedAt),
    elapsedMs: number(session.elapsedMs),
    outcome: text(session.outcome),
    recordTimeline: session.recordTimeline !== false,
    includesAwayTime: session.includesAwayTime === true,
    memo: text(session.memo),
    eventRef: record(session.eventRef),
    noteRef: record(session.noteRef),
    appUsage: readAppUsage(session.appUsage),
    segments: rows(session.segments)
      .map((segment) => ({ startAt: number(segment.startAt), endAt: number(segment.endAt) }))
      .filter((segment) => segment.endAt > segment.startAt),
  };
}

export function readUsageTarget(value: DataRecord[string] | undefined): FocusUsageTarget | null {
  const target = record(value);
  const id = text(target.id),
    name = text(target.name);
  return id && name ? { id, name } : null;
}

export function readAppUsage(value: DataRecord[string] | undefined): FocusAppUsage | undefined {
  const usage = record(value);
  const target = readUsageTarget(usage.target);
  if (!target) return undefined;
  const elapsed = number(usage.elapsedMs);
  return {
    target,
    elapsedMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0,
    status: text(usage.status),
  };
}

export function appUsageTime(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function elapsedWithin(session: FocusSession, startAt: number, endAt: number): number {
  return session.segments.reduce(
    (sum, segment) =>
      sum + Math.max(0, Math.min(endAt, segment.endAt) - Math.max(startAt, segment.startAt)),
    0,
  );
}

export function focusBuckets(
  sessions: FocusSession[],
  period: FocusPeriod,
  day: string,
): FocusBucket[] {
  const anchor = period === "day" ? day : periodAnchor(period, day);
  const midnight = (date: string): number => new Date(`${date}T00:00:00`).getTime();
  const ranges: { key: string; label: string; startAt: number; endAt: number }[] = [];
  if (period === "day") {
    for (let hour = 0; hour < 24; hour += 4) {
      const start = new Date(`${day}T00:00:00`);
      const end = new Date(start);
      start.setHours(hour);
      end.setHours(hour + 4);
      ranges.push({
        key: `${day}-${hour}`,
        label: `${hour}시`,
        startAt: start.getTime(),
        endAt: end.getTime(),
      });
    }
  } else if (period === "week") {
    for (let index = 0; index < 7; index++) {
      const date = moveDay(anchor, index);
      ranges.push({
        key: date,
        label: WEEKDAYS[index],
        startAt: midnight(date),
        endAt: midnight(moveDay(date, 1)),
      });
    }
  } else if (period === "month") {
    const end = movePeriod(anchor, "month", 1);
    for (let date = anchor; date < end; date = moveDay(date, 1)) {
      ranges.push({
        key: date,
        label: String(dayDate(date).getDate()),
        startAt: midnight(date),
        endAt: midnight(moveDay(date, 1)),
      });
    }
  } else {
    for (let month = 0; month < 12; month++) {
      const date = movePeriod(anchor, "month", month);
      ranges.push({
        key: date,
        label: `${month + 1}월`,
        startAt: midnight(date),
        endAt: midnight(movePeriod(date, "month", 1)),
      });
    }
  }
  return ranges.map((range) => {
    const matching = sessions.filter(
      (session) => elapsedWithin(session, range.startAt, range.endAt) > 0,
    );
    return {
      ...range,
      sessions: matching,
      elapsedMs: matching.reduce(
        (sum, session) => sum + elapsedWithin(session, range.startAt, range.endAt),
        0,
      ),
    };
  });
}

export function focusDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}분`;
  return `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
}

export function countdown(milliseconds: number): string {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function focusTasks(sessions: FocusSession[], start: number, end: number) {
  const groups = new Map<
    string,
    { key: string; title: string; last: number; elapsedMs: number; count: number }
  >();
  for (const session of sessions) {
    const elapsedMs = elapsedWithin(session, start, end);
    if (!elapsedMs) continue;
    const title = session.title.trim() || "집중";
    const key = session.todoId ? `id:${session.todoId}` : `name:${title}`;
    const entry = groups.get(key) ?? {
      key,
      title,
      last: session.startedAt,
      elapsedMs: 0,
      count: 0,
    };
    if (session.startedAt >= entry.last) {
      entry.title = title;
      entry.last = session.startedAt;
    }
    entry.elapsedMs += elapsedMs;
    if (!session.active) entry.count++;
    groups.set(key, entry);
  }
  return Array.from(groups.values()).sort(
    (a, b) => b.elapsedMs - a.elapsedMs || b.last - a.last || a.key.localeCompare(b.key),
  );
}

export function focusComparison(
  sessions: FocusSession[],
  period: FocusPeriod,
  start: number,
  end: number,
  now: number,
) {
  if (now <= start || end <= start) return null;
  const previousStart = new Date(start);
  if (period === "year") previousStart.setFullYear(previousStart.getFullYear() - 1);
  else if (period === "month") previousStart.setMonth(previousStart.getMonth() - 1);
  else previousStart.setDate(previousStart.getDate() - (period === "week" ? 7 : 1));
  let previousEnd = start;
  const partial = now < end;
  if (partial) {
    const cutoff = new Date(now);
    if (period === "day" || period === "week")
      cutoff.setDate(cutoff.getDate() - (period === "week" ? 7 : 1));
    else {
      const originalDay = cutoff.getDate();
      cutoff.setDate(1);
      if (period === "month") cutoff.setMonth(cutoff.getMonth() - 1);
      else cutoff.setFullYear(cutoff.getFullYear() - 1);
      const lastDay = new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate();
      if (originalDay > lastDay) {
        cutoff.setDate(lastDay + 1);
        cutoff.setHours(0, 0, 0, 0);
      } else cutoff.setDate(originalDay);
    }
    previousEnd = Math.min(start, cutoff.getTime());
  }
  const sum = (from: number, to: number) =>
    sessions.reduce((acc, session) => acc + elapsedWithin(session, from, to), 0);
  const previous = sum(previousStart.getTime(), previousEnd);
  return previous > 0 ? { partial, delta: sum(start, Math.min(now, end)) - previous } : null;
}

export function focusComparisonLabel(
  period: FocusPeriod,
  comparison: { partial: boolean; delta: number },
): string {
  const prior = comparison.partial
    ? `${{ day: "어제", week: "지난주", month: "지난달", year: "지난해" }[period]} 같은 때`
    : { day: "전날", week: "이전 주", month: "이전 달", year: "이전 해" }[period];
  if (Math.abs(comparison.delta) < 1000)
    return `${prior}${prior.endsWith("날") || prior.endsWith("달") ? "과" : "와"} 집중 시간이 같아요`;
  return `${prior}보다 ${focusDuration(Math.abs(comparison.delta))} ${comparison.delta > 0 ? "많아요" : "적어요"}`;
}
