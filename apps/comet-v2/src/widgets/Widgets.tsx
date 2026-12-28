import { useEffect, useState } from 'react';
import { cursorPosition, getCurrentWindow, monitorFromPoint } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { showNotificationMenu, showStackMenu, showWidgetMenu } from '../menus';
import { updateState, useAppState, type WidgetKind } from '../store';
import { detachWidget, openPlaceholder, positionStack, returnWidget } from '../windows';
import './widgets.css';

const NAMES: Record<WidgetKind, string> = {
  todo: '할 일', calendar: '캘린더', focus: '집중 타이머', envelope: '준비 봉투',
  travel: '여행', clock: '시계', memo: '메모', weather: '날씨', music: '음악', image: '이미지',
};

function clockText(now: Date, format: string | boolean | undefined, seconds: string | boolean | undefined): string {
  return now.toLocaleTimeString('ko-KR', {
    hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' as const } : {}),
    hour12: format === '12시간',
  });
}

function WidgetBody({ kind, expanded }: { kind: WidgetKind; expanded: boolean }): React.JSX.Element {
  const { menuValues } = useAppState();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (kind !== 'clock') { return; }
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [kind]);
  const clock = clockText(now, menuValues.clockFormat, menuValues.clockSeconds);
  const temperature = menuValues.weatherUnit === '°F' ? '54°F' : '12°';
  const duration = String(menuValues.focusDuration ?? '25분').replace('분', '');
  const summaries: Record<WidgetKind, string> = {
    todo: '2개 남음', calendar: '오늘 15:00 주간 회의', focus: `준비 ${duration}:00`,
    envelope: '0/0', travel: '다가오는 여행이 없어요', clock, memo: '오늘의 작은 메모',
    weather: `${temperature} 맑음`, music: '재생 중인 음악이 없어요', image: '이미지가 없어요',
  };
  if (!expanded) { return <span className="widget-summary">{summaries[kind]}</span>; }
  switch (kind) {
    case 'todo': return <div className="widget-lines"><div>장보기</div><div>택배 보내기</div><small>2개 남음</small></div>;
    case 'calendar': return <div className="widget-lines"><div>오늘 15:00 주간 회의</div><div>내일 10:00 병원</div><div>금요일 19:00 저녁 약속</div></div>;
    case 'focus': return <div className="widget-lines"><strong className="widget-big">{duration}:00</strong><div>집중할 일을 정해 주세요</div></div>;
    case 'weather': return <div className="widget-lines"><strong className="widget-big">{temperature}</strong><div>맑음 · 내일 비</div></div>;
    case 'clock': return <div className="widget-lines"><strong className="widget-big">{clock}</strong>{menuValues.clockDate && <div>{now.toLocaleDateString('ko-KR')}</div>}</div>;
    case 'memo': return <div className="widget-lines">오늘은 천천히, 한 걸음씩.</div>;
    default: return <div className="widget-lines">{summaries[kind]}</div>;
  }
}

function WidgetCard({ kind, isFree = false }: { kind: WidgetKind; isFree?: boolean }): React.JSX.Element {
  const state = useAppState();
  const singleExpanded = state.menuValues.singleExpanded !== false;
  const expanded = isFree || !singleExpanded || state.expandedWidget === kind;
  const opacity = Number.parseInt(String(state.menuValues.widgetOpacity ?? '100%'), 10) / 100;
  return (
    <article
      className={`widget-card${expanded ? ' is-expanded' : ''}${isFree ? ' is-free' : ''}`}
      style={{ opacity }}
      draggable={!isFree}
      onDragEnd={(event) => {
        const width = event.currentTarget.getBoundingClientRect().width;
        void (async () => {
          const current = getCurrentWindow();
          const [cursor, position, size, scale] = await Promise.all([cursorPosition(), current.outerPosition(), current.outerSize(), current.scaleFactor()]);
          if (cursor.x >= position.x && cursor.x <= position.x + size.width && cursor.y >= position.y && cursor.y <= position.y + size.height) { return; }
          const monitor = await monitorFromPoint(cursor.x, cursor.y);
          const targetScale = monitor?.scaleFactor ?? scale;
          await detachWidget(kind, cursor.x / targetScale - width / 2, cursor.y / targetScale - 20);
        })();
      }}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); void showWidgetMenu(kind, isFree); }}
      onClick={() => { if (!isFree && singleExpanded) { void updateState({ expandedWidget: state.expandedWidget === kind ? null : kind }); } }}
      onMouseDown={(event) => { if (isFree && event.button === 0) { void getCurrentWindow().startDragging(); } }}
    >
      <div className="widget-heading"><strong>{NAMES[kind]}</strong>{!expanded && <WidgetBody kind={kind} expanded={false} />}</div>
      {expanded && <WidgetBody kind={kind} expanded />}
    </article>
  );
}

function Notifications(): React.JSX.Element | null {
  const { notifications } = useAppState();
  const [expanded, setExpanded] = useState(false);
  if (notifications.length === 0) { return null; }
  const visible = expanded ? notifications : notifications.slice(0, 1);
  function remove(id: string): void {
    void updateState({ notifications: notifications.filter((item) => item.id !== id) });
  }
  return (
    <section className={`notification-group${!expanded && notifications.length > 1 ? ' is-stacked' : ''}`}>
      <div className="notification-actions"><span>놓친 알림</span><button onClick={() => { void updateState({ notifications: [] }); }}>모두 지우기</button></div>
      {visible.map((item) => (
        <div className="notification-card" key={item.id}
          onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); void showNotificationMenu(item.id); }}>
          <button className="notification-content" onClick={() => { void openPlaceholder(NAMES[item.widget]); remove(item.id); }}>
            <strong>{item.title}</strong><span>{item.detail}</span>
          </button>
          <button className="notification-close" aria-label="알림 닫기" onClick={() => remove(item.id)}>×</button>
        </div>
      ))}
      {!expanded && notifications.length > 1 && <button className="notification-more" onClick={() => setExpanded(true)}>놓친 알림 {notifications.length - 1}개 더</button>}
    </section>
  );
}

export function Stack(): React.JSX.Element {
  const state = useAppState();
  useEffect(() => { void positionStack(); }, [state.stackCollapsed, state.menuValues.stackWidth, state.menuValues.stackCorner]);
  return (
    <main className={`widget-stack${state.stackCollapsed ? ' is-collapsed' : ''}`}
      onContextMenu={(event) => { event.preventDefault(); void showStackMenu(); }}>
      {state.stackCollapsed ? (
        <button className="stack-strip" onClick={() => { void updateState({ stackCollapsed: false }); }}>
          {state.widgetKinds.map((kind) => <span key={kind}>{kind === 'focus' ? `집중 준비 ${String(state.menuValues.focusDuration ?? '25분').replace('분', '')}:00` : kind === 'envelope' ? '준비 봉투 0/0' : kind === 'travel' ? '다가오는 여행이 없어요' : kind === 'clock' ? clockText(new Date(), state.menuValues.clockFormat, state.menuValues.clockSeconds) : NAMES[kind]}</span>)}
        </button>
      ) : (
        <><Notifications /><div className="widget-list">{state.widgetKinds.map((kind) => <WidgetCard key={kind} kind={kind} />)}</div></>
      )}
    </main>
  );
}

export function FreeWidget({ kind }: { kind: WidgetKind }): React.JSX.Element {
  useEffect(() => {
    const current = getCurrentWindow();
    let timer: number | undefined;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void current.onMoved(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void (async () => {
          const stack = await WebviewWindow.getByLabel('stack');
          if (!stack || !(await stack.isVisible())) { return; }
          const [a, aSize, b, bSize] = await Promise.all([current.outerPosition(), current.outerSize(), stack.outerPosition(), stack.outerSize()]);
          if (a.x < b.x + bSize.width && a.x + aSize.width > b.x && a.y < b.y + bSize.height && a.y + aSize.height > b.y) { await returnWidget(kind); }
        })();
      }, 500);
    }).then((stop) => { if (disposed) { stop(); } else { unlisten = stop; } });
    return () => { disposed = true; window.clearTimeout(timer); unlisten?.(); };
  }, [kind]);
  return <main className="free-widget"><WidgetCard kind={kind} isFree /></main>;
}
