import type { DiaryPage } from "./diaryTypes";
import type { DataRecord } from "../toolData";

type Hit = { page: DiaryPage; id: string; date: string; snippet: string };
function normalize(value: string): string {
  return value.replace(/\s+/gu, "").toLowerCase();
}
function snippet(value: string, needle: string): string | undefined {
  const index = normalize(value).indexOf(needle);
  if (index < 0) return;
  // Locate the match in the original text, not the whitespace-stripped search key.
  const chars = [...value];
  let offset = 0,
    first = -1,
    last = 0;
  for (let i = 0; i < chars.length; i++) {
    offset += normalize(chars[i]).length;
    if (first < 0 && offset > index) first = i;
    if (offset >= index + needle.length) {
      last = i + 1;
      break;
    }
  }
  const start = Math.max(0, first - 20),
    end = Math.min(chars.length, last + 34);
  return (
    (start ? "…" : "") +
    chars.slice(start, end).join("").replace(/\s+/gu, " ") +
    (end < chars.length ? "…" : "")
  );
}

export function findDiaryRecords(pages: DiaryPage[], todos: DataRecord[], query: string): Hit[] {
  const needle = normalize(query);
  if (!needle) return [];
  const titles = new Map(todos.map((todo) => [todo.id, todo.title]));
  const hits: Hit[] = [];
  for (const page of pages) {
    const title = page.date ? undefined : snippet(page.title, needle);
    if (title !== undefined) hits.push({ page, id: "title", date: "", snippet: title });
    for (const entry of page.entries) {
      const current = entry.kind === "todo" && entry.refId ? titles.get(entry.refId) : undefined;
      const match =
        snippet(typeof current === "string" ? current : entry.text, needle) ??
        snippet(entry.review ?? "", needle);
      if (match !== undefined)
        hits.push({
          page,
          id: "entry:" + entry.id,
          date: page.date ?? entry.recordDate ?? "",
          snippet: match,
        });
    }
  }
  return hits.sort((a, b) => b.date.localeCompare(a.date));
}
