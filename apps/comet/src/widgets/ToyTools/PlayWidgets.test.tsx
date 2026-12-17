import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act as reactAct, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WidgetValue, WidgetView } from "../types";
import { FishingTool, GuessingTool, PlantTool } from "./PlayWidgets";
import { CompletionJarTool } from "../CompletionJar/CompletionJarTool";
import { BatteryTool } from "../ConnectionTools/BatteryTool";
import { command, isDesktop } from "../../hooks/useSnapshot";

vi.mock("../../hooks/useSnapshot", async (original) => ({
  ...(await original<typeof import("../../hooks/useSnapshot")>()),
  command: vi.fn(),
  isDesktop: vi.fn(() => true),
}));

function widget(kind: string, data: WidgetValue): WidgetView {
  return {
    id: kind,
    kind,
    reaction: true,
    revision: 3,
    version: 1,
    data,
    error: null,
    missing: [],
    status: "enabled",
    packageBytes: 1,
  };
}
const act = vi.fn(() => Promise.resolve(true));
beforeEach(() => {
  act.mockClear();
  vi.mocked(command).mockReset().mockResolvedValue(undefined);
  vi.mocked(isDesktop).mockReturnValue(true);
});
afterEach(cleanup);

it("reels in on a bite and casts again from the collection with unknown slots", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const { rerender } = render(
    <FishingTool widget={widget("fishing", { phase: "bite", catches: 0 })} act={act} />,
  );
  expect(screen.getByRole("status").textContent).toBe("입질이에요! 지금 거둬 보세요.");
  fireEvent.click(screen.getByRole("button", { name: "낚싯줄 거두기" }));
  expect(act).toHaveBeenCalledWith("reel");
  rerender(
    <FishingTool
      widget={widget("fishing", {
        phase: "idle",
        catches: 9,
        lastCatch: "조개껍데기",
        collected: { shell: 3, conch: 1, "glass-marble": 2 },
      })}
      act={act}
    />,
  );
  expect(screen.getByText("9번 낚았어요")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("조개껍데기를 낚았어요!");
  expect(screen.getByText("×3")).toBeTruthy();
  expect(screen.getAllByLabelText("아직 못 잡은 것")).toHaveLength(3);
  now.mockReturnValue(1350);
  fireEvent.click(screen.getByRole("button", { name: "낚싯줄 던지기" }));
  expect(act).toHaveBeenLastCalledWith("cast");
  now.mockRestore();
});

it("ignores the second click after casting until the phase transition settles", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const { rerender } = render(
    <FishingTool widget={widget("fishing", { phase: "idle", catches: 0 })} act={act} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "낚싯줄 던지기" }));
  rerender(<FishingTool widget={widget("fishing", { phase: "waiting", catches: 0 })} act={act} />);
  fireEvent.click(screen.getByRole("button", { name: "낚싯줄 거두기" }));
  expect(act).toHaveBeenCalledTimes(1);
  now.mockReturnValue(1350);
  fireEvent.click(screen.getByRole("button", { name: "낚싯줄 거두기" }));
  expect(act).toHaveBeenLastCalledWith("reel");
  now.mockRestore();
});

it("stops watering once the plant has three drops or has bloomed", () => {
  const { rerender } = render(
    <PlantTool widget={widget("plant", { stage: 2, water: 1 })} act={act} />,
  );
  expect(screen.getByText("새싹 · 2/3단계")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "물 주기" }));
  expect(act).toHaveBeenCalledWith("water");
  rerender(<PlantTool widget={widget("plant", { stage: 2, water: 3 })} act={act} />);
  expect(screen.getByRole("button", { name: "물 주기" })).toHaveProperty("disabled", true);
  rerender(<PlantTool widget={widget("plant", { stage: 3, water: 0 })} act={act} />);
  expect(screen.getByRole("button", { name: "물 주기" })).toHaveProperty("disabled", true);
  expect(screen.getByText("꽃이 피었어요")).toBeTruthy();
});

it("guesses only whole numbers within range and shows the hint with the attempt count", () => {
  render(
    <GuessingTool
      widget={widget("guessing", {
        mode: "number",
        playing: true,
        hint: "50보다 더 커요",
        attempts: 2,
      })}
      act={act}
    />,
  );
  expect(screen.getByText("50보다 더 커요")).toBeTruthy();
  expect(screen.getByText("세 번째 도전")).toBeTruthy();
  const input = screen.getByRole("spinbutton", { name: "맞혀 볼 숫자" });
  fireEvent.change(input, { target: { value: "101" } });
  fireEvent.click(screen.getByRole("button", { name: "맞혀 보기" }));
  expect(act).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "64" } });
  fireEvent.click(screen.getByRole("button", { name: "맞혀 보기" }));
  expect(act).toHaveBeenCalledWith("guess", { value: 64 });
});

it("picks a cup, then offers another round or stopping after the answer", () => {
  const { rerender } = render(
    <GuessingTool
      widget={widget("guessing", { mode: "cups", playing: true, hint: "", attempts: 0 })}
      act={act}
    />,
  );
  expect(screen.getByRole("status").textContent).toBe("구슬이 있을 것 같은 컵을 골라 주세요");
  fireEvent.click(screen.getByRole("button", { name: "2번" }));
  expect(act).toHaveBeenCalledWith("guess", { value: 2 });
  rerender(
    <GuessingTool
      widget={widget("guessing", {
        mode: "cups",
        playing: false,
        hint: "정답! 1번 만에 맞혔어요.",
        attempts: 1,
      })}
      act={act}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "한 판 더" }));
  expect(act).toHaveBeenLastCalledWith("start", { mode: "cups" });
  fireEvent.click(screen.getByRole("button", { name: "그만" }));
  fireEvent.click(screen.getByRole("button", { name: "숫자 맞히기" }));
  expect(act).toHaveBeenLastCalledWith("start", { mode: "number" });
});

it("shows the current jar and two most recent completions from this week", () => {
  const completed = Array.from({ length: 14 }, (_, index) => ({
    id: `t${index}`,
    completedAt: Date.now(),
    title: index === 0 ? "동네 한 바퀴 걷기" : index === 1 ? "메일 정리하기" : "할 일",
  }));
  const { container } = render(
    <CompletionJarTool widget={widget("completion-jar", { completed })} />,
  );
  expect(screen.getByLabelText("완료 구슬 수").textContent).toBe("14");
  expect(screen.getByText("최근 · 동네 한 바퀴 걷기, 메일 정리하기")).toBeTruthy();
  expect(screen.getByText("가득 찬 병 1개")).toBeTruthy();
  expect(container.querySelectorAll("svg g")).toHaveLength(2);
});

it.each([
  [0, 0, 0],
  [12, 12, 0],
  [13, 1, 1],
  [24, 12, 2],
  [25, 1, 2],
])("renders %i completions without emptying a newly filled jar", (count, slots, full) => {
  const completed = Array.from({ length: count }, () => ({ completedAt: Date.now() }));
  const { container } = render(<CompletionJarTool widget={widget("completion-jar", { completed })} />);
  expect(screen.getByLabelText("완료 구슬 수").textContent).toBe(String(count));
  expect(container.querySelectorAll("svg g")).toHaveLength(slots);
  expect(screen.queryByText(/가득 찬 병/)?.textContent).toBe(full ? `가득 찬 병 ${full}개` : undefined);
  expect(screen.getByText("지난주 0개")).toBeTruthy();
});

it("rolls over on local Monday and keeps only the previous calendar week across DST", () => {
  vi.useFakeTimers();
  try {
    const monday = new Date(2026, 2, 9).getTime();
    vi.setSystemTime(monday - 1000);
    const completed: WidgetValue[] = [
      { title: "일요일", completedAt: monday - 1000 },
      { title: "월요일", completedAt: new Date(2026, 2, 2).getTime() },
      { title: "전주", completedAt: new Date(2026, 2, 2).getTime() - 1 },
      { title: "누락" },
      { title: "오류", completedAt: "not a date" },
    ];
    render(<CompletionJarTool widget={widget("completion-jar", { completed })} />);
    expect(screen.getByText("최근 · 일요일, 월요일")).toBeTruthy();
    expect(screen.getByText("지난주 1개")).toBeTruthy();
    reactAct(() => vi.advanceTimersByTime(1100));
    expect(screen.getByLabelText("완료 구슬 수").textContent).toBe("0");
    expect(screen.getByText("지난주 2개")).toBeTruthy();
    expect(screen.queryByText(/최근 ·/)).toBeNull();
    reactAct(() => {
      vi.setSystemTime(new Date(2026, 2, 16, 8));
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByText("지난주 0개")).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it("asks for battery access once before the first refresh", async () => {
  render(<BatteryTool widget={widget("device", { configured: false })} />);
  vi.mocked(command).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
  await waitFor(() =>
    expect(command).toHaveBeenLastCalledWith("refresh_connection_widget", { id: "device" }),
  );
  expect(command).toHaveBeenNthCalledWith(1, "configure_connection_widget", {
    id: "device",
    input: {},
  });
});

it("refreshes an already configured battery without configuring it again", async () => {
  render(<BatteryTool widget={widget("device", { configured: true })} />);
  vi.mocked(command).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "새로고침" })).toHaveProperty("disabled", false),
  );
  expect(command).toHaveBeenCalledExactlyOnceWith("refresh_connection_widget", { id: "device" });
});

it("preserves the Linux unsupported error returned by battery refresh", async () => {
  const unsupported = "현재 배터리 정보 조회는 macOS와 Windows를 지원해요.";
  render(<BatteryTool widget={widget("device", { configured: true })} />);
  vi.mocked(command).mockClear().mockRejectedValueOnce(unsupported);
  fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(unsupported));
  expect(command).toHaveBeenCalledExactlyOnceWith("refresh_connection_widget", { id: "device" });
  expect(screen.queryByText("0%")).toBeNull();
  expect(screen.queryByText(/에는 읽을 수 있는 배터리가 없어요/)).toBeNull();
});

it("does not refresh the battery when its initial configuration fails", async () => {
  render(<BatteryTool widget={widget("device", { configured: false })} />);
  vi.mocked(command).mockClear().mockRejectedValueOnce("기기 정보 조회가 허용되지 않았어요.");
  fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("기기 정보 조회가 허용되지 않았어요."),
  );
  expect(command).toHaveBeenCalledExactlyOnceWith("configure_connection_widget", {
    id: "device",
    input: {},
  });
});

it("refreshes denied notification permission after returning to the window", async () => {
  vi.mocked(command).mockResolvedValueOnce("denied").mockResolvedValueOnce("granted");
  render(
    <BatteryTool
      widget={widget("device", { configured: true, config: { criticalNotification: true } })}
    />,
  );

  expect(await screen.findByText(/꺼짐 · .*설정/)).toBeTruthy();
  fireEvent.focus(window);

  await waitFor(() => expect(screen.queryByText(/꺼짐 · .*설정/)).toBeNull());
  expect(command).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenNthCalledWith(1, "get_planner_notification_permission");
  expect(command).toHaveBeenNthCalledWith(2, "get_planner_notification_permission");
  expect(command).not.toHaveBeenCalledWith("request_planner_notification_permission");
  expect(command).not.toHaveBeenCalledWith("configure_connection_widget", expect.anything());
});

it("shows the lowest known battery reading and the power source", () => {
  render(
    <BatteryTool
      widget={widget("device", {
        configured: true,
        observation: {
          hasBattery: true,
          powerSource: "ac",
          batteries: [{ percent: 80, status: "charged" }, { percent: 64, status: "charging" }],
        },
      })}
    />,
  );
  expect(screen.getByText("64%")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("충전 중 · 전원 연결됨");
});

it("labels a Windows AC observation without guessing charging state", () => {
  render(<BatteryTool widget={widget("device", {
    configured: true,
    observation: { hasBattery: true, powerSource: "unknown", batteries: [{ percent: 35, status: "ac" }] },
  })} />);
  expect(screen.getByRole("status").textContent).toBe("전원 연결됨");
});

it("shows a device without a battery separately from a zero or unknown reading", () => {
  render(
    <BatteryTool
      widget={widget("device", {
        configured: true,
        observation: { hasBattery: false, powerSource: "ac", batteries: [] },
      })}
    />,
  );
  expect(screen.getByRole("status").textContent).toMatch(/에는 읽을 수 있는 배터리가 없어요\.$/);
  expect(screen.queryByText("0%")).toBeNull();
  expect(screen.queryByText("—")).toBeNull();
});

it("shows a measured zero percent as a battery reading", () => {
  render(
    <BatteryTool
      widget={widget("device", {
        configured: true,
        observation: {
          hasBattery: true,
          powerSource: "battery",
          batteries: [{ percent: 0, status: "discharging" }],
        },
      })}
    />,
  );
  expect(screen.getByText("0%")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("배터리 사용 중 · 전원 분리됨");
  expect(screen.queryByText("—")).toBeNull();
  expect(screen.queryByText(/에는 읽을 수 있는 배터리가 없어요/)).toBeNull();
});

it.each([
  { batteries: [] },
  { batteries: [{ status: "unknown" }] },
  { batteries: [{ percent: null, status: "unknown" }] },
])("shows an unknown battery reading without inventing zero percent (%j)", ({ batteries }) => {
  render(
    <BatteryTool
      widget={widget("device", {
        configured: true,
        observation: { hasBattery: true, powerSource: "unknown", batteries },
      })}
    />,
  );
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("상태 확인 불가");
  expect(screen.queryByText("0%")).toBeNull();
  expect(screen.queryByText(/에는 읽을 수 있는 배터리가 없어요/)).toBeNull();
});
