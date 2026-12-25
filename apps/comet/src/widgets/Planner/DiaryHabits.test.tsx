import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import weeklyFixture from "./__fixtures__/weekly-habit.json";
import { DiaryHabits } from "./DiaryHabits";
import { habitMonthDates, habitStatistics } from "./diaryHabitData";
import type { DiaryHabit } from "./diaryHabitTypes";
import type { DiaryState } from "./diaryTypes";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const habit: DiaryHabit = {
  id: "reading",
  title: "독서",
  description: "",
  color: "comet",
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  weeklyGoal: 7,
  mode: "check",
  target: 1,
  startDate: "2026-01-01",
  reminderTime: null,
  archived: false,
};
const empty: DiaryState = {
  revision: 0,
  pages: [],
  notes: [],
  moves: [],
  habits: [habit],
  habitChecks: [],
};

describe("diary habit recording", () => {
  it("saves color, recording mode and labeled weekdays from the new habit form", async () => {
    const action = vi.fn().mockResolvedValue(true);
    render(<DiaryHabits state={empty} date="2026-01-03" busy={false} onAction={action} />);
    fireEvent.click(screen.getByRole("button", { name: "새 습관" }));
    const editor = within(screen.getByRole("dialog", { name: "새 습관" }));
    fireEvent.change(editor.getByLabelText("습관 이름"), { target: { value: "걷기" } });
    fireEvent.change(editor.getByRole("combobox", { name: "습관 색상" }), {
      target: { value: "exercise" },
    });
    fireEvent.change(editor.getByRole("combobox", { name: "기록 방식" }), {
      target: { value: "count" },
    });
    fireEvent.change(editor.getByLabelText("하루 목표 횟수"), { target: { value: "3" } });
    fireEvent.click(editor.getByRole("checkbox", { name: "일" }));
    fireEvent.click(editor.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0][1]).toMatchObject({
      title: "걷기",
      color: "exercise",
      mode: "count",
      target: 3,
      weekdays: [1, 2, 3, 4, 5, 6],
    });
  });

  it("cycles daily completion with an optimistic original and keeps count goals distinct", async () => {
    const action = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      <DiaryHabits state={empty} date="2026-01-03" busy={false} onAction={action} />,
    );
    const table = within(screen.getByLabelText("습관 목록"));
    fireEvent.click(table.getByRole("button", { name: "독서 2026-01-03: 아직 기록하지 않음" }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith("habit-check", {
        habitId: "reading",
        date: "2026-01-03",
        status: "done",
        expectedCheck: null,
      }),
    );
    const check = { habitId: "reading", date: "2026-01-03", status: "done" as const, count: 1 };
    rerender(
      <DiaryHabits
        state={{ ...empty, habitChecks: [check] }}
        date="2026-01-03"
        busy={false}
        onAction={action}
      />,
    );
    fireEvent.click(table.getByRole("button", { name: "독서 2026-01-03: 했어요" }));
    await waitFor(() =>
      expect(action).toHaveBeenLastCalledWith("habit-check", {
        habitId: "reading",
        date: "2026-01-03",
        status: "missed",
        expectedCheck: check,
      }),
    );
    const countHabit = { ...habit, mode: "count" as const, target: 8 };
    rerender(
      <DiaryHabits
        state={{ ...empty, habits: [countHabit], habitChecks: [check] }}
        date="2026-01-03"
        busy={false}
        onAction={action}
      />,
    );
    fireEvent.click(table.getByRole("button", { name: "독서 2026-01-03: 횟수 기록 중 1회" }));
    await waitFor(() =>
      expect(action).toHaveBeenLastCalledWith("habit-check", {
        habitId: "reading",
        date: "2026-01-03",
        status: "done",
        count: 2,
        expectedCheck: check,
      }),
    );
  });

  it("retains failed edits, blocks duplicate submissions and asks before discarding changes", async () => {
    const action = vi.fn().mockResolvedValue(false);
    const dirty = vi.fn();
    render(
      <DiaryHabits
        state={empty}
        date="2026-01-03"
        busy={false}
        onAction={action}
        onDirtyChange={dirty}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "편집" }));
    const editor = within(screen.getByRole("dialog", { name: "습관 편집" }));
    fireEvent.change(editor.getByLabelText("습관 설명"), { target: { value: "  원문\n그대로  " } });
    fireEvent.click(editor.getByRole("button", { name: "저장" }));
    fireEvent.click(editor.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0][1]).toMatchObject({
      expectedHabit: habit,
      description: "  원문\n그대로  ",
    });
    await waitFor(() =>
      expect(editor.getByRole("alert").textContent).toContain("입력한 내용은 유지"),
    );
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect((editor.getByLabelText("습관 설명") as HTMLTextAreaElement).value).toBe(
      "  원문\n그대로  ",
    );
    fireEvent.click(editor.getByRole("button", { name: "취소" }));
    fireEvent.click(screen.getByRole("button", { name: "계속 편집" }));
    expect(editor.getByLabelText("습관 설명")).toBeTruthy();
    fireEvent.click(editor.getByRole("button", { name: "취소" }));
    fireEvent.click(screen.getByRole("button", { name: "변경 버리기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(dirty).toHaveBeenLastCalledWith(false);
  });

  it("keeps archived history read-only until restored and confirms permanent deletion", async () => {
    const action = vi.fn().mockResolvedValue(true);
    const archived = { ...habit, archived: true };
    render(
      <DiaryHabits
        state={{ ...empty, habits: [archived] }}
        date="2026-01-03"
        busy={false}
        onAction={action}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "보관한 습관 1개 보기" }));
    const table = within(screen.getByLabelText("보관한 습관"));
    const day = table.getByRole("button", { name: "독서 2026-01-03: 아직 기록하지 않음" });
    expect((day as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(day);
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "습관 다시 시작하기" }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith("habit-archive", {
        id: "reading",
        archived: false,
        expectedHabit: archived,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "습관 영구 삭제" }));
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "영구 삭제" }));
    await waitFor(() =>
      expect(action).toHaveBeenLastCalledWith("habit-delete", {
        id: "reading",
        expectedHabit: archived,
      }),
    );
  });

  it("counts scheduled streaks, leap month boundaries and only completed count targets", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-05T12:00:00"));
    const weekdays = { ...habit, weekdays: [1, 3, 5], weeklyGoal: 3 };
    const checks = ["2025-12-31", "2026-01-02"].map((date) => ({
      habitId: habit.id,
      date,
      status: "done" as const,
      count: 1,
    }));
    // Start date excludes the prior year's record from scheduled streaks but preserves its history.
    expect(habitStatistics(weekdays, checks, "2026-01-05")).toMatchObject({
      recent: 2,
      month: 1,
      streak: 1,
      longest: 1,
    });
    expect(
      habitStatistics({ ...habit, mode: "count", target: 2 }, checks, "2026-01-05").recent,
    ).toBe(0);
    expect(habitMonthDates("2024-02-15").filter(Boolean)).toHaveLength(29);
    expect(habitMonthDates("2026-01-03").slice(0, 4)).toEqual([null, null, null, "2026-01-01"]);
  });
});

describe("weekly goals", () => {
  const weekly = {
    ...habit,
    startDate: weeklyFixture.startDate,
    weekdays: weeklyFixture.weekdays,
    weeklyGoal: weeklyFixture.weeklyGoal,
    mode: "count" as const,
    target: 2,
  };
  const checks = weeklyFixture.dates.map((date) => ({
    date,
    habitId: habit.id,
    status: "done" as const,
    count: 2,
  }));
  it("matches day-qualified weekly progress across the year, a partial first week, and a missed week", () => {
    for (const [date, weekCount, streak, longest] of weeklyFixture.observations) {
      expect(
        habitStatistics(
          weekly,
          [...checks, { date: "2026-01-13", habitId: habit.id, status: "done", count: 1 }],
          String(date),
        ),
      ).toMatchObject({ weekCount, streak, longest });
    }
  });
  it("shows progress as of the selected day, including count-mode habits", () => {
    render(
      <DiaryHabits
        state={{ ...empty, habits: [weekly], habitChecks: checks }}
        date="2026-01-12"
        busy={false}
        onAction={vi.fn()}
      />,
    );
    expect(screen.getByText("그 주 1/2")).toBeTruthy();
    expect(screen.getByText("연속 3주")).toBeTruthy();
  });
  it("labels both periods in a mixed table without changing the daily count", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 12, 12));
    render(
      <DiaryHabits
        state={{
          ...empty,
          habits: [weekly, { ...habit, id: "daily", title: "산책" }],
          habitChecks: checks,
        }}
        date="2026-01-12"
        busy={false}
        onAction={vi.fn()}
      />,
    );
    expect(screen.getByText("이번 주 1/2")).toBeTruthy();
    expect(screen.getByText("최근 7일 0/7")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "월" }));
    expect(screen.getByText("1월 0일")).toBeTruthy();
  });
  it("keeps the current-week table and detail labels when navigating into a future period", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 12, 12));
    function NavigableHabits() {
      const [date, setDate] = useState("2026-01-12");
      return (
        <DiaryHabits
          state={{ ...empty, habits: [weekly], habitChecks: checks }}
          date={date}
          onDateChange={setDate}
          busy={false}
          onAction={vi.fn()}
        />
      );
    }
    render(<NavigableHabits />);
    fireEvent.click(screen.getByRole("button", { name: "다음 습관 기간" }));
    expect(
      within(screen.getByLabelText("습관 목록")).getByRole("button", { name: /2026-01-19/ }),
    ).toBeTruthy();
    expect(screen.getByText("이번 주 1/2")).toBeTruthy();
    expect(screen.getByText("이번 주", { exact: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이전 습관 기간" }));
    fireEvent.click(screen.getByRole("button", { name: "이전 습관 기간" }));
    expect(screen.getByText("그 주 1/2")).toBeTruthy();
    expect(screen.getByText("그 주", { exact: true })).toBeTruthy();
  });
});
