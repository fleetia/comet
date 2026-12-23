import { describe, expect, it } from "vitest";
import {
  balances,
  costSummary,
  paidBreakdown,
  formatAmount,
  lastRate,
  maskConfirmation,
  parseAmount,
  parseRate,
  settle,
  settlementText,
  shareOf,
  toWon,
} from "./travelMoney";
import type { Expense, TripData } from "./travelTypes";
import splitCases from "./travelMoney.fixtures.json";

const travel = {
  id: "jeju",
  title: "제주 가족 여행",
  destination: "제주",
  startDate: "2026-10-24",
  endDate: "2026-10-25",
  timeZone: "Asia/Seoul",
  currency: "KRW",
  budget: 2_000_000,
  finished: false,
};

function expense(value: Partial<Expense>): Expense {
  return {
    id: "e",
    travelId: "jeju",
    title: "비용",
    date: "2026-10-24",
    amount: 0,
    currency: "KRW",
    rate: 10_000,
    category: "food",
    paid: true,
    payer: "me",
    shares: [{ person: "me", weight: 1 }],
    memo: "",
    ...value,
  };
}

function trip(expenses: Expense[], transfers: TripData["transfers"] = []): TripData {
  return {
    travel,
    plans: [],
    bookings: [],
    expenses,
    people: [
      { id: "mom", travelId: "jeju", name: "엄마", color: "coral" },
      { id: "sis", travelId: "jeju", name: "동생", color: "green" },
    ],
    transfers,
    photos: [],
  };
}

describe("amounts and rates", () => {
  it("parses amounts by the currency's minor unit and rejects extra decimals", () => {
    expect(parseAmount("388,000", "KRW")).toBe(388_000);
    expect(parseAmount("12.5", "KRW")).toBeNull();
    expect(parseAmount("123.45", "USD")).toBe(12_345);
    expect(parseAmount("123.4", "USD")).toBe(12_340);
    expect(parseAmount("1.234", "USD")).toBeNull();
    expect(parseAmount("10000", "JPY")).toBe(10_000);
    expect(parseRate("9.12")).toBe(91_200);
    expect(parseRate("0")).toBeNull();
    expect(parseRate("1380.12345")).toBeNull();
  });

  it("rounds to won the same way as the saved ledger records", () => {
    // Rust의 diary::travel::won과 같은 값이어야 가계부 금액과 화면이 맞는다.
    expect(toWon(12_345, "USD", 13_800_000)).toBe(170_361);
    expect(toWon(10_000, "JPY", 91_200)).toBe(91_200);
    expect(toWon(5, "USD", 10_000)).toBe(0);
    expect(formatAmount(388_000, "KRW")).toBe("388,000원");
    expect(formatAmount(12_345, "USD")).toBe("123.45 USD");
  });

  it("prefills the rate typed last for the same currency", () => {
    const records = trip([
      expense({ id: "a", currency: "JPY", rate: 90_000, amount: 1 }),
      expense({ id: "b", currency: "JPY", rate: 91_200, amount: 1 }),
    ]);
    expect(lastRate(records, "JPY")).toBe(91_200);
    expect(lastRate(records, "USD")).toBeNull();
    expect(lastRate(records, "KRW")).toBe(10_000);
    const unpriced = { currency: "USD", amount: 0, rate: 10_000 } as TripData["bookings"][number];
    expect(lastRate({ ...records, bookings: [unpriced] }, "USD")).toBeNull();
  });

  it("shows only the last four characters of a booking number", () => {
    expect(maskConfirmation("AB12 4821")).toBe("•••• 4821");
    expect(maskConfirmation("")).toBe("");
  });
});

describe("settlement", () => {
  it("splits by weight, counts sent money and asks for the fewest transfers", () => {
    const dinner = expense({
      id: "dinner",
      amount: 90_000,
      shares: [
        { person: "me", weight: 1 },
        { person: "mom", weight: 1 },
        { person: "sis", weight: 1 },
      ],
    });
    const taxi = expense({ id: "taxi", amount: 30_000, payer: "mom", shares: [{ person: "sis", weight: 1 }] });
    const onsite = expense({ id: "car", amount: 160_000, paid: false, payer: "sis" });
    expect(shareOf(dinner, "mom")).toBe(30_000);
    const before = trip([dinner, taxi, onsite]);
    expect(Object.fromEntries(balances(before))).toEqual({ me: 60_000, mom: 0, sis: -60_000 });
    expect(settle(before)).toEqual([{ from: "sis", to: "me", amount: 60_000 }]);
    const after = trip([dinner, taxi, onsite], [
      { id: "t", travelId: "jeju", from: "sis", to: "me", amount: 60_000, date: "2026-10-26" },
    ]);
    expect(settle(after)).toEqual([]);
    expect(costSummary(before)).toMatchObject({
      paid: 120_000,
      onsite: 160_000,
      onsiteCount: 1,
      perPerson: 40_000,
      budgetPercent: 6,
      remaining: 1_880_000,
    });
  });
});

describe("conserved weighted shares", () => {
  it.each(splitCases)(
    "allocates $name exactly and independently of payer or share order",
    (fixture) => {
      for (const shares of [fixture.shares, [...fixture.shares].reverse()]) {
        for (const payer of ["me", ...shares.map((share) => share.person)]) {
          const bill = expense({ ...fixture, shares, payer });
          const allocated = shares.map((share) => shareOf(bill, share.person));
          expect(toWon(bill.amount, bill.currency, bill.rate)).toBe(fixture.won);
          expect(
            Object.fromEntries(shares.map((share, index) => [share.person, allocated[index]])),
          ).toEqual(fixture.expected);
          expect(allocated.reduce((sum, value) => sum + value, 0)).toBe(fixture.won);
          expect(shareOf(bill, "absent")).toBe(0);
          expect([...balances(trip([bill])).values()].reduce((sum, value) => sum + value, 0)).toBe(
            0,
          );
        }
      }
    },
  );

  it("conserves repeated odd bills before and after recording settlement", () => {
    const bills = Array.from({ length: 100 }, (_, index) =>
      expense({
        id: String(index),
        amount: 101,
        shares: [
          { person: "me", weight: 1 },
          { person: "a", weight: 1 },
        ],
      }),
    );
    const before = trip(bills);
    expect(Object.fromEntries(balances(before))).toMatchObject({ me: 5100, a: -5100 });
    expect(settle(before)).toEqual([{ from: "a", to: "me", amount: 5100 }]);
    const transfers = settle(before).map((value, index) => ({
      ...value,
      id: String(index),
      travelId: "jeju",
      date: "2026-10-26",
    }));
    expect([...balances(trip(bills, transfers)).values()].every((value) => value === 0)).toBe(true);
  });

  it("keeps under-ten-won transfer suppression separate from balanced accounting", () => {
    const before = trip([
      expense({
        amount: 11,
        shares: [
          { person: "me", weight: 1 },
          { person: "a", weight: 1 },
        ],
      }),
    ]);
    expect(Object.fromEntries(balances(before))).toMatchObject({ me: 6, a: -6 });
    expect(settle(before)).toEqual([]);
    expect(costSummary(before).perPerson).toBe(4);
  });

  it("uses integer arithmetic for unequal weights across every small total", () => {
    for (let amount = 0; amount <= 301; amount += 1) {
      const bill = expense({
        amount,
        shares: [
          { person: "me", weight: 3 },
          { person: "a", weight: 7 },
          { person: "z", weight: 11 },
        ],
      });
      const allocated = bill.shares.map((share) => shareOf(bill, share.person));
      expect(allocated.reduce((sum, value) => sum + value, 0)).toBe(amount);
      for (const [index, share] of bill.shares.entries()) {
        expect(Math.abs(allocated[index] - (amount * share.weight) / 21)).toBeLessThan(1);
      }
    }
  });
});

describe("paidBreakdown", () => {
  it("groups by editor category and expense date after per-expense conversion; unpaid plans are separate", () => {
    const expenses = [
      expense({date: "2026-10-25", category: "custom", amount: 2, currency: "JPY", rate: 91500}),
      expense({amount: 1000}), expense({amount: 100}), expense({date: "2026-10-25", amount: 200}),
      expense({paid: false, category: "hotel", amount: 15000}),
    ];
    expect(paidBreakdown(expenses, new Set(["food", "custom"]))).toEqual({
      categories: [["food", 1300], ["custom", 18]],
      dates: [["2026-10-24", 1100], ["2026-10-25", 218]],
    });
    expect(costSummary(trip(expenses))).toMatchObject({paid: 1318, onsite: 15000});
  });
  it("keeps unpaid-only trips empty and zero-cost records finite", () => {
    expect(paidBreakdown([expense({paid: false})], new Set(["food"]))).toEqual({categories: [], dates: []});
    expect(paidBreakdown([expense({amount: 0})], new Set(["food"])).categories).toEqual([["food", 0]]);
  });
});

it("groups two deleted categories with other", () => {
  expect(paidBreakdown([
    expense({ category: "deleted-1", amount: 1000 }),
    expense({ category: "deleted-2", amount: 2000 }),
    expense({ category: "other", amount: 3000 }),
  ], new Set(["other"]))).toEqual({
    categories: [["other", 6000]],
    dates: [["2026-10-24", 6000]],
  });
});

describe("settlement copy", () => {
  it("copies remaining and previously sent shares without including unpaid costs or memos", () => {
    const data = trip(
      [
        expense({ amount: 30000, shares: [{ person: "mom", weight: 1 }], memo: "개인 메모" }),
        expense({ amount: 90000, paid: false }),
      ],
      [{ id: "sent", travelId: "jeju", from: "mom", to: "me", amount: 12000, date: "2026-10-24" }],
    );
    expect(settlementText(data)).toBe(
      "제주 가족 여행 · 총 30,000원 · 1인당 10,000원\n엄마 → 나 18,000원 · 보낼 돈\n엄마 → 나 12,000원 · 10월 24일 (토) 보냄",
    );
  });
  it("states there is no transfer for an empty trip", () => {
    expect(settlementText(trip([]))).toContain("총 0원 · 1인당 0원\n보낼 돈이 없어요.");
  });
});
