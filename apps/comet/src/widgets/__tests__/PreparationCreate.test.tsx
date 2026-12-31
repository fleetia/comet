import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  PreparationCreate,
  type PreparationCreateResult,
} from "../PreparationTool/PreparationCreate";
import { PreparationSettings } from "../PreparationTool/PreparationSettings";
import type { WidgetView } from "../types";

afterEach(cleanup);
beforeEach(() => localStorage.clear());

it("restores an uncertain request after remount and retries it unchanged", async () => {
  const onCreate = vi.fn().mockResolvedValueOnce("unknown").mockResolvedValueOnce("created");
  const props = { events: [], busy: false, onCreate, onClose: vi.fn(), persistDraft: true };
  const view = render(<PreparationCreate {...props} />);
  fireEvent.change(screen.getByRole("textbox", { name: "봉투 이름" }), {
    target: { value: "재시작 준비" },
  });
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await screen.findByRole("alert");
  const request = onCreate.mock.calls[0];
  view.unmount();
  render(<PreparationCreate {...props} />);
  expect(screen.getByRole("textbox", { name: "봉투 이름" })).toHaveProperty("value", "재시작 준비");
  fireEvent.click(screen.getByRole("button", { name: "같은 요청으로 다시 시도" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
  expect(onCreate.mock.calls[1]).toEqual(request);
});

it("does not submit an Enter key during Korean composition", () => {
  const onCreate = vi.fn();
  render(<PreparationCreate events={[]} busy={false} onCreate={onCreate} onClose={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "봉투 이름" });
  fireEvent.change(input, { target: { value: "봉투" } });
  fireEvent.compositionStart(input);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  fireEvent.compositionEnd(input);
  expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })).toBe(false);
  expect(onCreate).not.toHaveBeenCalled();
});

it("keeps the identical creation request after a lost response and guards double submits", async () => {
  let rejectRequest: (cause: Error) => void = () => {};
  const onCreate = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<PreparationCreateResult>((_, reject) => {
          rejectRequest = reject;
        }),
    )
    .mockResolvedValueOnce("created");
  render(<PreparationCreate events={[]} busy={false} onCreate={onCreate} onClose={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox", { name: "봉투 이름" }), {
    target: { value: "여행 준비" },
  });
  fireEvent.change(screen.getByLabelText("챙길 것"), { target: { value: "카메라\n충전기" } });
  fireEvent.change(screen.getByLabelText("준비할 일"), { target: { value: "occasion" } });
  fireEvent.change(screen.getByLabelText("알림"), { target: { value: "3" } });
  const form = (screen.getByRole("button", { name: "만들기" }) as HTMLButtonElement).form;
  if (!form) throw new Error("missing creation form");
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(onCreate).toHaveBeenCalledTimes(1);
  expect(onCreate.mock.calls[0][0]).toMatchObject({
    title: "여행 준비",
    checks: ["카메라", "충전기"],
    reminderDays: 3,
  });
  expect(onCreate.mock.calls[0][0].tasks).toHaveLength(5);
  rejectRequest(new Error("response lost"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("저장"));
  expect(screen.getByRole("textbox", { name: "봉투 이름" })).toHaveProperty("value", "여행 준비");
  fireEvent.click(screen.getByRole("button", { name: "같은 요청으로 다시 시도" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
  expect(onCreate.mock.calls[1]).toEqual(onCreate.mock.calls[0]);
});

it("creates a dated envelope and excludes an unselected event", async () => {
  const onCreate = vi.fn().mockResolvedValue("unknown");
  render(
    <PreparationCreate
      events={[{ id: "event", title: "모임", allDay: true, startDate: "2026-10-31" }]}
      busy={false}
      onCreate={onCreate}
      onClose={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "봉투 이름" }), {
    target: { value: "모임 준비" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "날짜만" }));
  fireEvent.change(screen.getByLabelText("날짜"), { target: { value: "2026-10-31" } });
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
  expect(onCreate.mock.calls[0][0]).toEqual({
    title: "모임 준비",
    date: "2026-10-31",
    checks: [],
    tasks: [],
    reminderDays: null,
  });
});

it("unlocks a rejected draft after its linked event disappears and creates a new request", async () => {
  let rejectCreation: (result: PreparationCreateResult) => void = () => {};
  const onCreate = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<PreparationCreateResult>((resolve) => {
          rejectCreation = resolve;
        }),
    )
    .mockResolvedValueOnce("unknown");
  const onClose = vi.fn();
  const { rerender } = render(
    <PreparationCreate
      events={[{ id: "event", title: "모임", allDay: true, startDate: "2026-10-31" }]}
      busy={false}
      onCreate={onCreate}
      onClose={onClose}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "봉투 이름" }), {
    target: { value: "모임 준비" },
  });
  fireEvent.change(screen.getByLabelText("챙길 것"), { target: { value: "카메라\n충전기" } });
  fireEvent.click(screen.getByRole("radio", { name: "일정에 연결" }));
  fireEvent.change(screen.getByLabelText("일정"), { target: { value: "event" } });
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
  rerender(<PreparationCreate events={[]} busy={false} onCreate={onCreate} onClose={onClose} />);
  rejectCreation("rejected");
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "봉투 이름" })).toHaveProperty("disabled", false),
  );
  expect(screen.getByRole("textbox", { name: "봉투 이름" })).toHaveProperty("value", "모임 준비");
  expect(screen.getByLabelText("챙길 것")).toHaveProperty("value", "카메라\n충전기");
  expect(screen.getByRole("alert").textContent).toContain("저장하지 않았어요");
  expect(screen.getByRole("button", { name: "만들기" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("radio", { name: "날짜 없이" }));
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
  expect(onCreate.mock.calls[1][0]).toEqual({
    title: "모임 준비",
    checks: ["카메라", "충전기"],
    tasks: [],
    reminderDays: null,
  });
  expect(onCreate.mock.calls[1][1]).not.toBe(onCreate.mock.calls[0][1]);
});

it("replays an unknown creation unchanged even when its event leaves the latest snapshot", async () => {
  const onCreate = vi.fn().mockResolvedValueOnce("unknown").mockResolvedValueOnce("created");
  const onClose = vi.fn();
  const { rerender } = render(
    <PreparationCreate
      events={[{ id: "event", title: "모임", allDay: true, startDate: "2026-10-31" }]}
      busy={false}
      onCreate={onCreate}
      onClose={onClose}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "봉투 이름" }), {
    target: { value: "모임 준비" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "일정에 연결" }));
  fireEvent.change(screen.getByLabelText("일정"), { target: { value: "event" } });
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("저장"));
  rerender(<PreparationCreate events={[]} busy={false} onCreate={onCreate} onClose={onClose} />);
  expect(screen.getByRole("textbox", { name: "봉투 이름" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "같은 요청으로 다시 시도" })).toHaveProperty(
    "disabled",
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: "같은 요청으로 다시 시도" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
  expect(onCreate.mock.calls[1]).toEqual(onCreate.mock.calls[0]);
});

it("saves preparation settings independently and preserves the saved value on failure", async () => {
  const widget: WidgetView = {
    id: "preparation",
    kind: "preparation",
    version: 1,
    reaction: true,
    revision: 2,
    data: { envelopes: [], reminderDays: 0, askArchiveAfterEnd: false },
    error: null,
    status: "enabled",
    missing: [],
    packageBytes: 1,
  };
  const act = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<PreparationSettings widget={widget} widgets={[]} act={act} />);
  fireEvent.change(screen.getByRole("combobox", { name: "준비 알림" }), { target: { value: "3" } });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("저장하지 못했어요"));
  expect(screen.getByRole("combobox", { name: "준비 알림" })).toHaveProperty("value", "0");
  fireEvent.click(screen.getByRole("switch", { name: "일정이 끝나면 보관할지 묻기" }));
  await waitFor(() =>
    expect(act).toHaveBeenLastCalledWith("configure", { askArchiveAfterEnd: true }, widget),
  );
});

it("reuses editable checks without splitting internal lines or copying source links", async () => {
  const seed = {
    id: "source",
    eventId: "old",
    date: "2026-01-01",
    title: "겨울 여행",
    reminderDays: 3,
    checks: [{ id: "check", text: "표 확인\n좌석 확인", done: true }],
    tasks: ["old"],
    notes: ["old"],
    links: ["old"],
  };
  const original = structuredClone(seed);
  const onCreate = vi.fn().mockResolvedValueOnce("unknown").mockResolvedValueOnce("created");
  const props = { events: [], busy: false, onCreate, onClose: vi.fn(), persistDraft: true };
  const view = render(<PreparationCreate {...props} seed={seed} />);
  expect(onCreate).not.toHaveBeenCalled();
  expect(screen.getByLabelText("알림")).toHaveProperty("value", "3");
  fireEvent.change(screen.getByRole("textbox", { name: "봉투 이름" }), {
    target: { value: "다음 여행" },
  });
  fireEvent.change(screen.getByLabelText("챙길 것"), { target: { value: "장갑" } });
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await screen.findByRole("alert");
  expect(onCreate.mock.calls[0][0]).toEqual({
    title: "다음 여행",
    checks: ["표 확인\n좌석 확인", "장갑"],
    tasks: [],
    reminderDays: 3,
  });
  view.unmount();
  render(<PreparationCreate {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "같은 요청으로 다시 시도" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
  expect(onCreate.mock.calls[1]).toEqual(onCreate.mock.calls[0]);
  expect(seed).toEqual(original);
});

it("shows plain copied checks in one field, treats untouched values as clean, and marks edits dirty", async () => {
  const onDirtyChange = vi.fn();
  const onCreate = vi.fn().mockResolvedValue("created");
  const checks = Array.from({ length: 12 }, (_, i) => ({ text: `항목 ${i + 1}`, done: true }));
  render(
    <PreparationCreate
      events={[]}
      busy={false}
      onCreate={onCreate}
      onClose={vi.fn()}
      onDirtyChange={onDirtyChange}
      persistDraft
      seed={{ title: "여행", checks }}
    />,
  );
  expect(screen.queryByLabelText("가져온 챙길 것 1")).toBeNull();
  expect(screen.getByLabelText("챙길 것")).toHaveProperty(
    "value",
    checks.map((x) => x.text).join("\n"),
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(localStorage.getItem("comet:diary:preparation-create")).toBeNull();
  fireEvent.change(screen.getByLabelText("챙길 것"), { target: { value: "여권\n모자" } });
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
  expect(onCreate.mock.calls[0][0].checks).toEqual(["여권", "모자"]);
});
