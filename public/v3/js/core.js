// PB 메이커 V3 · 공통 코어 모듈 (템플릿, 상태, API, 아이콘, 셸, 이벤트 레지스트리)

class Raw {
  constructor(s) { this.s = s; }
}

// 게임 컨셉 용어가 남은 기존 데이터도 화면에는 업무 용어로 보인다.
export const T = (s) => String(s)
  .replace(/수습 ?PB ?새봄/g, 'AI PB')
  .replace(/수습 ?PB/g, 'AI PB')
  .replace(/새봄/g, 'AI PB')
  .replace(/선배 ?PB/g, 'PB');

export const esc = (s) => T(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ren = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(ren).join('') : v == null || v === false ? '' : esc(v));
export const html = (s, ...v) => new Raw(s.reduce((o, c, i) => o + c + (i < v.length ? ren(v[i]) : ''), ''));
export const raw = (s) => new Raw(s);
export const attr = (on, name) => raw(on ? name : '');

export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 환경 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 저장 불가 환경 */ } },
};

export const S = {
  token: store.get('pb_token'),
  me: null,
  meta: null,
  board: null,
  navOrder: [],
  filters: { q: '', cat: 'all', sort: 'default', campaign: 'all', more: { todo: false, done: false } },
  R: null,
  history: null,
  assets: null,
  adminTab: 'assets',
  unreadCount: 0,
  notifOpen: false,
  notifications: [],
};

export const app = document.getElementById('app');
export const modalRoot = document.getElementById('modal-root');

export const actions = {};
export const inputHandlers = [];
export const changeHandlers = [];

export const registerActions = (map) => Object.assign(actions, map);
export const registerInput = (fn) => inputHandlers.push(fn);
export const registerChange = (fn) => changeHandlers.push(fn);

let onLogoutCb = () => {};
export const setLogoutHandler = (fn) => { onLogoutCb = fn; };

let routeCb = () => {};
export const setRouter = (fn) => { routeCb = fn; };
export const runRoute = () => routeCb();

export async function api(path, body, opts = {}) {
  const method = opts.method || (body !== undefined ? 'POST' : 'GET');
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(S.token ? { authorization: `Bearer ${S.token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    keepalive: !!opts.keepalive,
  });
  const data = await res.json().catch(() => ({}));
  // 서버가 알려 준 오류(잘못된 비밀번호, 빈칸 등)는 안내만 하고 콘솔 오류로 남기지 않는다.
  const fail = (msg) => Object.assign(new Error(msg), { handled: true, status: res.status });
  if (res.status === 401) {
    logout();
    throw fail(data.error || '다시 입장해 주세요');
  }
  if (!res.ok) throw fail(data.error || '요청에 실패했습니다');
  return data;
}

let toastTimer;
export function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = T(msg);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

export const guard = (fn) => async (...a) => {
  try {
    return await fn(...a);
  } catch (e) {
    toast(e.message);
    if (!e.handled) console.error(e);
  }
};

export function logout() {
  S.token = null;
  S.me = null;
  S.board = null;
  S.R = null;
  store.del('pb_token');
  onLogoutCb();
}

export const ICON = {
  lock: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>'),
  search: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5D6471" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>'),
  prev: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>'),
  next: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>'),
  fold: raw('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 6l6 6-6 6"></path><path d="M5 6l6 6-6 6"></path></svg>'),
  unfold: raw('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6l-6 6 6 6"></path><path d="M19 6l-6 6 6 6"></path></svg>'),
  chevron: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5D6471" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>'),
  check: raw('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"></path></svg>'),
  chat: raw('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"></path></svg>'),
  bell: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>'),
};

export const fmtNum = (v) => (typeof v === 'number' ? v.toLocaleString('ko-KR') : v);
export const fmtVal = (t) => `${fmtNum(t.value)}${t.unit || ''}`;
export const signed = (v) => `${v > 0 ? '+' : ''}${v}%`;
export const pctCls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export const fmtTime = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export const isTemp = (basis) => /임시값/.test(basis || '');
export const fmtBytes = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`);

const MENU = [['board', '평가할 안건'], ['compare', 'PB 의견 비교'], ['guidelines', '제안 기준'], ['history', '변경 이력']];

export function header(active) {
  const roleTag = S.me?.role === 'admin' ? '시스템관리자' : S.me?.role === 'policy' ? '정책관리자' : '';
  return html`<header class="gnb">
    <a class="logo" href="#/board" aria-label="PB maker 홈">PB maker</a>
    <nav aria-label="주 메뉴">
      ${MENU.map(([k, l]) => html`<a href="#/${k}" ${attr(active === k, 'aria-current="page"')}>${l}</a>`)}
      <a href="#/data" class="lock" ${attr(active === 'data', 'aria-current="page"')}>${ICON.lock}데이터 관리<span class="sr-only"> (관리자 전용)</span></a>
    </nav>
    <div class="gnb-right">
      <button type="button" class="icon-btn notif-btn" data-act="open-notifs" aria-label="알림함${S.unreadCount ? ` (안 읽음 ${S.unreadCount}건)` : ''}" title="알림">
        ${ICON.bell}${S.unreadCount > 0 ? html`<span class="notif-dot" aria-hidden="true">${S.unreadCount > 9 ? '9+' : S.unreadCount}</span>` : ''}
      </button>
      <div class="who">
        ${roleTag ? html`<span class="badge xs draft role-tag">${roleTag}</span>` : ''}
        <b>${S.me.name} PB</b>
        <button type="button" class="btn-round" data-act="logout">로그아웃</button>
      </div>
    </div>
  </header>`;
}

export async function refreshUnread() {
  if (!S.token) return;
  try {
    const r = await api('/api/v3/notifications?limit=1');
    S.unreadCount = r.unreadCount || 0;
  } catch { /* 무시 */ }
}

async function openNotifsModal() {
  const r = await api('/api/v3/notifications?limit=30');
  S.unreadCount = r.unreadCount || 0;
  S.notifications = r.items || [];
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="notif-title"><div class="card modal">
    <div class="prop-top">
      <h2 id="notif-title">알림함 <span class="muted small">안 읽음 ${r.unreadCount}건</span></h2>
      ${r.unreadCount ? html`<button type="button" class="btn sm" data-act="notifs-read-all">모두 읽음</button>` : ''}
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:55vh;overflow:auto">
      ${r.items.length ? r.items.map((n) => html`<a class="notif-item ${n.read ? '' : 'unread'}" href="${n.link}" data-act="notif-go" data-id="${n.id}">
        <div class="prop-top"><b>${n.title}</b><span class="muted small">${fmtTime(n.createdAt)}</span></div>
        ${n.body ? html`<span class="small muted">${n.body}</span>` : ''}
      </a>`) : html`<p class="empty" style="padding:24px 0">새 알림이 없어요.</p>`}
    </div>
    <div class="acts"><button type="button" class="btn" data-act="close-modal">닫기</button></div>
  </div></div>`.s;
}

export function page(active, body, cls = 'page-scroll') {
  app.innerHTML = html`<div class="${cls}">${header(active)}<main class="main" id="main">${body}</main></div>`.s;
}

registerActions({
  logout,
  'close-modal'() { modalRoot.innerHTML = ''; },
  'open-notifs': () => openNotifsModal(),
  async 'notifs-read-all'() {
    await api('/api/v3/notifications/read', { all: true });
    S.unreadCount = 0;
    await openNotifsModal();
    document.querySelector('.notif-dot')?.remove();
  },
  async 'notif-go'(el) {
    await api('/api/v3/notifications/read', { id: Number(el.dataset.id) }).catch(() => {});
    S.unreadCount = Math.max(0, S.unreadCount - 1);
    modalRoot.innerHTML = '';
  },
});
