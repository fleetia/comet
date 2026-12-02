import { useEffect, useRef, useState } from 'react';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './friend.css';

interface FriendProps {
  id: string;
  name: string;
  size: number;
  onContextMenu: () => void;
  onOpenChat: () => void;
  onFocusChat: () => Promise<boolean>;
}

export function Friend({ name, size, onContextMenu, onOpenChat, onFocusChat }: FriendProps): React.JSX.Element {
  const [isTalking, setTalking] = useState(false);
  const [isChatMenuOpen, setChatMenuOpen] = useState(false);
  const [hasConversation, setHasConversation] = useState(true);
  const [isEveryone, setEveryone] = useState(false);
  const [message, setMessage] = useState('');
  const [reaction, setReaction] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const previousLeft = useRef(8);
  const resizeQueue = useRef(Promise.resolve());
  const pointer = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const left = isTalking && isChatMenuOpen ? 160 : isTalking ? 52 : 8;
  const top = 8;
  const width = left + size + (isTalking ? 175 : 8);
  const height = top + size + (isTalking ? 84 : 8);

  useEffect(() => {
    resizeQueue.current = resizeQueue.current.then(async () => {
      const current = getCurrentWindow();
      const scale = await current.scaleFactor();
      const position = await current.outerPosition();
      await current.setSize(new LogicalSize(width, height));
      await current.setPosition(new LogicalPosition(position.x / scale + previousLeft.current - left, position.y / scale));
      previousLeft.current = left;
    }).catch(() => {});
  }, [left, width, height]);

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

  async function clickFriend(): Promise<void> {
    if (await onFocusChat()) { return; }
    setTalking((open) => !open);
    setChatMenuOpen(false);
  }

  function react(): void {
    setReaction((value) => value + 1);
  }

  return <div className="friend-stage" style={{ width, height }}>
    <div className="friend-avatar-area" style={{ left, top }}>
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

