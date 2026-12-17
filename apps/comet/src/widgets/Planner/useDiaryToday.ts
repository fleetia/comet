import { useEffect, type Dispatch, type SetStateAction } from "react";
import { useLocalToday } from "../useLocalToday";

export function useDiaryToday(
  following: boolean,
  day: string,
  setDay: Dispatch<SetStateAction<string>>,
): string {
  const today = useLocalToday();
  useEffect(() => {
    if (following) setDay((current) => current === day ? today : current);
  }, [following, day, today, setDay]);
  return today;
}
