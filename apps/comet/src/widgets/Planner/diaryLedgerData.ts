import { localDay } from "../toolData";
import { dayDate, moveDay, movePeriod } from "./plannerData";
import {
  MAX_LEDGER_AMOUNT,
  type LedgerEntry,
  type LedgerSettings,
  type RecurringExpense,
} from "./diaryLedgerTypes";

const searchText = (text: string) => text.normalize("NFC").toLowerCase().replace(/\s+/gu, "");

/** Only manual expenses are candidates; all autofill fields come from the same latest record. */
export function suggestLedgerExpenses(entries: LedgerEntry[], query: string) {
  const needle = searchText(query);
  if (!needle) return [];
  const groups = new Map<string, { entry: LedgerEntry; count: number; index: number }>();
  entries.forEach((entry, index) => {
    if (entry.kind !== "expense" || entry.recurringId || entry.occurrenceDate) return;
    const key = searchText(entry.title);
    if (!key.includes(needle)) return;
    const previous = groups.get(key);
    if (!previous) groups.set(key, { entry, count: 1, index });
    else {
      previous.count++;
      if (entry.date >= previous.entry.date) Object.assign(previous, { entry, index });
    }
  });
  return [...groups.values()]
    .sort(
      (a, b) => b.count - a.count || b.entry.date.localeCompare(a.entry.date) || b.index - a.index,
    )
    .slice(0, 5)
    .map(({ entry }) => entry);
}

/** Search the complete ledger, not the visible period or the current page of results. */
export function searchLedgerEntries(
  entries: LedgerEntry[],
  query: string,
  kind: string,
  category: string,
) {
  const needle = searchText(query);
  const matches = needle
    ? entries
        .filter(
          (entry) =>
            (kind === "all" || entry.kind === kind) &&
            (category === "all" || entry.category === category) &&
            (searchText(entry.title).includes(needle) || searchText(entry.memo).includes(needle)),
        )
        .sort((a, b) => b.date.localeCompare(a.date))
    : [];
  const totals = { expense: 0, income: 0 };
  for (const entry of matches) totals[entry.kind] += entry.amount;
  return { entries: matches, totals };
}

export function ledgerAmount(value: string): number | null {
  const raw = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return null;
  const amount = Number(raw.replaceAll(",", ""));
  return Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_LEDGER_AMOUNT ? amount : null;
}
export function won(value: number): string {
  return `${value.toLocaleString("ko-KR")}원`;
}
export function monthEnd(date: string): string {
  const day = dayDate(date);
  day.setMonth(day.getMonth() + 1, 0);
  return localDay(day);
}
export function yearThrough(date: string): string {
  const day = dayDate(date);
  day.setFullYear(day.getFullYear() + 1);
  day.setDate(day.getDate() - 1);
  return localDay(day);
}
export type LedgerOccurrence = { rule: RecurringExpense; date: string; occurrenceDate: string };
export function ledgerOccurrences(
  rules: RecurringExpense[],
  from: string,
  through: string,
): LedgerOccurrence[] {
  const result: LedgerOccurrence[] = [];
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(through) ||
    Number.isNaN(dayDate(from).getTime()) ||
    Number.isNaN(dayDate(through).getTime()) ||
    from > through
  )
    return result;
  const end = moveDay(through, 2);
  for (
    let date = moveDay(from, -2), count = 0;
    date <= end && count < 371;
    date = moveDay(date, 1), count += 1
  ) {
    const day = dayDate(date);
    const weekday = (day.getDay() + 6) % 7;
    const month = day.getMonth() + 1;
    const lastDay = Number(monthEnd(date).slice(8));
    for (const rule of rules) {
      if (!rule.enabled || date < rule.startDate || (rule.endDate && date > rule.endDate)) continue;
      const start = dayDate(rule.startDate);
      const monthOffset =
        (day.getFullYear() - start.getFullYear()) * 12 + day.getMonth() - start.getMonth();
      const due =
        rule.frequency === "weekly"
          ? weekday === rule.weekday
          : day.getDate() === Math.min(rule.day, lastDay) &&
            (rule.frequency === "monthly" ||
              (rule.frequency === "yearly" && day.getMonth() === start.getMonth()) ||
              (rule.frequency === "interval" && monthOffset % rule.interval === 0) ||
              (rule.frequency === "months" && rule.months.includes(month)));
      if (!due) continue;
      let offset = 0;
      if (weekday >= 5 && rule.weekend === "before") offset = 4 - weekday;
      if (weekday >= 5 && rule.weekend === "after") offset = 7 - weekday;
      const adjusted = moveDay(date, offset);
      if (adjusted >= from && adjusted <= through)
        result.push({ rule, date: adjusted, occurrenceDate: date });
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || a.rule.id.localeCompare(b.rule.id));
}
/** Actual spending is compared over matching dates; only the allowance reserves unposted bills. */
export function monthlyBudgetInsights(
  month: string,
  today: string,
  entries: LedgerEntry[],
  settings: Pick<LedgerSettings, "monthlyBudget" | "includeRecurring">,
  occurrences: LedgerOccurrence[],
) {
  const start = month.slice(0, 7) + "-01";
  const end = monthEnd(start);
  const previousStart = movePeriod(start, "month", -1);
  const current = start <= today && today <= end;
  const empty = { dailyAllowance: null, reservedFixedCosts: 0, spendingChange: null };
  if (start > today) return empty;
  const previousEnd = monthEnd(previousStart);
  const sameDay = previousStart.slice(0, 8) + today.slice(8);
  const compareThrough = current && sameDay < previousEnd ? sameDay : previousEnd;
  let actual = 0;
  let comparable = 0;
  let previous = 0;
  let hasPrevious = false;
  const posted = new Set<string>();
  for (const entry of entries) {
    const isPrevious = entry.date >= previousStart && entry.date <= compareThrough;
    if (entry.recurringId && entry.occurrenceDate) {
      posted.add(`${entry.recurringId}/${entry.occurrenceDate}`);
    }
    if (entry.kind !== "expense" || (!settings.includeRecurring && entry.recurringId)) continue;
    if (isPrevious) {
      hasPrevious = true;
      previous += entry.amount;
    }
    if (entry.date >= start && entry.date <= end) {
      actual += entry.amount;
      if (entry.date <= today) comparable += entry.amount;
    }
  }
  let dailyAllowance: number | null = null;
  let reservedFixedCosts = 0;
  if (current && settings.monthlyBudget > 0) {
    reservedFixedCosts = settings.includeRecurring
      ? occurrences.reduce(
          (total, { rule, date, occurrenceDate }) =>
            date >= start &&
            date <= end &&
            !posted.has(`${rule.id}/${occurrenceDate}`) &&
            !rule.recordedDates.includes(occurrenceDate)
              ? total + rule.amount
              : total,
          0,
        )
      : 0;
    const available = settings.monthlyBudget - actual - reservedFixedCosts;
    const remainingDays = Number(end.slice(8)) - Number(today.slice(8)) + 1;
    const allowance = Math.floor(available / remainingDays);
    if (allowance > 0) dailyAllowance = allowance;
  }
  return {
    dailyAllowance,
    reservedFixedCosts,
    spendingChange: hasPrevious ? comparable - previous : null,
  };
}

export const FREQUENCIES = [
  { value: "weekly", label: "매주" },
  { value: "monthly", label: "매달" },
  { value: "yearly", label: "매년" },
  { value: "interval", label: "몇 달마다" },
  { value: "months", label: "특정 달" },
] as const;
export function recurringDescription(rule: RecurringExpense): string {
  if (rule.frequency === "weekly")
    return `매주 ${["월", "화", "수", "목", "금", "토", "일"][rule.weekday]}요일`;
  if (rule.frequency === "yearly")
    return `매년 ${Number(rule.startDate.slice(5, 7))}월 ${rule.day}일`;
  if (rule.frequency === "interval") return `${rule.interval}개월마다 ${rule.day}일`;
  if (rule.frequency === "months") return `${rule.months.join("·")}월 ${rule.day}일`;
  return `매달 ${rule.day}일`;
}
