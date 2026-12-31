import { useEffect, useRef, useState, type ReactElement } from "react";
import { Button, Dialog, SegmentedControl, Select, Textarea, TextInput } from "@comet/ui";
import { localDay, rows, text, type DataRecord } from "../toolData";
import { useCompositionGuard } from "../useCompositionGuard";
import { eventTime } from "../Planner/plannerData";
import { PLANNER_TEMPLATES, templateItems } from "../Planner/templateCatalog";
import * as s from "../Planner/diaryEnvelope.css";

export type PreparationCreateResult = "created" | "rejected" | "unknown";
export const PREPARATION_DRAFT_KEY = "comet:diary:preparation-create";

type PreparationDraft = {
  name: string;
  when: string;
  eventId: string;
  date: string;
  checks: string;
  copiedChecks?: string[];
  reused?: boolean;
  templateId: string;
  reminderDays: string;
  attempt: { id: string; input: DataRecord } | null;
};

export function preparationSeed(source: DataRecord): Partial<PreparationDraft> {
  const labels = rows(source.checks).map((item) => text(item.text));
  const multiline = labels.some((label) => /[\r\n]/.test(label));
  return {
    reused: true,
    checks: multiline ? "" : labels.join("\n"),
    name: text(source.title) || text(source.eventLabel) || "준비 봉투",
    when: "undated",
    date: "",
    eventId: "",
    copiedChecks: multiline ? labels : undefined,
    reminderDays:
      [0, 1, 3, 7].includes(Number(source.reminderDays)) && source.reminderDays != null
        ? String(source.reminderDays)
        : "inherit",
  };
}

export function readPreparationDraft(): Partial<PreparationDraft> {
  try {
    return JSON.parse(localStorage.getItem(PREPARATION_DRAFT_KEY) || "null") ?? {};
  } catch {
    return {};
  }
}

export function PreparationCreate({
  events,
  busy,
  onCreate,
  onClose,
  onDirtyChange,
  persistDraft = false,
  seed,
}: {
  events: DataRecord[];
  busy: boolean;
  onCreate: (input: DataRecord, requestId: string) => Promise<PreparationCreateResult>;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  persistDraft?: boolean;
  seed?: DataRecord;
}): ReactElement {
  const compositionGuard = useCompositionGuard();
  const [initial] = useState(() =>
    seed ? preparationSeed(seed) : persistDraft ? readPreparationDraft() : {},
  );
  const [name, setName] = useState(initial.name ?? "");
  const [when, setWhen] = useState(initial.when ?? "undated");
  const [eventId, setEventId] = useState(initial.eventId ?? "");
  const [date, setDate] = useState(initial.date ?? localDay());
  const [checks, setChecks] = useState(initial.checks ?? "");
  const [copiedChecks, setCopiedChecks] = useState(initial.copiedChecks);
  const [templateId, setTemplateId] = useState(initial.templateId ?? "");
  const [reminderDays, setReminderDays] = useState(initial.reminderDays ?? "inherit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState<{ id: string; input: DataRecord } | null>(
    initial.attempt ?? null,
  );
  const pending = useRef(false);
  const report = useRef(onDirtyChange);
  report.current = onDirtyChange;
  const reused = initial.reused || Boolean(initial.copiedChecks);
  const changedFromSeed =
    seed &&
    (name !== initial.name ||
      when !== initial.when ||
      date !== initial.date ||
      eventId !== initial.eventId ||
      checks !== (initial.checks ?? "") ||
      JSON.stringify(copiedChecks) !== JSON.stringify(initial.copiedChecks) ||
      templateId !== (initial.templateId ?? "") ||
      reminderDays !== initial.reminderDays);
  const dirty = seed
    ? Boolean(changedFromSeed || attempt)
    : Boolean(
        name ||
        copiedChecks ||
        checks ||
        templateId ||
        when !== "undated" ||
        reminderDays !== "inherit" ||
        attempt,
      );
  useEffect(() => {
    if (!persistDraft) return;
    try {
      if (dirty)
        localStorage.setItem(
          PREPARATION_DRAFT_KEY,
          JSON.stringify({
            name,
            when,
            eventId,
            date,
            checks,
            copiedChecks,
            reused,
            templateId,
            reminderDays,
            attempt,
          }),
        );
      else localStorage.removeItem(PREPARATION_DRAFT_KEY);
    } catch {
      setError("초안을 이 기기에 저장하지 못했어요.");
    }
  }, [
    persistDraft,
    dirty,
    name,
    when,
    eventId,
    date,
    checks,
    copiedChecks,
    reused,
    templateId,
    reminderDays,
    attempt,
  ]);
  useEffect(() => {
    report.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => report.current?.(false), []);
  const availableEvents = events.filter((event) => !event.cancelled);
  const selectedEvent = availableEvents.find((event) => event.id === eventId);
  const template = PLANNER_TEMPLATES.find((value) => value.id === templateId);
  const disabled = busy || saving;
  const locked = disabled || Boolean(attempt);
  const valid = Boolean(
    attempt || (name.trim() && (when !== "event" || selectedEvent) && (when !== "date" || date)),
  );

  async function create(): Promise<void> {
    if (pending.current || disabled || !valid) return;
    const checkLines = [...(copiedChecks ?? []), ...checks.split(/\r?\n/)]
      .map((value) => value.trim())
      .filter(Boolean);
    if (checkLines.length >= 2000 || checkLines.some((value) => value.length > 1000)) {
      setError("챙길 것은 1999개까지, 한 항목은 1000자까지 적어 주세요.");
      return;
    }
    pending.current = true;
    setSaving(true);
    setError("");
    const baseDate =
      when === "date"
        ? date
        : text(selectedEvent?.startDate) ||
          (typeof selectedEvent?.startAt === "number"
            ? localDay(new Date(selectedEvent.startAt))
            : localDay());
    const request = attempt ?? {
      id: crypto.randomUUID(),
      input: {
        title: name.trim(),
        ...(when === "event" && selectedEvent
          ? { eventId, eventLabel: text(selectedEvent.title) }
          : {}),
        ...(when === "date" ? { date } : {}),
        checks: checkLines,
        tasks: template ? templateItems(template, baseDate) : [],
        reminderDays: reminderDays === "inherit" ? null : Number(reminderDays),
      },
    };
    if (persistDraft) {
      try {
        localStorage.setItem(
          PREPARATION_DRAFT_KEY,
          JSON.stringify({
            name,
            when,
            eventId,
            date,
            checks,
            copiedChecks,
            reused,
            templateId,
            reminderDays,
            attempt: request,
          }),
        );
      } catch {
        pending.current = false;
        setSaving(false);
        setError("요청을 이 기기에 저장하지 못했어요. 다시 시도해 주세요.");
        return;
      }
    }
    setAttempt(request);
    try {
      const result = await onCreate(request.input, request.id);
      if (result === "rejected") {
        setAttempt(null);
        setError("봉투를 저장하지 않았어요. 입력한 내용을 확인하고 다시 만들어 주세요.");
      } else if (result === "unknown") {
        setError("봉투 저장을 확인하지 못했어요. 다시 시도하면 같은 요청으로 결과를 확인해요.");
      } else if (persistDraft) {
        localStorage.removeItem(PREPARATION_DRAFT_KEY);
      }
    } catch {
      setError("봉투 저장을 확인하지 못했어요. 입력한 내용은 남아 있어요. 다시 시도해 주세요.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      isOpen
      className={s.createDialog}
      title="새 준비 봉투"
      size="small"
      closeLabel="새로 만들기 닫기"
      onOpenChange={(open) => {
        if (!open && !disabled) onClose();
      }}
      footer={
        <div className={s.actions}>
          <Button variant="ghost" disabled={disabled} onClick={onClose}>
            취소
          </Button>
          <Button
            type="submit"
            form="preparation-create"
            variant="primary"
            disabled={disabled || !valid}
          >
            {attempt ? "같은 요청으로 다시 시도" : "만들기"}
          </Button>
        </div>
      }
    >
      <form
        {...compositionGuard}
        id="preparation-create"
        className={s.createForm}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        {reused && (
          <p className={s.caption}>
            이름, 챙길 것, 알림만 가져왔어요. 연결된 할 일, 자료 링크, 메모는 가져오지 않아요.
          </p>
        )}
        <div className={s.createField}>
          <label className={s.createLabel} htmlFor="envelope-create-name">
            이름
          </label>
          <TextInput
            fill
            id="envelope-create-name"
            aria-label="봉투 이름"
            autoFocus
            required
            maxLength={500}
            placeholder="무엇을 준비하나요?"
            value={name}
            disabled={locked}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className={s.createField}>
          <span className={s.createLabel}>언제</span>
          <SegmentedControl
            label="봉투 날짜 방식"
            value={when}
            disabled={locked}
            options={[
              { value: "event", label: "일정에 연결" },
              { value: "date", label: "날짜만" },
              { value: "undated", label: "날짜 없이" },
            ]}
            onValueChange={setWhen}
          />
        </div>
        {when === "event" && (
          <div className={s.createField}>
            <label className={s.createLabel} htmlFor="envelope-create-event">
              일정
            </label>
            <div className={s.createControl}>
              <Select
                fill
                id="envelope-create-event"
                value={eventId}
                disabled={locked}
                required
                onChange={(event) => setEventId(event.target.value)}
              >
                <option value="">일정 선택</option>
                {availableEvents.map((event) => (
                  <option key={text(event.id)} value={text(event.id)}>
                    {text(event.startDate) ||
                      (typeof event.startAt === "number"
                        ? localDay(new Date(event.startAt))
                        : "")}{" "}
                    {eventTime(event)} · {text(event.title)}
                  </option>
                ))}
              </Select>
              {!availableEvents.length && (
                <p className={s.caption}>
                  연결할 일정이 없어요. 날짜만 정하거나 날짜 없이 시작할 수 있어요.
                </p>
              )}
            </div>
          </div>
        )}
        {when === "date" && (
          <div className={s.createField}>
            <label className={s.createLabel} htmlFor="envelope-create-date">
              날짜
            </label>
            <TextInput
              type="date"
              fill
              id="envelope-create-date"
              required
              value={date}
              disabled={locked}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
        )}
        <div className={s.createField}>
          <label className={s.createLabel} htmlFor="envelope-create-checks">
            챙길 것
          </label>
          <div className={s.createControl}>
            {copiedChecks?.map((value, index) => (
              <Textarea
                key={index}
                layout="flexible"
                fill
                rows={2}
                disabled={locked}
                aria-label={`가져온 챙길 것 ${index + 1}`}
                value={value}
                onChange={(event) =>
                  setCopiedChecks(
                    copiedChecks.map((old, i) => (i === index ? event.target.value : old)),
                  )
                }
              />
            ))}
            <Textarea
              layout="flexible"
              fill
              className={s.createTextarea}
              id="envelope-create-checks"
              rows={reused && !copiedChecks ? 6 : 3}
              value={checks}
              disabled={locked}
              placeholder="한 줄에 하나씩 적어 주세요"
              onChange={(event) => setChecks(event.target.value)}
            />
          </div>
        </div>
        <div className={s.createField}>
          <label className={s.createLabel} htmlFor="envelope-create-template">
            준비할 일
          </label>
          <div className={s.createControl}>
            <Select
              fill
              id="envelope-create-template"
              value={templateId}
              disabled={locked}
              onChange={(event) => setTemplateId(event.target.value)}
            >
              <option value="">나중에 추가</option>
              {PLANNER_TEMPLATES.map((value) => (
                <option key={value.id} value={value.id}>
                  템플릿에서 · {value.title}
                </option>
              ))}
            </Select>
            {template && (
              <p className={s.caption}>
                {template.items[0]?.title} 외 {template.items.length - 1}개
              </p>
            )}
          </div>
        </div>
        <div className={s.createField}>
          <label className={s.createLabel} htmlFor="envelope-create-reminder">
            알림
          </label>
          <Select
            fill
            id="envelope-create-reminder"
            value={reminderDays}
            disabled={locked}
            onChange={(event) => setReminderDays(event.target.value)}
          >
            <option value="inherit">준비 봉투 설정 따르기</option>
            <option value="0">알리지 않기</option>
            <option value="1">1일 전</option>
            <option value="3">3일 전</option>
            <option value="7">7일 전</option>
          </Select>
        </div>
        <p className={s.caption}>
          일정 날짜가 오기 전부터 할 일, 챙길 것, 자료를 모아 둬요. 알림과 일정 종료 후 보관 질문은
          준비 봉투 설정을 따라요.
        </p>
        {error && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
