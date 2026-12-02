import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { defaultWindowIcon } from '@tauri-apps/api/app';
import { TrayIcon } from '@tauri-apps/api/tray';
import { Friend, PlayView, ToyView } from './friend/Friend';
import { refreshTrayMenu, showFriendMenu } from './menus';
import { FRIENDS, resetState, subscribeState, useAppState, type WidgetKind } from './store';
import { Stack, FreeWidget } from './widgets/Widgets';
import { focusChat, openPlaceholder, openPlay, openToy } from './windows';
import './style.css';

const params = new URLSearchParams(location.search);
const view = params.get('view') ?? 'friend';
const id = params.get('id') ?? 'star';
if (params.has('init')) { resetState(); }

function App(): React.JSX.Element {
  const state = useAppState();
  useEffect(() => {
    const mode = state.menuValues.screenMode;
    document.documentElement.dataset.mode = typeof mode === 'string' ? mode : '시스템';
    document.documentElement.dataset.theme = String(state.menuValues.theme ?? '밤하늘');
  }, [state.menuValues.screenMode, state.menuValues.theme]);
  if (view === 'friend') {
    const size = state.menuValues[`friendSize:${id}`];
    return <Friend id={id} name={FRIENDS[id] ?? id} size={size === '작게' ? 48 : size === '크게' ? 96 : 64}
      onContextMenu={() => { void showFriendMenu(id); }} onFocusChat={focusChat}
      onOpenChat={() => { void openPlaceholder('채팅', '지난 대화는 뒤로 가기에서 · 목업 범위 밖'); }}
      onOpenPlay={(kind) => { void openPlay(kind); }} onOpenToy={(kind) => { void openToy(kind); }} />;
  }
  if (view === 'stack') { return <Stack />; }
  if (view === 'free') { return <FreeWidget kind={(params.get('kind') ?? 'todo') as WidgetKind} />; }
  if (view === 'play') { return <PlayView kind={params.get('kind') ?? ''} />; }
  if (view === 'toy') { return <ToyView kind={params.get('kind') ?? ''} />; }
  return <main className="placeholder"><h1>{params.get('title') ?? 'Comet'}</h1><p>{params.get('message') ?? '목업 범위 밖'}</p></main>;
}

if (params.has('init')) {
  void (async () => {
    const icon = await defaultWindowIcon();
    await TrayIcon.new({ id: 'comet', tooltip: 'Comet', ...(icon ? { icon } : {}), showMenuOnLeftClick: true });
    let queue = Promise.resolve();
    const refresh = (): void => { queue = queue.then(refreshTrayMenu).catch(() => {}); };
    subscribeState(refresh);
    refresh();
  })();
}

const root = document.getElementById('root');
if (root) { createRoot(root).render(<App />); }
