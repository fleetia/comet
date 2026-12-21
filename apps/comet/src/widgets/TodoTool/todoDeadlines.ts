import { useEffect, useState } from "react";
import { dueDay, isOverdue } from "../Planner/plannerData";
import { localDay, rows, type DataRecord } from "../toolData";
import type { WidgetValue } from "../types";

export function compareTodoUrgency(a: DataRecord, b: DataRecord, now: number): number {
  const today = localDay(new Date(now));
  const bucket = (item: DataRecord): number => {
    if (typeof item.completedAt === "number") return 4;
    if (isOverdue(item, now)) return 0;
    const day = dueDay(item);
    return !day ? 3 : day === today ? 1 : 2;
  };
  const left = bucket(a),
    right = bucket(b);
  if (left !== right || left >= 3) return left - right;
  const dates = dueDay(a).localeCompare(dueDay(b));
  if (dates !== 0) return dates;
  // All-day deadlines expire at the end of their local calendar day.
  if (typeof a.dueAt !== "number") return typeof b.dueAt === "number" ? 1 : 0;
  return typeof b.dueAt === "number" ? a.dueAt - b.dueAt : -1;
}

export function useDeadlineClock(value: WidgetValue | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number;
    const refresh = (): void => {
      const stamp = Date.now(),
        d = new Date(stamp);
      setNow(stamp);
      let next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      for (const item of rows(value)) {
        if (
          typeof item.completedAt !== "number" &&
          typeof item.dueAt === "number" &&
          item.dueAt >= stamp
        )
          next = Math.min(next, item.dueAt + 1);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, Math.max(1, next - stamp));
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [value]);
  return now;
}
