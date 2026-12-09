// PB 메이커 V2 · 업무 도구형 UI
// 화면: 평가할 안건(#/board) → 안건 검토(#/review/:id) · PB 의견 비교(#/compare) · 제안 기준(#/guidelines) · 변경 이력(#/history) · 제안 개선 관리(#/improve) · 데이터 관리(#/data) · 보관함(#/archive)

// ---------- 공통 ----------
class Raw { constructor(s) { this.s = s; } }
// 게임 컨셉 용어가 남은 기존 데이터도 화면에는 업무 용어로 보인다.
export const T = (s) => String(s).replace(/수습 ?PB ?새봄/g, 'AI PB').replace(/수습 ?PB/g, 'AI PB').replace(/새봄/g, 'AI PB').replace(/선배 ?PB/g, 'PB');
const esc = (s) => T(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ren = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(ren).join('') : v == null || v === false ? '' : esc(v));
const html = (s, ...v) => new Raw(s.reduce((o, c, i) => o + c + (i < v.length ? ren(v[i]) : ''), ''));
const raw = (s) => new Raw(s);
const attr = (on, name) => raw(on ? name : '');

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 환경 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 저장 불가 환경 */ } },
};

// 디자인 선택: v2(mp008, 기본) · v1(prev). 사용자별로 브라우저에 기억.
const THEMES = [['prev', 'v1'], ['mp008', 'v2']];
const curTheme = () => (store.get('pb_theme') === 'prev' ? 'prev' : 'mp008');
document.documentElement.dataset.theme = curTheme();
function themePick() {
  const t = curTheme();
  return html`<label class="theme-pick"><span>디자인</span><select class="select" data-ch="theme" aria-label="디자인 선택">${THEMES.map(([k, l]) => html`<option value="${k}" ${attr(t === k, 'selected')}>${l}</option>`)}</select></label>`;
}
const S = { imp: { tab: 'review', fb: 'all', pf: 'all', cols: { pending: true }, d: null, open: {}, edits: {}, editOpen: {} }, lastFocus: null, token: store.get('pb_token'), me: null, meta: null, board: null, navOrder: [], filters: { q: '', cat: 'all', sort: 'default', more: { todo: false, done: false } }, R: null, history: null, assets: null };
const app = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');

function openModal(markup) {
  if (!modalRoot.innerHTML) S.lastFocus = document.activeElement;
  modalRoot.innerHTML = markup;
  app.inert = true;
}
function closeModal() {
  if (!modalRoot.innerHTML && !app.inert) return;
  modalRoot.innerHTML = '';
  app.inert = false;
  if (S.lastFocus && document.contains(S.lastFocus)) S.lastFocus.focus();
  S.lastFocus = null;
}

async function api(path, body, opts = {}) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(S.token ? { authorization: `Bearer ${S.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    keepalive: !!opts.keepalive,
  });
  const data = await res.json().catch(() => ({}));
  // 서버가 알려 준 오류(잘못된 비밀번호, 빈칸 등)는 안내만 하고 콘솔 오류로 남기지 않는다.
  const fail = (msg) => Object.assign(new Error(msg), { handled: true, status: res.status });
  if (res.status === 401) {
    logout();
    throw fail(data.error || '세션 만료. 다시 입장하십시오.');
  }
  if (!res.ok) throw fail(data.error || '요청에 실패했습니다');
  return data;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = T(msg);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
const guard = (fn) => async (...a) => {
  try {
    return await fn(...a);
  } catch (e) {
    toast(e.message);
    if (!e.handled) console.error(e);
  }
};

function logout() {
  S.token = null;
  S.me = null;
  S.board = null;
  store.del('pb_token');
  renderLogin();
}

const ICON = {
  lock: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>'),
  search: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5D6471" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>'),
  prev: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>'),
  next: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>'),
  fold: raw('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 6l6 6-6 6"></path><path d="M5 6l6 6-6 6"></path></svg>'),
  unfold: raw('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6l-6 6 6 6"></path><path d="M19 6l-6 6 6 6"></path></svg>'),
  chevron: raw('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5D6471" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>'),
  check: raw('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"></path></svg>'),
  chat: raw('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"></path></svg>'),
};

const fmtNum = (v) => (typeof v === 'number' ? v.toLocaleString('ko-KR') : v);
const fmtVal = (t) => `${fmtNum(t.value)}${t.unit || ''}`;
const signed = (v) => `${v > 0 ? '+' : ''}${v}%`;
const pctCls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const fmtTime = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const isTemp = (basis) => /임시값/.test(basis || '');

// ---------- 공통 헤더 ----------
const MENU = [['board', '평가할 안건'], ['compare', 'PB 의견 비교'], ['guidelines', '제안 기준'], ['history', '변경 이력']];
function header(active) {
  return html`<header class="gnb">
    <a class="logo" href="#/board" aria-label="PB maker 홈">PB maker</a>
    <nav aria-label="주 메뉴">
      ${MENU.map(([k, l]) => html`<a href="#/${k}" ${attr(active === k, 'aria-current="page"')}>${l}</a>`)}
      <a href="#/improve" class="lock" ${attr(active === 'improve', 'aria-current="page"')}>${ICON.lock}제안 개선 관리<span class="sr-only"> (관리자 전용)</span></a>
      <a href="#/data" class="lock" ${attr(active === 'data', 'aria-current="page"')}>${ICON.lock}데이터 관리<span class="sr-only"> (관리자 전용)</span></a>
    </nav>
    <div class="who">${themePick()}<b>${S.me.name} PB</b><button type="button" class="btn-round" data-act="logout">로그아웃</button></div>
  </header>`;
}
function page(active, body, cls = 'page-scroll') {
  app.innerHTML = html`<div class="${cls}">${header(active)}<main class="main" id="main">${body}</main></div>`.s;
}

// ---------- 로그인 ----------
function renderLogin() {
  modalRoot.innerHTML = '';
  app.innerHTML = html`<div class="login"><div class="card">
    <span class="logo">PB maker</span>
    <h1>AI PB 제안 평가 및 제안 기준 관리</h1>
    <p>처음 입장할 때 정한 비밀번호로 다음부터 본인을 확인합니다.</p>
    <form id="login">
      <label class="lbl"><span>PB 이름</span><input class="input" name="name" required maxlength="30" autocomplete="username"></label>
      <label class="lbl"><span>비밀번호</span><input class="input" name="password" type="password" required minlength="4" maxlength="100" autocomplete="current-password"></label>
      <label class="lbl" id="access-field" hidden><span>입장 코드</span><input class="input" name="accessCode" type="password" autocomplete="off"></label>
      <label class="lbl"><span>지점 <span class="n">선택</span></span><input class="input" name="branch" maxlength="30" autocomplete="off"></label>
      <details><summary>관리자로 입장</summary>
        <label class="lbl" style="margin-top:6px"><span>관리자 코드</span><input class="input" name="adminCode" type="password" autocomplete="off"></label>
      </details>
      <button class="submit" type="submit">입장</button>
    </form>
    <div class="login-foot">${themePick()}</div>
  </div></div>`.s;
  fetch('/api/meta').then((r) => r.json()).then((meta) => {
    document.getElementById('access-field')?.toggleAttribute('hidden', !meta.accessRequired);
  }).catch(() => {});
  document.getElementById('login').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await api('/api/login', { name: f.get('name'), password: f.get('password'), accessCode: f.get('accessCode') || undefined, branch: f.get('branch'), adminCode: f.get('adminCode') || undefined });
    S.token = r.token;
    S.me = r.me;
    store.set('pb_token', r.token);
    if (!location.hash || location.hash === '#/') location.hash = '#/board';
    route();
  }));
}

// ---------- 화면 1: 평가할 안건 ----------
const LIMIT = { todo: 16, done: 12 };
const rank = (k) => (k.priority ? 0 : k.drafting ? 1 : 2);
function ordered(list, sort) {
  return list.map((k, i) => ({ k, i })).sort((a, b) => {
    if (sort === 'pb' && b.k.responders !== a.k.responders) return b.k.responders - a.k.responders;
    return rank(a.k) - rank(b.k) || a.i - b.i;
  }).map((x) => x.k);
}
// 이전/다음 안건은 목록을 불러온 시점의 미평가 순서를 따른다. 제출해도 순서가 흔들리지 않는다.
const navOrderOf = (b) => [...ordered(b.cases.filter((k) => k.status === 'todo'), 'default'), ...ordered(b.cases.filter((k) => k.status === 'done'), 'default')].map((k) => k.id);

async function viewBoard() {
  const b = await api('/api/v2/board');
  S.board = b;
  S.navOrder = navOrderOf(b);
  const f = S.filters;
  page('board', html`<div class="board-wrap">
    <header class="board-head">
      <h1>${S.me.name} PB님, 평가할 안건입니다</h1>
      <p>AI PB의 판단과 제안을 평가하십시오. 평가 결과는 관리자 검토 후 제안 기준에 반영됩니다.</p>
    </header>
    <section class="board-sec" aria-label="평가할 안건">
      <div class="toolbar">
        <label class="tool search">${ICON.search}<span class="sr-only">안건 검색</span><input type="search" id="q" data-in="q" value="${f.q}" placeholder="안건·고객·규칙 ID 검색"></label>
        <label class="tool"><span class="tl">대분류</span><select id="cat" data-ch="cat">
          <option value="all">전체</option>
          ${Object.entries(b.categories).map(([c, l]) => html`<option value="${c}" ${attr(f.cat === c, 'selected')}>${c}. ${l}</option>`)}
        </select></label>
        <label class="tool"><span class="tl">정렬</span><select id="sort" data-ch="sort">
          <option value="default" ${attr(f.sort === 'default', 'selected')}>기본순</option>
          <option value="pb" ${attr(f.sort === 'pb', 'selected')}>PB 응답 많은 순</option>
        </select></label>
      </div>
      <div class="columns" id="columns">${raw(boardColumns())}</div>
      <div class="board-foot">
        <span>평가 제출 시 평가 완료로 이동. 열람만으로는 상태 변경 없음.</span>
        <a href="#/archive">보관함 열기 (이전 종합 점검 ${b.archive.scenarios}개)</a>
      </div>
    </section>
  </div>`, 'page-fixed board');
}

function boardColumns() {
  const b = S.board;
  const f = S.filters;
  const q = f.q.trim().toLowerCase();
  const match = (k) => (f.cat === 'all' || k.category === f.cat) && (!q || [k.id, k.title, k.desc, k.client, ...(k.ruleIds || [])].join(' ').toLowerCase().includes(q));
  const todo = ordered(b.cases.filter((k) => k.status === 'todo' && match(k)), f.sort);
  const done = ordered(b.cases.filter((k) => k.status === 'done' && match(k)), f.sort);
  const item = (k, isDone) => html`<li><a class="item" href="${isDone ? `#/compare/${encodeURIComponent(k.id)}` : `#/review/${encodeURIComponent(k.id)}`}">
    <div class="top">${k.priority && !isDone ? html`<span class="badge prio">우선</span>` : ''}${k.drafting ? html`<span class="badge draft">작성 중</span>` : ''}<span class="cl">${k.client}</span></div>
    <h3>${k.title}</h3>
    <p class="desc">${k.desc}</p>
    <div class="meta"><span>${k.category}. ${k.categoryLabel}<span class="sep" aria-hidden="true">|</span>${k.natureLabel}</span><span class="r">${isDone ? `PB ${k.responders}명 · 일치 ${k.agree ?? 0}%` : `PB 응답 ${k.responders}명`}</span></div>
  </a></li>`;
  const col = (key, label, hint, list, isDone) => {
    const shown = f.more[key] ? list : list.slice(0, LIMIT[key]);
    const rest = list.length - shown.length;
    return html`<section class="card col" aria-label="${label}">
      <div class="col-head"><div class="t"><span class="dot ${isDone ? 'green' : ''}" aria-hidden="true"></span><h2>${label}</h2><span class="count ${isDone ? 'green' : ''}">${list.length}</span></div><p>${hint}</p></div>
      <ul class="col-list ${isDone ? 'c1' : 'c2'}" tabindex="0" aria-label="${label} 안건 목록">
        ${shown.map((k) => item(k, isDone))}
        ${list.length ? '' : html`<li class="full empty">${isDone ? '제출한 평가 없음' : q || f.cat !== 'all' ? '조건에 맞는 안건 없음' : '모든 안건 평가 완료'}</li>`}
        ${rest > 0 ? html`<li class="full more"><button type="button" data-act="more" data-col="${key}">나머지 ${rest}건 더 보기</button></li>` : ''}
      </ul>
    </section>`;
  };
  return html`${col('todo', '미평가', '평가 제출 전 안건. 미제출 평가서는 작성 중으로 표시.', todo, false)}${col('done', '평가 완료', '다른 PB 의견 비교 가능', done, true)}`.s;
}
const refreshColumns = () => {
  const el = document.getElementById('columns');
  if (el) el.innerHTML = boardColumns();
};

// ---------- 화면 2: 안건 검토 ----------
const ALERTS = [['right', '적절한 시점'], ['late', '조기 알림 필요'], ['noise', '알릴 필요 없음']];
const PRIOS = ['상', '중', '하'];
const DIRS = [[-1, '더 낮게'], [0, '적절'], [1, '더 높게']];
const SCORES = [['client', '고객 판단'], ['fit', '제안 적합성'], ['product', '상품 선정'], ['risk', '리스크·고지']];
const R_IND = ['코스피', '미국 증시', '기준금리', '원/달러 환율', '유가', '금 시세'];
const R_DIR = ['오르면', '내리면', '급변하면'];
const R_ACT = ['보유 고객에게 알림', '비중 점검 제안', '신규 매수 검토', '매도·축소 검토'];
const TEND = [
  ['act', '활동 적극성', ['훨씬 신중', '신중', '적절', '적극', '훨씬 적극']],
  ['bold', '투자 과감성', ['훨씬 보수', '보수', '적절', '과감', '훨씬 과감']],
];
const SUGGEST = ['더 보수적으로', '더 적극적으로', '확인 질문부터', '지금은 보류', 'No Action이 맞다', '고객 상황을 놓쳤다'];
const ruleText = (r) => `${r.ind || '[시황]'} ${r.val.trim() ? `${r.val.trim()} 이상 ` : ''}${r.dir || '[움직임]'} → ${r.prod.trim() || '[상품]'} · ${r.act || '[할 일]'}`;
const ruleReady = (r) => !!(r.ind && r.dir && r.prod.trim() && r.act);
const isNum = (v) => String(v ?? '').trim() !== '' && Number.isFinite(Number(String(v).replace(/[,\s]/g, '')));

function emptyForm(ths) {
  return {
    prio: null, alert: null, th: Object.fromEntries(ths.map((t) => [t.id, { dir: null, value: '' }])), scores: { client: 0, fit: 0, product: 0, risk: 0 }, reason: '',
    rule: { ind: null, val: '', dir: null, prod: '', act: null, why: '' }, rules: [],
    action: null, exec: null, timing: null, rejected: [], missing: '', act: 0, bold: 0, principle: '',
  };
}
function mergeForm(base, saved) {
  if (!saved || typeof saved !== 'object') return base;
  const out = { ...base, ...saved };
  out.th = { ...base.th };
  for (const id of Object.keys(base.th)) if (saved.th?.[id]) out.th[id] = { dir: saved.th[id].dir ?? null, value: String(saved.th[id].value ?? '') };
  out.scores = { ...base.scores, ...(saved.scores || {}) };
  out.rule = { ...base.rule, ...(saved.rule || {}) };
  out.rules = Array.isArray(saved.rules) ? saved.rules : [];
  out.rejected = Array.isArray(saved.rejected) ? saved.rejected : [];
  for (const k of ['reason', 'missing', 'principle']) out[k] = String(out[k] ?? '');
  return out;
}

const thresholdsOf = (R) => R.d.session.baseline.situation?.thresholds || [];
function progress(R) {
  const f = R.form;
  const thOk = thresholdsOf(R).every((t) => {
    const v = f.th[t.id];
    return v && v.dir != null && (v.dir === 0 || isNum(v.value));
  });
  const scOk = SCORES.every(([id]) => f.scores[id] > 0);
  return (f.prio ? 1 : 0) + (f.alert ? 1 : 0) + (thOk ? 1 : 0) + (scOk ? 1 : 0) + (f.reason.trim() ? 1 : 0);
}
function missingLabel(R) {
  const f = R.form;
  if (!f.prio) return '우선순위';
  if (!f.alert) return '알림 시점';
  const t = thresholdsOf(R).find((x) => { const v = f.th[x.id]; return !v || v.dir == null || (v.dir !== 0 && !isNum(v.value)); });
  if (t) return `${t.id} 기준 수치`;
  if (!SCORES.every(([id]) => f.scores[id] > 0)) return '영역별 점수';
  return '평가 근거';
}
const hasContent = (f) => !!(f.prio || f.alert || Object.values(f.th).some((v) => v.dir != null || v.value) || Object.values(f.scores).some((v) => v > 0) || f.reason.trim()
  || f.rules.length || f.rule.ind || f.rule.dir || f.rule.act || f.rule.prod.trim() || f.rule.val.trim() || f.rule.why.trim()
  || f.action || f.exec || f.timing || f.rejected.length || f.missing.trim() || f.act || f.bold || f.principle.trim());

async function viewReview(caseId) {
  await flushDraft();
  const d = await api('/api/v2/review', { caseId });
  if (!S.board) {
    try {
      S.board = await api('/api/v2/board');
      S.navOrder = navOrderOf(S.board);
    } catch { /* 목록 없이도 검토는 할 수 있다 */ }
  }
  const submitted = d.session.status === 'submitted';
  const ths = d.session.baseline.situation?.thresholds || [];
  S.R = {
    caseId: d.session.caseId, d, submitted, status: d.status, panelOpen: S.R?.panelOpen ?? true, mode: 'eval',
    form: mergeForm(emptyForm(ths), submitted ? d.submittedForm : d.draft), legacySubmit: submitted && !d.submittedForm,
    open: { basic: true, rules: false, mine: false, polish: false }, chatDraft: '', log: d.reviseLog || [], sending: false,
    proposal: d.session.proposal, rev: d.revision,
    pbPreviewOn: false, pbPreview: null, pbPreviewLoading: false, fbc: null, fbcOpen: false,
  };
  renderReview();
  const R = S.R;
  api(`/api/v2/review/${encodeURIComponent(R.caseId)}/feedback-changes`).then((fbc) => {
    if (S.R !== R) return;
    R.fbc = fbc;
    rerenderProposal();
  }).catch(() => { /* 바뀐 점을 못 불러와도 검토는 할 수 있다 */ });
}

function statusBadge(R) {
  if (R.submitted || R.status === 'done') return html`<span class="badge done" id="rv-status">평가 완료</span>`;
  if (hasContent(R.form)) return html`<span class="badge draft" id="rv-status">작성 중</span>`;
  return html`<span class="badge todo" id="rv-status">미평가</span>`;
}

function caseNav(R) {
  const order = S.navOrder;
  const i = order.indexOf(R.caseId);
  const prev = i > 0 ? order[i - 1] : null;
  const next = i >= 0 && i < order.length - 1 ? order[i + 1] : null;
  const link = (id, cls, label, icon) => (id
    ? html`<a class="${cls}" href="#/review/${encodeURIComponent(id)}">${cls === 'next' ? '' : icon}${label}${cls === 'next' ? icon : ''}</a>`
    : html`<a class="${cls}" aria-disabled="true" role="link">${cls === 'next' ? '' : icon}${label}${cls === 'next' ? icon : ''}</a>`);
  return html`<nav class="case-nav" aria-label="안건 이동">${link(prev, 'prev', '이전 안건', ICON.prev)}${link(next, 'next', '다음 안건', ICON.next)}</nav>`;
}

function renderReview() {
  const R = S.R;
  const s = R.d.session;
  const k = s.case;
  page('board', html`
    <header class="rv-head">
      <div class="l">
        <h1>${k.title}</h1>
        <p class="desc">${k.trigger}</p>
        <div class="cat"><span>${k.category}. ${k.categoryLabel}<span class="sep" aria-hidden="true">|</span>${k.natureLabel || ''}</span>${statusBadge(R)}</div>
      </div>
      ${caseNav(R)}
    </header>
    <div class="rv-body">
      <div class="rv-left">
        ${stripCard(R.d.strip)}
        <div class="docs">${situationDoc(R)}<div id="prop-slot" style="display:contents">${proposalDoc(R)}</div></div>
      </div>
      <div id="panel-slot" style="display:contents">${panelHtml(R)}</div>
    </div>`, 'page-fixed review');
}

function stripCard(st) {
  return html`<div class="card strip" aria-label="고객 요약">
    <div class="who"><strong>${st.name}</strong>${st.desc ? html`<span>${st.desc}</span>` : ''}</div>
    ${st.facts.length ? html`<span class="vbar" aria-hidden="true"></span><dl>${st.facts.map(([dt, dd]) => html`<div><dt>${dt}</dt><dd>${dd}</dd></div>`)}</dl>` : ''}
  </div>`;
}

const none = (v) => (v == null || v === '' ? html`<dd class="none">정보 없음</dd>` : html`<dd>${v}</dd>`);

function situationDoc(R) {
  const s = R.d.session;
  const k = s.case;
  const st = s.baseline.situation || {};
  const facts = k.situation?.length ? k.situation : [k.trigger];
  const c = s.client;
  return html`<section class="card doc" aria-label="고객 상황" tabindex="0">
    <span class="pill-label">고객 상황</span>
    <div class="blk g16"><h2>고객 현황</h2><ul class="facts">${facts.map((x) => html`<li>${x}</li>`)}</ul></div>
    ${st.thresholds?.length ? html`<div class="blk g10">
      <div style="display:flex;align-items:center;gap:8px"><h3 style="font-size:16px">적용한 기준값</h3>${st.fired ? html`<span class="badge sm done">기준 충족</span>` : html`<span class="badge sm todo">기준 미달</span>`}</div>
      <div class="tbl-wrap"><table class="tbl" style="min-width:520px"><thead><tr><th scope="col" style="width:56px">ID</th><th scope="col">기준 항목</th><th scope="col" class="num">현재 값</th><th scope="col" class="last-l">근거</th></tr></thead><tbody>
        ${st.thresholds.map((t) => html`<tr><td class="s" style="font-size:14px">${t.id}</td><td>${t.label}</td><td class="num b">${fmtVal(t)}</td><td class="last-l c374">${isTemp(t.basis) ? html`<span class="badge sm prio">임시값 · 의견 필요</span>` : t.basis || ''}</td></tr>`)}
      </tbody></table></div>
      ${st.thresholds.some((t) => isTemp(t.basis)) ? html`<p class="help">임시값: 현업 원문에 수치가 없어 임시로 정한 값. 평가서에서 적정 여부를 평가하십시오.</p>` : ''}
    </div>` : ''}
    ${s.market ? marketBlock(R) : ''}
    ${s.targets?.length ? targetsBlock(s.targets) : ''}
    ${c ? clientBlock(R, c) : ''}
  </section>`;
}

function marketBlock(R) {
  const m = R.d.session.market;
  const view = R.proposal.marketRead || m.aiView || {};
  return html`<div class="hr"></div><div class="blk g16">
    <h2>시장 상황 <span class="sub">${m.name}</span></h2>
    <div class="grey"><span class="k">AI PB의 시장 판단</span><span class="v">${view.summary || m.summary}</span>
      ${view.points?.length ? html`<ul class="plain" style="margin-top:4px">${view.points.map((p) => html`<li>${p}</li>`)}</ul>` : ''}</div>
    <p style="margin:0;font-size:14px;line-height:1.6">${m.summary}</p>
    ${(m.sections || []).slice(0, 2).map((sec) => html`<div class="blk"><h3 class="h14">${sec.title}</h3><div class="tbl-wrap"><table class="tbl"><tbody>
      ${sec.rows.map((r) => html`<tr><td>${r.label}</td><td class="num b">${r.value}</td><td class="num ${/^[-−]/.test(String(r.change)) ? 'down' : /^\+/.test(String(r.change)) ? 'up' : ''}">${r.change}</td></tr>`)}
    </tbody></table></div></div>`)}
  </div>`;
}

function targetsBlock(targets) {
  return html`<div class="hr"></div><div class="blk g16"><h2>대상 고객 <span class="sub">${targets.length}명</span></h2>
    ${targets.map((c) => html`<div class="grey"><span class="k">${c.name} 고객 · ${c.familiarityLabel || ''}</span>
      <span class="v">${c.tagline}${c.riskLabel ? ` · ${c.riskLabel}` : ''}</span>
      ${c.holdings?.length ? html`<span class="v" style="color:var(--sub)">${c.holdings.slice(0, 4).map((h) => `${h.name} ${h.weight}%`).join(' · ')}</span>` : ''}</div>`)}
  </div>`;
}

function clientBlock(R, c) {
  const p = c.profile || {};
  const cr = R.proposal.clientRead || {};
  return html`<div class="hr"></div><div class="blk g18">
    <h2>${c.name} 고객 <span class="sub">${c.familiarityLabel || ''}</span></h2>
    ${cr.summary ? html`<div class="grey"><span class="k">AI PB의 고객 판단</span><span class="v">${cr.summary}</span></div>` : ''}
    <div class="info">
      <div><span class="h14">기본 정보</span><dl class="kv">
        <dt>나이·성별</dt><dd>${p.age ? `${p.age}세` : p.ageHint || '정보 없음'} / ${p.gender || '정보 없음'}</dd>
        <dt>직업</dt>${none(p.job)}<dt>연소득</dt>${none(p.income)}<dt>가족</dt>${none(p.family)}
        <dt>투자성향</dt>${none(c.riskLabel)}<dt>자산</dt>${none(c.assetsNote)}<dt>기대 방향</dt>${none(c.goal)}<dt>기대 수준</dt>${none(c.expectation)}
      </dl></div>
      <div>
        <div class="blk"><h3 class="h14">금융 이벤트</h3>${c.events?.length ? c.events.map((e) => html`<p style="margin:0;font-size:14px"><strong>${e.when}</strong> ${e.title}${e.amount ? ` · ${e.amount}` : ''}</p>`) : html`<p class="help" style="font-size:14px">파악된 이벤트 없음</p>`}</div>
        <div class="blk"><h3 class="h14">우려 · 기대 · 관심</h3><dl class="kv k64">
          <dt>우려</dt>${none(c.concerns?.join(' / '))}<dt>기대</dt>${none(c.hopes?.join(' / '))}<dt>최근 관심</dt>${none(c.interests?.join(' / '))}
        </dl></div>
      </div>
    </div>
    <div class="blk"><h3 class="h14">보유 상품</h3>
      ${c.holdings?.length ? html`<div class="tbl-wrap"><table class="tbl" style="min-width:520px"><thead><tr><th scope="col">상품</th><th scope="col" class="num">비중</th><th scope="col" class="num">평가손익</th><th scope="col" class="last-l">메모</th></tr></thead><tbody>
        ${c.holdings.map((h) => html`<tr><td>${h.name}</td><td class="num">${h.weight}%</td><td class="num ${pctCls(h.currentReturn)}">${signed(h.currentReturn)}</td><td class="last-l c374">${h.note || ''}</td></tr>`)}
      </tbody></table></div>` : html`<p class="help" style="font-size:14px">당사 보유 내역 없음</p>`}
    </div>
    <div class="blk" style="gap:6px"><h3 class="h14">상담 메모</h3>
      ${c.notes?.length ? c.notes.map((n) => html`<p style="margin:0;font-size:14px;line-height:1.6">${n.date} · ${n.text}</p>`) : html`<p class="help" style="font-size:14px">상담 메모 없음</p>`}
    </div>
  </div>`;
}

const SIDE = { buy: '매수·운용', reduce: '축소', inform: '안내' };
function tableBlock(t) {
  if (!t || !t.rows?.length) return '';
  return html`<div class="blk"><h3>${t.title}</h3><div class="tbl-wrap"><table class="tbl"><thead><tr>${t.columns.map((c) => html`<th scope="col">${c}</th>`)}</tr></thead><tbody>${t.rows.map((r) => html`<tr>${r.map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody></table></div></div>`;
}
// ---------- 제안서 바뀌기 전·후 비교 (안건 검토·제안 개선 관리 공용) ----------
const ST_TAG = { added: ['추가', 'add'], removed: ['빠짐', 'del'] };
function compareView(cmp, { before = '바뀌기 전', after = '바뀐 뒤' } = {}) {
  if (!cmp) return '';
  const changedF = cmp.fields.filter((f) => f.changed);
  const sameF = cmp.fields.filter((f) => !f.changed);
  const changedL = cmp.lists.filter((l) => l.changed);
  const sameL = cmp.lists.filter((l) => !l.changed);
  const row = (r) => html`<li class="cv-${r.st}">${ST_TAG[r.st] ? html`<span class="cv-tag ${ST_TAG[r.st][1]}">${ST_TAG[r.st][0]}</span>` : ''}<span class="cv-t">${r.text}</span></li>`;
  const col = (l, side) => {
    const rows = l.rows.filter((r) => (side === 'before' ? r.st !== 'added' : r.st !== 'removed'));
    return html`<ul class="cv-list">${rows.length ? rows.map(row) : html`<li class="cv-empty">없음</li>`}</ul>`;
  };
  return html`<div class="cv">
    ${changedF.length ? html`<div class="cv-fields">${changedF.map((f) => html`<div class="cv-field"><span class="k">${f.label}</span><span class="from">${f.from}</span><span class="arr" aria-label="에서">→</span><span class="to">${f.to}</span></div>`)}</div>` : ''}
    ${sameF.length ? html`<p class="cv-same">변경 없음: ${sameF.map((f) => `${f.label} ${f.to}`).join(' · ')}</p>` : ''}
    ${changedL.length ? html`<div class="cv-grid"><div class="cv-h">${before}</div><div class="cv-h after">${after}</div>
      ${changedL.map((l) => html`<div class="cv-sec">${l.label}</div><div class="cv-sec">${l.label}</div><div>${col(l, 'before')}</div><div>${col(l, 'after')}</div>`)}</div>` : ''}
    ${sameL.length ? html`<p class="cv-same">그대로인 부분: ${sameL.map((l) => `${l.label} ${l.rows.length}개`).join(' · ')}</p>` : ''}
    ${!changedF.length && !changedL.length ? html`<p class="cv-same">변경 내용 없음</p>` : ''}
  </div>`;
}

// 안건 검토: 이 안건의 제안이 PB 피드백으로 어떻게 바뀌었는지
function feedbackCallout(R) {
  const f = R.fbc;
  if (!f) return '';
  if (!f.items.length) return html`<div class="fbc none"><span class="fbc-ic" aria-hidden="true">i</span><span>이 안건에 반영된 PB 피드백 없음. 제출된 평가는 관리자 검토 후 제안 기준에 반영됩니다.</span></div>`;
  const old = f.sessionVersion && f.version && f.sessionVersion !== f.version;
  return html`<div class="fbc">
    <div class="fbc-head"><span class="fbc-ic" aria-hidden="true">↻</span><b>PB 피드백으로 바뀐 제안 ${f.items.length}건</b><span class="muted small">회사정책 v${f.version} 기준</span>
      <button type="button" class="btn sm" data-act="fbc-toggle" aria-expanded="${String(!!R.fbcOpen)}" aria-controls="fbc-body">${R.fbcOpen ? '접기' : '변경 내용 보기'}</button></div>
    ${old ? html`<p class="small" style="margin:0">이 제안서의 작성 기준: v${f.sessionVersion}. 아래는 현재 기준(v${f.version})의 변경 사항입니다.</p>` : ''}
    <div id="fbc-body" ${attr(!R.fbcOpen, 'hidden')}>
      <ol class="fbc-list">${f.items.map((x) => html`<li><div class="fbc-why"><span class="badge xs done">v${x.version}</span> <span class="badge xs todo">${x.category}</span> ${x.text}</div>
        <ul class="fbc-chg">${x.lines.map((l) => html`<li>${l}</li>`)}</ul>
        <div class="fbc-ev">근거: ${x.evidence || '-'}${x.feedbackCount ? ` · PB 평가 ${x.feedbackCount}건` : ''}</div>
        ${x.quotes.length ? html`<div class="fbc-ev">${x.quotes.map((q) => html`<div>“${q}”</div>`)}</div>` : ''}</li>`)}</ol>
      <button type="button" class="btn sm primary" data-act="fbc-compare">피드백 반영 전후 비교</button>
    </div>
  </div>`;
}
function openFeedbackCompare() {
  const f = S.R?.fbc;
  if (!f) return;
  openModal(html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="m-title"><div class="card modal wide">
    <h2 id="m-title">PB 피드백 반영 전후 제안 비교</h2>
    <p class="help" style="margin:0">비교 기준: 회사정책 v${f.version}에서 피드백 반영 항목 ${f.items.length}개를 제외한 제안. <span class="cv-tag add">추가</span> 피드백으로 추가된 내용, <span class="cv-tag del">빠짐</span> 피드백으로 제외된 내용.</p>
    ${compareView(f.compare, { before: '피드백 반영 전', after: '현재 제안' })}
    <div class="acts"><button type="button" class="btn" data-act="close-modal">닫기</button></div>
  </div></div>`.s);
  modalRoot.querySelector('[data-act="close-modal"]')?.focus();
}

function proposalDoc(R) {
  const preview = R.pbPreviewOn && R.pbPreview;
  const p = preview ? R.pbPreview.proposal : R.proposal;
  const pbCount = R.d.pbProfile?.count || 0;
  // 피드백으로 새로 들어간 내용에는 표시를 붙인다.
  const added = new Set(preview || !R.fbc ? [] : R.fbc.compare.lists.flatMap((l) => l.rows.filter((r) => r.st === 'added').map((r) => r.text)));
  const fbTag = (t) => (added.has(t) ? html` <span class="fb-tag" title="PB 피드백으로 추가된 내용">피드백 반영</span>` : '');
  const list = (title, arr, ordered = false) => (arr?.length ? html`<div class="blk"><h3>${title}</h3>${raw(ordered ? '<ol class="plain">' : '<ul class="plain">')}${arr.map((x) => html`<li>${x.text ?? x}${fbTag(x.text ?? x)}</li>`)}${raw(ordered ? '</ol>' : '</ul>')}</div>` : '');
  return html`<section class="card doc prop" id="prop-doc" aria-label="AI 제안서" tabindex="0">
    <div class="prop-top">
      <div class="prop-tags"><span class="pill-label green">AI 제안서</span>${!preview && R.rev > 1 ? html`<span class="badge sm draft">수정본 v${R.rev}</span>` : ''}</div>
      <button type="button" class="chip pv-toggle" id="pb-preview-toggle" data-act="toggle-pb-preview" aria-pressed="${String(!!R.pbPreviewOn)}" ${attr(R.pbPreviewLoading, 'disabled')}>${R.pbPreviewLoading ? '미리보기 불러오는 중…' : `내 취향 미리보기${pbCount ? ` (${pbCount})` : ''}`}</button>
    </div>
    <h2>AI PB 제안</h2>
    ${preview ? '' : feedbackCallout(R)}
    ${preview ? html`<div class="grey pv-banner"><span class="k">내 PB 취향 적용 미리보기 ${R.pbPreview.pbVersion ? `· v${R.pbPreview.pbVersion} (${R.pbPreview.pbItemCount}개 기준)` : '· 등록된 기준 없음'}</span>
      <span class="v">${R.pbPreview.pbItemCount ? '개인 기준 적용 참고안. 평가는 회사정책 기준안으로 기록됩니다.' : '자동 반영된 개인 기준 없음. 회사정책 기준안과 동일.'}</span>
      ${R.pbPreview.appliedPbRules?.length || R.pbPreview.appliedMemories?.length ? html`<ul class="plain" style="margin-top:4px">${R.pbPreview.appliedPbRules.map((x) => html`<li>${x.id}: ${x.text}</li>`)}${R.pbPreview.appliedMemories.map((m) => html`<li>교정 기억: ${m}</li>`)}</ul>` : ''}
    </div>` : ''}
    ${list('제안 이유', p.rationale)}
    ${p.alerts?.length ? html`<div class="alert">${p.alerts.map((a) => html`<div>${a.text}${fbTag(a.text)}</div>`)}</div>` : ''}
    ${list('고객에게 먼저 여쭐 것', p.questions, true)}
    ${list(p.action === 'briefing' ? '브리핑 포인트' : '상담 포인트', p.points)}
    ${tableBlock(p.table)}${tableBlock(p.extraTable)}
    ${p.items?.length ? html`<div class="blk"><h3>대상 상품 ${p.action === 'question' ? html`<span style="font-size:13px;font-weight:500;color:var(--sub)">답변 확인 후 검토</span>` : ''}</h3>
      <div class="tbl-wrap"><table class="tbl" style="min-width:560px"><thead><tr><th scope="col">상품</th><th scope="col">위험등급</th><th scope="col">이유</th></tr></thead><tbody>
        ${p.items.map((i) => html`<tr><td><div class="b">${i.name}${fbTag(i.weightText ? `${i.name} (${i.weightText})` : i.name)}</div><div class="s">${i.typeLabel} · ${SIDE[i.side] || i.side}${i.weightText && i.side !== 'inform' ? ` · ${i.weightText}` : ''}</div></td><td>${i.riskLabel}</td><td class="c374">${i.why}</td></tr>`)}
      </tbody></table></div></div>` : ''}
    ${p.referral ? html`<div class="blk"><h3>전문가 연결</h3><p style="margin:0;font-size:14px;line-height:1.6"><strong>${p.referral.to}</strong> ${p.referral.text}</p></div>` : ''}
    ${p.todos?.length || p.risks?.length ? html`<div class="row2">
      <div><h3>할 일</h3>${p.todos?.length ? p.todos.map((t) => html`<p style="margin:0;font-size:14px;line-height:1.6"><strong>${t.when}</strong> ${t.text}${fbTag(t.text)}</p>`) : html`<p class="help" style="font-size:14px">없음</p>`}</div>
      <div><h3>리스크 고지</h3>${p.risks?.length ? html`<ul class="plain" style="gap:4px">${p.risks.map((r) => html`<li>${r}</li>`)}</ul>` : html`<p class="help" style="font-size:14px">없음</p>`}</div>
    </div>` : ''}
    ${list('보류·제외', p.holds)}
    ${list('고객 정보 기록', p.records)}
    ${p.script ? html`<div class="blk"><h3>고객 대화 예시</h3><p class="script">${p.script}</p></div>` : ''}
  </section>`;
}

// ---------- 평가서 패널 ----------
function panelHtml(R) {
  if (!R.panelOpen) {
    const n = progress(R);
    const label = R.submitted ? '평가서 펼치기, 평가 완료' : `평가서 펼치기, 기본 평가 ${n}/5`;
    return html`<button type="button" class="rail" id="rail" data-act="expand" aria-controls="eval-panel" aria-expanded="false" aria-label="${label}" title="평가서 펼치기">
      <span class="ic" aria-hidden="true">${ICON.unfold}</span><span class="pg" aria-hidden="true" id="rail-pg">${R.submitted ? '완료' : `${n}/5`}</span></button>`;
  }
  return html`<aside id="eval-panel" class="card panel" aria-label="평가">${R.mode === 'chat' ? chatPanel(R) : evalPanel(R)}</aside>`;
}

// 버튼 id는 다시 그린 뒤 포커스를 되돌리는 데 쓴다. 영문 값(제안 형태 등)은 값으로, 한글·기호 값은 순번으로 만들어 화면 안에서 겹치지 않게 한다.
const btnId = (group, v, i) => (/^[a-z_]+$/i.test(String(v)) ? `${group}-${v}` : `${group}-${i}`);
function segBtns(group, opts, cur, dis) {
  return opts.map(([v, l], i) => html`<button type="button" id="${btnId(group, v, i)}" data-act="${group}" data-v="${v}" aria-pressed="${String(cur === v)}" ${attr(dis, 'disabled')}>${l}</button>`);
}
function chipBtns(group, opts, cur, dis, aiMark) {
  return opts.map(([v, l], i) => html`<button type="button" class="chip" id="${btnId(group, v, i)}" data-act="${group}" data-v="${v}" aria-pressed="${String(cur === v)}" ${attr(dis, 'disabled')}>${l}${aiMark === v ? html`<span class="ai-mark">AI PB</span>` : ''}</button>`);
}

function evalPanel(R) {
  const f = R.form;
  const dis = R.submitted;
  const M = S.meta;
  const s = R.d.session;
  const ths = thresholdsOf(R);
  const n = progress(R);
  const comps = [...new Map([...(s.baseline.components || []), ...(R.proposal.components || [])].map((c) => [c.id, c])).values()];
  const sec = (key, title, extra, body) => html`<details data-sec="${key}" ${attr(R.open[key], 'open')}>
    <summary><span>${title} ${extra}</span>${ICON.chevron}</summary><div class="sec">${body}</div></details>`;
  const ready = n === 5;
  return html`
    <div class="panel-head"><h2>평가서</h2><div class="r"><span>PB 응답 ${R.d.responders}명</span>
      <button type="button" class="icon-btn" id="collapse" data-act="collapse" aria-label="평가서 접고 제안서 넓게 보기" aria-controls="eval-panel" aria-expanded="true" title="평가서 접기">${ICON.fold}</button></div></div>
    <div class="panel-body" id="panel-body">
      ${R.legacySubmit ? html`<p class="help" style="padding:12px 20px 0">이전 화면에서 제출한 평가. 제출 내용은 PB 의견 비교에서 확인.</p>` : ''}
      ${sec('basic', '1. 기본 평가', html`<span class="req">필수</span>`, html`
        <fieldset class="fs"><legend class="tight">안건 우선순위</legend>
          <p class="help">PB 투표 결과로 안건 우선순위를 정합니다.</p>
          <div class="seg cols3" role="group" aria-label="안건 우선순위">${segBtns('prio', PRIOS.map((x) => [x, x]), f.prio, dis)}</div></fieldset>
        <fieldset class="fs"><legend>알림 시점이 적절했나요?</legend>
          <div class="chips" role="group" aria-label="알림 시점">${chipBtns('alert', ALERTS, f.alert, dis)}</div></fieldset>
        <div class="fs" role="group" aria-labelledby="th-title"><span class="lg" id="th-title" style="padding:0">아래 기준 수치가 실무에 적절한가요?</span>
          <p class="help">기준 수치의 현업 적합성을 평가하십시오.</p>
          ${ths.length ? ths.map((t) => {
            const v = f.th[t.id] || { dir: null, value: '' };
            return html`<div class="param"><div class="nm"><span class="id">${t.id}</span><span>${t.label}</span><strong>${fmtVal(t)}</strong>${isTemp(t.basis) ? html`<span class="badge xs prio">임시값</span>` : ''}</div>
              <div class="ctl"><div class="seg w76" role="group" aria-label="${t.id} ${t.label} 의견">${DIRS.map(([dv, l], di) => html`<button type="button" id="th-${t.id}-${di}" data-act="th" data-id="${t.id}" data-v="${dv}" aria-pressed="${String(v.dir === dv)}" ${attr(dis, 'disabled')}>${l}</button>`)}</div>
                ${v.dir === -1 || v.dir === 1 ? html`<label class="pv"><span class="sr-only">${t.label} 제안값</span><input type="text" inputmode="decimal" id="thv-${t.id}" data-in="thv" data-id="${t.id}" value="${v.value}" placeholder="제안값" ${attr(dis, 'disabled')}><span>${t.unit || ''}</span></label>` : ''}
              </div></div>`;
          }) : html`<p class="help">평가 대상 기준 수치 없음</p>`}
        </div>
        <fieldset class="fs"><legend>영역별 점수</legend>
          ${SCORES.map(([id, label]) => html`<div class="score-row"><span>${label}</span><div class="stars" role="group" aria-label="${label} 별점">
            ${[1, 2, 3, 4, 5].map((nn) => html`<button type="button" class="star ${f.scores[id] >= nn ? 'on' : ''}" id="star-${id}-${nn}" data-act="star" data-k="${id}" data-v="${nn}" aria-label="${label} ${nn}점" aria-pressed="${String(f.scores[id] === nn)}" ${attr(dis, 'disabled')}>★</button>`)}
          </div></div>`)}</fieldset>
        <label class="lbl"><span class="head">평가 근거</span>
          <textarea class="textarea" rows="4" id="reason" data-in="reason" placeholder="예: 육아휴직 일정부터 확인하고 납입액 조정을 먼저 다뤄야 합니다" ${attr(dis, 'disabled')}>${f.reason}</textarea></label>
      `)}
      ${R.d.showMarketRules ? sec('rules', '2. 시황별 상품 체크 규칙', html`<span class="note" id="rule-count">${f.rules.length ? `규칙 ${f.rules.length}개` : ''}</span>`, rulesSection(R, dis)) : ''}
      ${sec('mine', '3. 내가 제안한다면', '', html`
        <fieldset class="fs" style="gap:10px"><legend>제안 형태 <span class="n">‘AI PB’ 표시가 현재 제안</span></legend>
          ${M.actionGroups.map(([g, ids]) => html`<div class="grp"><span class="gn">${g}</span><div class="chips" role="group" aria-label="${g}">${chipBtns('action', ids.map((id) => [id, M.actions[id]]), f.action, dis, R.proposal.action)}</div></div>`)}
        </fieldset>
        <fieldset class="fs"><legend>처리 방식 <span class="n">에이전트와 PB의 역할</span></legend>
          <div class="chips" role="group" aria-label="처리 방식">${chipBtns('exec', Object.entries(M.executionModes), f.exec, dis)}</div></fieldset>
        <fieldset class="fs"><legend>연락 시점</legend>
          <div class="chips" role="group" aria-label="연락 시점">${chipBtns('timing', Object.entries(M.timings), f.timing, dis)}</div></fieldset>
      `)}
      ${sec('polish', '4. 제안서 다듬기', '', html`
        <fieldset class="fs" style="gap:4px"><legend>빼야 할 요소</legend>
          ${comps.length ? comps.map((c, ci) => html`<label class="chk"><input type="checkbox" id="rej-${ci}" data-ch="reject" value="${c.id}" ${attr(f.rejected.includes(c.id), 'checked')} ${attr(dis, 'disabled')}>${c.kind}: ${c.text}</label>`) : html`<p class="help">제외 가능한 요소 없음</p>`}
        </fieldset>
        <label class="lbl"><span>빠진 것 <span class="n">놓친 질문·자료·할 일</span></span><textarea class="textarea" rows="2" id="missing" data-in="missing" maxlength="500" ${attr(dis, 'disabled')}>${f.missing}</textarea></label>
        ${TEND.map(([key, label, opts]) => html`<fieldset class="fs"><legend>${label} <span class="n">현재 제안 대비</span></legend>
          <div class="seg flex" role="group" aria-label="${label}">${opts.map((l, i) => html`<button type="button" id="${key}-${i}" data-act="tend" data-k="${key}" data-v="${i - 2}" aria-pressed="${String(f[key] === i - 2)}" ${attr(dis, 'disabled')}>${l}</button>`)}</div></fieldset>`)}
        <label class="lbl"><span>일반 원칙으로 남길 내용 <span class="n">비슷한 상황에 늘 적용할 나만의 기준</span></span><textarea class="textarea" rows="2" id="principle" data-in="principle" maxlength="500" ${attr(dis, 'disabled')}>${f.principle}</textarea></label>
      `)}
    </div>
    <div class="panel-foot">
      ${R.submitted
        ? html`<p role="status" class="done-box">${ICON.check}평가 완료</p>`
        : html`<button type="button" class="submit" id="submit-btn" data-act="submit" aria-disabled="${String(!ready)}">평가 제출 <span class="cnt" id="submit-cnt">(기본 평가 ${n}/5)</span></button>`}
      <button type="button" class="chat-btn" id="chat-btn" data-act="open-chat" aria-disabled="${String(!R.submitted)}">${ICON.chat}(선택) AI와 대화하며 제안서 고치기</button>
      <p class="foot-note">${R.submitted ? '평가 완료. 제안서 수정은 선택 사항.' : '2~4번 선택 사항 · 평가 제출 후 AI와 제안서 수정 가능'}</p>
    </div>`;
}

function rulesSection(R, dis) {
  const f = R.form;
  const r = f.rule;
  const ok = ruleReady(r);
  return html`
    <p class="help">“이 시황에서는 이 상품을 점검한다”는 경험을 규칙으로 등록합니다. 등록한 규칙은 AI PB가 모든 PB 제안에 적용합니다.</p>
    <fieldset class="fs"><legend>어떤 시황일 때</legend>
      <div class="chips" role="group" aria-label="시황 지표">${chipBtns('r-ind', R_IND.map((x) => [x, x]), r.ind, dis)}</div>
      <div class="rule-cond">
        <label style="display:flex"><span class="sr-only">변동 폭</span><input class="input" type="text" id="r-val" data-in="r-val" value="${r.val}" placeholder="예: 3%" maxlength="20" ${attr(dis, 'disabled')}></label>
        <div class="seg cols3" role="group" aria-label="움직임">${segBtns('r-dir', R_DIR.map((x) => [x, x]), r.dir, dis)}</div>
      </div></fieldset>
    <label class="lbl"><span>어떤 상품을</span><input class="input" type="text" id="r-prod" data-in="r-prod" value="${r.prod}" placeholder="예: 미국 국채 ETF, 달러 RP" maxlength="100" ${attr(dis, 'disabled')}></label>
    <fieldset class="fs"><legend>처리 방식</legend>
      <div class="chips" role="group" aria-label="할 일">${chipBtns('r-act', R_ACT.map((x) => [x, x]), r.act, dis)}</div></fieldset>
    <label class="lbl"><span>이유 <span class="n">선택</span></span><input class="input" type="text" id="r-why" data-in="r-why" value="${r.why}" placeholder="예: 환차익 실현 시점 누락 위험" maxlength="300" ${attr(dis, 'disabled')}></label>
    <div class="preview"><span class="k">만들어지는 규칙</span><p id="rule-preview" aria-live="polite">${ruleText(r)}</p>
      <button type="button" class="btn outline" id="add-rule" data-act="add-rule" aria-disabled="${String(!ok || dis)}">＋ 규칙 추가</button></div>
    ${f.rules.length ? html`<div class="fs"><span class="lg" style="padding:0">내가 추가한 규칙</span>
      ${f.rules.map((x, i) => html`<div class="rule-card"><div class="tx"><span>${x.text}</span>${x.why ? html`<span class="why">이유: ${x.why}</span>` : ''}<span class="badge xs done">공용 규칙 후보</span></div>
        <button type="button" class="btn sm" id="del-rule-${i}" data-act="del-rule" data-i="${i}" aria-label="규칙 삭제: ${x.text}" ${attr(dis, 'disabled')}>삭제</button></div>`)}
    </div>` : ''}`;
}

function chatPanel(R) {
  const can = !!R.chatDraft.trim() && !R.sending;
  return html`
    <div class="chat-head"><div class="t"><h2>AI와 제안서 고치기</h2><span>평가 완료 · 수정은 선택 사항</span></div>
      <button type="button" class="btn sm" id="back-eval" data-act="back-eval">제출한 평가서 보기</button></div>
    <div class="chat-log" id="chat-log" aria-live="polite">
      <div class="bubble-row"><div class="avatar" aria-hidden="true">PB</div><p class="bubble first">평가 제출 완료. 수정할 부분을 입력하면 왼쪽 AI 제안서에 바로 반영합니다. 수정한 제안은 정답 데이터로 저장됩니다.</p></div>
      ${R.log.map((m) => html`<div class="bubble-row ${m.who === 'me' ? 'me' : ''}"><p class="bubble"><span class="sr-only">${m.who === 'me' ? '나: ' : 'AI PB: '}</span>${m.text}</p></div>`)}
      ${R.sending ? html`<div class="bubble-row"><p class="bubble">제안서 수정 중…</p></div>` : ''}
    </div>
    <div class="chat-foot">
      <div class="chips">${SUGGEST.map((q) => html`<button type="button" class="sugg" data-act="sugg" data-v="${q}">${q}</button>`)}</div>
      <div class="compose"><label><span class="sr-only">수정 요청 내용</span><textarea class="textarea" rows="3" id="chat-draft" data-in="chat" placeholder="예: SK텔레콤은 빼고, 육아휴직 기간 적립 계획을 먼저 여쭤 봐">${R.chatDraft}</textarea></label>
        <button type="button" class="send" id="send-btn" data-act="send" aria-disabled="${String(!can)}">보내기</button></div>
    </div>`;
}

// 패널만 다시 그린다. 스크롤 위치와 키보드 포커스를 그대로 둔다.
function rerenderPanel() {
  const R = S.R;
  const slot = document.getElementById('panel-slot');
  if (!R || !slot) return;
  const body = document.getElementById('panel-body') || document.getElementById('chat-log');
  const scroll = body?.scrollTop;
  const fid = document.activeElement?.id;
  slot.innerHTML = panelHtml(R).s;
  const nb = document.getElementById('panel-body') || document.getElementById('chat-log');
  if (nb && scroll != null && nb.id === body?.id) nb.scrollTop = scroll;
  if (fid) document.getElementById(fid)?.focus({ preventScroll: true });
  refreshStatus();
}
function rerenderProposal() {
  const slot = document.getElementById('prop-slot');
  if (!slot) return;
  const doc = document.getElementById('prop-doc');
  const st = doc?.scrollTop;
  slot.innerHTML = proposalDoc(S.R).s;
  if (st != null) document.getElementById('prop-doc').scrollTop = st;
}
function refreshStatus() {
  const el = document.getElementById('rv-status');
  if (el) el.outerHTML = statusBadge(S.R).s;
}
// 입력창을 다시 그리지 않고 진행 수·미리보기·버튼 상태만 바꾼다.
function refreshLive() {
  const R = S.R;
  const n = progress(R);
  const btn = document.getElementById('submit-btn');
  if (btn) btn.setAttribute('aria-disabled', String(n !== 5));
  const cnt = document.getElementById('submit-cnt');
  if (cnt) cnt.textContent = `(기본 평가 ${n}/5)`;
  const pv = document.getElementById('rule-preview');
  if (pv) pv.textContent = T(ruleText(R.form.rule));
  const add = document.getElementById('add-rule');
  if (add) add.setAttribute('aria-disabled', String(!ruleReady(R.form.rule) || R.submitted));
  const send = document.getElementById('send-btn');
  if (send) send.setAttribute('aria-disabled', String(!R.chatDraft.trim() || R.sending));
  refreshStatus();
}

// ---------- 임시 저장 ----------
let saveTimer = null;
let savePending = null;
function scheduleSave() {
  const R = S.R;
  if (!R || R.submitted) return;
  savePending = { caseId: R.caseId, data: hasContent(R.form) ? R.form : null };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flushDraft(), 700);
}
async function flushDraft() {
  clearTimeout(saveTimer);
  const job = savePending;
  savePending = null;
  if (!job || !S.token) return;
  try {
    const r = await api(`/api/v2/drafts/${encodeURIComponent(job.caseId)}`, { data: job.data }, { keepalive: true });
    const k = S.board?.cases.find((x) => x.id === job.caseId);
    if (k && k.status === 'todo') k.drafting = !!r.drafting;
    if (S.R?.caseId === job.caseId && !S.R.submitted) S.R.status = r.drafting ? 'draft' : 'todo';
  } catch (e) {
    console.error(e);
  }
}
window.addEventListener('pagehide', () => { flushDraft(); });

const formChanged = (redraw = true) => {
  if (redraw) rerenderPanel();
  else refreshLive();
  scheduleSave();
};

async function submitEval() {
  const R = S.R;
  if (R.submitted) return;
  const n = progress(R);
  if (n !== 5) {
    toast(`기본 평가 ${n}/5 · ${missingLabel(R)} 항목을 입력하십시오`);
    return;
  }
  const f = R.form;
  const ths = thresholdsOf(R);
  const res = await api(`/api/v2/sessions/${R.d.session.id}/submit`, {
    priority: f.prio, triggerView: f.alert,
    thresholdViews: Object.fromEntries(ths.map((t) => [t.id, { dir: f.th[t.id].dir, value: f.th[t.id].value }])),
    scores: f.scores, comment: f.reason,
    marketRules: f.rules.map((x) => ({ indicator: x.ind, threshold: x.val, direction: x.dir, product: x.prod, action: x.act, reason: x.why })),
    preferredAction: f.action, execution: f.exec, timing: f.timing, activityDelta: f.act, boldnessDelta: f.bold,
    rejected: f.rejected, missing: f.missing, principle: f.principle, form: f,
  });
  clearTimeout(saveTimer);
  savePending = null;
  R.submitted = true;
  R.status = 'done';
  R.d.responders += 1;
  if (res.autoLearned?.length) {
    R.pbPreview = null;
    R.d.pbProfile = { version: res.autoLearned.at(-1).version, count: (R.d.pbProfile?.count || 0) + res.autoLearned.length };
    rerenderProposal();
  }
  const k = S.board?.cases.find((x) => x.id === R.caseId);
  if (k) Object.assign(k, { status: 'done', drafting: false });
  S.board = null; // 다음에 목록을 열 때 집계를 새로 받는다.
  rerenderPanel();
  toast(res.autoLearned?.length ? `평가 제출 완료. 내 PB 취향 ${res.autoLearned.length}건 자동 반영.` : '평가 제출 완료. 평가 완료로 이동했습니다.');
}

async function sendChat() {
  const R = S.R;
  const text = R.chatDraft.trim();
  if (!text || R.sending) return;
  R.log.push({ who: 'me', text });
  R.chatDraft = '';
  R.sending = true;
  rerenderPanel();
  scrollChat();
  try {
    const r = await api(`/api/v2/sessions/${R.d.session.id}/revise`, { text });
    R.log.push({ who: 'ai', text: r.reply });
    if (r.autoLearned?.length) {
      R.pbPreview = null;
      R.d.pbProfile = { version: r.autoLearned.at(-1).version, count: (R.d.pbProfile?.count || 0) + r.autoLearned.length };
      R.log.push({ who: 'ai', text: `[내 PB 취향 자동 반영 · v${r.autoLearned.at(-1).version}] ${r.autoLearned.map((x) => x.text).join(' / ')} (제안 기준·변경 이력에서 되돌리기 가능)` });
    }
    R.proposal = r.proposal;
    R.rev = r.revision;
    R.pbPreviewOn = false;
    rerenderProposal();
  } catch (e) {
    R.log.push({ who: 'ai', text: `제안서 수정 실패: ${e.message}` });
  } finally {
    R.sending = false;
    rerenderPanel();
    scrollChat();
    document.getElementById('chat-draft')?.focus();
  }
}
const scrollChat = () => {
  const log = document.getElementById('chat-log');
  if (log) log.scrollTop = log.scrollHeight;
};

// ---------- 화면 3: PB 의견 비교 ----------
async function viewCompare(id) {
  if (id) return viewCompareDetail(id);
  const d = await api('/api/v2/compare');
  const s = d.summary;
  page('compare', html`
    <header class="page-head"><h1>PB 의견 비교</h1><p>같은 안건에 대한 PB들의 판단을 비교합니다. 다른 PB의 의견은 내가 평가를 제출한 안건부터 공개됩니다.</p></header>
    <div class="wrap">
      <section aria-label="요약" class="stats">
        <div class="card stat"><span class="k">PB 응답이 있는 안건</span><span class="v">${s.withResponses} <small>/ ${s.total}</small></span></div>
        <div class="card stat"><span class="k">누적 평가</span><span class="v">${s.feedback}<small>건</small></span></div>
        <div class="card stat"><span class="k">참여 PB</span><span class="v">${s.pbs}<small>명</small></span></div>
        <div class="card stat"><span class="k">의견이 갈린 안건</span><span class="v warn">${s.split}<small>건</small></span></div>
      </section>
      <section class="card" aria-labelledby="cmp-title">
        <div class="sec-head"><div class="t"><h2 id="cmp-title">PB 응답이 있는 안건</h2><span>일치도 = 가장 많이 선택된 제안 형태의 비율. 낮을수록 판단이 갈립니다.</span></div>
          <div class="legend"><span><i aria-hidden="true"></i>일치 80% 이상</span><span><i class="o" aria-hidden="true"></i>의견 갈림 (80% 미만)</span></div></div>
        <div class="tbl-wrap"><table class="ctbl"><thead><tr>
          <th scope="col">안건</th><th scope="col" style="width:72px;text-align:right">응답</th><th scope="col" style="width:200px">일치도</th><th scope="col" style="width:160px">다수 의견</th><th scope="col" style="width:150px"><span class="sr-only">동작</span></th>
        </tr></thead><tbody>
          ${d.rows.length ? d.rows.map((r) => html`<tr>
            <td><div class="t"><span>${r.title}</span><span>${r.id} · ${r.category}. ${r.categoryLabel}</span></div></td>
            <td style="text-align:right">${r.pbs}명</td>
            <td>${r.open ? html`<div class="agree"><div class="bar" role="img" aria-label="일치도 ${r.agree}%"><div class="${r.agree < 80 ? 'o' : ''}" style="width:${r.agree}%"></div></div><span>${r.agree}%</span></div>` : html`<span class="locked">${ICON.lock}평가 후 공개</span>`}</td>
            <td style="color:#374151">${r.open ? r.major : '—'}</td>
            <td>${r.open ? html`<a class="btn sm" href="#/compare/${encodeURIComponent(r.id)}">의견 보기</a>` : html`<a class="btn sm outline" href="#/review/${encodeURIComponent(r.id)}">평가하고 보기</a>`}</td>
          </tr>`) : html`<tr><td colspan="5" class="empty">PB 응답이 있는 안건 없음</td></tr>`}
        </tbody></table></div>
        <div class="sec-foot"><a href="#/board">응답이 없는 안건 ${d.noResponse}개는 평가할 안건에서 볼 수 있습니다</a></div>
      </section>
    </div>`);
}

function distBlock(title, dist, labels, n) {
  const entries = Object.entries(labels).filter(([k]) => dist[k]);
  if (!entries.length) return '';
  return html`<div class="dist"><h3>${title}</h3>${entries.map(([k, l]) => html`<div class="dist-row"><span>${l}</span><div class="bar"><div style="width:${n ? (dist[k] / n) * 100 : 0}%"></div></div><span>${dist[k]}명</span></div>`)}</div>`;
}

async function viewCompareDetail(id) {
  const [d, ex] = await Promise.all([api(`/api/compare/${encodeURIComponent(id)}`), api(`/api/v2/compare/${encodeURIComponent(id)}/extras`)]);
  const s = d.summary;
  const M = S.meta;
  const items = M.scoreItems.filter((it) => s.items[it.id]?.avg);
  const title = d.case.legacy ? `${d.market.name} × ${d.client.name}` : d.case.title;
  const prioN = ex.priority.상 + ex.priority.중 + ex.priority.하;
  const v2Of = (fid) => ex.feedback.find((x) => x.id === fid) || {};
  page('compare', html`
    <header class="page-head"><a class="back" href="#/compare">${ICON.prev}PB 의견 비교</a><h1>${title}</h1><p>${d.case.id} · ${d.case.category}. ${d.case.categoryLabel} · PB ${s.n}명 응답</p></header>
    <div class="wrap">
      <section class="card panel-pad" aria-label="의견 분포">
        ${!s.n ? html`<p class="empty">제출된 평가 없음</p>` : html`<div class="grid2">
          <div style="display:flex;flex-direction:column;gap:16px">
            ${distBlock(`바람직한 제안 형태 (AI PB: ${d.baselineAction || '-'})`, s.actionDist, M.actions, s.n)}
            ${prioN ? distBlock('우선순위 투표', ex.priority, { 상: '상', 중: '중', 하: '하' }, prioN) : ''}
            ${distBlock('알림 시점', s.trigger, M.triggerViews, s.n)}
            ${distBlock('연락 시점', s.timing, M.timings, s.n)}
            ${distBlock('처리 방식', s.execution, M.executionModes, s.n)}
          </div>
          <div style="display:flex;flex-direction:column;gap:16px">
            ${items.length ? html`<div class="dist"><h3>영역별 점수 <span class="muted small">5점 만점 평균</span></h3>${items.map((it) => html`<div class="dist-row"><span>${it.label}</span><div class="bar"><div style="width:${s.items[it.id].avg * 20}%"></div></div><span>${s.items[it.id].avg}</span></div>`)}</div>` : ''}
            ${d.params.length ? html`<div class="dist"><h3>기준 수치 의견</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">기준 항목</th><th scope="col" class="num">낮게 · 적절 · 높게</th><th scope="col">제안값</th></tr></thead><tbody>
              ${d.params.map((p) => html`<tr><td>${p.id} ${p.label} <span class="s">${fmtNum(p.value)}${p.unit}</span></td><td class="num">${p.votes.down} · ${p.votes.same} · ${p.votes.up}</td><td class="s">${p.votes.values.join(', ') || '-'}</td></tr>`)}
            </tbody></table></div></div>` : ''}
            ${s.rejected.length ? html`<div class="dist"><h3>빼야 한다는 의견</h3><ul class="list-plain">${s.rejected.map((c) => html`<li>${c.kind}: ${c.text} <b>${c.n}명</b></li>`)}</ul></div>` : ''}
            ${s.missing.length ? html`<div class="dist"><h3>빠졌다는 의견</h3><ul class="list-plain">${s.missing.map((m) => html`<li>${m.pb}: ${m.text}</li>`)}</ul></div>` : ''}
            ${ex.rules.length ? html`<div class="dist"><h3>시황별 상품 체크 규칙 <span class="muted small">공용 규칙 후보</span></h3><ul class="list-plain">${ex.rules.map((r) => html`<li>${r.text}${r.reason ? ` (이유: ${r.reason})` : ''} <span class="muted small">${r.authorName}</span></li>`)}</ul></div>` : ''}
          </div>
        </div>`}
        ${d.case.legacy ? '' : html`<div><a class="btn sm" href="#/review/${encodeURIComponent(d.case.id)}">안건 다시 보기 · 제안서 고치기</a></div>`}
      </section>
      <div class="pb-cards">${d.feedback.map((f) => {
        const v2 = v2Of(f.id);
        return html`<article class="card pb-card">
          <h3><span>${f.pbName} PB</span><span class="badge sm todo">${M.actions[f.preferredAction] || f.preferredAction}</span></h3>
          <p class="n">${[v2.priority ? `우선순위 ${v2.priority}` : '', f.triggerView && M.triggerViews[f.triggerView], f.timing && M.timings[f.timing], f.execution && M.executionModes[f.execution]].filter(Boolean).join(' · ')}</p>
          <p class="n">${items.filter((it) => f.scores[it.id]).map((it) => `${it.label} ${'★'.repeat(f.scores[it.id])}`).join(' · ')}</p>
          ${f.components?.rejected?.length ? html`<p class="n">뺄 것: ${f.components.rejected.map((c) => c.text).join(', ')}</p>` : ''}
          ${f.components?.missing ? html`<p class="n">빠진 것: ${f.components.missing}</p>` : ''}
          <p>${f.comment}</p>
          ${f.principle ? html`<p><span class="badge xs done">원칙</span> ${f.principle}</p>` : ''}
          ${f.messages.length ? html`<details><summary class="small" style="cursor:pointer;color:var(--green);font-weight:600;min-height:32px;display:inline-flex;align-items:center">대화 ${f.messages.length}건</summary><div class="ev-box">${f.messages.map((m) => html`<p style="margin:0"><b>${m.role === 'pb' ? 'PB' : 'AI PB'}:</b> ${m.text}</p>`)}</div></details>` : ''}
        </article>`;
      })}</div>
    </div>`);
}

// ---------- 제안 기준 ----------
const CAND_SOURCE = { llm_reflect: ['AI 분석', 'done'], market_rule: ['시황 규칙', 'draft'] };
async function viewGuidelines() {
  const admin = S.me.isAdmin;
  const [g, cands, review, metrics] = await Promise.all([api('/api/guidelines'), api('/api/candidates'), admin ? api('/api/review') : null, admin ? api('/api/agent/metrics') : null]);
  const pending = cands.filter((c) => c.status === 'pending');
  const RULEBOOK = ['기준값', '충돌 해소', '발동 조건', '제안 구성', '처리 방식', '연락 시점'];
  const groups = [
    ['기준집 후보 (기준값·충돌 해소·발동 조건·구성·처리 방식·연락 시점)', pending.filter((c) => RULEBOOK.includes(c.category))],
    ['시황 규칙 · 시장 판단 후보', pending.filter((c) => c.category === '시황 규칙' || c.category === '시장 판단')],
    ['회사정책 후보', pending.filter((c) => c.layer === 'company' && !['시장 판단', '시황 규칙'].includes(c.category) && !RULEBOOK.includes(c.category))],
    ['PB 취향 후보', pending.filter((c) => c.layer === 'pb')],
  ];
  const impactBlock = (imp) => {
    if (!imp || (!imp.simulated && !imp.note)) return '';
    if (!imp.simulated) return html`<div class="ev">영향도: ${imp.note}</div>`;
    return html`<div class="impact-box">
      <div class="tabs-row"><span class="badge xs todo">영향 안건 ${imp.affectedCount}/${imp.totalCases}건</span>${imp.regressionCount ? html`<span class="badge xs prio">회귀 주의 ${imp.regressionCount}건</span>` : ''}</div>
      ${imp.affectedCases?.length ? html`<details><summary class="small impact-sum">변경될 안건 미리보기</summary><ul class="list-plain">${imp.affectedCases.map((a) => html`<li><b>${a.caseId}</b> ${a.title} — ${a.changes.join(' · ')}</li>`)}</ul></details>` : ''}
      ${imp.regressions?.length ? html`<ul class="list-plain impact-warn">${imp.regressions.map((w) => html`<li><b>${w.caseId}</b> ${w.reason}</li>`)}</ul>` : ''}
    </div>`;
  };
  const candCard = (c) => {
    const can = c.layer === 'company' ? admin : admin || c.pbId === S.me.id;
    const src = CAND_SOURCE[c.source];
    return html`<article class="cand">
      <div class="tabs-row"><span class="badge sm ${c.layer === 'company' ? 'draft' : 'prio'}">${c.category}</span>${src ? html`<span class="badge xs ${src[1]}">${src[0]}</span>` : ''}${c.pbName ? html`<span class="muted small">${c.pbName} PB</span>` : ''}</div>
      ${can ? html`<label class="lbl"><span class="sr-only">후보 문구</span><textarea class="textarea" id="cand-${c.id}" rows="2">${c.text}</textarea></label>` : html`<p style="margin:0">${c.text}</p>`}
      <div class="ev">근거: ${c.evidence.summary || ''}${c.evidence.pbs?.length ? ` (${c.evidence.pbs.join(', ')})` : ''}${c.rule ? ' · 승인하면 제안 엔진에 바로 반영' : ' · 승인하면 교정 기억으로 반영'}</div>
      ${impactBlock(c.impact)}
      ${can ? html`<div class="acts"><button type="button" class="btn sm" data-act="cand" data-id="${c.id}" data-d="reject">반려</button><button type="button" class="btn sm primary" data-act="cand" data-id="${c.id}" data-d="approve">승인 → 새 버전</button></div>` : html`<p class="ev" style="margin:0">관리자 승인 대기 중</p>`}
    </article>`;
  };
  const itemsBlock = (layer, ver, editable) => html`
    ${ver?.items?.length ? ver.items.map((i) => html`<div class="g-item"><span class="id">${i.id}</span><div><span class="badge xs todo">${i.category}</span> ${i.text}${i.rule ? html` <span class="badge xs done">자동 적용</span>` : ''}${i.auto ? html` <span class="badge xs draft">자동 반영</span>` : ''}</div>
      ${editable ? html`<span class="acts"><button type="button" class="btn sm" data-act="g-edit" data-layer="${layer}" data-id="${i.id}" data-text="${i.text}" data-cat="${i.category}" aria-label="${i.id} 수정">수정</button><button type="button" class="btn sm" data-act="g-del" data-layer="${layer}" data-id="${i.id}" aria-label="${i.id} 삭제">삭제</button></span>` : html`<span></span>`}</div>`) : html`<p class="empty">항목 없음</p>`}
    ${editable ? html`<div style="padding-top:12px"><button type="button" class="btn sm" data-act="g-add" data-layer="${layer}">＋ 항목 추가</button></div>` : ''}`;
  const metricsBlock = (m) => {
    if (!m) return '';
    return html`<section class="card"><div class="sec-head"><div class="t"><h2>자기개선 현황 <span class="muted small">관리자</span></h2><span>회사정책 버전별 1차 제안 수용률과 개별 PB 자동 반영 유지 현황입니다.</span></div>
      <span class="badge sm ${m.llm ? 'done' : 'todo'}">${m.llm ? 'AI 분석 연결됨' : '규칙 엔진 모드'}</span></div>
      <div class="panel-pad">
        <div class="tabs-row"><span class="badge sm draft">공용 교정 기억 ${m.memories.company}건</span><span class="badge sm prio">PB 개인 교정 기억 ${m.memories.pb}건</span><span class="badge sm todo">PB 자동 반영 ${m.pbAuto.active}/${m.pbAuto.total}건 유지${m.pbAuto.retentionRate != null ? ` (${m.pbAuto.retentionRate}%)` : ''}</span></div>
        ${m.versions.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">정책 버전</th><th scope="col" class="num">평가 건수</th><th scope="col" class="num">1차 수용률</th><th scope="col" class="num">평균 별점</th><th scope="col" class="num">평균 수정 횟수</th></tr></thead><tbody>
          ${m.versions.map((v) => html`<tr><td class="b">v${v.version}</td><td class="num">${v.feedbackCount}건</td><td class="num">${v.acceptanceRate}%</td><td class="num">${v.avgScore ?? '-'}</td><td class="num">${v.avgRevisions}회</td></tr>`)}
        </tbody></table></div>` : html`<p class="muted small" style="margin:0">집계된 평가 없음</p>`}
      </div></section>`;
  };
  page('guidelines', html`
    <header class="page-head"><h1>제안 기준</h1><p>PB 평가와 수정 대화에서 모인 의견이 AI PB의 제안 기준이 됩니다. 회사정책은 관리자 승인 후 모든 PB에게, PB 취향은 내 수정안과 미리보기에 자동 반영됩니다.</p></header>
    <div class="wrap">
      ${metricsBlock(metrics)}
      <section class="card">
        <div class="sec-head"><div class="t"><h2>피드백 반영 후보</h2><span>통계 합의(${S.meta.thresholds.minPbs}명 이상 · ${Math.round(S.meta.thresholds.consensus * 100)}%+), 시황 규칙, AI 비정형 분석 후보를 영향도 검증과 함께 모읍니다.</span></div>
          ${admin ? html`<button type="button" class="btn primary" data-act="run-analysis">피드백 분석 실행</button>` : html`<span class="muted small">분석 실행은 관리자 권한입니다</span>`}</div>
        <div class="panel-pad">${groups.map(([t, list]) => html`<div class="dist"><h3>${t} (${list.length})</h3>${list.length ? html`<div class="grid2">${list.map(candCard)}</div>` : html`<p class="muted small" style="margin:0">대기 중인 후보 없음</p>`}</div>`)}</div>
      </section>
      ${review ? reviewBlock(review) : ''}
      <div class="grid2">
        <section class="card panel-pad"><h2 style="margin:0;font-size:17px">회사정책 <span class="badge sm draft">v${g.company.version}</span></h2>
          <p class="help">모든 PB에게 공통으로 적용합니다. 초기 항목은 준법 부서 검토 전 초안입니다.</p>
          <div>${itemsBlock('company', g.company, admin)}</div><a class="small" href="#/history/company">변경 이력과 되돌리기 →</a></section>
        <section class="card panel-pad"><h2 style="margin:0;font-size:17px">${S.me.name} PB 취향 <span class="badge sm prio">${g.pb ? `v${g.pb.version}` : '없음'}</span></h2>
          <p class="help">평가와 제안서 수정 대화에서 자동 반영되며, 미리보기와 제안서 고치기에 적용됩니다. 회사정책을 넘어설 수 없습니다.</p>
          <div>${itemsBlock('pb', g.pb, true)}</div><a class="small" href="#/history/pb/${S.me.id}">변경 이력과 되돌리기 →</a></section>
      </div>
    </div>`);
}

function reviewBlock(r) {
  const tags = (list) => list.map((x) => `${x.label} ${x.n}`).join(', ') || '-';
  return html`<section class="card"><div class="sec-head"><div class="t"><h2>피드백 현황 <span class="muted small">관리자</span></h2><span>후보 기준에 못 미쳐도 판단에 필요한 현황입니다.</span></div></div>
    <div class="panel-pad">
      ${r.params?.length ? html`<div class="dist"><h3>기준 수치 의견</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">ID</th><th scope="col">기준 항목</th><th scope="col" class="num">현재</th><th scope="col" class="num">낮게 / 적절 / 높게</th><th scope="col">제안값</th></tr></thead><tbody>
        ${r.params.map((p) => html`<tr><td class="s">${p.id}</td><td>${p.label}${isTemp(p.basis) ? html` <span class="badge xs prio">임시값</span>` : ''}</td><td class="num">${fmtNum(p.current)}${p.unit}</td><td class="num">${p.down} / ${p.same} / ${p.up}</td><td class="s">${p.values.join(', ') || '-'}</td></tr>`)}
      </tbody></table></div></div>` : ''}
      <div class="dist"><h3>의견이 갈린 안건 (${r.splits.length})</h3>${r.splits.length ? html`<div class="tbl-wrap"><table class="tbl"><tbody>${r.splits.map((s) => html`<tr><td>${s.title}</td><td class="num">일치 ${Math.round(s.consensus * 100)}%</td><td class="s">${s.dist.map((x) => `${x.label} ${x.n}`).join(', ')}</td></tr>`)}</tbody></table></div>` : html`<p class="muted small" style="margin:0">없음</p>`}</div>
      ${r.markets?.length ? html`<div class="dist"><h3>시장 판단 (보관 시나리오)</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">시장</th><th scope="col" class="num">PB</th><th scope="col">낙관 / 같음 / 신중</th><th scope="col">유리</th><th scope="col">불리</th></tr></thead><tbody>
        ${r.markets.map((m) => html`<tr><td>${m.name}</td><td class="num">${m.pbs}</td><td>${m.stance.up} / ${m.stance.same} / ${m.stance.down}</td><td class="s">${tags(m.up)}</td><td class="s">${tags(m.down)}</td></tr>`)}
      </tbody></table></div></div>` : ''}
      <details><summary class="small" style="cursor:pointer;color:var(--green);font-weight:600;min-height:32px;display:inline-flex;align-items:center">주제로 분류되지 않은 의견 ${r.unclassified.length}건</summary>
        <ul class="list-plain">${r.unclassified.map((u) => html`<li>${u.pb} (${u.title}): ${u.text}</li>`)}</ul></details>
    </div></section>`;
}

function promptItem({ title, layer, op, itemId, text = '', category = '' }) {
  openModal(html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="m-title"><form class="card modal" id="g-form">
    <h2 id="m-title">${title}</h2>
    <label class="lbl"><span>분류</span><input class="input" name="category" value="${category}" maxlength="20"></label>
    <label class="lbl"><span>내용</span><textarea class="textarea" name="text" required maxlength="500" rows="4">${text}</textarea></label>
    <label class="lbl"><span>변경 사유</span><input class="input" name="note" maxlength="200"></label>
    <div class="acts"><button type="button" class="btn" data-act="close-modal">취소</button><button class="btn primary">저장 → 새 버전</button></div>
  </form></div>`.s);
  modalRoot.querySelector('input,textarea')?.focus();
  document.getElementById('g-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/guidelines/edit', { layer, op, itemId, text: f.get('text'), category: f.get('category'), note: f.get('note') });
    closeModal();
    toast('새 버전 저장 완료');
    await viewGuidelines();
  }));
}

// ---------- 변경 이력 ----------
const KIND = { feedback: ['피드백 반영', 'done'], auto: ['자동 반영', 'done'], manual: ['직접 수정', 'todo'], rollback: ['되돌림', 'prio'], seed: ['초기 정책', 'draft'] };
const OPS = { add: '추가', edit: '수정', delete: '삭제', rollback: '복원', revert: '해제', restore: '재적용' };
async function viewHistory(layer = 'company', pbId) {
  const target = layer === 'pb' ? Number(pbId) || S.me.id : null;
  const h = await api(layer === 'pb' ? `/api/guidelines/history/pb/${target}` : '/api/guidelines/history/company');
  S.history = h;
  const cur = h.versions[0];
  const others = h.pbs.filter((p) => p.id !== S.me.id);
  const change = (v, c) => {
    if (c.op === 'rollback') return html`<li><b>${c.text}</b>${c.reason ? html`<div class="muted small">이유: ${c.reason}</div>` : ''}</li>`;
    return html`<li style="display:flex;flex-direction:column;gap:4px"><div><span class="badge xs todo">${OPS[c.op] || c.op}</span> <b>${c.id}</b>${c.category ? html` <span class="muted small">${c.category}</span>` : ''}</div>
      ${c.op === 'edit' && c.before ? html`<div class="muted small">이전: ${c.before}</div>` : ''}
      <div>${c.text || c.before || ''}</div>
      ${c.evidence ? html`<div class="muted small">근거: ${c.evidence.summary || '평가 의견'}</div>` : ''}
      <div class="tabs-row">
        ${c.feedbackCount || c.evidence?.summary ? html`<button type="button" class="btn sm" data-act="h-evidence" data-v="${v.id}" data-item="${c.id}">근거 평가 보기</button>` : ''}
        ${h.canRollback && c.candidateStatus === 'reverted' ? html`<button type="button" class="btn sm" data-act="h-reopen" data-id="${c.candidateId}">다시 후보로 올리기</button>` : ''}
      </div>
      ${c.evidence ? html`<div class="ev-box" id="ev-${v.id}-${c.id}" hidden></div>` : ''}
    </li>`;
  };
  page('history', html`
    <header class="page-head"><h1>변경 이력</h1><p>어떤 평가 때문에 무엇이 바뀌었는지 버전별로 확인합니다. 되돌려도 기록은 지워지지 않고 새 버전으로 쌓입니다.</p></header>
    <div class="wrap">
      <div class="tabs-row" role="group" aria-label="이력 대상">
        <a class="btn sm ${layer === 'company' ? 'primary' : ''}" href="#/history/company" ${attr(layer === 'company', 'aria-current="page"')}>회사정책</a>
        <a class="btn sm ${layer === 'pb' && target === S.me.id ? 'primary' : ''}" href="#/history/pb/${S.me.id}" ${attr(layer === 'pb' && target === S.me.id, 'aria-current="page"')}>내 PB 취향</a>
        ${others.length ? html`<label class="sr-only" for="history-pb">다른 PB 취향 이력</label><select class="select" id="history-pb" data-ch="history-pb"><option value="">다른 PB 보기</option>${others.map((p) => html`<option value="${p.id}" ${attr(p.id === target, 'selected')}>${p.name}</option>`)}</select>` : ''}
        ${cur ? html`<span class="muted small">현재 v${cur.version} · 항목 ${cur.items.length}개</span>` : ''}
      </div>
      <section class="card" style="padding:4px 24px">
        ${h.versions.length ? h.versions.map((v) => html`<article class="hist">
          <div class="hh"><span class="ver">v${v.version}</span><span class="badge sm ${KIND[v.kind][1]}">${KIND[v.kind][0]}</span>${v.current ? html`<span class="badge sm done">현재</span>` : ''}
            <span class="muted small">${fmtTime(v.createdAt)} · ${v.kind === 'feedback' ? '승인' : '작성'} ${v.author}</span><span class="grow"></span>
            ${h.canRollback && !v.current ? html`<button type="button" class="btn sm" data-act="h-rollback" data-v="${v.version}">이 시점으로 되돌리기</button>` : ''}</div>
          ${v.kind === 'seed' ? html`<p class="muted small" style="margin:0">${v.note}</p>` : html`<ul class="list-plain" style="gap:10px">${v.changes.map((c) => change(v, c))}</ul>`}
          <details><summary>이 시점의 전체 항목 ${v.items.length}개</summary><ul class="list-plain">${v.items.map((i) => html`<li><b>${i.id}</b> ${i.text}</li>`)}</ul></details>
        </article>`) : html`<p class="empty">변경 이력 없음</p>`}
        ${h.initial && h.canRollback ? html`<article class="hist"><div class="hh"><span class="ver">초기 상태</span><span class="muted small">취향 항목이 없던 시점</span><span class="grow"></span><button type="button" class="btn sm" data-act="h-rollback" data-v="initial">이 시점으로 되돌리기</button></div></article>` : ''}
      </section>
    </div>`);
}

function openRollback(version) {
  const h = S.history;
  const initial = version === 'initial';
  const diff = initial ? h.initial : h.versions.find((v) => v.version === version).restore;
  const label = initial ? '초기 상태' : `v${version}`;
  const group = (title, list, line) => (list.length ? html`<h3 style="margin:4px 0 0;font-size:14px">${title} ${list.length}개</h3><ul class="list-plain">${list.map(line)}</ul>` : '');
  const item = (i) => html`<li><b>${i.id}</b> ${i.text}</li>`;
  const empty = !diff.removed.length && !diff.restored.length && !diff.changed.length;
  openModal(html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="m-title"><form class="card modal" id="rollback-form">
    <h2 id="m-title">${label} 시점으로 되돌리기</h2>
    ${empty ? html`<p>현재 내용과 동일. 되돌릴 항목 없음.</p>` : html`
      <div style="max-height:44vh;overflow:auto">${group('적용을 중단할 항목', diff.removed, item)}${group('다시 적용할 항목', diff.restored, item)}${group('문구가 바뀔 항목', diff.changed, (i) => html`<li><b>${i.id}</b> ${i.before} → ${i.text}</li>`)}</div>
      <label class="lbl"><span>되돌리는 이유 (필수)</span><textarea class="textarea" name="reason" required maxlength="200" rows="3"></textarea></label>`}
    <div class="acts"><button type="button" class="btn" data-act="close-modal">취소</button>${empty ? '' : html`<button class="btn primary">되돌리기 → 새 버전</button>`}</div>
  </form></div>`.s);
  document.getElementById('rollback-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/guidelines/rollback', { layer: h.layer, pbId: h.pbId ?? undefined, version, reason: new FormData(e.target).get('reason'), expected: h.versions[0].version });
    closeModal();
    toast(`${label} 시점으로 되돌림. v${r.version} 기록.`);
    S.meta = await api('/api/meta');
    await viewHistory(h.layer, h.pbId);
  }));
}

// ---------- 제안 개선 관리 (관리자) ----------
// 피드백 수집 → AI 개선안 → 사전 점검·관리자 검토 → 제안 반영
const IMP_TABS = [['feedback', '피드백'], ['review', '개선안 검토'], ['applied', '반영 이력']];
const CAND_STATUS = { pending: ['검토 대기', 'prio'], approved: ['승인·반영', 'done'], rejected: ['반려', 'todo'], reverted: ['되돌림', 'draft'] };
const CAND_SRC_LABEL = { stat: '통계 합의', llm_reflect: 'AI 분석', market_rule: '시황 규칙' };
const FB_FILTERS = [['all', '전체'], ['new', '미분석'], ['diff', 'AI 제안과 다름'], ['low', '저평가(2.5 이하)'], ['unlinked', '개선안 미연결']];
const PEND_FILTERS = [['all', '전체'], ['flag', '우선 검토 대상'], ['rule', '제안서 변경 개선안'], ['text', '참고 기준 개선안'], ['redo', '재설계 요청']];
const PEND_FN = {
  all: () => true,
  flag: (c) => !!c.priority,
  rule: (c) => !!c.rule,
  text: (c) => !c.rule && c.category !== '제안 재검토',
  redo: (c) => c.category === '제안 재검토',
};
const VERDICT = { improve: ['개선', 'done'], regress: ['회귀 위험', 'danger'], mixed: ['혼재', 'prio'], neutral: ['확인 필요', 'todo'], unrated: ['평가 없음', 'todo'] };
const VERDICT_DESC = { improve: 'PB 평가에 더 맞게 바뀜', regress: 'PB 평가와 반대로 바뀜', mixed: '맞는 부분과 어긋나는 부분이 섞임', neutral: 'PB 평가로 좋고 나쁨을 가리기 어려움', unrated: '이 안건에 PB 평가가 없어 판단 근거 없음' };
const LEVEL = { high: ['중요', 'danger'], mid: ['확인', 'prio'] };

async function viewImprove() {
  if (!S.me.isAdmin) {
    page('improve', html`<header class="page-head"><h1>제안 개선 관리</h1><p>관리자 전용 메뉴입니다.</p></header>
      <div class="wrap"><section class="card panel-pad"><p style="margin:0">관리자 권한이 필요합니다. 관리자 코드로 다시 입장하십시오.</p></section></div>`, 'page-scroll imp-page');
    return;
  }
  S.imp.d = await api('/api/v2/admin/pipeline');
  renderImprove();
}

function renderImprove() {
  const d = S.imp.d;
  const st = d.stages;
  const acc = st.applied.acceptance;
  const lastAcc = acc.at(-1);
  const prevAcc = acc.at(-2);
  const pend = d.candidates.filter((c) => c.status === 'pending');
  const flagged = pend.filter((c) => c.priority).length;
  const high = pend.filter((c) => c.priority === 'high').length;
  const stage = (n, tab, title, big, sub, extra = '') => html`<button type="button" class="stage ${S.imp.tab === tab ? 'on' : ''}" data-act="imp-tab" data-tab="${tab}" aria-pressed="${String(S.imp.tab === tab)}">
      <span class="st-head"><span class="no">${n}</span><span class="tt">${title}</span>${extra}</span><span class="big">${big}</span><span class="sub">${sub}</span></button>`;
  const arrow = html`<span class="flow-arrow" aria-hidden="true">${ICON.next}</span>`;
  const body = S.imp.tab === 'feedback' ? impFeedback(d) : S.imp.tab === 'applied' ? impApplied(d) : impReview(d);
  page('improve', html`
    <header class="page-head imp-head"><div><h1>제안 개선 관리</h1><p>PB 피드백 분석 → 개선안 사전 점검 → 승인 → 제안 기준 반영</p></div>
      <div class="imp-run"><span class="badge sm ${d.llm ? 'done' : 'todo'}">${d.llm ? 'AI 분석 연결' : '규칙 엔진 모드'}</span>
        <span class="muted small">최근 분석 ${d.lastAnalysisAt ? fmtTime(d.lastAnalysisAt) : '없음'}</span>
        <button type="button" class="btn primary" data-act="imp-run">AI 분석 실행${st.feedback.fresh ? ` (미분석 ${st.feedback.fresh}건)` : ''}</button></div></header>
    <div class="wrap imp-wrap">
      <section class="flow" aria-label="제안 개선 단계">
        ${stage(1, 'feedback', '피드백', `${st.feedback.total}건`, `PB ${st.feedback.pbs}명 · 안건 ${st.feedback.cases}개`, st.feedback.fresh ? html`<span class="badge xs prio">미분석 ${st.feedback.fresh}</span>` : '')}
        ${arrow}
        ${stage(2, 'review', 'AI 개선안', `대기 ${pend.length}건`, `회사정책 ${st.ai.pending} · PB 취향 ${st.ai.pbPending || 0}`, flagged ? html`<span class="badge xs danger">우선 검토 ${flagged}${high ? ` (중요 ${high})` : ''}</span>` : '')}
        ${arrow}
        ${stage(3, 'review', '관리자 검토', `승인 ${st.review.approved}`, `반려 ${st.review.rejected} · 되돌림 ${st.review.reverted}`)}
        ${arrow}
        ${stage(4, 'applied', '제안 반영', st.applied.current ? `v${st.applied.current}` : '-', lastAcc ? `1차 수용률 ${lastAcc.rate}% (v${lastAcc.version})${prevAcc ? ` ${signed(lastAcc.rate - prevAcc.rate)}p` : ''}` : '집계 전')}
      </section>
      <div class="tabs-row imp-tabs" role="tablist" aria-label="보기">${IMP_TABS.map(([k, l]) => html`<button type="button" role="tab" class="btn sm ${S.imp.tab === k ? 'primary' : ''}" data-act="imp-tab" data-tab="${k}" aria-selected="${String(S.imp.tab === k)}">${l}</button>`)}</div>
      ${body}
    </div>`, 'page-scroll imp-page');
}

function impFeedback(d) {
  const f = S.imp.fb;
  const rows = d.feedback.filter((x) => (f === 'new' ? x.isNew : f === 'diff' ? !x.accepted : f === 'low' ? x.score != null && x.score <= 2.5 : f === 'unlinked' ? !x.candidates.length : true));
  const candBadge = (c) => html`<button type="button" class="badge xs ${CAND_STATUS[c.status]?.[1] || 'todo'} linkish" data-act="imp-goto" data-id="${c.id}">#${c.id} ${CAND_STATUS[c.status]?.[0] || c.status}</button>`;
  return html`<section class="card">
    <div class="sec-head"><div class="t"><h2>피드백 (${rows.length})</h2><span>PB 평가서의 판단·별점·의견. AI 분석의 입력 자료.</span></div>
      <label class="tool"><span class="tl">보기</span><select id="imp-fb" data-ch="imp-fb">${FB_FILTERS.map(([k, l]) => html`<option value="${k}" ${attr(f === k, 'selected')}>${l}</option>`)}</select></label></div>
    ${rows.length ? html`<div class="tbl-wrap"><table class="tbl imp-fb"><thead><tr><th scope="col">제출</th><th scope="col">PB</th><th scope="col">안건</th><th scope="col">AI 제안 → PB 판단</th><th scope="col" class="num">별점</th><th scope="col">의견</th><th scope="col">개선안</th></tr></thead><tbody>
      ${rows.map((x) => html`<tr><td class="nowrap">${fmtTime(x.createdAt)}${x.isNew ? html` <span class="badge xs prio">미분석</span>` : ''}</td><td class="nowrap">${x.pbName}</td>
        <td><a href="#/compare/${encodeURIComponent(x.caseId)}">${x.title}</a><div class="muted small">${x.caseId} · 정책 v${x.companyVersion}</div></td>
        <td>${x.accepted ? html`<span class="badge xs done">일치</span> ${x.baseline}` : html`<span class="badge xs prio">다름</span> ${x.baseline} → <b>${x.preferred}</b>`}</td>
        <td class="num ${x.score != null && x.score <= 2.5 ? 'low' : ''}">${x.score ?? '-'}</td><td class="cmt">${x.comment || html`<span class="muted">-</span>`}</td>
        <td>${x.candidates.length ? html`<div class="tabs-row">${x.candidates.map(candBadge)}</div>` : html`<span class="muted small">없음</span>`}</td></tr>`)}
    </tbody></table></div>` : html`<p class="empty panel-pad">해당 피드백 없음</p>`}
  </section>`;
}

// 개선안 카드 (제로베이스 5대 영역 한 장 결재 브리프):
// 헤더(결론·배지) → [좌열 AS-IS: 1.안건 상황 / 2.현재 AI 제안] | [우열: 3.피드백 반응]
// → 전폭 4.수용 시 변경사항 → 전폭 5.확인할 점 → 결정 푸터(승인 효과 1줄 + 반려/승인 버튼)
const stripRuleCode = (s = '') => String(s).replace(/\s*\((?:[A-Z]-\d\d|X\d\d)\)/g, '').trim();
function splitChange(s) {
  const i = s.indexOf(': ');
  const label = i > 0 ? s.slice(0, i) : '변경';
  const rest = i > 0 ? s.slice(i + 2) : s;
  if (/(?:추가)$/.test(label)) return { label, from: '없음', to: rest };
  if (/(?:제거|빠짐)$/.test(label)) return { label, from: rest, to: '없음' };
  const sep = rest.indexOf(' → ');
  if (sep >= 0) return { label, from: rest.slice(0, sep), to: rest.slice(sep + 3) };
  return { label, from: '', to: rest };
}
const FB_SHOW = 2;
const AGREE = { strong: ['의견이 모임', 'done'], majority: ['과반', 'prio'], split: ['의견 갈림', 'danger'], personal: ['개인 선호', 'todo'] };
const COMMENT_FIRST_KINDS = new Set(['redo', 'theme', 'pb_dissent', 'pb_lean', 'pb_text', 'text']);
const cleanCaseTitle = (s = '') => {
  const t = String(s).trim();
  const m = t.match(/^["“](.*)["”]$/) || t.match(/^['‘](.*)['’]$/);
  return (m && !/["“”]/.test(m[1]) ? m[1] : t).trim();
};
const stripNum = (s = '') => String(s).replace(/^\d+\.\s*/, '');

function pickRowsBalanced(affected, limit = 4) {
  const prioOf = (label) => (/^(?:응대 방식|제안 형태)$/.test(label) ? 0 : /^상품/.test(label) ? 1 : /^(?:처리 방식|연락 시점)$/.test(label) ? 2 : /^알림/.test(label) ? 4 : 3);
  const extract = (list) => list.flatMap((k) => {
    const parsed = k.changes.map((s) => ({ k, ...splitChange(s) }));
    const hasAction = parsed.some((r) => /^(?:응대 방식|제안 형태)$/.test(r.label));
    return parsed
      .filter((r) => !(hasAction && r.label === '알림 여부'))
      .sort((a, b) => prioOf(a.label) - prioOf(b.label));
  });
  const targetRows = extract(affected.filter((k) => k.role !== 'side'));
  const sideRows = extract(affected.filter((k) => k.role === 'side'));
  const all = [...targetRows, ...sideRows];
  if (all.length <= limit) return { shown: all, total: all.length };
  if (!targetRows.length || !sideRows.length) return { shown: all.slice(0, limit), total: all.length };
  const tTake = Math.min(targetRows.length, Math.max(1, limit - Math.min(2, sideRows.length)));
  const sTake = Math.min(sideRows.length, limit - tTake);
  return { shown: [...targetRows.slice(0, tTake), ...sideRows.slice(0, sTake)], total: all.length };
}

// ① 안건 상황 (또는 시장 상황 / 나온 사례)
function impSituationZone(c, d) {
  const g = c.digest || {};
  const cases = (g.caseIds || []).slice(0, 2);
  const mb = g.marketBaseline;
  const zTitle = stripNum(g.zone1Title || '안건 상황');

  const sameClient = cases.length > 1 && (() => {
    const cids = cases.map((id) => d.cases?.[id]?.clientId).filter(Boolean);
    return cids.length === cases.length && new Set(cids).size === 1;
  })();
  const sharedPrimary = sameClient ? d.cases?.[cases[0]] : null;

  const renderCase = (id, compact = false) => {
    const k = d.cases?.[id] || {};
    const factParts = [...new Set([...(k.facts || []), ...(sameClient ? [] : k.clientFlags || [])])].slice(0, compact ? 2 : 4);
    const quoteDup = k.clientQuote && factParts.some((f) => f.includes(k.clientQuote.replace(/^["'“]|["'”]$/g, '').slice(0, 12)));
    return html`<li class="ic-case">
      <div class="ic-case-h"><b>${cleanCaseTitle(k.title || id)}</b></div>
      ${!sameClient && k.clientLine ? html`<div class="ic-client">${k.clientLine}</div>` : ''}
      ${factParts.length ? html`<p class="ic-case-d">${factParts.join(' · ')}</p>` : k.desc ? html`<p class="ic-case-d">${k.desc}</p>` : ''}
      ${!compact && k.clientQuote && !quoteDup ? html`<p class="ic-quote">고객 발언: ${k.clientQuote}</p>` : ''}
    </li>`;
  };

  let body;
  if (mb) {
    body = html`<div class="ic-case">
      <div class="ic-case-h"><b>${mb.name}</b>${g.caseIds?.length ? html` <span class="muted small">관련 사례 ${g.caseIds.length}건</span>` : ''}</div>
      ${mb.summary ? html`<p class="ic-case-d">${mb.summary}</p>` : ''}
    </div>`;
  } else if (cases.length) {
    body = html`${g.clientSummary ? html`<p class="ic-submeta">${g.clientSummary}</p>` : ''}
      ${sharedPrimary?.clientLine ? html`<div class="ic-shared-client"><span class="ic-client">${sharedPrimary.clientLine}</span>${sharedPrimary.clientFlags?.length ? html`<p class="ic-case-d">${sharedPrimary.clientFlags.join(' · ')}</p>` : ''}</div>` : ''}
      <ul class="ic-cases">${cases.map((id) => renderCase(id, cases.length > 1))}</ul>
      ${g.caseIds.length > 2 ? html`<p class="muted small" style="margin:0">외 관련 사례 ${g.caseIds.length - 2}건</p>` : ''}`;
  } else {
    body = html`<p class="ic-note">${g.scope || c.evidence?.summary || '일반 원칙 평가에서 제기된 안건입니다.'}</p>`;
  }
  return html`<section class="ic-zone ic-z1"><h4><span class="ic-no" aria-hidden="true">1</span>${zTitle}</h4>${body}</section>`;
}

// ② 현재 AI 제안 (또는 현재 AI 시장 판단 / 현재 기준 상태)
function impProposalZone(c, d) {
  const g = c.digest || {};
  const mb = g.marketBaseline;
  const zTitle = stripNum(g.zone2Title || '현재 AI 제안');
  const primaryId = (g.caseIds || [])[0];
  const primary = primaryId ? d.cases?.[primaryId] : null;
  const ap = primary?.aiProposal;

  if (mb) {
    return html`<section class="ic-zone ic-z2"><h4><span class="ic-no" aria-hidden="true">2</span>${zTitle}</h4>
      <div class="ic-ai-box">
        <p class="ic-ai-head">${mb.aiSummary || '현재 AI 시장 판단 요약 없음'}</p>
        ${mb.tagLabel ? html`<p class="ic-ai-sub"><span class="k">대상 자산</span> '${mb.tagLabel}' 현재 판단: ${mb.tagTiltText}</p>` : ''}
        ${mb.aiPoints?.[0] ? html`<p class="ic-ai-sub"><span class="k">판단 근거</span> ${mb.aiPoints[0]}</p>` : ''}
      </div></section>`;
  }
  if (g.kind === 'theme' || g.kind === 'pb_text' || g.kind === 'pb_lean' || (!ap && !g.caseAi?.[primaryId])) {
    const baseText = c.before?.text || g.currentFocus || (c.layer === 'pb' ? `${c.pbName || '해당'} PB 개인 기준 없음 (회사 기본 기준 사용)` : '등록된 회사 기준 없음 (현재 AI 기본 제안 사용)');
    return html`<section class="ic-zone ic-z2"><h4><span class="ic-no" aria-hidden="true">2</span>${zTitle}</h4>
      <div class="ic-ai-box">
        <p class="ic-ai-head">${baseText}</p>
        ${ap?.headline ? html`<p class="ic-ai-sub"><span class="k">대표 사례${primary?.title ? `(${cleanCaseTitle(primary.title)})` : ''}</span> “${ap.headline}”${ap.action ? ` · ${ap.action}` : ''}</p>` : ''}
      </div></section>`;
  }

  const tags = [];
  if (ap) {
    if (ap.fired === false) tags.push('알림 미발동');
    if (ap.action) tags.push(`응대: ${ap.action}`);
    if (ap.mode && ap.fired !== false) tags.push(`처리: ${ap.mode}`);
    if (ap.timing && ap.fired !== false) tags.push(`시점: ${ap.timing}`);
  } else if (g.caseAi?.[primaryId]) {
    tags.push(g.caseAi[primaryId]);
  }

  // 구체적 제안 내용 최대 2줄 추출 (재검토 안건은 안내 멘트·보류·상담 포인트를 우선 노출)
  const details = [];
  if (ap) {
    if (ap.holds?.length) details.push(['보류', ap.holds[0]]);
    if (g.kind === 'redo' && ap.script) details.push(['안내 멘트', `“${ap.script}”`]);
    if (ap.items?.length) details.push(['추천 상품', ap.items.join(', ')]);
    if (ap.questions?.length) details.push(['확인 질문', ap.questions[0]]);
    if (ap.points?.length) details.push(['상담 포인트', ap.points[0]]);
    if (ap.alerts?.length) details.push(['주의 안내', ap.alerts[0]]);
    if (g.kind !== 'redo' && ap.script) details.push(['안내 멘트', `“${ap.script}”`]);
    if (!details.length && ap.rationale) details.push(['제안 근거', ap.rationale]);
  }
  return html`<section class="ic-zone ic-z2"><h4><span class="ic-no" aria-hidden="true">2</span>${zTitle}</h4>
    <div class="ic-ai-box">
      ${(g.caseIds || []).length > 1 && primary?.title ? html`<p class="ic-submeta">대표 사례: ${cleanCaseTitle(primary.title)}</p>` : ''}
      ${tags.length ? html`<div class="ic-ai-tags">${tags.map((t) => html`<span class="badge xs todo">${t}</span>`)}</div>` : ''}
      ${ap?.headline ? html`<p class="ic-ai-head">“${ap.headline}”</p>` : ''}
      ${details.length ? html`<ul class="ic-ai-pts">${details.slice(0, 2).map(([k, v]) => html`<li><span class="k">${k}</span><span>${v}</span></li>`)}</ul>` : ''}
    </div></section>`;
}

// ③ 피드백 반응: 의견 분포 + 찬반 이유('왜') + 개별 원문(규칙형 기본 접힘, 코멘트형 기본 노출)
function impReactionZone(c, d) {
  const g = c.digest || {};
  const votes = g.votes || [];
  const max = Math.max(1, ...votes.map((v) => v.n));
  const commentFirst = COMMENT_FIRST_KINDS.has(g.kind);
  const open = !!S.imp.open[c.id];
  const multi = (g.caseIds || []).length > 1 && g.kind !== 'market';
  const hasSplitGroups = (g.support?.length || 0) > 0;
  const singleGroupName = g.kind === 'pb_text' ? '함께 남긴 사례 코멘트' : '의견';
  const groups = (hasSplitGroups
    ? [[g.supportTitle || '바꾸자는 의견', g.support || []], [g.otherTitle || '유지·다른 의견', g.other || []], ...(g.noValue?.length ? [['세부 항목 미응답', g.noValue]] : [])]
    : [[singleGroupName, [...(g.other || []), ...(g.noValue || [])]]]).filter(([, l]) => l.length);
  const initShow = groups.length > 1 ? 1 : FB_SHOW;
  const total = groups.reduce((n, [, l]) => n + l.length, 0);
  const countMeta = g.pbCount ? (total && total !== g.pbCount ? `PB ${g.pbCount}명 · 평가 ${total}건` : `PB ${g.pbCount}명`) : '';
  const rb = g.reasonBrief || {};

  const showComments = commentFirst || open;
  const hidden = commentFirst ? groups.reduce((n, [, l]) => n + Math.max(0, l.length - initShow), 0) : (open ? 0 : total);
  const needsToggle = commentFirst ? hidden > 0 || (open && groups.some(([, l]) => l.length > initShow)) : total > 0;
  const toggleLabel = commentFirst
    ? (open ? '의견 접기' : `나머지 의견 ${hidden}건 더 보기`)
    : (open ? 'PB 원문 접기' : `PB 원문 보기 (${groups.map(([t, l]) => `${t} ${l.length}`).join(' · ')})`);

  // 코멘트형에서 해당 그룹 원문 전체가 이미 바로 아래에 노출돼 있으면 인용 중복을 피한다
  const supVisibleAll = showComments && (g.support?.length || 0) > 0 && (open || g.support.length <= initShow);
  const othVisibleAll = showComments && (g.other?.length || 0) > 0 && (open || g.other.length <= initShow);
  const cleanWhy = (text, allShown) => {
    if (!text) return '';
    if (allShown && text.includes(' — "')) return text.split(' — "')[0];
    return text;
  };
  const supWhyText = cleanWhy(rb.supportWhy, supVisibleAll);
  const othWhyText = cleanWhy(rb.otherWhy, othVisibleAll);
  const supWhyLabel = g.kind === 'pb_dissent' ? `${c.pbName || '본인'} 사유` : '찬성·변경 사유';
  const othWhyLabel = g.kind === 'pb_dissent' ? '동료 사유' : g.kind === 'theme' ? '현 제안 수용 사유' : '유지·다른 사유';

  const row = (x, grpVals) => {
    const showVal = x.value && grpVals.size > 1;
    const caseLabel = multi && x.caseId ? cleanCaseTitle(d.cases?.[x.caseId]?.title || x.caseId) : '';
    return html`<li><div class="who"><b>${x.pbName}</b>${caseLabel ? html`<span class="muted small">${caseLabel}</span>` : ''}${showVal ? html`<span class="val">${x.value}</span>` : ''}${x.lowInfo ? html`<span class="badge xs todo">단답</span>` : ''}${x.score != null ? html`<span class="muted small sc">${x.score}점</span>` : ''}</div>${x.detail ? html`<p class="det">${x.detail}</p>` : ''}${x.comment ? html`<p class="cmt">“${x.comment}”</p>` : ''}</li>`;
  };

  const toggleBtn = needsToggle
    ? html`<div><button type="button" class="btn sm" data-act="imp-ev" data-id="${c.id}" aria-expanded="${String(open)}" aria-controls="imp-ev-box-${c.id}">${toggleLabel}</button></div>`
    : '';
  const stanceBox = showComments && groups.length
    ? html`<div class="ic-stance ${groups.length > 1 ? 'two' : ''}" id="imp-ev-box-${c.id}">${groups.map(([t, l]) => {
      const grpVals = new Set(l.map((x) => x.value).filter(Boolean));
      const slice = open ? l : l.slice(0, initShow);
      return html`<div class="grp"><h5>${t} <span class="muted">${l.length}건</span></h5><ul class="ic-fb ev-list">${slice.map((x) => row(x, grpVals))}</ul></div>`;
    })}</div>`
    : '';

  return html`<section class="ic-zone ic-z3"><h4><span class="ic-no" aria-hidden="true">3</span>피드백 반응${g.level && AGREE[g.level] ? html` <span class="badge xs ${AGREE[g.level][1]}">${AGREE[g.level][0]}</span>` : ''}${countMeta ? html` <span class="muted small">${countMeta}</span>` : ''}</h4>
    ${votes.length ? html`<ul class="ic-votes" aria-label="${g.item} 의견 분포">${votes.map((v) => html`<li class="${v.proposed ? 'pick' : ''}">
        <span class="lab">${v.label}${v.proposed ? html` <span class="badge xs done">제안</span>` : ''}${v.ai ? html` <span class="badge xs todo">현재 AI</span>` : ''}${v.peerMajor ? html` <span class="badge xs prio">동료 다수</span>` : ''}</span>
        <span class="bar" aria-hidden="true"><span style="width:${Math.round((v.n / max) * 100)}%"></span></span>
        <span class="cnt">${v.n}${v.unit || '명'} (${v.pct}%) <span class="muted small">${v.pbs.join(', ')}</span></span></li>`)}</ul>`
      : html`<p class="ic-note">${g.summary || c.evidence?.summary || '-'}</p>`}
    ${supWhyText || othWhyText || g.notes?.length ? html`<ul class="ic-notes">
      ${supWhyText ? html`<li><span class="k">${supWhyLabel}</span><span>${supWhyText}</span></li>` : ''}
      ${othWhyText ? html`<li><span class="k">${othWhyLabel}</span><span>${othWhyText}</span></li>` : ''}
      ${(g.notes || []).map((t) => html`<li><span class="k">참고</span><span>${t}</span></li>`)}
    </ul>` : ''}
    ${commentFirst ? html`${stanceBox}${toggleBtn}` : html`${toggleBtn}${stanceBox}`}
  </section>`;
}

// ④ 피드백 수용 시 변경사항 (전폭: 적용 범위 + 현재→수용 후 + 영향 사례 표)
function impChangeZone(c) {
  const imp = c.impact || {};
  const g = c.digest || {};
  const pending = c.status === 'pending';
  const kind = c.category === '제안 재검토' ? 'redo' : c.rule ? 'rule' : 'text';
  const head = kind === 'redo' ? '접수 시 처리 내용' : pending ? '수용 시 변경사항' : c.status === 'approved' ? '반영된 내용' : '제안했던 변경 (반영 안 됨)';
  const layerName = c.layer === 'pb' ? `${c.pbName || '해당'} PB 개인 설정` : '회사 기준';
  let was;
  if (c.before) was = html`<p>${c.before.text}</p>`;
  else if (kind === 'redo') was = html`<p>현재 AI 제안 유지 (재설계 접수 전)</p>`;
  else if (g.currentFocus) was = html`<p>${g.currentFocus}</p>`;
  else if (kind === 'rule') was = html`<p>${layerName} 없음 (현재 AI 기본 판단)</p>`;
  else was = html`<p>${layerName} 없음</p>`;

  const dispText = stripRuleCode(S.imp.edits[c.id] ?? c.text);
  const editText = S.imp.edits[c.id] ?? c.text;
  const editOpen = !!S.imp.editOpen[c.id];
  const now = pending
    ? html`<p>${dispText}</p><details class="ic-edit" data-edit-id="${c.id}" ${attr(editOpen, 'open')}><summary>문구 수정</summary><label class="sr-only" for="imp-text-${c.id}">개선안 #${c.id} 문구</label><textarea class="textarea" id="imp-text-${c.id}" data-in="imp-text" data-id="${c.id}" rows="2">${editText}</textarea></details>`
    : html`<p>${dispText}</p>`;
  const scopeRow = g.scope
    ? html`<p class="ic-scope-row"><span class="k">적용 범위</span><span>${g.scope}</span>${g.scopeWide ? html` <span class="badge xs prio">전사·유형 전체</span>` : ''}</p>`
    : '';
  const diff = html`<div class="ic-diff"><div class="was"><span class="k">현재 기준</span>${was}</div><div class="now"><span class="k">${kind === 'redo' ? '접수 내용' : pending ? '수용 후 기준' : '개선안 문구'}</span>${now}</div></div>`;

  if (kind === 'redo') {
    return html`<section class="ic-zone ic-z4 ic-chg" data-kind="redo"><h4><span class="ic-no" aria-hidden="true">4</span>${head}</h4>${scopeRow}${diff}
      ${c.evidence?.scenario ? html`<div class="ic-chg-foot"><a class="btn sm" href="#/compare/${encodeURIComponent(c.evidence.scenario)}">PB 의견 비교 보기</a></div>` : ''}</section>`;
  }
  if (kind === 'text') {
    return html`<section class="ic-zone ic-z4 ic-chg" data-kind="text"><h4><span class="ic-no" aria-hidden="true">4</span>${head}</h4>${scopeRow}${diff}
      <p class="ic-note">${c.layer === 'pb' ? '개인 참고 기준 항목 · 제안서 변경 없음' : '참고 기준 항목 · 제안서 변경 없음'}</p></section>`;
  }
  const affected = imp.affectedCases || [];
  const { shown: rows, total: totalRows } = pickRowsBalanced(affected, 4);
  const sd = imp.side || {};
  const tCount = imp.targetCount ?? affected.filter((k) => k.role === 'target').length;
  const onlyRationale = affected.length > 0 && affected.every((k) => k.changes.every((s) => s.startsWith('제안 근거:')));
  const hasArchiveTarget = tCount === 0 && (g.caseIds || []).some((id) => id.includes(':'));
  return html`<section class="ic-zone ic-z4 ic-chg" data-kind="rule"><h4><span class="ic-no" aria-hidden="true">4</span>${head}</h4>${scopeRow}${diff}
    ${!imp.simulated ? html`<p class="ic-note">자동 시뮬레이션 미실행 (규칙 승인 후 실제 적용 확인)</p>` : !imp.affectedCount ? html`<p class="ic-note">당장 바뀌는 제안서 없음 — ${imp.zeroReason || `전체 ${imp.totalCases}개 사례 확인`}</p>` : html`
      ${onlyRationale ? html`<p class="ic-note">응대 방식·상품 변경 없음 (제안 근거 문구만 갱신 · 신규 경계 구간 사례는 현재 없음)</p>` : ''}
      ${rows.length ? html`<div class="tbl-wrap"><table class="ic-tbl"><caption class="sr-only">제안서에서 바뀌는 내용</caption><thead><tr><th scope="col">사례</th><th scope="col">항목</th><th scope="col">현재</th><th scope="col">${pending ? '수용 후' : '변경 후'}</th></tr></thead><tbody>
        ${rows.map((x) => html`<tr><td>${x.k.role === 'side' ? html`<span class="badge xs todo">다른 사례</span> ` : ''}${cleanCaseTitle(x.k.title)}</td><td class="nowrap">${x.label}</td><td>${x.from || '-'}</td><td class="to">${x.to}</td></tr>`)}
      </tbody></table></div>${totalRows > rows.length ? html`<p class="muted small" style="margin:0">외 변경 항목 ${totalRows - rows.length}건은 비교 화면에서 확인</p>` : ''}` : ''}
      <div class="ic-chg-foot">
        <div class="ic-chg-meta">
          <p class="ic-note">${tCount ? html`근거 사례 ${tCount}건${sd.total ? html` · 다른 사례 ${sd.total}건` : ''} 변경` : html`근거 외 다른 사례 ${sd.total || imp.affectedCount}건 변경`}${hasArchiveTarget ? ` (근거 ${g.caseIds.length}건은 종합 점검 사례로 일반 시뮬레이션 제외)` : ''}</p>
          ${sd.total ? html`<div class="ic-side">${['improve', 'regress', 'mixed', 'neutral', 'unrated'].filter((v) => sd[v]).map((v) => html`<span class="badge xs ${VERDICT[v][1]}" title="${VERDICT_DESC[v]}">${VERDICT[v][0]} ${sd[v]}<span class="sr-only"> (${VERDICT_DESC[v]})</span></span>`)}</div>` : ''}
        </div>
        <button type="button" class="btn sm" data-act="imp-preview" data-id="${c.id}" aria-describedby="imp-ct-${c.id}">제안서 나란히 비교 (${imp.affectedCount || 0}건)</button>
      </div>`}
  </section>`;
}

function impCandCard(c, d) {
  const pending = c.status === 'pending';
  const checks = pending ? c.checks || [] : [];
  const imp = c.impact || {};
  const g = c.digest || {};
  const showSrc = c.source && c.source !== 'stat' && CAND_SRC_LABEL[c.source];
  const effectTone = g.kind === 'redo' ? 'danger' : (imp.affectedCount > 0 ? 'done' : 'todo');
  const scopeBadge = c.layer === 'pb' ? '' : g.kind === 'redo' ? '' : g.global ? '전사 기준' : g.scopeWide ? (!c.rule ? '전사 참고' : '유형 전체') : '';
  const cleanMsg = !c.rule
    ? '참고 기준 항목 (제안서 자동 변경 없음 · 문구 적정성 확인)'
    : imp.simulated && imp.affectedCount > 0
      ? '사전 점검 특이사항 없음 (충돌·부작용 미발견)'
      : '자동 시뮬레이션 대상 사례 없음 (향후 적용 시 수동 확인 필요)';
  return html`<article class="cand imp-cand ${pending && c.priority ? `pri-${c.priority}` : ''}" id="imp-c-${c.id}" aria-labelledby="imp-ct-${c.id}">
    <header class="ic-head">
      <div class="ic-head-top">
        <div class="ic-meta"><span class="badge sm ${c.layer === 'company' ? 'draft' : 'prio'}">${c.layer === 'company' ? '회사정책' : `${c.pbName || ''} PB 개인 설정`}</span>
          ${scopeBadge ? html`<span class="badge xs todo">${scopeBadge}</span>` : ''}
          ${g.effectTag ? html`<span class="badge xs ${effectTone}">${g.effectTag}</span>` : ''}
          ${showSrc ? html`<span class="badge xs todo">${CAND_SRC_LABEL[c.source]}</span>` : ''}
          ${checks.length ? html`<span class="badge xs ${c.priority === 'high' ? 'danger' : 'prio'}">확인할 점 ${checks.length}건</span>` : ''}</div>
        <span class="ic-id muted small">#${c.id}${g.traceCode ? ` · ${g.traceCode}` : ''}</span>
      </div>
      <h3 id="imp-ct-${c.id}">${g.cardTitle || c.text}</h3>
    </header>
    <div class="ic-grid">
      <div class="ic-col ic-as-is">
        ${impSituationZone(c, d)}
        ${impProposalZone(c, d)}
      </div>
      <div class="ic-col ic-to-be">
        ${impReactionZone(c, d)}
      </div>
    </div>
    ${impChangeZone(c)}
    ${checks.length ? html`<section class="ic-zone ic-z5"><h4><span class="ic-no" aria-hidden="true">5</span>확인할 점 <span class="badge xs ${c.priority === 'high' ? 'danger' : 'prio'}">${checks.length}건</span></h4><ul class="checks ic-checks" aria-label="사전 점검 결과">${checks.map((x) => html`<li><span class="t"><span class="badge xs ${LEVEL[x.level][1]}">${LEVEL[x.level][0]}</span><b>${x.label}</b></span><p>${x.text}</p></li>`)}</ul></section>`
      : pending ? html`<section class="ic-zone ic-z5 ic-z5-ok"><h4><span class="ic-no" aria-hidden="true">5</span>확인할 점</h4><span class="muted small">${cleanMsg}</span></section>` : ''}
    ${pending ? html`<footer class="ic-foot"><p class="ic-foot-hint">${g.footerHint || ''}</p><div class="acts"><button type="button" class="btn" data-act="imp-decide" data-id="${c.id}" data-d="reject" aria-describedby="imp-ct-${c.id}">${g.kind === 'redo' ? '현행 유지(반려)' : '반려'}</button><button type="button" class="btn primary" data-act="imp-decide" data-id="${c.id}" data-d="approve" aria-describedby="imp-ct-${c.id}">${g.ctaLabel || '승인·반영'}</button></div></footer>`
      : html`<div class="ev">${c.decidedBy ? `${CAND_STATUS[c.status]?.[0] || ''} · ${c.decidedBy} · ${fmtTime(c.decidedAt)}` : ''}${c.appliedVersion ? ` · 회사정책 v${c.appliedVersion}` : ''}${c.status === 'reverted' ? html` <button type="button" class="btn sm" data-act="imp-reopen" data-id="${c.id}">재검토</button>` : ''}</div>`}
  </article>`;
}

async function openCandPreview(id, caseId) {
  const q = caseId ? `?case=${encodeURIComponent(caseId)}` : '';
  const r = await api(`/api/v2/admin/candidates/${id}/preview${q}`);
  const c = S.imp.d?.candidates.find((x) => String(x.id) === String(id));
  const pending = c?.status === 'pending';
  const applied = r.mode === 'applied';
  const text = S.imp.edits[id] ?? document.getElementById(`imp-text-${id}`)?.value ?? c?.text;
  const cur = r.cases.find((k) => k.id === r.caseId);
  const sm = r.summary || {};
  const caseBtn = (k) => html`<li><button type="button" class="cv-case" data-act="imp-preview" data-id="${id}" data-case="${k.id}" aria-pressed="${String(k.id === r.caseId)}">
      <span class="cid">${k.id}</span><span class="badge xs ${VERDICT[k.verdict][1]}">${VERDICT[k.verdict][0]}</span><span class="ttl" title="${k.title}">${cleanCaseTitle(k.title)}</span><span class="muted small">변경 ${k.changeCount}</span></button></li>`;
  const group = (title, list) => (list.length ? html`<div class="cv-group"><h3>${title} (${list.length})</h3><ul class="cv-cases">${list.map(caseBtn)}</ul></div>` : '');
  openModal(html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="m-title"><div class="card modal wide imp-modal">
    <h2 id="m-title">개선안 #${id} ${applied ? '반영 전·후 비교' : '승인 전·후 비교'}</h2>
    <div class="grey pv-banner"><span class="k">${c?.category || ''}</span><span class="v">${stripRuleCode(text)}</span></div>
    ${pending && c.checks?.length ? html`<ul class="checks">${c.checks.map((x) => html`<li><span class="badge xs ${LEVEL[x.level][1]}">${LEVEL[x.level][0]}</span><b>${x.label}</b><span>${x.text}</span></li>`)}</ul>` : ''}
    ${!r.hasRule ? html`<p>참고 기준. 제안서 변경 없음.</p>` : !r.cases.length ? html`<p>변경 안건 없음 (전체 ${r.totalCases}개).</p>` : html`
      <div class="cv-sum"><span>전체 ${r.totalCases}개 안건 중 <b>${r.cases.length}</b>개의 제안서가 바뀝니다.</span><span>근거 안건 <b>${sm.target}</b>개</span><span>다른 안건 <b>${sm.side}</b>개</span>
        ${sm.side ? html`<span>다른 안건 판정:</span>${['improve', 'regress', 'mixed', 'neutral', 'unrated'].filter((v) => sm[v]).map((v) => html`<span class="badge xs ${VERDICT[v][1]}" title="${VERDICT_DESC[v]}">${VERDICT[v][0]} ${sm[v]}건<span class="sr-only"> (${VERDICT_DESC[v]})</span></span>`)}` : ''}</div>
      <div class="cv-split">
        <nav class="cv-nav" aria-label="변경 안건">${group('근거 안건', r.cases.filter((k) => k.role === 'target'))}${group('다른 안건', r.cases.filter((k) => k.role === 'side'))}</nav>
        <div class="cv-main">
          <h3 class="cv-title">${cleanCaseTitle(cur?.title || cur?.id || '')}</h3>
          ${cur ? html`<p class="cv-verdict"><span class="badge xs ${VERDICT[cur.verdict][1]}">${cur.role === 'target' ? '근거 안건' : '다른 안건'} · ${VERDICT[cur.verdict][0]}</span> ${cur.reason}</p>` : ''}
          ${compareView(r.compare, applied ? { before: '반영 전', after: '반영 후' } : { before: '현재', after: '승인 후' })}
        </div>
      </div>`}
    <div class="acts"><button type="button" class="btn" data-act="close-modal">닫기</button>
      ${pending ? html`<button type="button" class="btn" data-act="imp-decide" data-id="${id}" data-d="reject">반려</button><button type="button" class="btn primary" data-act="imp-decide" data-id="${id}" data-d="approve">${c?.digest?.ctaLabel || '승인·반영'}</button>` : ''}</div>
  </div></div>`.s);
  (modalRoot.querySelector(`[data-case="${r.caseId}"]`) || modalRoot.querySelector('[data-act="close-modal"]'))?.focus();
}

const candSort = (a, b) => {
  const pr = { high: 0, mid: 1, '': 2 };
  return (a.layer !== b.layer ? (a.layer === 'company' ? -1 : 1) : 0)
    || (pr[a.priority || ''] - pr[b.priority || ''])
    || (b.impact?.affectedCount || 0) - (a.impact?.affectedCount || 0) || !!b.rule - !!a.rule || b.id - a.id;
};
function impReview(d) {
  const cols = ['pending', 'approved', 'rejected', 'reverted'];
  const pf = S.imp.pf;
  const pendFilter = PEND_FN[pf] || PEND_FN.all;
  return html`<section class="kanban" aria-label="개선안 검토">${cols.map((k) => {
    const all = d.candidates.filter((c) => c.status === k).sort(candSort);
    const open = !!S.imp.cols[k];
    const head = html`<button type="button" class="kb-toggle" data-act="imp-col" data-col="${k}" aria-expanded="${String(open)}" aria-controls="kb-${k}" title="${CAND_STATUS[k][0]} ${open ? '접기' : '펼치기'}">
        <span class="badge sm ${CAND_STATUS[k][1]}">${CAND_STATUS[k][0]}</span><span class="cnt">${all.length}</span>${open ? ICON.unfold : ICON.fold}</button>`;
    if (!open) return html`<div class="kb-col closed" id="kb-${k}">${head}</div>`;
    let body;
    if (k === 'pending') {
      const list = all.filter(pendFilter);
      const flagged = list.filter((c) => c.priority);
      const rest = list.filter((c) => !c.priority);
      body = html`<div class="kb-filter"><label class="tool"><span class="tl">보기</span><select id="imp-pf" data-ch="imp-pf">${PEND_FILTERS.map(([v, l]) => html`<option value="${v}" ${attr(pf === v, 'selected')}>${l} (${all.filter(PEND_FN[v]).length})</option>`)}</select></label></div>
        ${flagged.length ? html`<h2 class="kb-sec danger-t">우선 검토 ${flagged.length}건</h2><p class="kb-note">PB 의견이 갈렸거나, 현행 기준·다른 개선안과 부딪히거나, 다른 안건의 제안서까지 바뀌는 개선안입니다. 아래 점검 내용을 확인한 뒤 결정하십시오.</p><div class="kb-list">${flagged.map((c) => impCandCard(c, d))}</div>` : ''}
        ${rest.length ? html`<h2 class="kb-sec">일반 ${rest.length}건</h2><div class="kb-list">${rest.map((c) => impCandCard(c, d))}</div>` : ''}
        ${list.length ? '' : html`<p class="muted small" style="margin:0">${all.length ? '해당 개선안 없음' : '검토 대기 없음. 피드백 누적 후 AI 분석 실행.'}</p>`}`;
    } else {
      body = html`<h2 class="sr-only">${CAND_STATUS[k][0]} ${all.length}건</h2><div class="kb-list">${all.length ? all.map((c) => impCandCard(c, d)) : html`<p class="muted small" style="margin:0">없음</p>`}</div>`;
    }
    return html`<div class="kb-col" id="kb-${k}">${head}${body}</div>`;
  })}</section>`;
}

function impApplied(d) {
  const acc = d.stages.applied.acceptance;
  return html`<div class="grid2 imp-applied">
    <section class="card"><div class="sec-head"><div class="t"><h2>버전별 1차 제안 수용률</h2><span>AI PB 1차 제안을 PB가 그대로 선택한 비율.</span></div></div>
      <div class="panel-pad">${acc.length ? html`<div class="bars" role="list">${acc.map((a) => html`<div class="bar-row" role="listitem"><span class="lab">v${a.version}</span><span class="track"><span class="fill" style="width:${a.rate}%"></span></span><span class="val">${a.rate}% <span class="muted small">(${a.n}건)</span></span></div>`)}</div>` : html`<p class="muted small" style="margin:0">집계 전</p>`}
        <div class="tabs-row" style="margin-top:12px"><span class="badge sm draft">공용 교정 기억 ${d.memories.company}건</span><span class="badge sm prio">PB 개인 교정 기억 ${d.memories.pb}건</span></div></div></section>
    <section class="card"><div class="sec-head"><div class="t"><h2>회사정책 반영 이력</h2><span>승인 시 새 버전 기록. 되돌리기는 변경 이력에서 수행.</span></div><a class="btn sm" href="#/history/company">변경 이력</a></div>
      <ol class="timeline">${d.versions.map((v, i) => html`<li class="${i === 0 ? 'cur' : ''}"><div class="tl-head"><b>v${v.version}</b>${i === 0 ? html` <span class="badge xs done">현재</span>` : ''} <span class="muted small">${fmtTime(v.createdAt)} · ${v.author}</span></div>
        <div class="small">${v.note || '-'}${v.candidates.length ? html` · ${v.candidates.map((id) => html`<button type="button" class="badge xs done linkish" data-act="imp-goto" data-id="${id}">개선안 #${id}</button>`)}` : ''}</div>
        ${v.changes.length ? html`<ul class="list-plain small">${v.changes.slice(0, 4).map((ch) => html`<li><span class="badge xs ${ch.op === 'delete' ? 'prio' : ch.op === 'add' ? 'done' : 'draft'}">${{ add: '추가', edit: '수정', delete: '삭제' }[ch.op] || ch.op}</span> ${ch.id} ${ch.text}</li>`)}${v.changes.length > 4 ? html`<li class="muted">외 ${v.changes.length - 4}건</li>` : ''}</ul>` : ''}
        ${v.metrics ? html`<div class="muted small">평가 ${v.metrics.feedbackCount}건 · 1차 수용률 ${v.metrics.acceptanceRate}% · 평균 별점 ${v.metrics.avgScore ?? '-'}</div>` : ''}</li>`)}</ol></section>
  </div>`;
}

// ---------- 데이터 관리 ----------
async function viewData() {
  if (!S.me.isAdmin) {
    page('data', html`<header class="page-head"><h1>데이터 관리</h1><p>관리자 전용 메뉴입니다.</p></header>
      <div class="wrap"><section class="card panel-pad"><p style="margin:0">데이터 내보내기와 시나리오 편집은 관리자 권한이 필요합니다. 로그아웃 후 관리자 코드로 다시 입장하십시오.</p></section></div>`);
    return;
  }
  const a = await api('/api/assets');
  S.assets = a;
  page('data', html`
    <header class="page-head"><h1>데이터 관리</h1><p>수집한 평가를 내보내고 시나리오를 편집합니다.</p></header>
    <div class="wrap">
      <section class="card panel-pad"><h2 style="margin:0;font-size:17px">수집 데이터 내보내기</h2>
        <p class="help">CSV는 평가 1건당 1행입니다. JSON에는 기준안, 최종 제안, 대화 전문이 포함됩니다.</p>
        <div class="tabs-row"><button type="button" class="btn" data-act="export" data-kind="csv">CSV 내려받기</button><button type="button" class="btn" data-act="export" data-kind="json">JSON 내려받기</button><button type="button" class="btn" data-act="export" data-kind="rules">시황 규칙 JSON</button><button type="button" class="btn" data-act="export" data-kind="archive">보관 시나리오 JSON</button></div></section>
      <section class="card panel-pad"><h2 style="margin:0;font-size:17px">PB 비밀번호 초기화</h2>
        <p class="help">비밀번호를 초기화할 PB 이름을 입력하십시오. 해당 PB는 다음 입장 시 새 비밀번호를 정합니다.</p>
        <div class="tabs-row"><label class="sr-only" for="reset-name">PB 이름</label><input class="input" id="reset-name" maxlength="30" placeholder="PB 이름"><button type="button" class="btn" data-act="reset-password">초기화</button></div></section>
      <section class="card panel-pad"><h2 style="margin:0;font-size:17px">시나리오 편집</h2>
        <p class="help">기존 항목을 고르거나 고유 id로 새 항목을 만들어 저장합니다. 저장해도 기존 평가의 스냅샷은 바뀌지 않습니다.</p>
        <div class="tabs-row">
          <label class="sr-only" for="asset-kind">시나리오 종류</label><select class="select" id="asset-kind" data-ch="asset-kind"><option value="market">시장 시나리오</option><option value="client">고객 시나리오</option></select>
          <label class="sr-only" for="asset-id">시나리오</label><select class="select" id="asset-id" data-ch="asset-id"></select>
          <button type="button" class="btn" data-act="asset-load">불러오기</button><button type="button" class="btn primary" data-act="asset-save">저장</button>
        </div>
        <label class="sr-only" for="asset-json">시나리오 JSON</label><textarea class="textarea code-area" id="asset-json" spellcheck="false"></textarea></section>
      <section class="card panel-pad"><h2 style="margin:0;font-size:17px">상품 유니버스 <span class="muted small">${a.products.length}종</span></h2>
        <div class="tbl-wrap" style="max-height:360px;overflow:auto"><table class="tbl"><thead><tr><th scope="col">코드</th><th scope="col">이름</th><th scope="col">유형</th><th scope="col">위험등급</th><th scope="col">설명</th></tr></thead><tbody>
          ${a.products.map((p) => html`<tr><td class="s">${p.id}</td><td>${p.name}</td><td>${S.meta.typeLabels[p.type]}</td><td class="s">${p.risk} ${S.meta.riskLabels[p.risk]}</td><td class="s">${p.desc}</td></tr>`)}
        </tbody></table></div></section>
    </div>`);
  fillAssets();
}
function fillAssets() {
  const kind = document.getElementById('asset-kind').value;
  const list = kind === 'market' ? S.assets.markets : S.assets.clients;
  document.getElementById('asset-id').innerHTML = list.map((x) => html`<option value="${x.id}">${x.id} ${x.name}</option>`.s).join('');
  loadAsset();
}
function loadAsset() {
  const kind = document.getElementById('asset-kind').value;
  const id = document.getElementById('asset-id').value;
  const list = kind === 'market' ? S.assets.markets : S.assets.clients;
  document.getElementById('asset-json').value = JSON.stringify(list.find((x) => x.id === id), null, 2);
}
async function download(kind) {
  const map = { csv: ['/api/export/feedback.csv', 'pb-feedback.csv'], json: ['/api/export/feedback.json', 'pb-feedback.json'], archive: ['/api/export/archive.json', 'pb-archive-market-client.json'], rules: ['/api/v2/market-rules', 'pb-market-rules.json'] };
  const [url, name] = map[kind];
  const res = await fetch(url, { headers: { authorization: `Bearer ${S.token}` } });
  if (!res.ok) throw new Error('내보내기 실패');
  const blob = kind === 'json' || kind === 'rules' ? new Blob([JSON.stringify(await res.json(), null, 2)], { type: 'application/json' }) : await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

// ---------- 보관함 ----------
async function viewArchive() {
  const sc = await api('/api/scenarios');
  page('board', html`
    <header class="page-head"><a class="back" href="#/board">${ICON.prev}평가할 안건</a><h1>보관함: 시장×고객 종합 점검</h1>
      <p>기준집 안건을 도입하기 전에 쓰던 시나리오입니다. 시나리오 ${sc.archive.scenarios}개 · 평가 ${sc.archive.feedback}건 · 참여 PB ${sc.archive.pbs}명</p></header>
    <div class="wrap" style="max-width:none">
      <section class="card panel-pad"><p class="help">수집한 평가와 해당 평가로 만든 기준은 유지됩니다. 지난 평가 조회 및 이어서 평가 가능.</p>
        <div class="tbl-wrap"><table class="matrix"><thead><tr><th scope="col">고객 \\ 시장</th>${sc.markets.map((m) => html`<th scope="col"><b>${m.name}</b>${m.label}</th>`)}</tr></thead>
          <tbody>${sc.clients.map((c) => html`<tr><th scope="row"><b>${c.name}${c.age ? ` · ${c.age}${typeof c.age === 'number' ? '세' : ''}` : ''}</b>${c.tagline}</th>
            ${sc.markets.map((m) => {
              const cell = sc.cells[`${m.id}:${c.id}`];
              const done = cell.mine?.status === 'submitted';
              return html`<td><a class="cell" href="#/review/${encodeURIComponent(`${m.id}:${c.id}`)}" aria-label="${m.name}, ${c.name}: ${done ? '평가 완료' : '미평가'}">${done ? html`<span class="badge xs done">평가 완료</span>` : html`<span class="badge xs todo">미평가</span>`}<span class="muted">PB ${cell.responders}명 응답</span></a></td>`;
            })}</tr>`)}</tbody></table></div>
      </section>
    </div>`);
}

// ---------- 이벤트 ----------
const actions = {
  logout,
  more(el) { S.filters.more[el.dataset.col] = true; refreshColumns(); },
  // 평가서
  prio(el) { if (S.R.submitted) return; S.R.form.prio = el.dataset.v; formChanged(); },
  alert(el) { if (S.R.submitted) return; S.R.form.alert = el.dataset.v; formChanged(); },
  th(el) {
    if (S.R.submitted) return;
    const v = S.R.form.th[el.dataset.id];
    v.dir = Number(el.dataset.v);
    if (v.dir === 0) v.value = '';
    formChanged();
    if (v.dir !== 0) document.getElementById(`thv-${el.dataset.id}`)?.focus();
  },
  star(el) { if (S.R.submitted) return; S.R.form.scores[el.dataset.k] = Number(el.dataset.v); formChanged(); },
  'r-ind'(el) { if (S.R.submitted) return; S.R.form.rule.ind = el.dataset.v; formChanged(); },
  'r-dir'(el) { if (S.R.submitted) return; S.R.form.rule.dir = el.dataset.v; formChanged(); },
  'r-act'(el) { if (S.R.submitted) return; S.R.form.rule.act = el.dataset.v; formChanged(); },
  'add-rule'() {
    const f = S.R.form;
    if (S.R.submitted || !ruleReady(f.rule)) return;
    f.rules.push({ ...f.rule, val: f.rule.val.trim(), prod: f.rule.prod.trim(), why: f.rule.why.trim(), text: ruleText(f.rule) });
    f.rule = { ind: null, val: '', dir: null, prod: '', act: null, why: '' };
    formChanged();
    toast('규칙 추가 완료');
  },
  'del-rule'(el) {
    if (S.R.submitted) return;
    S.R.form.rules.splice(Number(el.dataset.i), 1);
    formChanged();
    document.getElementById('add-rule')?.focus();
  },
  // 3번은 선택 항목이라 다시 누르면 선택을 풀 수 있다.
  action(el) { if (S.R.submitted) return; const f = S.R.form; f.action = f.action === el.dataset.v ? null : el.dataset.v; formChanged(); },
  exec(el) { if (S.R.submitted) return; const f = S.R.form; f.exec = f.exec === el.dataset.v ? null : el.dataset.v; formChanged(); },
  timing(el) { if (S.R.submitted) return; const f = S.R.form; f.timing = f.timing === el.dataset.v ? null : el.dataset.v; formChanged(); },
  tend(el) { if (S.R.submitted) return; S.R.form[el.dataset.k] = Number(el.dataset.v); formChanged(); },
  submit: () => submitEval(),
  collapse() { S.R.panelOpen = false; rerenderPanel(); document.getElementById('rail')?.focus(); },
  expand() { S.R.panelOpen = true; rerenderPanel(); document.getElementById('collapse')?.focus(); },
  'open-chat'() {
    if (!S.R.submitted) {
      toast('평가 제출 후 AI와 제안서 수정 가능');
      return;
    }
    S.R.mode = 'chat';
    rerenderPanel();
    scrollChat();
    document.getElementById('chat-draft')?.focus();
  },
  'back-eval'() { S.R.mode = 'eval'; rerenderPanel(); document.getElementById('chat-btn')?.focus(); },
  sugg(el) {
    const d = S.R.chatDraft;
    S.R.chatDraft = d ? d + (/\s$/.test(d) ? '' : ' ') + el.dataset.v : el.dataset.v;
    const ta = document.getElementById('chat-draft');
    if (ta) ta.value = S.R.chatDraft;
    refreshLive();
  },
  send: () => sendChat(),
  async 'toggle-pb-preview'() {
    const R = S.R;
    if (!R || R.pbPreviewLoading) return;
    if (R.pbPreviewOn) {
      R.pbPreviewOn = false;
      rerenderProposal();
      document.getElementById('pb-preview-toggle')?.focus();
      return;
    }
    if (!R.pbPreview) {
      R.pbPreviewLoading = true;
      rerenderProposal();
      try {
        R.pbPreview = await api('/api/v2/review/preview', { caseId: R.caseId });
      } finally {
        R.pbPreviewLoading = false;
      }
    }
    R.pbPreviewOn = true;
    rerenderProposal();
    document.getElementById('pb-preview-toggle')?.focus();
  },
  // 제안 개선 관리
  'imp-preview'(el) { return openCandPreview(el.dataset.id, el.dataset.case); },
  'fbc-toggle'() {
    S.R.fbcOpen = !S.R.fbcOpen;
    rerenderProposal();
    document.querySelector('[data-act="fbc-toggle"]')?.focus();
  },
  'fbc-compare': () => openFeedbackCompare(),
  'imp-tab'(el) {
    S.imp.tab = el.dataset.tab;
    renderImprove();
    document.querySelector(`[data-act="imp-tab"][data-tab="${el.dataset.tab}"]`)?.focus();
  },
  'imp-col'(el) {
    S.imp.cols[el.dataset.col] = !S.imp.cols[el.dataset.col];
    renderImprove();
    document.querySelector(`[data-act="imp-col"][data-col="${el.dataset.col}"]`)?.focus();
  },
  'imp-ev'(el) { S.imp.open[el.dataset.id] = !S.imp.open[el.dataset.id]; renderImprove(); document.querySelector(`[data-act="imp-ev"][data-id="${el.dataset.id}"]`)?.focus(); },
  'imp-goto'(el) {
    S.imp.tab = 'review';
    const gc = S.imp.d?.candidates.find((x) => String(x.id) === el.dataset.id);
    if (gc) {
      S.imp.cols[gc.status] = true;
      if (gc.status === 'pending') S.imp.pf = 'all';
    }
    renderImprove();
    const card = document.getElementById(`imp-c-${el.dataset.id}`);
    card?.scrollIntoView({ block: 'center' });
    card?.classList.add('flash');
  },
  async 'imp-run'(el) {
    el.disabled = true;
    el.textContent = 'AI 분석 중…';
    const r = await api('/api/analysis/run', {}).finally(() => { el.disabled = false; });
    toast(`분석 완료: 개선안 ${r.found}건 확인, 신규 ${r.added}건 등록`);
    S.imp.tab = 'review';
    await viewImprove();
  },
  async 'imp-decide'(el) {
    const id = el.dataset.id;
    const domTa = document.getElementById(`imp-text-${id}`);
    const cand = S.imp.d?.candidates.find((x) => String(x.id) === String(id));
    const text = domTa ? domTa.value : (S.imp.edits[id] ?? cand?.text);
    if (el.dataset.d === 'approve' && !String(text || '').trim()) {
      closeModal();
      const det = document.querySelector(`details.ic-edit[data-edit-id="${id}"]`);
      if (det) {
        det.open = true;
        S.imp.editOpen[id] = true;
      }
      const ta = document.getElementById(`imp-text-${id}`);
      if (ta) {
        ta.setAttribute('aria-invalid', 'true');
        ta.focus();
      }
      throw new Error('개선안 문구를 입력하십시오');
    }
    const r = await api(`/api/candidates/${id}/decide`, { decision: el.dataset.d, text });
    delete S.imp.edits[id];
    delete S.imp.editOpen[id];
    closeModal();
    toast(r.version ? `승인 완료. 회사정책 v${r.version} 반영.` : '반려 완료');
    S.meta = await api('/api/meta');
    await viewImprove();
  },
  async 'imp-reopen'(el) {
    await api(`/api/candidates/${el.dataset.id}/decide`, { decision: 'reopen' });
    toast('검토 대기로 이동했습니다');
    await viewImprove();
  },
  // 제안 기준 · 변경 이력 · 데이터
  'close-modal'() { closeModal(); },
  async 'run-analysis'() {
    const r = await api('/api/analysis/run', {});
    const parts = [`통계 ${r.statFound ?? r.found}`, r.marketRulesFound ? `시황 규칙 ${r.marketRulesFound}` : '', r.llmRan ? `AI 분석 ${r.llmFound}` : ''].filter(Boolean).join(' · ');
    toast(`후보 ${r.found}건 확인 (${parts}), 신규 ${r.added}건`);
    await viewGuidelines();
  },
  async cand(el) {
    const text = document.getElementById(`cand-${el.dataset.id}`)?.value;
    const r = await api(`/api/candidates/${el.dataset.id}/decide`, { decision: el.dataset.d, text });
    toast(r.version ? `v${r.version} 반영 완료` : '반려 완료');
    S.meta = await api('/api/meta');
    await viewGuidelines();
  },
  'g-add'(el) { promptItem({ title: '제안 기준 항목 추가', layer: el.dataset.layer, op: 'add' }); },
  'g-edit'(el) { promptItem({ title: `${el.dataset.id} 수정`, layer: el.dataset.layer, op: 'edit', itemId: el.dataset.id, text: el.dataset.text, category: el.dataset.cat }); },
  async 'g-del'(el) {
    if (!confirm(`${el.dataset.id} 항목을 삭제합니다. 이전 버전은 이력에 남습니다. 계속하시겠습니까?`)) return;
    await api('/api/guidelines/edit', { layer: el.dataset.layer, op: 'delete', itemId: el.dataset.id });
    await viewGuidelines();
  },
  'h-rollback'(el) { openRollback(el.dataset.v); },
  async 'h-evidence'(el) {
    const box = document.getElementById(`ev-${el.dataset.v}-${el.dataset.item}`);
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    const r = await api(`/api/guidelines/versions/${el.dataset.v}/evidence/${encodeURIComponent(el.dataset.item)}`);
    box.innerHTML = html`${r.feedback.map((f) => html`<div><b>${f.pbName}</b> <span class="muted">${f.title} · ${fmtTime(f.createdAt)}</span><br>AI PB '${f.baselineAction}' → PB '${f.preferredAction}'<br>${f.comment}</div>`)}
      ${r.locked ? html`<p style="margin:0" class="muted">미평가 안건의 평가 ${r.locked}건은 표시하지 않습니다.</p>` : ''}
      ${r.total ? '' : html`<p style="margin:0" class="muted">연결된 평가 기록 없음</p>`}`.s;
    box.hidden = false;
  },
  async 'h-reopen'(el) {
    await api(`/api/candidates/${el.dataset.id}/decide`, { decision: 'reopen' });
    toast('후보로 이동했습니다. 제안 기준 화면에서 검토하십시오.');
    await viewHistory(S.history.layer, S.history.pbId);
  },
  export(el) { return download(el.dataset.kind); },
  async 'reset-password'() {
    const input = document.getElementById('reset-name');
    await api('/api/admin/reset-password', { name: input.value });
    toast(`${input.value} PB 비밀번호 초기화 완료`);
    input.value = '';
  },
  'asset-load': () => loadAsset(),
  async 'asset-save'() {
    const kind = document.getElementById('asset-kind').value;
    let data;
    try { data = JSON.parse(document.getElementById('asset-json').value); } catch { throw new Error('JSON 형식 오류'); }
    await api('/api/assets', { kind, data });
    toast('저장 완료');
    await viewData();
  },
};

document.addEventListener('click', guard(async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (fn) await fn(el, e);
}));

// 글자 입력은 입력창을 다시 그리지 않는다(한글 조합·커서 유지).
document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-in]');
  if (!el) return;
  const key = el.dataset.in;
  if (key === 'q') {
    S.filters.q = el.value;
    refreshColumns();
    return;
  }
  if (key === 'imp-text') {
    S.imp.edits[el.dataset.id] = el.value;
    el.removeAttribute('aria-invalid');
    return;
  }
  const R = S.R;
  if (!R) return;
  if (key === 'chat') {
    R.chatDraft = el.value;
    refreshLive();
    return;
  }
  if (R.submitted) return;
  const f = R.form;
  if (key === 'reason' || key === 'missing' || key === 'principle') f[key] = el.value;
  else if (key === 'thv') f.th[el.dataset.id].value = el.value;
  else if (key === 'r-val') f.rule.val = el.value;
  else if (key === 'r-prod') f.rule.prod = el.value;
  else if (key === 'r-why') f.rule.why = el.value;
  formChanged(false);
});

document.addEventListener('change', guard(async (e) => {
  const el = e.target.closest('[data-ch]');
  if (!el) return;
  const key = el.dataset.ch;
  if (key === 'theme') {
    store.set('pb_theme', el.value === 'prev' ? 'prev' : 'mp008');
    document.documentElement.dataset.theme = curTheme();
    return;
  }
  if (key === 'cat' || key === 'sort') {
    S.filters[key] = el.value;
    refreshColumns();
  } else if (key === 'reject' && S.R && !S.R.submitted) {
    const set = new Set(S.R.form.rejected);
    if (el.checked) set.add(el.value);
    else set.delete(el.value);
    S.R.form.rejected = [...set];
    formChanged(false);
  } else if (key === 'imp-fb' || key === 'imp-pf') {
    S.imp[key === 'imp-fb' ? 'fb' : 'pf'] = el.value;
    renderImprove();
    document.getElementById(key)?.focus();
  } else if (key === 'history-pb' && el.value) {
    location.hash = `#/history/pb/${el.value}`;
  } else if (key === 'asset-kind') fillAssets();
  else if (key === 'asset-id') loadAsset();
}));

document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (d.tagName === 'DETAILS' && d.dataset.sec && S.R) S.R.open[d.dataset.sec] = d.open;
  if (d.tagName === 'DETAILS' && d.dataset.editId) S.imp.editOpen[d.dataset.editId] = d.open;
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalRoot.innerHTML) closeModal();
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target.matches?.('[role="tab"][data-act="imp-tab"]')) {
    const tabs = [...document.querySelectorAll('[role="tab"][data-act="imp-tab"]')];
    const i = tabs.indexOf(e.target);
    if (i >= 0 && tabs.length) {
      e.preventDefault();
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      S.imp.tab = next.dataset.tab;
      renderImprove();
      document.querySelector(`[data-act="imp-tab"][data-tab="${next.dataset.tab}"]`)?.focus();
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.id === 'chat-draft') {
    e.preventDefault();
    sendChat();
  }
});

// ---------- 라우팅 ----------
const route = guard(async () => {
  if (!S.token) return renderLogin();
  if (!S.meta) S.meta = await api('/api/meta');
  if (!S.me) S.me = await api('/api/me');
  modalRoot.innerHTML = '';
  app.inert = false;
  S.lastFocus = null;
  const [, pageName = 'board', arg, arg2] = location.hash.split('/');
  const id = arg && decodeURIComponent(arg);
  if (pageName !== 'review') await flushDraft();
  if (pageName === 'review' && id) return viewReview(id);
  S.R = pageName === 'review' ? S.R : null;
  window.scrollTo(0, 0);
  if (pageName === 'compare') return viewCompare(id);
  if (pageName === 'guidelines') return viewGuidelines();
  if (pageName === 'history') return viewHistory(arg === 'pb' ? 'pb' : 'company', arg2);
  if (pageName === 'improve') return viewImprove();
  if (pageName === 'data') return viewData();
  if (pageName === 'archive') return viewArchive();
  return viewBoard();
});
window.addEventListener('hashchange', route);
route();
