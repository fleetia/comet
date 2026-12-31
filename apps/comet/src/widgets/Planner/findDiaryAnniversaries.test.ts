import { describe, expect, it } from "vitest";
import type { DiaryEntry, DiaryPage } from "./diaryTypes";
import { findDiaryAnniversaries } from "./findDiaryAnniversaries";

const note = (id: string, text = id): DiaryEntry => ({ id, kind: "note", text });
const page = (date: string | null, ...entries: DiaryEntry[]): DiaryPage => ({
  id: date ?? "collection",
  title: "기록",
  date,
  entries,
});

describe("지난해 오늘", () => {
  it("uses the viewed date and returns the latest three entries, retaining their order on a day", () => {
    const pages = [
      page("2019-09-10", note("old")),
      page("2023-09-10", note("today")),
      page("2022-09-10", note("a"), note("b")),
      page("2020-09-10", note("c")),
      page("2024-09-10", note("future")),
      page(null, note("collection")),
    ];
    expect(findDiaryAnniversaries(pages, "2023-09-10").map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
  it("excludes empty text and linked titles, but preserves a user's review on a linked entry", () => {
    const day = "2021-07-01";
    const entries: DiaryEntry[] = [
      note("blank", " "),
      { id: "link", kind: "event", text: "not the user's words" },
      { id: "review", kind: "todo", text: "private linked title", review: "  기억할 일  " },
    ];
    expect(findDiaryAnniversaries([page(day, ...entries)], "2022-07-01")).toEqual([
      { date: day, id: "review", note: "", review: "기억할 일" },
    ]);
  });
  it("never substitutes a neighbouring date for leap day", () => {
    const pages = ["2023-02-28", "2023-03-01", "2020-02-29"].map((d) => page(d, note(d)));
    expect(findDiaryAnniversaries(pages, "2024-02-29").map((x) => x.date)).toEqual(["2020-02-29"]);
    expect(findDiaryAnniversaries(pages, "2020-02-29")).toEqual([]);
  });
});
