import { useMemo } from "react";
import { SettingsRow } from "@comet/ui";
import type { DiaryPage } from "./diaryTypes";
import { findDiaryAnniversaries } from "./findDiaryAnniversaries";
import * as s from "./diaryOnThisDay.css";

export function DiaryOnThisDay({
  pages,
  day,
  openDay,
}: {
  pages: readonly DiaryPage[];
  day: string;
  openDay: (day: string) => void;
}) {
  const entries = useMemo(() => findDiaryAnniversaries(pages, day), [pages, day]);
  if (!entries.length) return null;
  return (
    <details className={s.panel}>
      <summary className={s.summary}>지난해 오늘</summary>
      <div className={s.list}>
        {entries.map(({ date, id, note, review }) => (
          <SettingsRow className={s.row} key={date + "/" + id} onClick={() => openDay(date)}>
            <span className={s.year}>{date.slice(0, 4)}년</span>
            <span className={s.text}>
              {[note, review && `한 줄 평 · ${review}`].filter(Boolean).join("\n")}
            </span>
          </SettingsRow>
        ))}
      </div>
    </details>
  );
}
