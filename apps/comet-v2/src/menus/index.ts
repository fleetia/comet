import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from '@tauri-apps/api/menu';
import { TrayIcon } from '@tauri-apps/api/tray';
import { cursorPosition, getCurrentWindow, LogicalPosition, monitorFromPoint } from '@tauri-apps/api/window';
import { FRIENDS, getState, setMenuValue, updateState, WIDGET_NAMES, type WidgetKind } from '../store';
import { closeFriend, hideAllFriends, openFriend, openPlaceholder, quitApp, removeFreeWidget, returnWidget, toggleStack } from '../windows';

type Action = () => void | Promise<void>;
type Entry = { text: string; action?: Action; enabled?: boolean; checked?: boolean; children?: Entry[] } | { separator: true };
const SEP: Entry = { separator: true };
const MENU_ITEM_HEIGHT = 22;
const MENU_SEPARATOR_HEIGHT = 12;
const MENU_VERTICAL_PADDING = 10;

function value(key: string, fallback: string): string {
  const current = getState().menuValues[key];
  return typeof current === 'string' ? current : fallback;
}
function flag(key: string, fallback: boolean): boolean {
  const current = getState().menuValues[key];
  return typeof current === 'boolean' ? current : fallback;
}
async function setValue(key: string, next: string | boolean): Promise<void> {
  await setMenuValue(key, next);
}
function item(text: string, action?: Action, enabled = true): Entry {
  return { text, action: action ?? (text.endsWith('…') ? () => openPlaceholder(text.slice(0, -1)) : undefined), enabled };
}
function heading(text: string): Entry { return item(text, undefined, false); }
function check(text: string, key: string, fallback = true): Entry {
  const checked = flag(key, fallback);
  return { text, checked, action: () => setValue(key, !checked) };
}
function submenu(text: string, children: Entry[]): Entry { return { text, children }; }
function choice(text: string, key: string, fallback: string, options: string[], extra: Entry[] = []): Entry {
  const selected = value(key, fallback);
  const optionValue = (option: string): string => {
    if (option === '시스템 따라') { return '시스템'; }
    if (option === '이 기기 모델') { return '이 기기'; }
    return option.replace(/\s*\([^)]*\)$/, '');
  };
  return submenu(`${text} — ${selected}`, [...options.map((option) => ({ text: option, checked: selected === optionValue(option), action: () => setValue(key, optionValue(option)) })), ...extra]);
}
type NativeItem = MenuItem | CheckMenuItem | PredefinedMenuItem | Submenu;
type NativeMenu = { menu: Menu; items: NativeItem[] };
let trayMenu: NativeMenu | undefined;
let popupMenu: NativeMenu | undefined;

async function native(entries: Entry[], items: NativeItem[]): Promise<NativeItem[]> {
  const results = await Promise.allSettled(entries.map(async (entry) => {
    let result: NativeItem;
    if ('separator' in entry) {
      result = await PredefinedMenuItem.new({ item: 'Separator' });
    } else if (entry.children) {
      result = await Submenu.new({ text: entry.text, enabled: entry.enabled, items: await native(entry.children, items) });
    } else {
      const options = { text: entry.text, enabled: entry.enabled, action: entry.action ? () => { void entry.action?.(); } : undefined };
      result = entry.checked !== undefined ? await CheckMenuItem.new({ ...options, checked: entry.checked }) : await MenuItem.new(options);
    }
    items.push(result);
    return result;
  }));
  const failed = results.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') { throw failed.reason; }
  return results.map((result) => (result as PromiseFulfilledResult<NativeItem>).value);
}
async function dispose(bundle: NativeMenu): Promise<void> {
  await Promise.allSettled([bundle.menu.close(), ...bundle.items.map((item) => item.close())]);
}
async function createMenu(entries: Entry[]): Promise<NativeMenu> {
  const items: NativeItem[] = [];
  try {
    return { menu: await Menu.new({ items: await native(entries, items) }), items };
  } catch (error) {
    await Promise.allSettled(items.map((item) => item.close()));
    throw error;
  }
}
async function popup(entries: Entry[]): Promise<void> {
  const bundle = await createMenu(entries);
  const current = getCurrentWindow();
  let position: LogicalPosition | undefined;
  try {
    const [cursor, origin, scale] = await Promise.all([cursorPosition(), current.outerPosition(), current.scaleFactor()]);
    const monitor = await monitorFromPoint(cursor.x, cursor.y);
    if (monitor) {
      const height = (MENU_VERTICAL_PADDING + entries.reduce((total, entry) => total + ('separator' in entry ? MENU_SEPARATOR_HEIGHT : MENU_ITEM_HEIGHT), 0)) * monitor.scaleFactor;
      const { position: workPosition, size: workSize } = monitor.workArea;
      const y = workPosition.y + workSize.height - cursor.y < height ? Math.max(workPosition.y, cursor.y - height) : cursor.y;
      position = new LogicalPosition((cursor.x - origin.x) / scale, (y - origin.y) / scale);
    }
  } catch {
    position = undefined;
  }
  try {
    if (position) {
      await bundle.menu.popup(position, current);
    } else {
      await bundle.menu.popup();
    }
  } catch (error) {
    await dispose(bundle);
    throw error;
  }
  const previous = popupMenu;
  popupMenu = bundle;
  if (previous) { await dispose(previous); }
}
function pauseMenu(): Entry { return submenu('잠깐 쉬기', [heading('먼저 말 걸기를 쉬는 시간'), ...['30분', '1시간', '3시간', '오늘 하루', '다시 켤 때까지'].map((name) => ({ text: name, checked: value('pause', '') === name, action: () => setValue('pause', name) }))]); }
function intervalMenu(): Entry { return choice('말 거는 간격', 'interval', '보통', ['가끔(30분쯤)', '보통(15분쯤)', '자주(5분쯤)']); }
function commonGlobal(): Entry[] {
  return [check('먼저 말 걸기', 'autoTalk'), pauseMenu(), intervalMenu(), check('장난 모드', 'playMode'), item(getState().isStackVisible ? '위젯 집어넣기' : '위젯 꺼내기', toggleStack)];
}
function trayEntries(): Entry[] {
  const state = getState();
  return [heading('Comet'), item('빠른 실행…'), item(state.areFriendsHidden ? '친구 보이기' : '친구 숨기기', hideAllFriends), item(state.isStackVisible ? '위젯 집어넣기' : '위젯 꺼내기', toggleStack), SEP,
    check('먼저 말 걸기', 'autoTalk'), pauseMenu(), submenu('말 걸기', [intervalMenu(), check('AI로 새 잡담 만들기', 'aiTalk'), check('답변 뒤 이어서 할 말', 'followup'), check('가끔 자리 비우기', 'away'), check('지난 기록 회상', 'recall'), check('지금 하는 앱 눈치채기', 'noticeApp', false), check('대화 중 위젯 만들기', 'widgetInChat'), submenu('친구가 꺼낼 장난감', [check('공', 'toyBall'), check('종이비행기', 'toyPlane'), check('비눗방울', 'toyBubble')]), SEP, heading('자동으로 쉬는 때'), item('밤 시간 — 23:00~08:00'), item('집중 타이머 동안 — 늘 쉼', undefined, false), item('시간 바꾸기…')]),
    submenu('알림', [check('일정·기한 알림', 'scheduleNotifications'), choice('몇 분 전에', 'notificationLead', '10분', ['5분', '10분', '30분', '1시간']), choice('알리는 방법', 'notificationMethod', '둘 다', ['말풍선', 'OS 알림', '둘 다']), check('알림 소리', 'notificationSound'), SEP, check('하루 시작 인사 — 08:00', 'morningGreeting'), check('하루 마무리 제안 — 22:00', 'eveningGreeting'), item('시간 바꾸기…'), SEP, check('바깥 알림 받기', 'externalNotification', false), check('배터리 알려 주기', 'batteryNotification', false), SEP, item('놓친 알림 모두 지우기', () => updateState({ notifications: [] }))]), SEP,
    submenu('화면', [choice('화면 모드', 'screenMode', '시스템', ['시스템 따라', '어둡게', '밝게']), choice('테마', 'theme', '밤하늘', ['밤하늘', '따뜻한 종이', '놀이', '내 스킨']), choice('말풍선 투명도', 'bubbleOpacity', '100%', ['100%', '80%', '60%', '40%']), choice('위젯 투명도', 'widgetOpacity', '100%', ['100%', '80%', '60%', '40%']), SEP, item('내 스킨 만들기…')]),
    choice('대화에 쓸 AI', 'aiProvider', '이 기기', ['이 기기 모델', 'ChatGPT', 'API', 'Apple'], [SEP, check('생각하고 답하기', 'thinking', false), SEP, item('AI 연결…')]), check('로그인할 때 열기', 'launchAtLogin'), SEP,
    submenu('창 열기', ['친구들', '대사', '다이어리', '노트 정리', '내 정보', '단축키', '데이터와 초기화', 'AI 위젯 만들기'].map((title) => item(title, () => openPlaceholder(title)))), SEP, item('업데이트 확인'), item('안내서'), item('Comet 종료', quitApp)];
}
export async function refreshTrayMenu(): Promise<void> {
  const tray = await TrayIcon.getById('comet');
  if (!tray) { return; }
  const bundle = await createMenu(trayEntries());
  try {
    await tray.setMenu(bundle.menu);
  } catch (error) {
    await dispose(bundle);
    throw error;
  }
  const previous = trayMenu;
  trayMenu = bundle;
  if (previous) { await dispose(previous); }
}
export async function showFriendMenu(id: string): Promise<void> {
  const name = FRIENDS[id] ?? id;
  const state = getState();
  await popup([heading(name), item('재우기'), item('이 친구만 숨기기', async () => { await updateState({ areFriendsHidden: true }); await getCurrentWindow().hide(); }), submenu('순서', ['맨 앞으로', '앞으로', '뒤로', '맨 뒤로'].map((label) => item(label))),
    choice('크기', `friendSize:${id}`, '보통', ['작게(48)', '보통(64)', '크게(96)'], [SEP, item('직접 정하기…')]), submenu('말풍선', [check('전체 테마 따르기', `bubbleTheme:${id}`), choice('글자 크기', `fontSize:${id}`, '보통', ['작게(15)', '보통(19)', '크게(24)']), choice('글자 속도', `textSpeed:${id}`, '보통', ['느리게', '보통', '빠르게']), SEP, item('말풍선 그림 바꾸기…')]), choice('역할', `friendRole:${id}`, '함께 지내는 친구', ['함께 지내는 친구', '잠깐 찾아오는 친구']), item('돌려보내기', () => closeFriend(id), state.friendIds.length > 1), SEP,
    heading('모두에게'), ...commonGlobal(), submenu('다른 친구 부르기', [...Object.entries(FRIENDS).filter(([friendId]) => friendId !== id).map(([friendId, friendName]) => item(friendName, () => openFriend(friendId), !state.friendIds.includes(friendId))), SEP, item('친구 추가…')]), SEP, item(`${name} 설정…`, () => openPlaceholder('친구들', '친구들 창 안쪽은 미확정')), item('파일로 공유…'), SEP, submenu('Comet', trayEntries())]);
}

function widgetEntries(kind: WidgetKind): Entry[] {
  switch (kind) {
    case 'todo': return [item('빠른 할 일 더하기…'), item('다이어리에서 열기', () => openPlaceholder('다이어리'))];
    case 'calendar': return [item('지금 확인'), choice('확인 간격', 'calendarInterval', '30분', ['15분', '30분', '1시간']), item('캘린더 연결…'), item('일정 색 바꾸기…')];
    case 'focus': return [choice('기본 집중 시간', 'focusDuration', '25분', ['15분', '25분', '50분', '90분'], [SEP, item('직접 정하기…')]), submenu('휴식', [item('휴식 시간 — 5분'), check('끝나면 휴식 바로 시작', 'autoBreak'), check('연속 모드', 'continuousFocus', false), item('긴 휴식 — 4번마다 15분')]), submenu('알림', [item('끝날 때 알리기 — 둘 다'), check('알림 소리', 'focusSound'), item('일정 시작 전 알리기 — 10분')]), choice('타이머 모양', 'timerShape', '고리', ['고리', '숫자만']), check('시간표에 칠하기', 'paintSchedule', false), check('시작할 때 응원하기', 'focusCheer')];
    case 'envelope': return [choice('준비 알림', 'envelopeAlert', '3일 전', ['알리지 않기', '1일 전', '3일 전', '7일 전']), check('끝나면 보관할지 묻기', 'askArchive'), item('다이어리에서 열기', () => openPlaceholder('다이어리'))];
    case 'travel': return [item('여행 창 열기', () => openPlaceholder('여행')), item('새 여행 만들기…')];
    case 'clock': return [choice('시간 표시', 'clockFormat', '24시간', ['12시간', '24시간']), check('초 보이기', 'clockSeconds', false), check('날짜 함께 보기', 'clockDate', false), item('기념일…')];
    case 'memo': return [item('새 메모 꺼내기'), item('닫아 둔 메모 보기'), choice('글자 크기', 'memoFontSize', '보통', ['작게', '보통', '크게'])];
    case 'weather': return [item('지금 확인'), choice('온도 단위', 'weatherUnit', '°C', ['°C', '°F']), item('내일 예보 보기'), check('체감 온도', 'feelsLike'), check('습도와 바람', 'weatherDetails'), choice('확인 간격', 'weatherInterval', '30분', ['15분', '30분', '1시간']), item('지역 바꾸기…')];
    case 'music': return [check('앨범 아트', 'albumArt'), check('가사 보기', 'lyrics', false), item('음악 앱 — 자동'), item('음악 앱 연결…')];
    case 'image': return [item('이미지 띄우기…'), item('닫아 둔 이미지 3장'), item('띄운 이미지 정리')];
  }
}
export async function showStackMenu(): Promise<void> {
  const state = getState();
  const available = (Object.keys(WIDGET_NAMES) as WidgetKind[]).filter((kind) => !state.widgetKinds.includes(kind) && !state.freeWidgetKinds.includes(kind));
  await popup([heading('모아두기'), submenu('위젯 더하기', [...available.map((kind) => item(WIDGET_NAMES[kind], () => updateState({ widgetKinds: [...getState().widgetKinds, kind] }))), SEP, item('AI 위젯 만들기…')]), item('접어 두기', () => updateState({ stackCollapsed: true })), check('한 번에 하나만 펼치기', 'singleExpanded'), choice('기준 모서리', 'stackCorner', '오른쪽 위', ['왼쪽 위', '오른쪽 위', '왼쪽 아래', '오른쪽 아래']), choice('너비', 'stackWidth', '보통', ['좁게(280)', '보통(360)', '넓게(480)']), SEP, item('위젯 집어넣기', toggleStack)]);
}
export async function showWidgetMenu(kind: WidgetKind, isFree: boolean): Promise<void> {
  const remove = async (): Promise<void> => { await updateState({ widgetKinds: getState().widgetKinds.filter((widget) => widget !== kind) }); };
  await popup([heading(`${WIDGET_NAMES[kind]}${isFree ? ' (자유 배치)' : ''}`), ...widgetEntries(kind), SEP, check('친구가 반응하기', `widgetReaction:${kind}`), item('반응 대사 고치기…'), item('꾸미기…'), ...(isFree ? [item('모아두기에 넣기', () => returnWidget(kind)), item('바탕화면에서 빼기', () => removeFreeWidget(kind))] : [item('모아두기에서 빼기', remove)])]);
}
export async function showNotificationMenu(id: string): Promise<void> {
  const notification = getState().notifications.find((entry) => entry.id === id);
  if (!notification) { return; }
  const remove = async (): Promise<void> => { await updateState({ notifications: getState().notifications.filter((entry) => entry.id !== id) }); };
  await popup([heading(`놓친 알림 · ${WIDGET_NAMES[notification.widget]}`), item('열기', async () => { await openPlaceholder(WIDGET_NAMES[notification.widget]); await remove(); }), item('닫기', remove), SEP, item('놓친 알림 모두 지우기', () => updateState({ notifications: [] }))]);
}
