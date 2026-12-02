import { invoke } from '@tauri-apps/api/core';
import { LogicalPosition, LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi';
import { primaryMonitor } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { FRIENDS, getState, updateState, WIDGET_NAMES, type WidgetKind } from './store';

const FLOATING = { transparent: true, decorations: false, alwaysOnTop: true, skipTaskbar: true, shadow: false };
function url(params: Record<string, string>): string { return `index.html?${new URLSearchParams(params)}`; }
async function createWindow(label: string, options: ConstructorParameters<typeof WebviewWindow>[1]): Promise<WebviewWindow> {
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) { await existing.show(); await existing.setFocus(); return existing; }
  const window = new WebviewWindow(label, options);
  await new Promise<void>((resolve, reject) => { void window.once('tauri://created', () => resolve()); void window.once('tauri://error', (event) => reject(event.payload)); });
  return window;
}
export async function focusWindow(label: string): Promise<boolean> {
  const window = await WebviewWindow.getByLabel(label);
  if (!window) { return false; }
  await window.show(); await window.setFocus(); return true;
}
export async function isWindowOpen(label: string): Promise<boolean> { return (await WebviewWindow.getByLabel(label)) !== null; }
export async function openPlaceholder(title: string, message = '목업 범위 밖'): Promise<void> {
  const label = `placeholder-${Array.from(title).map((character) => character.codePointAt(0)?.toString(16)).join('-')}`;
  await createWindow(label, { url: url({ view: 'placeholder', title, message }), title, width: 420, height: 320, center: true });
}
export async function focusChat(): Promise<boolean> { return focusWindow(`placeholder-${Array.from('채팅').map((c) => c.codePointAt(0)?.toString(16)).join('-')}`); }
export async function openFriend(id: string): Promise<void> {
  const state = getState();
  const current = WebviewWindow.getCurrent();
  const position = await current.outerPosition(); const scale = await current.scaleFactor();
  await createWindow(`friend-${id}`, { ...FLOATING, url: url({ view: 'friend', id }), title: FRIENDS[id] ?? id, x: position.x / scale - 100, y: position.y / scale, width: 80, height: 80 });
  await updateState({ friendIds: [...new Set([...state.friendIds, id])] });
}
export async function closeFriend(id: string): Promise<void> {
  const state = getState(); if (state.friendIds.length <= 1) { return; }
  await updateState({ friendIds: state.friendIds.filter((friend) => friend !== id) });
  const window = await WebviewWindow.getByLabel(`friend-${id}`);
  if (id === 'star') { await window?.hide(); } else { await window?.destroy(); }
}
export async function hideAllFriends(): Promise<void> {
  const state = getState(); const hide = !state.areFriendsHidden;
  await updateState({ areFriendsHidden: hide });
  await Promise.all(state.friendIds.map(async (id) => { const window = await WebviewWindow.getByLabel(`friend-${id}`); if (hide) { await window?.hide(); } else { await window?.show(); } }));
}
export async function toggleStack(): Promise<void> {
  const state = getState();
  if (state.isStackVisible) { await updateState({ isStackVisible: false }); await (await WebviewWindow.getByLabel('stack'))?.hide(); return; }
  await createWindow('stack', { ...FLOATING, dragDropEnabled: false, url: url({ view: 'stack' }), title: '모아두기', width: 360, height: 700 });
  await updateState({ isStackVisible: true });
  await positionStack();
}
export async function positionStack(): Promise<void> {
  const window = await WebviewWindow.getByLabel('stack'); const monitor = await primaryMonitor(); if (!window || !monitor) { return; }
  const state = getState();
  const widthValue = state.menuValues.stackWidth;
  const expandedWidth = widthValue === '좁게' ? 280 : widthValue === '넓게' ? 480 : 360;
  const corner = String(state.menuValues.stackCorner ?? '오른쪽 위');
  const factor = monitor.scaleFactor; const area = monitor.workArea;
  const width = state.stackCollapsed ? Math.min(816, area.size.width / factor) : expandedWidth;
  const x = area.position.x / factor + (corner.includes('오른쪽') ? area.size.width / factor - width : 0);
  const height = state.stackCollapsed ? 44 : area.size.height / factor;
  const y = area.position.y / factor + (corner.includes('아래') ? area.size.height / factor - height : 0);
  await window.setSize(new LogicalSize(width, height)); await window.setPosition(new LogicalPosition(x, y));
}
export async function detachWidget(kind: WidgetKind, x: number, y: number): Promise<void> {
  await createWindow(`free-${kind}`, { ...FLOATING, dragDropEnabled: false, url: url({ view: 'free', kind }), title: WIDGET_NAMES[kind], x, y, width: 320, height: 220 });
  const state = getState(); await updateState({ widgetKinds: state.widgetKinds.filter((item) => item !== kind), freeWidgetKinds: [...new Set([...state.freeWidgetKinds, kind])] });
}
export async function returnWidget(kind: WidgetKind): Promise<void> {
  const state = getState(); await updateState({ widgetKinds: [...new Set([...state.widgetKinds, kind])], freeWidgetKinds: state.freeWidgetKinds.filter((item) => item !== kind) });
  await (await WebviewWindow.getByLabel(`free-${kind}`))?.destroy();
}
export async function removeFreeWidget(kind: WidgetKind): Promise<void> {
  const state = getState(); await updateState({ freeWidgetKinds: state.freeWidgetKinds.filter((item) => item !== kind) });
  await (await WebviewWindow.getByLabel(`free-${kind}`))?.destroy();
}
export async function openPlay(kind: string): Promise<void> {
  const pos = await WebviewWindow.getCurrent().outerPosition(); const scale = await WebviewWindow.getCurrent().scaleFactor();
  await createWindow(`play-${kind}`, { ...FLOATING, url: url({ view: 'play', kind }), x: pos.x / scale - 220, y: pos.y / scale - 100, width: 300, height: 60 });
}
let toyNumber = 0;
export async function openToy(kind: string): Promise<void> {
  const pos = await WebviewWindow.getCurrent().outerPosition(); const scale = await WebviewWindow.getCurrent().scaleFactor();
  await createWindow(`toy-${kind}-${Date.now()}-${toyNumber++}`, { ...FLOATING, url: url({ view: 'toy', kind }), x: pos.x / scale - 100, y: pos.y / scale - 60, width: 90, height: 90 });
}
export async function quitApp(): Promise<void> { await invoke('quit_app'); }
export async function overlapsStack(): Promise<boolean> {
  const stack = await WebviewWindow.getByLabel('stack'); if (!stack || !getState().isStackVisible) { return false; }
  const window = WebviewWindow.getCurrent();
  const [a, as, b, bs] = await Promise.all([window.outerPosition(), window.outerSize(), stack.outerPosition(), stack.outerSize()]);
  return a.x < b.x + bs.width && a.x + as.width > b.x && a.y < b.y + bs.height && a.y + as.height > b.y;
}
export async function moveCurrentTo(x: number, y: number): Promise<void> { await WebviewWindow.getCurrent().setPosition(new PhysicalPosition(x, y)); }
