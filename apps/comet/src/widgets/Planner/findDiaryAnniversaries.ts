import type { DiaryPage } from "./diaryTypes";

/** Match civil month/day directly: Feb 29 never falls back to Feb 28 or Mar 1. */
export function findDiaryAnniversaries(pages: readonly DiaryPage[], day: string) {
  const result: { date: string; id: string; note: string; review: string }[] = [];
  for (const page of pages) {
    const date = page.date;
    if (!date || date >= day || date.slice(4) !== day.slice(4)) continue;
    for (const entry of page.entries) {
      const note = entry.kind === "note" ? entry.text.trim() : "";
      const review = entry.review?.trim() ?? "";
      if (note || review) result.push({ date, id: entry.id, note, review });
    }
  }
  return result.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
}
