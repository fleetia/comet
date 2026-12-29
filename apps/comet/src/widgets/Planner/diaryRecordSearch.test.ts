import { describe, expect, it } from "vitest";
import { findDiaryRecords } from "./diaryRecordSearch";
import type { DiaryPage } from "./diaryTypes";
const pages: DiaryPage[] = [
  {
    id: "p",
    date: null,
    title: "CAT 수첩",
    entries: [{ id: "e", kind: "note", text: "abc", review: "My cat", recordDate: "2025-02-20" }],
  },
  {
    id: "d",
    date: "2026-01-01",
    title: "",
    entries: [{ id: "e", kind: "todo", text: "옛 제목", refId: "t" }],
  },
];
const todos = [{ id: "t", title: "  c a T  돌보기" }];
describe("다이어리 기록 찾기", () => {
  it("matches title, review and current linked task across whitespace; dated hits precede undated", () => {
    const hits = findDiaryRecords(pages, todos, " C At ");
    expect(hits.map((h) => [h.page.id, h.date])).toEqual([
      ["d", "2026-01-01"],
      ["p", "2025-02-20"],
      ["p", ""],
    ]);
    expect(hits[1].snippet).toBe("My cat");
    expect(findDiaryRecords(pages, todos, "옛")).toEqual([]);
  });
  it("ignores blank input; preserves original spelling and context deep inside long records", () => {
    expect(findDiaryRecords(pages, todos, "   ")).toEqual([]);
    const text = "옛날 ".repeat(40) + "Ab CD" + " 기억".repeat(25);
    expect(
      findDiaryRecords(
        [{ ...pages[0], entries: [{ id: "body", kind: "note", text }] }],
        [],
        "abcd",
      )[0].snippet,
    ).toMatch(/^….*Ab CD.*…$/);
  });
});
