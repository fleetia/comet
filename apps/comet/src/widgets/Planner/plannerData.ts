import { localDay, number, record, rows, text, type DataRecord } from "../toolData";

export const PERIODS = [
  ["week", "이번 주"],
  ["month", "이번 달"],
  ["year", "올해"],
  ["someday", "언젠가"],
] as const;
export const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];

export function dayDate(day: string): Date {
  return new Date(`${day}T12:00:00`);
}
export function formatPlannerDate(
  day: string,
  precision: "day" | "month" | "year" = "day",
): string {
  const options: Intl.DateTimeFormatOptions = { year: "numeric" };
  if (precision !== "year") options.month = "long";
  if (precision === "day") options.day = "numeric";
  return dayDate(day).toLocaleDateString("ko-KR", options);
}
export function moveDay(day: string, amount: number): string {
  const next = dayDate(day);
  next.setDate(next.getDate() + amount);
  return localDay(next);
}
export function periodAnchor(period: string, day: string): string {
  const date = dayDate(day);
  if (period === "week") date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  if (period === "month") date.setDate(1);
  if (period === "year") date.setMonth(0, 1);
  return localDay(date);
}
export function movePeriod(day: string, period: string, amount: number): string {
  const date = dayDate(periodAnchor(period, day));
  if (period === "week") date.setDate(date.getDate() + amount * 7);
  if (period === "month") date.setMonth(date.getMonth() + amount);
  if (period === "year") date.setFullYear(date.getFullYear() + amount);
  return localDay(date);
}
export function dueDay(item: DataRecord): string {
  return typeof item.dueAt === "number" ? localDay(new Date(item.dueAt)) : text(item.dueDate);
}
export function plannedDay(item: DataRecord): string {
  // An explicit removal from Today must not be undone by falling back to its due date.
  return Object.hasOwn(item, "plannedDate") ? text(item.plannedDate) : dueDay(item);
}
export function inPeriod(item: DataRecord, period: string, day: string): boolean {
  if (period === "inbox")
    return !plannedDay(item) && (!item.planPeriod || item.planPeriod === "none");
  if (item.planPeriod === period) {
    if (period === "week" && ruleOf(item).mode === "frequency")
      return (
        !item.planAnchor || periodAnchor("week", text(item.planAnchor)) <= periodAnchor("week", day)
      );
    return (
      period === "someday" ||
      !item.planAnchor ||
      periodAnchor(period, text(item.planAnchor)) === periodAnchor(period, day)
    );
  }
  return false;
}
export function ruleOf(item: DataRecord): DataRecord {
  if (item.repeatRule && typeof item.repeatRule === "object") return record(item.repeatRule);
  const unit: Record<string, string> = {
    daily: "day",
    weekly: "week",
    monthly: "month",
    yearly: "year",
  };
  return unit[text(item.repeat)]
    ? { mode: "calendar", unit: unit[text(item.repeat)], interval: 1, timeZone: "local" }
    : {};
}
export function repeatLabel(item: DataRecord): string {
  const rule = ruleOf(item);
  if (!rule.mode) return "";
  if (rule.mode === "frequency") return `주 ${number(rule.timesPerWeek) || 3}회`;
  const units: Record<string, string> = { day: "일", week: "주", month: "개월", year: "년" };
  const interval = number(rule.interval) || 1;
  if (rule.mode === "completion") return `완료 후 ${interval}${units[text(rule.unit)] || "일"}`;
  if (rule.unit === "month" && rule.monthlyMode === "last-day")
    return `${interval === 1 ? "매월" : `${interval}개월마다`} 마지막 날`;
  if (rule.unit === "month" && rule.monthlyMode === "nth-weekday")
    return `매월 ${rule.nth === -1 ? "마지막" : `${rule.nth}번째`} ${WEEKDAYS[number(rule.weekday)]}요일`;
  const weekdays = Array.isArray(rule.weekdays)
    ? rule.weekdays.filter((v): v is number => typeof v === "number")
    : [];
  if (rule.unit === "week" && weekdays.length)
    return `${interval === 1 ? "매주" : `${interval}주마다`} ${weekdays.map((d) => WEEKDAYS[d]).join("·")}`;
  if (interval !== 1) return `${interval}${units[text(rule.unit)] || "일"}마다`;
  return (
    ({ day: "매일", week: "매주", month: "매월", year: "매년" } as Record<string, string>)[
      text(rule.unit)
    ] || ""
  );
}
export function frequencyRecords(item: DataRecord, day: string): DataRecord[] {
  const start = periodAnchor("week", day),
    end = moveDay(start, 7);
  return rows(item.frequencyRecords).filter((r) => text(r.date) >= start && text(r.date) < end);
}
export function eventStart(event: DataRecord): number {
  return typeof event.startAt === "number"
    ? event.startAt
    : new Date(`${text(event.startDate)}T00:00:00`).getTime();
}
export function eventEnd(event: DataRecord): number {
  return typeof event.endAt === "number"
    ? event.endAt
    : new Date(`${text(event.endDate)}T00:00:00`).getTime();
}
export function eventsOn(events: DataRecord[], day: string): DataRecord[] {
  const start = new Date(`${day}T00:00:00`).getTime(),
    end = new Date(`${moveDay(day, 1)}T00:00:00`).getTime();
  return events
    .filter((event) => {
      const begin = eventStart(event),
        finish = eventEnd(event);
      return begin < end && (finish > start || (begin === finish && begin >= start));
    })
    .sort((a, b) => eventStart(a) - eventStart(b));
}
/** Gaps between the fetched events of `day`; they only reflect the calendars that were read. */
export function freeTimes(events: DataRecord[], day: string): [number, number][] {
  const start = new Date(`${day}T00:00:00`).getTime(),
    end = new Date(`${moveDay(day, 1)}T00:00:00`).getTime();
  const busy = events
    .map((event): [number, number] => [
      Math.max(start, eventStart(event)),
      Math.min(end, eventEnd(event)),
    ])
    .filter(([a, b]) => a < b)
    .sort((a, b) => a[0] - b[0]);
  const free: [number, number][] = [];
  let cursor = start;
  for (const [a, b] of busy) {
    if (cursor < a) {
      free.push([cursor, a]);
    }
    cursor = Math.max(cursor, b);
  }
  if (cursor < end) {
    free.push([cursor, end]);
  }
  return free;
}
const DAY_MS = 86400000;
export function connectionsOutdated(connections: DataRecord[], now: number): boolean {
  return connections.some(
    (connection) =>
      !["ready", "syncing"].includes(text(connection.status)) ||
      typeof connection.lastSuccessAt !== "number" ||
      connection.lastSuccessAt > now ||
      now - connection.lastSuccessAt > 30 * 60000,
  );
}
/** Free time is judged only when every connection is fresh and its last read covers the whole day. */
export function freeTimeCoverage(
  connections: DataRecord[],
  day: string,
  now: number,
): "covered" | "outside" | "stale" {
  if (day < localDay(new Date(now - 30 * DAY_MS)) || day > localDay(new Date(now + 365 * DAY_MS))) {
    return "outside";
  }
  const start = new Date(`${day}T00:00:00`).getTime(),
    end = new Date(`${moveDay(day, 1)}T00:00:00`).getTime();
  return connections.length > 0 &&
    !connectionsOutdated(connections, now) &&
    connections.every(
      (connection) =>
        typeof connection.lastSuccessAt === "number" &&
        start >= connection.lastSuccessAt - 30 * DAY_MS &&
        end <= connection.lastSuccessAt + 365 * DAY_MS,
    )
    ? "covered"
    : "stale";
}
export function clockLabel(at: number): string {
  return new Date(at).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
export function eventTime(event: DataRecord): string {
  return event.allDay ? "종일" : `${clockLabel(eventStart(event))}–${clockLabel(eventEnd(event))}`;
}
export function localDateTime(day: string, time: string): number | null {
  if (!day || !time) return null;
  const value = new Date(`${day}T${time}`);
  if (
    !Number.isFinite(value.getTime()) ||
    localDay(value) !== day ||
    clockLabel(value.getTime()) !== time
  )
    return null;
  return value.getTime();
}

/** Display the device zone explicitly; stored dates and instants are not converted or rewritten. */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "기기 지역 시간";
}

export function dueLabel(item: DataRecord, referenceDay = localDay()): string {
  const day = dueDay(item);
  if (!day) return "";
  const relative = day === referenceDay ? "오늘" : day === moveDay(referenceDay, 1) ? "내일" : "";
  const at = typeof item.dueAt === "number" ? ` ${clockLabel(item.dueAt)}` : "";
  const overdue =
    typeof item.completedAt !== "number" &&
    (typeof item.dueAt === "number" ? item.dueAt < Date.now() : day < localDay());
  return `마감 ${formatPlannerDate(day)}${at}${relative ? ` · ${relative}` : ""}${overdue ? " · 기한 지남" : ""}`;
}

/**
 * Short deadline for the flag chip, e.g. "마감 13:30 · 지남". Empty when the due date is the
 * task's only date: without its own plan date or a due time, it already shows as the plan date.
 */
export function deadlineChipLabel(
  item: DataRecord,
  referenceDay = localDay(),
  context: "planner" | "list" = "planner",
  now = Date.now(),
): string {
  const day = dueDay(item);
  const timed = typeof item.dueAt === "number";
  if (!day || (context === "planner" && !Object.hasOwn(item, "plannedDate") && !timed)) return "";
  const relative =
    timed && day === (context === "planner" ? plannedDay(item) : referenceDay)
      ? ""
      : day === referenceDay
        ? "오늘"
        : day === moveDay(referenceDay, 1)
          ? "내일"
          : formatPlannerDate(day);
  const when = [relative, timed ? clockLabel(item.dueAt as number) : ""].filter(Boolean).join(" ");
  return `마감 ${when}${isOverdue(item, now) ? " · 지남" : ""}`;
}

export function isOverdue(item: DataRecord, now = Date.now()): boolean {
  const day = dueDay(item);
  return (
    Boolean(day) &&
    typeof item.completedAt !== "number" &&
    (typeof item.dueAt === "number" ? item.dueAt < now : day < localDay(new Date(now)))
  );
}

/** Advisory only: adjacent intervals do not overlap; cancelled/self events are ignored. */
export function overlappingEvents(candidate: DataRecord, events: DataRecord[]): DataRecord[] {
  const start = eventStart(candidate),
    end = eventEnd(candidate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  return events.filter(
    (event) =>
      !event.cancelled &&
      (!candidate.id || event.id !== candidate.id) &&
      eventStart(event) < end &&
      eventEnd(event) > start,
  );
}

const PREVIOUS_PERIOD: Record<string, string> = { week: "지난주", month: "지난달", year: "작년" };
/** Unfinished, undated work planned for the period just before the one shown. */
export function periodCarryover(
  items: DataRecord[],
  period: string,
  day: string,
): { label: string; items: DataRecord[] } | null {
  const label = PREVIOUS_PERIOD[period];
  if (!label) return null;
  const previous = periodAnchor(period, movePeriod(day, period, -1));
  const carried = items.filter(
    (item) =>
      item.planPeriod === period &&
      text(item.planAnchor) === previous &&
      typeof item.completedAt !== "number" &&
      !plannedDay(item) &&
      ruleOf(item).mode !== "frequency",
  );
  return carried.length ? { label, items: carried } : null;
}
