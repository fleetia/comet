import { Button, SearchInput } from "@comet/ui";
import { useMemo, useState } from "react";
import type { DataRecord } from "../toolData";
import type { DiaryPage } from "./diaryTypes";
import { findDiaryRecords } from "./findDiaryRecords";
import { dayDate } from "./plannerData";
import * as s from "./diaryEnvelope.css";
import * as layout from "./diary.css";

const dateLabel = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
});

export function DiaryRecordSearch({
  pages,
  items,
  query,
  onQuery,
  onOpen,
}: {
  pages: DiaryPage[];
  items: DataRecord[];
  query: string;
  onQuery: (q: string) => void;
  onOpen: (page: DiaryPage) => void;
}) {
  const [limit, setLimit] = useState(50);
  const hits = useMemo(() => findDiaryRecords(pages, items, query), [pages, items, query]);
  return (
    <section className={s.page} aria-label="다이어리 기록 검색">
      <SearchInput
        label="찾을 말"
        placeholder="기록 본문, 한 줄 평, 페이지 이름"
        value={query}
        onChange={(e) => {
          onQuery(e.target.value);
          setLimit(50);
        }}
      />
      <p className={s.caption} role="status">
        {!query.trim()
          ? "날짜별 기록과 내 페이지에서 찾아요."
          : hits.length
            ? `검색 결과 ${hits.length}건`
            : "일치하는 기록이 없어요."}
      </p>
      {hits.length > 0 && (
        <div className={s.listCard}>
          {hits.slice(0, limit).map((hit) => (
            <div key={JSON.stringify([hit.page.id, hit.id])} className={s.listItem}>
              <button type="button" className={layout.navItem} onClick={() => onOpen(hit.page)}>
                <strong>
                  {hit.page.date ? dateLabel.format(dayDate(hit.page.date)) : hit.page.title}
                </strong>
                {!hit.page.date && hit.date && <> · {dateLabel.format(dayDate(hit.date))}</>}
                <br />
                {hit.id === "title" ? "페이지 이름에서 찾았어요" : hit.snippet}
              </button>
            </div>
          ))}
        </div>
      )}
      {hits.length > limit && (
        <Button variant="ghost" onClick={() => setLimit((n) => n + 50)}>
          더 보기
        </Button>
      )}
    </section>
  );
}
