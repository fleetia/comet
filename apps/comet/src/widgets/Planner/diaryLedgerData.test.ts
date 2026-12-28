import { expect, it } from "vitest";
import {
  ledgerAmount,
  ledgerOccurrences,
  monthlyBudgetInsights,
  searchLedgerEntries,
  yearThrough,
} from "./diaryLedgerData";
import type { LedgerEntry, RecurringExpense } from "./diaryLedgerTypes";

const monthly: RecurringExpense = {
  id: "rent",
  title: "월세",
  amount: 550000,
  category: "housing",
  estimated: false,
  frequency: "monthly",
  interval: 1,
  day: 31,
  weekday: 0,
  months: [],
  startDate: "2026-01-01",
  endDate: null,
  weekend: "keep",
  autoRecord: true,
  enabled: true,
  recordedDates: [],
};

it("accepts whole KRW amounts without interpreting fractional or malformed numbers", () => {
  expect(ledgerAmount(" 4,500 ")).toBe(4500);
  for (const value of ["0", "-1", "1.5", "1,5", "1e5", "1 000", "100000000001", ""])
    expect(ledgerAmount(value)).toBeNull();
});

it("clamps short months and accounts for weekend shifts across month boundaries", () => {
  expect(
    ledgerOccurrences([monthly], "2026-02-01", "2026-03-31").map((value) => value.date),
  ).toEqual(["2026-02-28", "2026-03-31"]);
  const specific = {
    ...monthly,
    frequency: "months" as const,
    months: [3, 6],
    day: 1,
    weekend: "before" as const,
  };
  expect(
    ledgerOccurrences([specific], "2026-02-01", "2026-06-30").map(({ date, occurrenceDate }) => ({
      date,
      occurrenceDate,
    })),
  ).toEqual([
    { date: "2026-02-27", occurrenceDate: "2026-03-01" },
    { date: "2026-06-01", occurrenceDate: "2026-06-01" },
  ]);
});

it("anchors interval and annual schedules to the start date and respects end and pause", () => {
  const interval = {
    ...monthly,
    frequency: "interval" as const,
    interval: 3,
    startDate: "2026-02-10",
    day: 15,
    endDate: "2026-08-01",
  };
  expect(
    ledgerOccurrences([interval], "2026-01-01", "2026-12-31").map((value) => value.date),
  ).toEqual(["2026-02-15", "2026-05-15"]);
  expect(
    ledgerOccurrences([{ ...interval, frequency: "yearly" }], "2026-01-01", "2026-12-31").map(
      (value) => value.date,
    ),
  ).toEqual(["2026-02-15"]);
  expect(ledgerOccurrences([{ ...monthly, enabled: false }], "2026-01-01", "2026-12-31")).toEqual(
    [],
  );
  expect(ledgerOccurrences([monthly], "", "2026-12-31")).toEqual([]);
});

it("uses Monday-based weekdays for weekly schedules", () => {
  const weekly = { ...monthly, frequency: "weekly" as const, weekday: 0 };
  expect(
    ledgerOccurrences([weekly], "2026-10-01", "2026-10-15").map((value) => value.date),
  ).toEqual(["2026-10-05", "2026-10-12"]);
});

it("keeps next year's first bill outside the annual preview", () => {
  const annual = { ...monthly, frequency: "yearly" as const, startDate: "2026-01-31" };
  expect(ledgerOccurrences([annual], annual.startDate, yearThrough(annual.startDate))).toHaveLength(
    1,
  );
  expect(yearThrough("2024-02-29")).toBe("2025-02-28");
});

const expense = (date: string, amount: number, fields: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: date,
  date,
  amount,
  category: "food",
  title: "식비",
  memo: "",
  kind: "expense",
  ...fields,
});
const settings = { monthlyBudget: 31000, includeRecurring: true };

it("matches month-to-date cutoffs regardless of the selected day and reserves all recorded spending", () => {
  const entries = [
    expense("2026-01-02", 3000),
    expense("2026-01-15", 1000),
    expense("2025-12-02", 4500),
    expense("2025-12-16", 9000),
    expense("2026-01-01", 45000, { kind: "income" }),
  ];
  expect(monthlyBudgetInsights("2026-01-29", "2026-01-02", entries, settings, [])).toEqual({
    dailyAllowance: 900,
    reservedFixedCosts: 0,
    spendingChange: -1500,
  });
});

it("clamps a 31st to leap-day and uses the full preceding month for a closed month", () => {
  const entries = [
    expense("2024-02-29", 4000),
    expense("2024-03-31", 5000),
    expense("2024-01-31", 2500),
  ];
  expect(monthlyBudgetInsights("2024-03-01", "2024-03-31", entries, settings, [])).toEqual({
    dailyAllowance: 26000,
    reservedFixedCosts: 0,
    spendingChange: 1000,
  });
  expect(monthlyBudgetInsights("2024-02-01", "2024-03-01", entries, settings, [])).toEqual({
    dailyAllowance: null,
    reservedFixedCosts: 0,
    spendingChange: 1500,
  });
});

it("reserves only unposted occurrences by rule ID and original date, even when the posting date moved", () => {
  const rule = { ...monthly, amount: 6000, day: 1, weekend: "before" as const };
  const other = { ...rule, id: "other", amount: 3000 };
  const scheduled = ledgerOccurrences([rule, other], "2026-02-01", "2026-02-28");
  expect(scheduled.map((o) => [o.date, o.occurrenceDate])).toEqual([
    ["2026-02-27", "2026-03-01"],
    ["2026-02-27", "2026-03-01"],
  ]);
  const entries = [
    expense("2026-02-03", 2000),
    expense("2026-02-25", 5000, { recurringId: "rent", occurrenceDate: "2026-03-01" }),
    expense("2026-01-01", 1000),
    expense("2026-01-05", 4000, { recurringId: "rent", occurrenceDate: "2026-01-01" }),
  ];
  expect(monthlyBudgetInsights("2026-02-01", "2026-02-25", entries, settings, scheduled)).toEqual({
    dailyAllowance: 5250,
    reservedFixedCosts: 3000,
    spendingChange: 2000,
  });
  expect(
    monthlyBudgetInsights(
      "2026-02-01",
      "2026-02-25",
      entries,
      { ...settings, includeRecurring: false },
      scheduled,
    ),
  ).toEqual({ dailyAllowance: 7250, reservedFixedCosts: 0, spendingChange: 1000 });
  expect(
    monthlyBudgetInsights(
      "2026-02-01",
      "2026-02-25",
      entries,
      settings,
      scheduled.map((o) => ({ ...o, rule: { ...o.rule, recordedDates: [o.occurrenceDate] } })),
    ).dailyAllowance,
  ).toBe(6000);
});

it("hides an unavailable allowance and suppresses comparisons with no matching prior records", () => {
  const today = "2026-12-20";
  for (const monthlyBudget of [0, 999, 1000, 1001]) {
    expect(
      monthlyBudgetInsights(
        today,
        today,
        [expense(today, 1000), expense("2026-11-25", 1)],
        { ...settings, monthlyBudget },
        [],
      ),
    ).toEqual({ dailyAllowance: null, reservedFixedCosts: 0, spendingChange: null });
  }
  expect(
    monthlyBudgetInsights(today, today, [], settings, [
      { date: today, occurrenceDate: today, rule: monthly },
    ]).dailyAllowance,
  ).toBeNull();
  expect(monthlyBudgetInsights("2027-01-01", today, [expense(today, 1000)], settings, [])).toEqual({
    dailyAllowance: null,
    reservedFixedCosts: 0,
    spendingChange: null,
  });
});

it.each([{ kind: "income" as const }, { recurringId: "rent", occurrenceDate: "2026-11-01" }])(
  "suppresses comparisons when prior records are not eligible expenses (%j)",
  (fields) => {
    const today = "2026-12-20";
    const entries = [expense(today, 1000), expense("2026-11-01", 2000, fields)];
    expect(
      monthlyBudgetInsights(today, today, entries, { ...settings, includeRecurring: false }, [])
        .spendingChange,
    ).toBeNull();
  },
);

it("searches names or memos ignoring case and whitespace, with separate full-result totals", () => {
  const basic: LedgerEntry = {
    id: "a",
    date: "2025-09-01",
    kind: "expense",
    amount: 4300,
    category: "food",
    title: "AM 카페",
    memo: "",
  };
  const rows: LedgerEntry[] = [
    basic,
    {
      ...basic,
      id: "b",
      date: "2026-09-01",
      kind: "income",
      title: "환불",
      memo: "aM카 페",
      amount: 500,
    },
    { ...basic, id: "c", title: "과일" },
  ];
  expect(searchLedgerEntries(rows, " Am  카페 ", "all", "all")).toEqual({
    entries: [rows[1], rows[0]],
    totals: { income: 500, expense: 4300 },
  });
  expect(searchLedgerEntries(rows, "am카페", "income", "food").entries).toEqual([rows[1]]);
  expect(searchLedgerEntries(rows, "am카페", "all", "other").entries).toEqual([]);
  expect(searchLedgerEntries(rows, "   ", "all", "all").entries).toEqual([]);
  expect(rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
});
