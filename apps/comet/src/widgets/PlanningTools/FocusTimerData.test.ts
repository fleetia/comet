import { describe, expect, it } from "vitest";
import {
  appUsageTime,
  elapsedWithin,
  focusBuckets,
  focusComparison,
  focusComparisonLabel,
  focusTasks,
  focusSessions,
  readAppUsage,
  taskFocusInput,
  type FocusSession,
} from "./FocusTimerData";

it("starts a task with its own title and an empty session context, not its description", () => {
  const item = {
    id: "task",
    title: "응답 확인",
    memo: "할 일에 남겨 둘 참고 내용",
    noteRef: { kind: "diary", id: "task-note" },
  };
  const original = structuredClone(item);
  expect(taskFocusInput(item)).toEqual({
    durationMs: 1500000,
    title: "응답 확인",
    todoId: "task",
    eventRef: null,
    noteRef: null,
    memo: "",
  });
  expect(item).toEqual(original);
});

function at(value: string): number {
  return new Date(value).getTime();
}
function session(segments: FocusSession["segments"]): FocusSession {
  return {
    id: "session",
    title: "글 쓰기",
    startedAt: segments[0].startAt,
    endedAt: segments.at(-1)?.endAt || 0,
    elapsedMs: 999999999,
    outcome: "ended",
    memo: "",
    eventRef: {},
    noteRef: {},
    segments,
  };
}

describe("actual focus time", () => {
  it("splits a session across local midnight and excludes the pause between its segments", () => {
    const record = session([
      { startAt: at("2026-10-07T23:50:00"), endAt: at("2026-10-08T00:10:00") },
      { startAt: at("2026-10-08T00:30:00"), endAt: at("2026-10-08T00:40:00") },
    ]);
    const buckets = focusBuckets([record], "week", "2026-10-07");
    expect(buckets.find((bucket) => bucket.key === "2026-10-07")?.elapsedMs).toBe(10 * 60000);
    expect(buckets.find((bucket) => bucket.key === "2026-10-08")?.elapsedMs).toBe(20 * 60000);
    expect(buckets.reduce((sum, bucket) => sum + bucket.elapsedMs, 0)).toBe(30 * 60000);
    expect(elapsedWithin(record, at("2026-10-08T00:10:00"), at("2026-10-08T00:30:00"))).toBe(0);
  });

  it("splits day/hour, month and year boundaries without counting a full session in both periods", () => {
    const record = session([
      { startAt: at("2026-12-31T23:50:00"), endAt: at("2027-01-01T00:10:00") },
    ]);
    expect(focusBuckets([record], "year", "2026-12-31").at(-1)?.elapsedMs).toBe(10 * 60000);
    expect(focusBuckets([record], "year", "2027-01-01")[0].elapsedMs).toBe(10 * 60000);
    expect(focusBuckets([record], "month", "2027-01-01")[0].elapsedMs).toBe(10 * 60000);
    expect(focusBuckets([record], "day", "2027-01-01")[0].elapsedMs).toBe(10 * 60000);
  });

  it("caps the current running segment at its deadline and freezes paused time", () => {
    const startedAt = at("2026-10-07T10:00:00");
    const activeSession = {
      id: "active",
      title: "읽기",
      startedAt,
      elapsedMs: 60000,
      segments: [{ startAt: startedAt, endAt: startedAt + 60000 }],
      runningSince: startedAt + 120000,
    };
    const data = { status: "running", mode: "focus", deadline: startedAt + 180000, activeSession };
    expect(focusSessions(data, startedAt + 300000)[0].elapsedMs).toBe(120000);
    expect(
      focusSessions({ ...data, status: "paused", deadline: null }, startedAt + 300000)[0].elapsedMs,
    ).toBe(60000);
    expect(focusSessions({ sessions: [], activeSession: null, mode: "rest" }, startedAt)).toEqual(
      [],
    );
  });

  it("preserves only backend-sampled application time for saved and active sessions", () => {
    const appUsage = {
      target: { id: "app:editor", name: "글쓰기" },
      elapsedMs: 12999,
      status: "tracking",
    };
    const startAt = at("2026-10-07T10:00:00");
    const data = {
      status: "running",
      mode: "focus",
      deadline: startAt + 60000,
      sessions: [{ id: "saved", appUsage }],
      activeSession: { id: "active", appUsage, runningSince: startAt },
    };
    const early = focusSessions(data, startAt + 1000);
    const late = focusSessions(data, startAt + 50000);
    expect(early.map((item) => item.appUsage)).toEqual([appUsage, appUsage]);
    expect(late.map((item) => item.appUsage)).toEqual([appUsage, appUsage]);
    expect(late[1].elapsedMs).toBe(50000);
    expect(appUsageTime(late[1].appUsage?.elapsedMs || 0)).toBe("00:12");
    expect(focusSessions({ sessions: [{ id: "legacy" }] }, startAt)[0].appUsage).toBeUndefined();
  });

  it("ignores incomplete application identity and clamps malformed durations", () => {
    expect(readAppUsage({ target: { name: "Missing id" }, elapsedMs: 1000 })).toBeUndefined();
    for (const elapsedMs of [-100, NaN, Infinity]) {
      expect(readAppUsage({ target: { id: "app", name: "App" }, elapsedMs })?.elapsedMs).toBe(0);
    }
  });
});

it("groups by task identity or trimmed title, clipping segments and taking the latest linked title", () => {
  const rows = [
    { ...session([{ startAt: 10, endAt: 50 }]), title: "옛 이름", todoId: "a" },
    { ...session([{ startAt: 80, endAt: 110 }]), title: "새 이름", todoId: "a" },
    { ...session([{ startAt: 60, endAt: 75 }]), title: " 새 이름 " },
    { ...session([{ startAt: 75, endAt: 80 }]), title: "새 이름" },
    { ...session([{ startAt: 150, endAt: 180 }]), title: "다른 기간" },
  ];
  const groups = focusTasks(focusSessions({ sessions: rows }, 100), 20, 100);
  expect(groups.map(({ title, count, elapsedMs }) => [title, count, elapsedMs])).toEqual([
    ["새 이름", 2, 50],
    ["새 이름", 2, 20],
  ]);
});
it("compares unfinished weeks through the same weekday and time; complete weeks in full", () => {
  const start = at("2026-10-05T00:00"),
    end = at("2026-10-12T00:00"),
    now = at("2026-10-07T15:00");
  const records = [
    session([
      { startAt: at("2026-09-30T14:00"), endAt: at("2026-09-30T16:00") },
      { startAt: at("2026-10-07T13:00"), endAt: now },
    ]),
  ];
  expect(focusComparison(records, "week", start, end, now)).toEqual({
    partial: true,
    delta: 3600000,
  });
  expect(focusComparison(records, "week", start, end, end)).toEqual({ partial: false, delta: 0 });
  expect(focusComparison(records, "week", start, end, at("2026-10-07T12:00"))).toBeNull();
});

it("labels historical comparisons relatively and treats subsecond differences as equal", () => {
  expect(focusComparisonLabel("day", { partial: false, delta: -999 })).toBe(
    "전날과 집중 시간이 같아요",
  );
  expect(focusComparisonLabel("month", { partial: false, delta: 999 })).toBe(
    "이전 달과 집중 시간이 같아요",
  );
  expect(focusComparisonLabel("week", { partial: false, delta: 60000 })).toBe(
    "이전 주보다 1분 많아요",
  );
  expect(focusComparisonLabel("week", { partial: true, delta: -60000 })).toBe(
    "지난주 같은 때보다 1분 적어요",
  );
});
it("includes live elapsed time in the task but counts only completed sessions", () => {
  const record = session([{ startAt: 10, endAt: 90 }]);
  const groups = focusTasks([record, { ...record, id: "live", active: true }], 20, 50);
  expect(groups).toMatchObject([{ elapsedMs: 60, count: 1 }]);
});
