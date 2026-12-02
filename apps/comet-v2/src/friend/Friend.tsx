import { useEffect, useRef, useState } from 'react';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';
import { currentMonitor, getCurrentWindow } from '@tauri-apps/api/window';
import './friend.css';

interface FriendProps {
  id: string;
  name: string;
  size: number;
  onContextMenu: () => void;
  onOpenChat: () => void;
  onFocusChat: () => Promise<boolean>;
  onOpenPlay: (kind: string) => void;
  onOpenToy: (kind: string) => void;
}

const PLAY_ITEMS = [
  ['dice', '🎲', '주사위 굴리기', '주사위 4'],
  ['coin', '🪙', '동전 던지기', '앞면'],
  ['rps', '✊', '가위바위보', '가위'],
  ['number', '🔢', '숫자 맞히기', '7'],
  ['cups', '🥤', '컵 찾기', '가운데 컵'],
  ['fortune', '🔮', '장난 운세', '좋은 일이 생길 거예요'],
] as const;
const TOY_ITEMS = [
  ['ball', '⚽', '공'],
  ['plane', '✈️', '종이비행기'],
  ['bubbles', '🫧', '비눗방울'],
  ['pet', '🐾', '작은 펫'],
] as const;
const INTERACTIONS = [
  ['👋', '쓰다듬기'], ['☝️', '콕 찌르기'], ['🍪', '간식 주기'],
  ['🥤', '음료 건네기'], ['🎁', '선물 건네기'], ['↗', '움직이기'],
] as const;

function ToolButton({ icon, name, onClick }: { icon: string; name: string; onClick: () => void }): React.JSX.Element {
  return <button className="friend-tool" aria-label={name} onClick={onClick}><span>{icon}</span><span className="friend-tooltip" role="tooltip">{name}</span></button>;
}

export function Friend({ name, size, onContextMenu, onOpenChat, onFocusChat, onOpenPlay, onOpenToy }: FriendProps): React.JSX.Element {
  const [isTalking, setTalking] = useState(false);
  const [isChatMenuOpen, setChatMenuOpen] = useState(false);
  const [isToolbarOpen, setToolbarOpen] = useState(false);
  const [isToolbarAbove, setToolbarAbove] = useState(true);
  const [isToolbarLeftward, setToolbarLeftward] = useState(false);
  const [isInteractionOpen, setInteractionOpen] = useState(false);
  const [hasConversation, setHasConversation] = useState(true);
  const [isEveryone, setEveryone] = useState(false);
  const [message, setMessage] = useState('');
  const [reaction, setReaction] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverSequence = useRef(0);
  const geometry = useRef({ left: 8, top: 8 });
  const resizeQueue = useRef(Promise.resolve());
  const pointer = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const left = isToolbarOpen && isToolbarLeftward ? 300 : isTalking && isChatMenuOpen ? 160 : isTalking ? 52 : 8;
  const right = isToolbarOpen ? (isToolbarLeftward ? 48 : 350) : isTalking ? 175 : 8;
  const top = isToolbarOpen && isToolbarAbove ? Math.max(8, 322 - size) : 8;
  const width = left + size + Math.max(right, isTalking ? 175 : 8);
  const height = Math.max(top + size + (isTalking ? 84 : 8), isToolbarOpen && !isToolbarAbove ? top + 322 : 0);

  useEffect(() => {
    resizeQueue.current = resizeQueue.current.then(async () => {
      const current = getCurrentWindow();
      const scale = await current.scaleFactor();
      const position = await current.outerPosition();
      await current.setSize(new LogicalSize(width, height));
      await current.setPosition(new LogicalPosition(position.x / scale + geometry.current.left - left, position.y / scale + geometry.current.top - top));
      geometry.current = { left, top };
    }).catch(() => {});
  }, [left, top, width, height]);

  useEffect(() => {
    if (!isTalking) { return; }
    let active = true;
    input.current?.focus();
    void getCurrentWindow().setFocus().catch(() => {}).then(() => { if (active) { input.current?.focus(); } });
    return () => { active = false; };
  }, [isTalking]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setTalking(false);
        setChatMenuOpen(false);
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); } }, []);

  function showToolbar(): void {
    if (timer.current) { clearTimeout(timer.current); }
    const sequence = ++hoverSequence.current;
    void (async () => {
      try {
        const current = getCurrentWindow();
        const [position, scale, monitor] = await Promise.all([current.outerPosition(), current.scaleFactor(), currentMonitor()]);
        if (sequence !== hoverSequence.current) { return; }
        if (monitor) {
          const avatarY = position.y + geometry.current.top * scale;
          setToolbarAbove(avatarY - monitor.workArea.position.y >= (314 - size + 8) * scale);
          const avatarX = position.x + geometry.current.left * scale;
          const screenRight = monitor.workArea.position.x + monitor.workArea.size.width;
          setToolbarLeftward(screenRight - (avatarX + size * scale) < 350 * scale);
        }
      } catch {
        if (sequence !== hoverSequence.current) { return; }
      }
      setToolbarOpen(true);
    })();
  }

  function hideToolbar(): void {
    timer.current = setTimeout(() => { hoverSequence.current += 1; setToolbarOpen(false); setInteractionOpen(false); }, 350);
  }

  async function clickFriend(): Promise<void> {
    if (await onFocusChat()) { return; }
    setTalking((open) => !open);
    setChatMenuOpen(false);
  }

  function react(): void {
    setReaction((value) => value + 1);
  }

  return <div className="friend-stage" style={{ width, height }}>
    <div className="friend-hover-area" style={{ left, top }} onMouseEnter={showToolbar} onMouseLeave={hideToolbar}>
      <button
        key={reaction}
        className={`friend-avatar${reaction ? ' friend-bounce' : ''}`}
        style={{ width: size, height: size }}
        aria-label={`${name}에게 말하기`}
        onContextMenu={(event) => { event.preventDefault(); onContextMenu(); }}
        onPointerDown={(event) => { if (event.button === 0) { pointer.current = { x: event.screenX, y: event.screenY, dragging: false }; event.currentTarget.setPointerCapture(event.pointerId); } }}
        onPointerMove={(event) => {
          const start = pointer.current;
          if (start && !start.dragging && Math.hypot(event.screenX - start.x, event.screenY - start.y) > 5) {
            start.dragging = true;
            void getCurrentWindow().startDragging();
          }
        }}
        onPointerUp={() => { const start = pointer.current; pointer.current = null; if (start && !start.dragging) { void clickFriend(); } }}
        onPointerCancel={() => { pointer.current = null; }}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void clickFriend(); } }}
      >{name.slice(0, 1)}</button>
      {isToolbarOpen && <div className={`friend-toolbar${isToolbarLeftward ? ' friend-toolbar--left' : ''}`} style={{ top: isToolbarAbove ? 8 - top : 0 }}>
        <ToolButton icon="♡" name="교감" onClick={() => setInteractionOpen((open) => !open)} />
        {isInteractionOpen && <div className="friend-interactions">{INTERACTIONS.map(([icon, label]) => <ToolButton key={label} icon={icon} name={label} onClick={react} />)}</div>}
        {PLAY_ITEMS.map(([kind, icon, label]) => <ToolButton key={kind} icon={icon} name={label} onClick={() => onOpenPlay(kind)} />)}
        {TOY_ITEMS.map(([kind, icon, label]) => <ToolButton key={kind} icon={icon} name={label} onClick={() => onOpenToy(kind)} />)}
      </div>}
    </div>
    {isTalking && <div className="friend-talk" style={{ left: left - 44, top: top + size + 6 }}>
      <button className="friend-chat-toggle" aria-label="채팅 메뉴" onClick={() => setChatMenuOpen((open) => !open)}>💬</button>
      <div className="friend-input-wrap">
        <input ref={input} aria-label="말하기" placeholder={`${isEveryone ? '모두' : name}에게 말하기`} value={message} onChange={(event) => setMessage(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Enter' && message.trim()) { setMessage(''); setHasConversation(false); react(); }
        }} />
        {hasConversation && <div className="friend-resume">이어서: 주말 계획 이야기</div>}
      </div>
      {isChatMenuOpen && <div className="friend-chat-menu">
        <button onClick={() => { setEveryone(true); setChatMenuOpen(false); }}>모두에게</button>
        <span className="friend-disabled-wrap" data-tooltip={!hasConversation ? '이어서 할 대화가 없어요' : undefined}><button disabled={!hasConversation} onClick={() => setChatMenuOpen(false)}>이어서 하기</button></span>
        <button onClick={() => { setTalking(false); setChatMenuOpen(false); onOpenChat(); }}>채팅 창으로</button>
      </div>}
    </div>}
  </div>;
}

export function PlayView({ kind }: { kind: string }): React.JSX.Element {
  const play = PLAY_ITEMS.find((item) => item[0] === kind);
  return <div className="play-view"><strong>{play?.[2] ?? kind}</strong><span>{play?.[3] ?? '결과'}</span><button onClick={() => { void getCurrentWindow().close(); }}>닫기</button></div>;
}

export function ToyView({ kind }: { kind: string }): React.JSX.Element {
  useEffect(() => { const timer = setTimeout(() => { void getCurrentWindow().close(); }, 7000); return () => clearTimeout(timer); }, []);
  const toy = TOY_ITEMS.find((item) => item[0] === kind);
  return <button className="toy-view" aria-label={`${toy?.[2] ?? kind} 닫기`} onClick={() => { void getCurrentWindow().close(); }}>{toy?.[1] ?? '✨'}</button>;
}
