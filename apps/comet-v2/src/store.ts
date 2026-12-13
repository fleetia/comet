import { emit, listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

export type WidgetKind = 'todo' | 'calendar' | 'focus' | 'envelope' | 'travel' | 'clock' | 'memo' | 'weather' | 'music' | 'image';
export type Notification = { id: string; widget: WidgetKind; title: string; detail: string };
export type AppState = {
  menuValues: Record<string, string | boolean>;
  friendIds: string[];
  areFriendsHidden: boolean;
  isStackVisible: boolean;
  widgetKinds: WidgetKind[];
  freeWidgetKinds: WidgetKind[];
  notifications: Notification[];
  stackCollapsed: boolean;
  expandedWidget: WidgetKind | null;
};
export const FRIENDS: Record<string, string> = { star: '별꼬리', nadir: '나디르', rabbit: '달토끼' };
export const WIDGET_NAMES: Record<WidgetKind, string> = { todo: '할 일', calendar: '캘린더', focus: '집중 타이머', envelope: '준비 봉투', travel: '여행', clock: '시계', memo: '메모', weather: '날씨', music: '음악', image: '이미지' };
const INITIAL_STATE: AppState = {
  menuValues: { singleExpanded: true }, friendIds: ['star'], areFriendsHidden: false, isStackVisible: false,
  widgetKinds: ['todo', 'focus', 'weather', 'calendar', 'clock', 'memo', 'envelope', 'travel'], freeWidgetKinds: [],
  notifications: [
    { id: 'meeting', widget: 'calendar', title: '캘린더 · 14:50', detail: '15:00 주간 회의' },
    { id: 'todo', widget: 'todo', title: '할 일 · 13:00', detail: '장보기' },
    { id: 'focus', widget: 'focus', title: '집중 타이머 · 12:00', detail: '집중 시간이 끝났어요' },
  ], stackCollapsed: false, expandedWidget: 'focus',
};
const KEY = 'comet-v2-mock-state';
const source = crypto.randomUUID();
const listeners = new Set<() => void>();
function readState(): AppState {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null') as AppState || INITIAL_STATE; } catch { return INITIAL_STATE; }
}
let state = readState();
function notify(): void { listeners.forEach((listener) => listener()); }
export function resetState(): void { state = INITIAL_STATE; localStorage.setItem(KEY, JSON.stringify(state)); notify(); }
export function getState(): AppState { return state; }
export async function updateState(patch: Partial<AppState>): Promise<void> {
  state = { ...readState(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(state));
  notify();
  await emit('comet-state-changed', source);
}
export async function setMenuValue(key: string, value: string | boolean): Promise<void> {
  await updateState({ menuValues: { ...readState().menuValues, [key]: value } });
}
export function subscribeState(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useAppState(): AppState { return useSyncExternalStore(subscribeState, getState); }
void listen<string>('comet-state-changed', (event) => { if (event.payload !== source) { state = readState(); notify(); } });
