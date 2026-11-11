import { portraitImg } from './portrait.js';

// ---------- 공통 ----------
class Raw { constructor(s) { this.s = s; } }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ren = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(ren).join('') : v == null || v === false ? '' : esc(v));
const html = (s, ...v) => new Raw(s.reduce((o, c, i) => o + c + (i < v.length ? ren(v[i]) : ''), ''));

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 환경에서는 무시 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 저장 불가 환경에서는 무시 */ } },
};

const state = { token: store.get('pb_token'), me: null, meta: null, session: null, tab: 'market', intro: null, liveDelta: {}, boardCat: 'all' };
const app = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(state.token ? { authorization: `Bearer ${state.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    logout();
    throw new Error(data.error || '다시 입장해 주세요');
  }
  if (!res.ok) throw new Error(data.error || '요청에 실패했습니다');
  return data;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
const guard = (fn) => async (...a) => {
  try { return await fn(...a); } catch (e) { toast(e.message); console.error(e); }
};

function logout() {
  state.token = null;
  state.me = null;
  store.del('pb_token');
  renderTitle();
}

const portrait = (mood, traits, cls = '') => html`<div class="portrait-frame ${cls}">${new Raw(portraitImg(mood, traits))}</div>`;

const signClass = (s) => {
  const t = String(s ?? '');
  if (/^[-−]|하락|급락|축소|둔화/.test(t)) return 'down';
  if (/^\+|상승|급등|확대/.test(t)) return 'up';
  return '';
};
const pctCls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const signed = (v) => `${v > 0 ? '+' : ''}${v}%`;

function gauge(label, value, color, delta) {
  return html`<div class="gauge"><div class="gauge-head"><span>${label}</span><span>${value || '-'}${delta ? html` <span class="delta">(${delta > 0 ? '+' : ''}${delta})</span>` : ''}</span></div>
    <div class="gauge-track"><div class="gauge-fill" style="width:${Math.max(0, Math.min(100, value))}%;--c:${color}"></div></div></div>`;
}
function bipolar(label, left, right, value) {
  return html`<div class="gauge bipolar"><div class="gauge-head"><span>${label}</span><span>${Math.round(value)}</span></div>
    <div class="gauge-track"><span class="marker" style="left:${Math.max(2, Math.min(98, value))}%"></span></div>
    <div class="ends"><span>${left}</span><span>${right}</span></div></div>`;
}
const ABILITY_COLORS = { market: 'var(--slate)', client: 'var(--rose)', fit: 'var(--sage)', product: 'var(--lilac)', risk: 'var(--amber)' };

// ---------- 타이틀 ----------
function renderTitle() {
  modalRoot.innerHTML = '';
  app.innerHTML = html`<div class="title-screen"><div class="title-box">
    ${portrait('normal', { activity: 50, boldness: 50 })}
    <div class="win">
      <p class="big-logo">PB 메이커</p><p class="tagline">PRIVATE BANKER MAKER</p>
      <p>선배님, 저는 수습 PB <b>새봄</b>입니다. 시장과 고객 상황을 보고 제안을 올릴 테니, 잘한 점과 고칠 점을 가르쳐 주세요.</p>
      <form id="login">
        <label class="field"><span>PB 이름</span><input class="input" name="name" required maxlength="30" autocomplete="off"></label>
        <label class="field"><span>비밀번호</span><input class="input" name="password" type="password" required minlength="4" maxlength="100" autocomplete="current-password"></label>
        <p class="note" style="margin:-2px 0 8px">처음 입장할 때 정한 비밀번호로 다음부터 본인을 확인합니다.</p>
        <label class="field" id="access-field" hidden><span>입장 코드</span><input class="input" name="accessCode" type="password" autocomplete="off"></label>
        <label class="field"><span>지점 (선택)</span><input class="input" name="branch" maxlength="30" autocomplete="off"></label>
        <details class="small muted"><summary style="color:inherit">관리자로 입장</summary>
          <label class="field" style="margin-top:6px"><span>관리자 코드</span><input class="input" name="adminCode" type="password" autocomplete="off"></label>
        </details>
        <p style="margin:10px 0 0"><button class="btn pink" style="width:100%">근무 시작</button></p>
      </form>
    </div></div></div>`.s;
  fetch('/api/meta').then((r) => r.json()).then((meta) => {
    document.getElementById('access-field')?.toggleAttribute('hidden', !meta.accessRequired);
  }).catch(() => {});
  document.getElementById('login').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await api('/api/login', { name: f.get('name'), password: f.get('password'), accessCode: f.get('accessCode') || undefined, branch: f.get('branch'), adminCode: f.get('adminCode') || undefined });
    state.token = r.token;
    state.me = r.me;
    store.set('pb_token', r.token);
    location.hash = '#/board';
    route();
  }));
}

function shell(active, content) {
  const m = state.me;
  const links = [['board', '안건판'], ['compare', '비교 검토'], ['guidelines', '가이드라인'], ['history', '변경 이력'], ['data', '데이터·시나리오']];
  return html`<header class="topbar">
    <a class="logo" href="#/board">PB 메이커</a>
    <span class="calendar">2026년 11월 2일 (월)</span>
    <nav class="nav">${links.map(([k, l]) => html`<a href="#/${k}" class="${active === k ? 'on' : ''}">${l}</a>`)}</nav>
    <div class="who">
      <span class="tag gold" title="제안 문장을 만드는 방식">${state.meta.llm ? 'Claude 모드' : '규칙 엔진 모드'}</span>
      <span class="tag gold">회사정책 v${state.meta.companyVersion}</span>
      <span>${m.name} PB${m.isAdmin ? ' (관리자)' : ''}</span>
      <button class="btn ghost sm" data-act="logout">퇴근</button>
    </div>
  </header><main class="main">${content}</main>`.s;
}

// ---------- 안건판 ----------
const NATURE_TAG = { market_event: 'blue', holding: 'gray', statement: 'pink', combined: 'assumed' };
const statusOf = (mine, featured) => (mine?.status === 'submitted' ? ['done', '✓ 평가 완료'] : mine?.status === 'open' ? ['open', '… 진행 중'] : featured ? ['featured', '★ 우선 안건'] : ['', '미평가']);

async function viewBoard() {
  const [sc, me] = await Promise.all([api('/api/scenarios'), api('/api/me')]);
  state.me = me;
  state.board = sc;
  const traits = { activity: me.activity, boldness: me.boldness, level: me.level };
  // 우선 안건은 기준집 안건에서만 고른다. 시장×고객 종합 점검은 보관함으로 옮겼다.
  const next = sc.cases.find((k) => k.featured && k.mine?.status !== 'submitted');
  const featured = sc.cases.filter((k) => k.featured);
  const featuredDone = featured.filter((c) => c.mine?.status === 'submitted').length;
  const done = sc.cases.filter((k) => k.mine?.status === 'submitted').length;
  app.innerHTML = shell('board', html`<div class="board">
    <aside class="side-stack">
      <div class="win">
        ${portrait(next ? 'normal' : 'smile', traits)}
        <div class="nameplate">${me.level} PB 새봄</div>
        <div class="small muted" style="text-align:center">지도 선배: ${me.name} · 평가 ${me.done}건</div>
      </div>
      <div class="win">
        <div class="win-title">성향</div>
        ${bipolar('활동 적극성', '신중', '적극', me.activity)}
        ${bipolar('투자 과감성', '보수', '과감', me.boldness)}
        <div class="win-title" style="margin-top:8px">능력치</div>
        ${state.meta.scoreItems.map((s) => gauge(s.label, me.abilities[s.id], ABILITY_COLORS[s.id]))}
      </div>
    </aside>
    <section class="win">
      <div class="toolbar">
        <div class="grow"><h2 style="color:var(--title);font-size:18px">이번 달 안건</h2>
        <span class="small muted">현업 기준집 안건 ${sc.cases.length}개 중 ${done}개 평가 · 우선 안건 ${featuredDone}/${featured.length} 완료. 같은 안건을 여러 PB가 평가하면 의견을 비교할 수 있습니다.</span></div>
        ${next ? html`<button class="btn pink" data-act="open" data-case="${next.id}">다음 우선 안건 시작 ▶</button>` : html`<span class="tag gold">우선 안건 완료!</span>`}
      </div>
      <div class="paper board-pane">${caseList(sc)}</div>
      <div class="archive-strip">
        <span><b>보관함</b> · 이전에 쓰던 시장×고객 종합 점검 ${sc.archive.scenarios}개와 수집한 평가 ${sc.archive.feedback}건을 따로 보관해 두었습니다.</span>
        <a class="btn ghost sm" style="text-decoration:none" href="#/archive">보관함 열기</a>
      </div>
    </section>
  </div>`);
}

function caseList(sc) {
  const cat = state.boardCat;
  const used = [...new Set(sc.cases.map((k) => k.category))];
  const list = cat === 'all' ? sc.cases : sc.cases.filter((k) => k.category === cat);
  return html`
    <p class="small muted" style="margin:0 0 8px">현업 PB들이 모은 제안 기준집(12개 대분류·81개 통합규칙)에서 뽑은 상황입니다. 시장·고객·상품 중 필요한 정보만 담았고, 같은 규칙도 고객 상황에 따라 제안이 달라지도록 변형했습니다.</p>
    <div class="radio-row cat-filter" role="radiogroup" aria-label="대분류">
      <label><input type="radio" name="cat" value="all" data-act="board-cat" ${new Raw(cat === 'all' ? 'checked' : '')}>전체</label>
      ${used.map((c) => html`<label><input type="radio" name="cat" value="${c}" data-act="board-cat" ${new Raw(cat === c ? 'checked' : '')}>${c}. ${sc.categories[c]}</label>`)}
    </div>
    <div class="case-grid">${list.map((k) => {
      const [cls, label] = statusOf(k.mine, k.featured);
      const who = [k.client ? `${k.client.name} · ${k.client.tagline}` : '', k.targets ? `대상 고객 ${k.targets}명` : '', k.market ? `시장: ${k.market}` : ''].filter(Boolean).join(' / ');
      return html`<button class="case-card ${cls}" data-act="open" data-case="${k.id}" aria-label="${k.title}: ${label}">
        <span class="case-tags"><span class="tag gold">${k.category}. ${sc.categories[k.category]}</span> <span class="tag ${NATURE_TAG[k.nature]}">${sc.natures[k.nature]}</span></span>
        <b>${k.title}</b>
        <span class="small">${k.trigger}</span>
        <span class="note">${who}</span>
        <span class="case-foot"><span>${label}</span><span class="note">${k.ruleIds.join(' · ')} · PB ${k.responders}명 응답</span></span>
      </button>`;
    })}</div>`;
}

// 보관함: 기준집 안건 이전의 시장×고객 종합 점검. 지난 평가를 다시 보거나 이어서 평가할 수 있다.
async function viewArchive() {
  const sc = await api('/api/scenarios');
  const admin = state.me.isAdmin;
  app.innerHTML = shell('board', html`
    <p style="margin:0 0 8px"><a class="btn ghost sm" href="#/board" style="text-decoration:none">◀ 안건판</a></p>
    <section class="win">
      <div class="toolbar">
        <div class="grow"><h2 style="color:var(--title);font-size:18px">보관함: 시장×고객 종합 점검</h2>
        <span class="small muted">기준집 안건을 도입하기 전에 쓰던 시나리오입니다. 시나리오 ${sc.archive.scenarios}개 · 평가 ${sc.archive.feedback}건 · 참여 PB ${sc.archive.pbs}명</span></div>
        ${admin ? html`<button class="btn" data-act="export" data-kind="archive">보관 시나리오 내려받기 (JSON)</button>` : ''}
      </div>
      <p class="small" style="margin:0 0 8px">수집한 평가와 그 평가로 만든 가이드라인은 그대로 유지됩니다. 지난 평가를 다시 보거나 필요하면 이어서 평가할 수 있지만, 우선 안건과 진행률에서는 빠집니다.</p>
      <div class="paper">${matrixPane(sc)}</div>
    </section>`);
}

function matrixPane(sc) {
  return html`
    <p class="small muted" style="margin:0 0 8px">시장 국면 5개와 고객 8명을 모두 조합한 종합 점검입니다.</p>
    <div class="matrix-wrap"><table class="matrix">
      <thead><tr><th>고객 \\ 시장</th>${sc.markets.map((m) => html`<th title="${m.summary}"><b>${m.name}</b>${m.label}</th>`)}</tr></thead>
      <tbody>${sc.clients.map((c) => html`<tr>
        <th><b>${c.name}${c.age ? ` · ${c.age}${typeof c.age === 'number' ? '세' : ''}` : ''}</b>${c.tagline}<br><span class="muted">${c.familiarityLabel}</span></th>
        ${sc.markets.map((m) => {
          const cell = sc.cells[`${m.id}:${c.id}`];
          const [cls, label] = statusOf(cell.mine, cell.featured);
          return html`<td><button class="cell ${cls}" data-act="open" data-case="${m.id}:${c.id}" aria-label="${m.name}, ${c.name}: ${label}">${label}<br><span class="muted">PB ${cell.responders}명 응답</span></button></td>`;
        })}
      </tr>`)}</tbody>
    </table></div>
    <div class="legend">
      <span><i class="swatch" style="border-color:var(--gold);background:rgba(240,205,110,.25)"></i>진행 중</span>
      <span><i class="swatch" style="border-color:var(--sage);background:rgba(85,208,172,.25)"></i>평가 완료</span>
    </div>
    <div class="market-strip">${sc.markets.map((m) => html`<article><b>${m.name}</b> <span class="tag ${m.basis === 'news' ? 'news' : 'assumed'}">${m.basis === 'news' ? `뉴스 기준 ${m.asOf}` : '가상'}</span><br>${m.summary}</article>`)}</div>`;
}

// ---------- 상담실 ----------
// 안건마다 있는 정보만 탭으로 보여 준다. 시장이 없는 안건도 있고, 여러 고객을 다루는 안건도 있다.
function roomTabs(s) {
  const tabs = [];
  if (!s.case.legacy) tabs.push(['situation', '상황']);
  if (s.market) tabs.push(['market', '시장 정세']);
  if (s.client) tabs.push(['client', '고객 카드']);
  if (s.targets?.length) tabs.push(['targets', `대상 고객 ${s.targets.length}명`]);
  tabs.push(['proposal', '제안서']);
  return tabs.map(([k, l], i) => [k, `${'①②③④⑤'[i]} ${l}`]);
}

const INTRO_LINES = {
  situation: (s) => ['thinking', `선배님, 이번 안건은 '${s.case.title}'입니다. ${s.case.trigger}.`],
  market: (s) => ['thinking', `시장부터 보고드릴게요. ${s.proposal.marketRead?.summary || s.market.summary}`],
  client: (s) => ['normal', `이번 고객은 ${s.client.name}님입니다. ${s.proposal.clientRead?.summary || s.client.tagline}`],
  targets: (s) => ['normal', `이 일로 챙길 고객이 ${s.targets.length}명입니다. 고객마다 상황이 달라요.`],
  proposal: (s) => ['smile', `그래서 제 제안은 '${s.proposal.actionLabel}'입니다. ${s.proposal.headline}. 어떻게 보시나요? 고칠 점을 말씀해 주세요!`],
};
const introSteps = (s) => roomTabs(s).map(([tab]) => ({ tab, mood: INTRO_LINES[tab](s)[0], line: (x) => INTRO_LINES[tab](x)[1] }));

async function viewRoom(id) {
  const s = await api(`/api/sessions/${id}`);
  state.session = s;
  const chatted = s.messages.some((m) => m.role === 'pb');
  state.intro = chatted || s.status !== 'open' ? null : 0;
  state.tab = state.intro === 0 ? roomTabs(s)[0][0] : 'proposal';
  state.mood = 'normal';
  state.liveDelta = {};
  renderRoom();
  if (state.intro === 0) showIntro();
}

function showIntro() {
  const step = introSteps(state.session)[state.intro];
  state.tab = step.tab;
  state.mood = step.mood;
  renderRoom();
  typeLine(step.line(state.session));
}

function renderRoom() {
  const s = state.session;
  const me = state.me;
  const traits = s.proposal.traits;
  const readonly = s.status !== 'open';
  app.innerHTML = shell('board', html`<div class="room">
    <aside class="col-left">
      ${portrait(state.mood || 'normal', { ...traits, level: me.level })}
      <div class="win">
        <div class="nameplate" style="margin-top:0">${me.level} PB 새봄</div>
        <div class="win-title">이번 제안의 성향</div>
        ${bipolar('활동 적극성', '신중', '적극', traits.activity)}
        ${bipolar('투자 과감성', '보수', '과감', traits.boldness)}
      </div>
      <div class="win" id="ability-box">${abilityBox(s)}</div>
    </aside>
    <section class="stage">
      <div class="tabs" role="tablist">
        ${roomTabs(s).map(([k, l]) => html`<button role="tab" aria-selected="${state.tab === k}" class="${state.tab === k ? 'on' : ''}" data-act="tab" data-tab="${k}">${l}</button>`)}
        <span class="spacer"></span>
        <span class="scen-title">${s.case.legacy ? '[보관] ' : `${s.case.ruleIds.join('·')} · `}${s.case.title} · 회사정책 v${s.companyVersion}</span>
        ${s.status === 'open' && s.latestCompanyVersion !== s.companyVersion ? html`<span class="tag assumed" title="이미 대화를 시작한 평가는 시작 당시 기준안을 유지합니다. 대화 후 수정안에는 현재 정책이 적용됩니다.">현재 정책 v${s.latestCompanyVersion}</span>` : ''}
      </div>
      <div class="paper sheet" id="sheet" role="tabpanel">${{ situation: situationSheet, market: (x) => marketSheet(x.market), client: clientSheet, targets: targetsSheet, proposal: proposalSheet }[state.tab](s)}</div>
    </section>
    <section class="win dialog">
      <span class="speaker">새봄</span>
      <div class="log" id="log" aria-live="polite">${s.messages.filter((m) => m.role !== 'system').map((m) => html`<p class="${m.role === 'pb' ? 'pb' : 'ai'}">${m.text}</p>`)}<p class="ai" id="typing" hidden></p></div>
      ${state.intro != null
        ? html`<div class="modal-actions"><button class="btn pink" data-act="intro-next">${state.intro < introSteps(s).length - 1 ? '다음 ▶' : '피드백 시작 ▶'}</button><button class="btn ghost" data-act="intro-skip">건너뛰기</button></div>`
        : readonly
          ? html`<div class="modal-actions"><span class="small muted" style="flex:1">제출한 평가입니다. 수정이 필요하면 다시 평가할 수 있습니다.</span><button class="btn ghost" data-act="restart">이 안건 다시 평가</button><a class="btn" style="text-decoration:none" href="#/board">안건판으로</a></div>`
          : html`<div class="chips">${['더 적극적으로 접근해 보자', '더 보수적으로 가자', '확인 질문부터 먼저 하자', '지금은 제안을 보류하자', 'No Action이 맞다', '고객 상황을 놓쳤다'].map((c) => html`<button class="chip" data-act="chip" data-text="${c}">${c}</button>`)}</div>
          <form class="compose" id="compose"><textarea class="textarea" name="text" placeholder="선배의 피드백을 적어 주세요. 예: 인텔 손실부터 다뤄야지. ELS는 빼고 브리핑만 하자." aria-label="피드백 입력"></textarea>
          <button class="btn">보내기</button><button type="button" class="btn pink" data-act="evaluate">평가서 작성</button></form>`}
    </section>
  </div>`);
  const log = document.getElementById('log');
  log.scrollTop = log.scrollHeight;
  document.getElementById('compose')?.addEventListener('submit', guard(sendChat));
  document.querySelector('#compose textarea')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      e.target.form.requestSubmit();
    }
  });
}

function abilityBox(s) {
  const live = s.liveScores || {};
  const fb = s.feedback?.scores;
  return html`<div class="win-title">${fb ? '이번 평가 점수' : '이번 평가 (대화 기준 추정)'}</div>
    ${state.meta.scoreItems.map((it) => {
      const v = fb ? fb[it.id] * 20 : live[it.id] ?? 60;
      return gauge(it.label, v, ABILITY_COLORS[it.id], state.liveDelta[it.id]);
    })}`;
}

function situationSheet(s) {
  const k = s.case;
  const st = s.proposal.situation || {};
  return html`
    <p style="margin:0 0 6px"><span class="tag gold">${k.category}. ${k.categoryLabel}</span> <span class="tag ${NATURE_TAG[k.nature]}">${k.natureLabel}</span> <span class="note">기준집 규칙 ${k.ruleIds.join(', ')}</span></p>
    <h3 style="margin:4px 0">${k.title}</h3>
    <div class="ai-box"><b class="who-says">감지한 계기</b> ${k.trigger}
      ${k.situation.length ? html`<ul>${k.situation.map((x) => html`<li>${x}</li>`)}</ul>` : ''}</div>
    ${st.thresholds?.length ? html`<h3>적용한 기준값 ${st.fired ? html`<span class="tag news">기준 충족</span>` : html`<span class="tag gray">기준 미달</span>`}</h3>
      <table class="data-table"><thead><tr><th>ID</th><th>기준 항목</th><th class="num">현재 값</th><th>근거</th></tr></thead><tbody>
      ${st.thresholds.map((t) => html`<tr><td class="note">${t.id}</td><td>${t.label}</td><td class="num">${t.value}${t.unit || ''}${t.default != null && t.default !== t.value ? html` <span class="note">(기본 ${t.default})</span>` : ''}</td><td>${basisLabel(t.basis)}</td></tr>`)}
      </tbody></table><p class="note" style="margin:4px 0 0">'원문 미기재(임시값)'은 현업 원문에 수치가 없어 임시로 정한 값입니다. 평가서에서 적절한지 알려 주세요.</p>` : ''}
    ${st.conflicts?.length ? html`<h3>충돌하는 규칙</h3>${st.conflicts.map((c) => html`<div class="conflict-box"><b>${c.id} ${c.title}</b><br><span class="small">새봄이 적용한 원칙: ${c.label}</span></div>`)}
      <p class="note" style="margin:4px 0 0">기준집 공통 원칙: 제약형 규칙이 제안형 규칙보다 먼저, 최근 상담 내용이 과거 요청보다 먼저, 고객 보호가 운용 효율보다 먼저입니다.</p>` : ''}`;
}

function basisLabel(b) {
  if (!b) return '';
  return /임시값/.test(b) ? html`<span class="tag assumed">${b}</span>` : html`<span class="note">${b}</span>`;
}

function targetsSheet(s) {
  return html`<p class="small muted" style="margin:0 0 8px">이 안건에서 함께 챙겨야 할 고객입니다. 같은 사건이라도 고객 상황에 따라 대응이 달라집니다.</p>
    <div class="pb-cards">${s.targets.map((c) => html`<article class="paper pb-card">
      <h4><span>${c.name} 고객</span><span class="tag gray">${c.familiarityLabel}</span></h4>
      <p class="small" style="margin:0 0 4px">${c.tagline}</p>
      <p class="note" style="margin:0 0 4px">${c.profile?.age ? `${c.profile.age}세` : c.profile?.ageHint || ''} · ${c.riskLabel || '진단 전'} · ${c.assetsNote || ''}</p>
      <table class="data-table"><tbody>${c.holdings.map((h) => html`<tr><td>${h.name}</td><td class="num">${h.weight}%</td><td class="num ${pctCls(h.currentReturn)}">${signed(h.currentReturn)}</td></tr>`)}</tbody></table>
      ${c.notes?.length ? html`<p class="note" style="margin:4px 0 0">${c.notes[0].date}: ${c.notes[0].text}</p>` : ''}
    </article>`)}</div>`;
}

function basisTag(b) {
  return b === 'news' ? html`<span class="tag news">뉴스</span>` : html`<span class="tag assumed">가정</span>`;
}

function marketSheet(m) {
  // 제안서에는 승인된 시장 판단 보정까지 들어 있다.
  const view = state.session?.proposal?.marketRead || m.aiView;
  return html`
    <div class="ai-box"><b class="who-says">새봄의 시장 판단</b> ${view.summary}
      <ul>${view.points.map((p) => html`<li>${p}</li>`)}</ul>
      <span class="note">불확실성: ${view.uncertainty}</span></div>
    <p style="margin:0 0 6px"><b>${m.name}</b> <span class="tag ${m.basis === 'news' ? 'news' : 'assumed'}">${m.basis === 'news' ? '최근 뉴스 기반' : '가상 시나리오'}</span> <span class="note">${m.asOf}</span><br>${m.summary}</p>
    <div class="two">${m.sections.map((sec) => html`<div><h3>${sec.title}</h3><table class="data-table"><tbody>
      ${sec.rows.map((r) => html`<tr><td>${r.label} ${r.note ? html`<br><span class="note">${r.note}</span>` : ''}</td><td class="num">${r.value}</td><td class="num ${signClass(r.change)}">${r.change}</td><td>${basisTag(r.basis)}</td></tr>`)}
    </tbody></table></div>`)}</div>
    <div class="two">
      <div><h3>대표 종목·상품</h3><table class="data-table"><tbody>
        ${m.movers.up.map((x) => html`<tr><td>▲ ${x.name}<br><span class="note">${x.note}</span></td><td class="num up">${x.chg}</td></tr>`)}
        ${m.movers.down.map((x) => html`<tr><td>▼ ${x.name}<br><span class="note">${x.note}</span></td><td class="num down">${x.chg}</td></tr>`)}
      </tbody></table></div>
      <div><h3>테마</h3>
        ${[['up', '상승', 'pink'], ['down', '하락', 'blue'], ['new', '신규 부상', 'gold-t']].map(([k, l, c]) => html`<p style="margin:0 0 4px"><span class="tag ${c === 'gold-t' ? 'assumed' : c}">${l}</span> ${m.themes[k].map((t) => html`<b>${t.name}</b> <span class="note">${t.note}</span> `)}</p>`)}
        <h3>국제 정치·사회 이슈</h3>
        <ul>${m.issues.map((i) => html`<li><b>${i.title}</b>: ${i.detail}</li>`)}</ul>
      </div>
    </div>
    ${m.sources?.length ? html`<details class="section-gap"><summary>근거 뉴스 ${m.sources.length}건 보기</summary><ul class="small">${m.sources.map((x) => html`<li><a href="${x.url}" target="_blank" rel="noopener noreferrer">${x.title}</a></li>`)}</ul></details>` : ''}`;
}

const unknown = () => html`<span class="unknown" title="아직 파악하지 못한 정보">???</span>`;
const val = (v) => (v == null || v === '' ? unknown() : v);

function clientSheet(s) {
  const c = s.client;
  const pr = s.proposal.clientRead;
  const p = c.profile || {};
  return html`
    <div class="ai-box"><b class="who-says">새봄의 고객 판단</b> ${pr.summary}
      ${pr.points.length ? html`<ul>${pr.points.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
      ${pr.unknowns.length ? html`<span class="note">아직 모르는 것: ${pr.unknowns.join(', ')}</span>` : ''}</div>
    <div class="two">
      <div><h3>${c.name} 고객 <span class="tag gray">${c.familiarityLabel}</span></h3>
        <table class="data-table"><tbody>
          <tr><th>나이·성별</th><td>${p.age ? `${p.age}세` : p.ageHint || unknown()} / ${val(p.gender)}</td></tr>
          <tr><th>직업</th><td>${val(p.job)}</td></tr>
          <tr><th>연소득</th><td>${val(p.income)}</td></tr>
          <tr><th>가족</th><td>${val(p.family)}</td></tr>
          <tr><th>투자성향</th><td>${c.riskLabel || html`<span class="pill warn">진단 전</span>`}</td></tr>
          <tr><th>자산</th><td>${c.assetsNote || unknown()}</td></tr>
          <tr><th>기대 방향</th><td>${val(c.goal)}</td></tr>
          <tr><th>기대 수준</th><td>${val(c.expectation)}</td></tr>
        </tbody></table>
      </div>
      <div><h3>금융 이벤트</h3>
        ${c.events.length ? html`<ul class="timeline">${c.events.map((e) => html`<li class="${e.type === 'past' ? 'past' : ''}"><b>${e.when}</b> ${e.title} ${e.amount ? html`<span class="note">${e.amount}</span>` : ''} ${e.funded === true ? html`<span class="tag news">자금 확보</span>` : e.funded === false ? html`<span class="tag pink">자금 미확보</span>` : ''}</li>`)}</ul>` : html`<p class="note">파악된 이벤트가 없습니다.</p>`}
        <h3>우려 · 기대 · 관심</h3>
        <p style="margin:0 0 3px"><span class="tag blue">우려</span> ${c.concerns?.length ? c.concerns.join(' / ') : unknown()}</p>
        <p style="margin:0 0 3px"><span class="tag pink">기대</span> ${c.hopes?.length ? c.hopes.join(' / ') : unknown()}</p>
        <p style="margin:0"><span class="tag assumed">최근 관심</span> ${c.interests?.length ? c.interests.join(' / ') : unknown()}</p>
      </div>
    </div>
    <h3>보유 종목·상품${s.market ? ' (이 시장 시나리오 반영 평가)' : ''}</h3>
    ${c.holdings.length ? html`<table class="data-table"><thead><tr><th>상품</th><th class="num">비중</th><th class="num">평가손익</th><th class="num">시나리오 등락</th><th>메모</th></tr></thead><tbody>
      ${c.holdings.map((h) => html`<tr><td>${h.name}</td><td class="num">${h.weight}%</td><td class="num ${pctCls(h.currentReturn)}">${signed(h.currentReturn)}</td><td class="num ${pctCls(h.move)}">${h.move ? signed(h.move) : '-'}</td><td class="note">${h.note || ''}</td></tr>`)}
    </tbody></table>` : html`<p class="note">당사 보유 내역이 없습니다.</p>`}
    <h3>상담 메모</h3>
    <ul class="timeline">${c.notes.map((n) => html`<li><b>${n.date}</b> ${n.text}</li>`)}</ul>`;
}

const SIDE_LABEL = { buy: '매수·운용', reduce: '축소', inform: '안내' };
const tableBlock = (t) => (t && t.rows?.length ? html`<h3>${t.title}</h3><div style="overflow-x:auto"><table class="data-table"><thead><tr>${t.columns.map((c) => html`<th>${c}</th>`)}</tr></thead><tbody>${t.rows.map((r) => html`<tr>${r.map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody></table></div>` : '');

function proposalSheet(s) {
  const p = s.proposal;
  const isRevised = JSON.stringify(s.baseline.items) !== JSON.stringify(p.items) || s.baseline.action !== p.action;
  const list = (title, arr, fmt = (x) => x.text) => (arr?.length ? html`<h3>${title}</h3><ul>${arr.map((x) => html`<li>${fmt(x)}</li>`)}</ul>` : '');
  return html`
    ${isRevised ? html`<div class="revised">피드백을 반영한 수정안입니다. 1차 기준안: ${s.baseline.actionLabel}</div><br>` : html`<div class="revised">1차 기준안: 모든 PB에게 같은 제안을 보여 줍니다.</div><br>`}
    <span class="stamp ${p.action}">${p.actionLabel}</span>
    <p class="headline">${p.headline}</p>
    <h3>제안 이유</h3>
    <ul>${p.rationale.map((r) => html`<li>${r}</li>`)}</ul>
    ${p.alerts?.length ? html`<div class="alert-box">${p.alerts.map((a) => html`<div>⚠ ${a.text}</div>`)}</div>` : ''}
    ${p.holds?.length ? html`<h3>보류·제외</h3><ul class="hold-list">${p.holds.map((h) => html`<li>${h.text}</li>`)}</ul>` : ''}
    ${list('고객에게 먼저 여쭐 것', p.questions)}
    ${list(p.action === 'briefing' ? '브리핑 포인트' : '상담 포인트', p.points)}
    ${tableBlock(p.table)}
    ${tableBlock(p.extraTable)}
    ${p.items.length ? html`<h3>대상 종목·상품</h3>
    <table class="data-table"><thead><tr><th>구분</th><th>상품</th><th>규모</th><th>위험등급</th><th>이유</th></tr></thead><tbody>
      ${p.items.map((i) => html`<tr><td class="side-${i.side}">${SIDE_LABEL[i.side] || i.side}</td><td><b>${i.name}</b><br><span class="note">${i.typeLabel}</span></td><td>${i.weightText}</td><td class="note">${i.riskLabel}</td><td>${i.why}</td></tr>`)}
    </tbody></table>` : ''}
    ${p.referral ? html`<h3>전문가 연결</h3><p style="margin:0 0 6px"><b>${p.referral.to}</b>: ${p.referral.text}</p>` : ''}
    ${list('할 일·알림', p.todos, (t) => html`<b>${t.when}</b> ${t.text}`)}
    ${list('고객 정보 기록', p.records)}
    ${p.risks.length ? html`<h3>리스크 고지</h3><ul>${p.risks.map((r) => html`<li>${r}</li>`)}</ul>` : ''}
    <h3>고객 대화 예시</h3>
    <div class="script">${p.script}</div>
    <p style="margin:8px 0"><b>다음 단계:</b> ${p.nextStep}</p>
    ${p.citations.length ? html`<h3>적용한 가이드라인</h3><ul class="small">${p.citations.map((c) => html`<li><span class="tag ${c.layer === 'pb' ? 'pink' : 'blue'}">${c.layer === 'pb' ? '내 취향' : '회사정책'} ${c.id}</span> ${c.text}</li>`)}</ul>` : ''}`;
}

let typeTimer;
function typeLine(text) {
  const el = document.getElementById('typing');
  if (!el) return;
  clearInterval(typeTimer);
  el.hidden = false;
  el.textContent = '';
  const log = document.getElementById('log');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) {
    el.textContent = text;
    log.scrollTop = log.scrollHeight;
    return;
  }
  let i = 0;
  typeTimer = setInterval(() => {
    i += 2;
    el.textContent = text.slice(0, i);
    log.scrollTop = log.scrollHeight;
    if (i >= text.length) clearInterval(typeTimer);
  }, 22);
}

async function sendChat(e) {
  e.preventDefault();
  const form = e.target;
  const text = form.text.value.trim();
  if (!text) return;
  await submitChat(text);
}

async function submitChat(text) {
  const s = state.session;
  s.messages.push({ role: 'pb', text });
  renderRoom();
  const r = await api(`/api/sessions/${s.id}/chat`, { text });
  s.proposal = r.proposal;
  s.overrides = r.overrides;
  state.liveDelta = {};
  for (const [k, v] of Object.entries(r.interp.scoreDeltas)) state.liveDelta[k] = v;
  s.liveScores = r.liveScores;
  s.messages.push({ role: 'ai', text: r.reply });
  state.mood = r.expression;
  if (r.revised) state.tab = 'proposal';
  renderRoom();
  const paragraphs = document.querySelectorAll('#log p.ai:not(#typing)');
  const last = paragraphs[paragraphs.length - 1];
  if (last) {
    last.remove();
    typeLine(r.reply);
  }
}

// ---------- 평가서 ----------
function openEvaluate() {
  const s = state.session;
  const M = state.meta;
  const p = s.proposal;
  const live = s.liveScores || {};
  const items = M.scoreItems.filter((it) => it.id !== 'market' || s.case.hasMarket);
  const form = { scores: {} };
  for (const it of items) form.scores[it.id] = live[it.id] != null ? Math.max(1, Math.min(5, Math.round(live[it.id] / 20))) : null;
  const askMap = { market: '시장 상황을 제대로 읽었나요?', client: '고객 상황과 니즈를 제대로 파악했나요?', fit: '이 시점에 이 제안 형태가 바람직한가요?', product: '상품·자료·질문 구성이 적절한가요?', risk: '위험 고지와 규정 준수가 충분한가요?' };
  const st = s.baseline.situation || {};
  const radios = (name, options, checked) => html`<div class="radio-row">${Object.entries(options).map(([v, l]) => html`<label><input type="radio" name="${name}" value="${v}" ${new Raw(String(checked) === String(v) ? 'checked' : '')}>${l}</label>`)}</div>`;
  const comps = [...new Map([...s.baseline.components, ...p.components].map((c) => [c.id, c])).values()];
  const byKind = {};
  for (const c of comps) (byKind[c.kind] ||= []).push(c);
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-label="평가서"><form class="win modal" id="eval">
    <div class="win-title">평가서: ${s.case.title}</div>
    <div class="paper">
      ${items.map((it) => html`<div class="eval-row"><b>${it.label}</b>
        <span class="stars" role="radiogroup" aria-label="${it.label}" data-item="${it.id}">${[1, 2, 3, 4, 5].map((n) => html`<button type="button" class="star ${form.scores[it.id] >= n ? 'on' : ''}" data-n="${n}" aria-label="${n}점">★</button>`)}</span>
        <span class="note">${askMap[it.id]}</span></div>`)}
      <p class="note" style="margin:6px 0 0">대화 내용으로 미리 채운 점수가 있으면 수정할 수 있습니다.${s.case.hasMarket ? '' : ' 시장 시나리오가 없는 안건이라 시장 판단 점수는 받지 않습니다.'}</p>
    </div>
    <div class="paper">
      <b>1. 새봄이 이 상황을 PB에게 알린 것이 적절했나요? (필수)</b>
      ${radios('triggerView', M.triggerViews, '')}
      ${st.thresholds?.length ? html`<p style="margin:10px 0 2px"><b>감지 기준값</b> <span class="note">현업 감각과 다르면 방향과 제안값을 알려 주세요. 임시값은 특히 의견이 필요합니다.</span></p>
        ${st.thresholds.map((t) => html`<div class="param-row"><span><span class="note">${t.id}</span> ${t.label} <b>${t.value}${t.unit || ''}</b> ${basisLabel(t.basis)}</span>
          <span class="radio-row">${[[-1, '더 낮게'], [0, '적절'], [1, '더 높게']].map(([v, l]) => html`<label><input type="radio" name="th-${t.id}" value="${v}">${l}</label>`)}</span>
          <input class="input" name="thv-${t.id}" inputmode="decimal" placeholder="제안값 (${t.unit || ''})" aria-label="${t.label} 제안값"></div>`)}` : ''}
    </div>
    <div class="paper">
      <b>2. 내가 이 상황이라면 어떤 형태로 제안하겠습니까?</b>
      ${M.actionGroups.map(([g, ids]) => html`<div class="type-group"><span class="note">${g}</span><div class="radio-row">${ids.map((k) => html`<label title="${M.actionHints[k]}"><input type="radio" name="preferred" value="${k}" ${new Raw(p.action === k ? 'checked' : '')}>${M.actions[k]}</label>`)}</div></div>`)}
      <div class="two" style="margin-top:8px">
        <div><b>처리 방식</b> <span class="note">에이전트와 PB의 역할</span>${radios('execution', M.executionModes, p.mode)}</div>
        <div><b>연락 시점</b>${radios('timing', M.timings, p.timing)}</div>
      </div>
    </div>
    ${comps.length ? html`<div class="paper">
      <b>3. 제안서에서 빼야 할 것</b> <span class="note">불필요하거나 부적절한 요소에 표시하세요.</span>
      ${Object.entries(byKind).map(([kind, list]) => html`<p class="small" style="margin:6px 0 2px"><b>${kind}</b></p><div class="comp-list">${list.map((c) => html`<label><input type="checkbox" name="rejected" value="${c.id}"> ${c.text}</label>`)}</div>`)}
      <label class="field" style="margin:8px 0 0"><span>빠진 것 (선택): 새봄이 놓친 질문·자료·할 일</span><input class="input" name="missing" maxlength="500"></label>
    </div>` : ''}
    ${st.conflicts?.length ? html`<div class="paper">
      <b>4. 규칙이 충돌할 때 무엇을 먼저 해야 하나요? (필수)</b>
      ${st.conflicts.map((c) => html`<p class="small" style="margin:6px 0 2px"><b>${c.id} ${c.title}</b></p>${radios(`cf-${c.id}`, c.options, '')}`)}
    </div>` : ''}
    <div class="paper">
      <div class="two">
        <div><b>활동 적극성</b> <span class="note">새봄의 제안 대비</span>
          <div class="radio-row">${[[-2, '훨씬 신중'], [-1, '신중'], [0, '적절'], [1, '적극'], [2, '훨씬 적극']].map(([v, l]) => html`<label><input type="radio" name="activity" value="${v}" ${v === 0 ? new Raw('checked') : ''}>${l}</label>`)}</div></div>
        <div><b>투자 과감성</b> <span class="note">새봄의 제안 대비</span>
          <div class="radio-row">${[[-2, '훨씬 보수'], [-1, '보수'], [0, '적절'], [1, '과감'], [2, '훨씬 과감']].map(([v, l]) => html`<label><input type="radio" name="boldness" value="${v}" ${v === 0 ? new Raw('checked') : ''}>${l}</label>`)}</div></div>
      </div>
    </div>
    ${s.case.hasMarket ? html`<div class="paper">
      <b>시장을 새봄과 다르게 보십니까?</b> <span class="note">고객과 관계없이 이 시장 자체에 대한 의견입니다. 다르지 않으면 그대로 두세요.</span>
      <div class="radio-row" style="margin:4px 0 8px">${[[1, '더 낙관'], [0, '같음'], [-1, '더 신중']].map(([v, l]) => html`<label><input type="radio" name="stance" value="${v}" ${v === 0 ? new Raw('checked') : ''}>${l}</label>`)}</div>
      <div class="two">
        <div><b class="small">새봄보다 유리하게 보는 자산</b><div class="check-list">${Object.entries(M.assetViews).map(([k, l]) => html`<label><input type="checkbox" name="viewUp" value="${k}"> ${l}</label>`)}</div></div>
        <div><b class="small">새봄보다 불리하게 보는 자산</b><div class="check-list">${Object.entries(M.assetViews).map(([k, l]) => html`<label><input type="checkbox" name="viewDown" value="${k}"> ${l}</label>`)}</div></div>
      </div>
      <label class="field" style="margin:8px 0 0"><span>시장 판단이 다른 이유 (다르게 표시한 경우 필수)</span><input class="input" name="marketReason" maxlength="500"></label>
    </div>` : ''}
    <div class="paper">
      <label class="field"><span>판단 근거 (필수): 왜 그렇게 판단하셨나요?</span><textarea class="textarea" name="comment" required maxlength="2000"></textarea></label>
      <label class="field" style="margin-bottom:0"><span>일반 원칙으로 남기고 싶은 내용 (선택): 비슷한 상황에 늘 적용할 나만의 기준</span><input class="input" name="principle" maxlength="500"></label>
    </div>
    <div class="modal-actions"><button type="button" class="btn ghost" data-act="close-modal">계속 대화하기</button><button class="btn pink">평가 제출</button></div>
  </form></div>`.s;
  const el = document.getElementById('eval');
  el.querySelectorAll('.stars').forEach((g) => {
    g.addEventListener('click', (e) => {
      const b = e.target.closest('.star');
      if (!b) return;
      const n = Number(b.dataset.n);
      form.scores[g.dataset.item] = n;
      g.querySelectorAll('.star').forEach((x) => x.classList.toggle('on', Number(x.dataset.n) <= n));
    });
  });
  el.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(el);
    const miss = items.filter((it) => !form.scores[it.id]);
    if (miss.length) throw new Error(`${miss[0].label} 점수를 선택해 주세요`);
    if (!f.get('triggerView')) throw new Error('새봄이 알린 시점이 적절했는지 골라 주세요');
    const conflictChoice = {};
    for (const c of st.conflicts || []) {
      if (!f.get(`cf-${c.id}`)) throw new Error(`${c.id} 충돌에서 먼저 할 것을 골라 주세요`);
      conflictChoice[c.id] = f.get(`cf-${c.id}`);
    }
    const thresholdViews = {};
    for (const t of st.thresholds || []) {
      const dir = f.get(`th-${t.id}`);
      if (dir != null) thresholdViews[t.id] = { dir: Number(dir), value: f.get(`thv-${t.id}`) || null };
    }
    const r = await api(`/api/sessions/${s.id}/submit`, {
      scores: form.scores,
      preferredAction: f.get('preferred'),
      triggerView: f.get('triggerView'),
      timing: f.get('timing'),
      execution: f.get('execution'),
      thresholdViews,
      conflictChoice,
      rejected: f.getAll('rejected'),
      missing: f.get('missing') || '',
      activityDelta: Number(f.get('activity')),
      boldnessDelta: Number(f.get('boldness')),
      comment: f.get('comment'),
      principle: f.get('principle'),
      marketView: s.case.hasMarket ? { stance: Number(f.get('stance')), up: f.getAll('viewUp'), down: f.getAll('viewDown'), reason: f.get('marketReason') } : undefined,
    });
    state.me = r.after;
    showResult(r);
  }));
}

function showResult(r) {
  const mood = r.total >= 70 ? 'smile' : r.total >= 45 ? 'normal' : 'worried';
  const say = r.total >= 70 ? '칭찬받았어요! 이 판단은 잘 기억해 둘게요.' : r.total >= 45 ? '배울 점이 많았어요. 근거까지 남겨 주셔서 감사합니다.' : '많이 부족했네요… 다음엔 꼭 더 잘해 볼게요!';
  const items = state.meta.scoreItems;
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-label="평가 결과"><div class="win modal narrow">
    <div class="win-title">평가 결과</div>
    <div style="display:grid;grid-template-columns:120px 1fr;gap:12px;align-items:center;margin-bottom:8px">
      ${portrait(mood, { activity: r.after.activity, boldness: r.after.boldness, level: r.after.level })}
      <div><div class="result-total">${r.total}<span style="font-size:16px">점</span></div><p style="margin:4px 0 0">${say}</p></div>
    </div>
    ${items.filter((it) => r.scores[it.id] != null).map((it) => gauge(it.label, r.scores[it.id], ABILITY_COLORS[it.id]))}
    <div class="win-title" style="margin-top:8px">성장 변화</div>
    <p class="small" style="margin:0 0 3px">활동 적극성 ${r.before.activity} → <b>${r.after.activity}</b> · 투자 과감성 ${r.before.boldness} → <b>${r.after.boldness}</b> · ${r.after.level} (평가 ${r.after.done}건)</p>
    <p class="small muted" style="margin:0 0 8px">능력치: ${items.map((it) => `${it.label} ${r.before.abilities[it.id]}→${r.after.abilities[it.id]}`).join(' / ')}</p>
    <div class="modal-actions"><button class="btn pink" data-act="after-result">안건판으로 ▶</button></div>
  </div></div>`.s;
}

// ---------- 비교 검토 ----------
async function viewCompare(key) {
  if (key) return viewCompareDetail(key);
  const d = await api('/api/compare');
  const cellFor = (id, label) => {
    const cell = d.cells[id];
    if (!cell) return html`<button class="heat" disabled>${label}<br>평가 없음</button>`;
    if (cell.locked) return html`<button class="heat" disabled title="이 안건을 평가하면 공개됩니다">${label}<br>PB ${cell.n}명 · 평가 후 공개</button>`;
    const hue = cell.consensus >= 0.7 ? 'rgba(85,208,172,' : cell.consensus >= 0.5 ? 'rgba(240,205,110,' : 'rgba(240,111,151,';
    return html`<button class="heat" style="background:${hue}.28)" data-act="go" data-href="#/compare/${encodeURIComponent(id)}">${label}<br>PB ${cell.n}명 · 일치 ${Math.round(cell.consensus * 100)}% · ${state.meta.actions[cell.topAction] || cell.topAction}</button>`;
  };
  const cats = [...new Set(d.cases.map((k) => k.category))];
  app.innerHTML = shell('compare', html`
    <div class="stat-row">
      <div class="win stat"><b>${d.totals.feedback}</b><span class="small">기준집 안건 평가</span></div>
      <div class="win stat"><b>${d.totals.pbs}</b><span class="small">참여 PB</span></div>
      <div class="win stat"><b>${d.totals.scenarios}/${d.cases.length}</b><span class="small">평가된 안건</span></div>
    </div>
    <section class="win">
      <div class="win-title">현업 기준집 안건</div>
      <p class="small muted" style="margin:0 0 8px">일치도는 가장 많이 선택된 제안 형태의 비율입니다. 낮을수록 PB별 판단이 갈리는 안건입니다. 다른 PB의 의견은 내가 평가를 제출한 안건부터 공개됩니다.</p>
      ${cats.map((c) => html`<h3 style="margin:8px 0 4px">${c}. ${d.categories[c]}</h3><div class="case-grid compact">${d.cases.filter((k) => k.category === c).map((k) => cellFor(k.id, `${k.id} ${k.title}`))}</div>`)}
    </section>
    <details class="win section-gap archive-fold">
      <summary class="win-title">보관함: 시장×고객 종합 점검 (평가 ${d.archive.feedback}건 · 안건 ${d.archive.scenarios}개)</summary>
      <p class="small muted" style="margin:0 0 8px">기준집 안건 이전에 쓰던 시나리오입니다. <a href="#/archive">보관함 보기</a></p>
      <div class="matrix-wrap"><table class="matrix"><thead><tr><th>고객 \\ 시장</th>${d.markets.map((m) => html`<th><b>${m.name}</b>${m.label}</th>`)}</tr></thead>
      <tbody>${d.clients.map((c) => html`<tr><th><b>${c.name}</b>${c.tagline}</th>${d.markets.map((m) => html`<td>${cellFor(`${m.id}:${c.id}`, '')}</td>`)}</tr>`)}</tbody></table></div>
    </details>`);
}

function marketViewLine(v) {
  if (!v || (!v.stance && !v.up?.length && !v.down?.length)) return '';
  const label = (tag) => state.meta.assetViews[tag] || tag;
  const parts = [];
  if (v.stance) parts.push(v.stance > 0 ? '더 낙관' : '더 신중');
  if (v.up?.length) parts.push(`유리: ${v.up.map(label).join(', ')}`);
  if (v.down?.length) parts.push(`불리: ${v.down.map(label).join(', ')}`);
  return html`<p style="margin:0 0 4px"><span class="tag blue">시장 판단</span> ${parts.join(' · ')}${v.reason ? html`<br><span class="note">${v.reason}</span>` : ''}</p>`;
}

function distBars(dist, labels, n) {
  return Object.entries(labels).map(([k, l]) => {
    const v = dist[k] || 0;
    return html`<div class="bar-row"><span>${l}</span><div class="bar-track"><div class="bar-fill" style="width:${n ? (v / n) * 100 : 0}%"></div></div><span>${v}명</span></div>`;
  });
}

async function viewCompareDetail(key) {
  const d = await api(`/api/compare/${encodeURIComponent(key)}`);
  const s = d.summary;
  const M = state.meta;
  const items = M.scoreItems;
  app.innerHTML = shell('compare', html`
    <p style="margin:0 0 8px"><a class="btn ghost sm" href="#/compare" style="text-decoration:none">◀ 전체 안건</a></p>
    <section class="win">
      <div class="win-title">${d.case.legacy ? `${d.market.name} × ${d.client.name} (${d.client.tagline})` : `${d.case.id} ${d.case.title}`}</div>
      ${d.case.legacy ? '' : html`<p class="small" style="margin:0 0 8px"><span class="tag gold">${d.case.category}. ${d.case.categoryLabel}</span> ${d.case.trigger} <span class="note">(${d.case.ruleIds.join(', ')})</span></p>`}
      ${!s.n ? html`<div class="empty">아직 제출된 평가가 없습니다.</div>` : html`<div class="paper" style="padding:10px 14px"><div class="two">
        <div><h4>바람직한 제안 형태 <span class="note">PB ${s.n}명, 기준안: ${d.baselineAction}</span></h4>
          ${distBars(s.actionDist, Object.fromEntries(Object.keys(s.actionDist).map((k) => [k, M.actions[k] || k])), s.n)}
          <p class="note" style="margin:4px 0 0">적극성 조정 평균 ${s.activity.avg} (표준편차 ${s.activity.stdev}) · 과감성 조정 평균 ${s.boldness.avg} (표준편차 ${s.boldness.stdev})</p>
          ${Object.keys(s.trigger).length ? html`<h4 style="margin-top:8px">알림 판단</h4>${distBars(s.trigger, M.triggerViews, s.n)}` : ''}
          ${Object.keys(s.timing).length ? html`<h4 style="margin-top:8px">연락 시점</h4>${distBars(s.timing, M.timings, s.n)}` : ''}
          ${Object.keys(s.execution).length ? html`<h4 style="margin-top:8px">처리 방식</h4>${distBars(s.execution, M.executionModes, s.n)}` : ''}
        </div>
        <div><h4>평가 항목 <span class="note">5점 만점 평균 (편차가 크면 의견 갈림)</span></h4>
          ${items.filter((it) => s.items[it.id].avg).map((it) => html`<div class="bar-row"><span>${it.label}</span><div class="bar-track"><div class="bar-fill" style="width:${s.items[it.id].avg * 20}%;background:${ABILITY_COLORS[it.id]}"></div></div><span>${s.items[it.id].avg}</span></div>`)}
          ${Object.entries(s.conflicts).map(([id, dist]) => html`<h4 style="margin-top:8px">${id} ${M.conflicts[id]?.title || ''}</h4>${distBars(dist, M.conflicts[id]?.options || {}, s.n)}`)}
          ${d.params.length ? html`<h4 style="margin-top:8px">기준값 의견</h4><table class="data-table"><tbody>${d.params.map((p) => html`<tr><td>${p.label} <span class="note">${p.value}${p.unit}</span></td><td class="num">낮게 ${p.votes.down} · 적절 ${p.votes.same} · 높게 ${p.votes.up}</td><td class="note">${p.votes.values.length ? `제안값 ${p.votes.values.join(', ')}` : ''}</td></tr>`)}</tbody></table>` : ''}
          ${s.rejected.length ? html`<h4 style="margin-top:8px">빼야 한다는 의견</h4><ul class="small">${s.rejected.map((c) => html`<li>${c.kind}: ${c.text} <b>${c.n}명</b></li>`)}</ul>` : ''}
          ${s.missing.length ? html`<h4 style="margin-top:8px">빠졌다는 의견</h4><ul class="small">${s.missing.map((m) => html`<li>${m.pb}: ${m.text}</li>`)}</ul>` : ''}
        </div></div></div>`}
    </section>
    <div class="pb-cards section-gap">${d.feedback.map((f) => html`<article class="paper pb-card">
      <h4><span>${f.pbName} PB</span><span class="tag gray">${M.actions[f.preferredAction] || f.preferredAction}</span></h4>
      <div class="mini-scores">${items.filter((it) => f.scores[it.id]).map((it) => html`<span>${it.label}</span><span>${'★'.repeat(f.scores[it.id])}${'☆'.repeat(5 - f.scores[it.id])}</span>`)}</div>
      <p class="note" style="margin:0">${[f.triggerView && M.triggerViews[f.triggerView], f.timing && M.timings[f.timing], f.execution && M.executionModes[f.execution]].filter(Boolean).join(' · ')}</p>
      <p class="note" style="margin:0">적극성 ${f.activityDelta > 0 ? '+' : ''}${f.activityDelta} · 과감성 ${f.boldnessDelta > 0 ? '+' : ''}${f.boldnessDelta} · 회사정책 v${f.companyVersion}</p>
      ${Object.entries(f.conflictChoice || {}).map(([id, o]) => html`<p class="note" style="margin:0">${id}: ${M.conflicts[id]?.options[o] || o}</p>`)}
      ${f.components?.rejected?.length ? html`<p class="note" style="margin:0">뺄 것: ${f.components.rejected.map((c) => c.text).join(', ')}</p>` : ''}
      ${f.components?.missing ? html`<p class="note" style="margin:0">빠진 것: ${f.components.missing}</p>` : ''}
      <p style="margin:5px 0">${f.comment}</p>
      ${f.principle ? html`<p style="margin:0 0 4px"><span class="tag pink">원칙</span> ${f.principle}</p>` : ''}
      ${marketViewLine(f.marketView)}
      ${f.messages.length ? html`<details><summary>대화 ${f.messages.length}건</summary><div class="convo">${f.messages.map((m) => html`<p><b>${m.role === 'pb' ? '선배' : '새봄'}:</b> ${m.text}</p>`)}</div></details>` : ''}
    </article>`)}</div>`);
}

// ---------- 가이드라인 ----------
async function viewGuidelines() {
  const admin = state.me.isAdmin;
  const [g, cands, review] = await Promise.all([api('/api/guidelines'), api('/api/candidates'), admin ? api('/api/review') : null]);
  state.meta.companyVersion = g.company.version;
  const pending = cands.filter((c) => c.status === 'pending');
  const RULEBOOK = ['기준값', '충돌 해소', '발동 조건', '제안 구성', '처리 방식', '연락 시점'];
  const marketP = pending.filter((c) => c.category === '시장 판단');
  const bookP = pending.filter((c) => RULEBOOK.includes(c.category));
  const companyP = pending.filter((c) => c.layer === 'company' && c.category !== '시장 판단' && !RULEBOOK.includes(c.category));
  const pbP = pending.filter((c) => c.layer === 'pb');
  const candCard = (c) => {
    const can = c.layer === 'company' ? admin : admin || c.pbId === state.me.id;
    return html`<article class="paper cand">
      <span class="tag ${c.layer === 'company' ? 'blue' : 'pink'}">${c.category}</span>${String(c.evidence?.scenario || '').includes(':') ? html` <span class="tag gray">보관 시나리오</span>` : ''}${c.pbName ? html` <span class="note">${c.pbName} PB</span>` : ''}
      ${can ? html`<textarea class="textarea" id="cand-${c.id}" style="margin-top:4px;min-height:50px">${c.text}</textarea>` : html`<p style="margin:4px 0">${c.text}</p>`}
      <div class="evidence">근거: ${c.evidence.summary || ''}${c.evidence.pbs ? ` (${c.evidence.pbs.join(', ')})` : ''}${c.rule ? ' · 승인 시 제안 엔진에 바로 반영' : ' · 승인 시 문구로 기록 (Claude 모드에서 참고)'}</div>
      ${c.evidence.quotes?.length ? html`<ul class="evidence">${c.evidence.quotes.map((q) => html`<li>${q}</li>`)}</ul>` : ''}
      ${can ? html`<div class="modal-actions"><button class="btn ghost sm" data-act="cand" data-id="${c.id}" data-d="reject">반려</button><button class="btn sm" data-act="cand" data-id="${c.id}" data-d="approve">승인 → 새 버전</button></div>` : html`<p class="note" style="margin:0">관리자 승인 대기 중</p>`}
    </article>`;
  };
  const itemsBlock = (layer, ver, editable) => html`
    ${ver?.items?.length ? ver.items.map((i) => html`<div class="g-item"><span class="id">${i.id}</span><div><span class="tag gray">${i.category}</span> ${i.text}${i.rule ? html` <span class="tag news" title="제안 엔진이 규칙으로 적용합니다">자동 적용</span>` : ''}</div>
      ${editable ? html`<span class="acts"><button class="btn ghost sm" data-act="g-edit" data-layer="${layer}" data-id="${i.id}" data-text="${i.text}" data-cat="${i.category}">수정</button><button class="btn ghost sm" data-act="g-del" data-layer="${layer}" data-id="${i.id}">삭제</button></span>` : ''}</div>`) : html`<div class="empty">아직 항목이 없습니다. 평가가 쌓이면 후보가 만들어지고, 직접 추가할 수도 있습니다.</div>`}
    ${editable ? html`<p style="margin:8px 0 0"><button class="btn sm" data-act="g-add" data-layer="${layer}">＋ 항목 추가</button></p>` : ''}`;
  app.innerHTML = shell('guidelines', html`
    <section class="win">
      <div class="toolbar"><div class="grow"><div class="win-title" style="margin:0">피드백 반영 후보</div>
        <div class="small muted">PB ${state.meta.thresholds.minPbs}명 이상 평가한 안건에서 ${Math.round(state.meta.thresholds.consensus * 100)}% 이상 일치하면 회사정책 후보로, 같은 안건 동료와의 차이가 반복되면 PB 취향 후보로 올립니다. 시장 판단은 PB 한 명을 한 표로 세어 ${Math.round(state.meta.thresholds.marketShare * 100)}% 이상이면 후보가 됩니다.</div></div>
        ${admin ? html`<button class="btn pink" data-act="run-analysis">피드백 분석 실행</button>` : html`<span class="small muted">분석 실행은 관리자 권한입니다</span>`}</div>
      <h3 style="color:var(--title);margin:0 0 6px">기준집 후보: 기준값·충돌 해소·발동 조건·구성·처리 방식·연락 시점 (${bookP.length})</h3>
      ${bookP.length ? html`<div class="g-grid" style="margin-bottom:12px">${bookP.map(candCard)}</div>` : html`<div class="empty" style="margin-bottom:12px">대기 중인 후보가 없습니다.</div>`}
      <h3 style="color:var(--title);margin:0 0 6px">시장 판단 후보 (${marketP.length})</h3>
      ${marketP.length ? html`<div class="g-grid" style="margin-bottom:12px">${marketP.map(candCard)}</div>` : html`<div class="empty" style="margin-bottom:12px">대기 중인 후보가 없습니다.</div>`}
      <div class="g-grid">
        <div><h3 style="color:var(--title);margin-bottom:6px">회사정책 후보 (${companyP.length})</h3>${companyP.length ? companyP.map(candCard) : html`<div class="empty">대기 중인 후보가 없습니다.</div>`}</div>
        <div><h3 style="color:var(--title);margin-bottom:6px">PB 취향 후보 (${pbP.length})</h3>${pbP.length ? pbP.map(candCard) : html`<div class="empty">대기 중인 후보가 없습니다.</div>`}</div>
      </div>
    </section>
    ${review ? reviewBlock(review) : ''}
    <div class="g-grid section-gap">
      <section class="paper" style="padding:12px 14px"><h3 style="font-size:16px">회사정책 <span class="tag blue">v${g.company.version}</span></h3>
        <p class="note" style="margin:2px 0 6px">모든 PB에게 공통 적용합니다. 초기 항목은 준법 부서 검토 전 초안입니다.</p>
        ${itemsBlock('company', g.company, admin)}<p style="margin:8px 0 0"><a class="small" href="#/history/company">변경 이력과 되돌리기 →</a></p></section>
      <section class="paper" style="padding:12px 14px"><h3 style="font-size:16px">${state.me.name} PB 취향 <span class="tag pink">${g.pb ? `v${g.pb.version}` : '없음'}</span></h3>
        <p class="note" style="margin:2px 0 6px">수정안을 만들 때만 반영합니다. 회사정책을 넘어설 수 없고, 1차 기준안에는 쓰지 않습니다.</p>
        ${itemsBlock('pb', g.pb, true)}<p style="margin:8px 0 0"><a class="small" href="#/history/pb/${state.me.id}">변경 이력과 되돌리기 →</a></p></section>
    </div>`);
}

// 후보 기준에 못 미쳐도 판단에 필요한 현황. PB 답변이 드러나므로 관리자에게만 보인다.
function reviewBlock(r) {
  const tags = (list) => list.map((x) => `${x.label} ${x.n}`).join(', ') || '-';
  return html`<section class="win section-gap">
    <div class="win-title">피드백 현황 (관리자)</div>
    <h3 style="margin:0 0 4px">시장 판단</h3>
    <div style="overflow:auto"><table class="data-table"><thead><tr><th>시장</th><th class="num">PB</th><th class="num">평균 점수</th><th>낙관 / 같음 / 신중 (평가 건수)</th><th>유리 (건수)</th><th>불리 (건수)</th></tr></thead><tbody>
      ${r.markets.map((m) => html`<tr><td>${m.name}</td><td class="num">${m.pbs}</td><td class="num">${m.score ?? '-'}</td><td>${m.stance.up} / ${m.stance.same} / ${m.stance.down}</td><td class="note">${tags(m.up)}</td><td class="note">${tags(m.down)}</td></tr>`)}
    </tbody></table></div>
    ${r.markets.some((m) => m.reasons.length) ? html`<details style="margin-top:6px"><summary>시장 판단 의견</summary>${r.markets.filter((m) => m.reasons.length).map((m) => html`<p class="small" style="margin:4px 0 2px"><b>${m.name}</b></p><ul class="evidence">${m.reasons.map((x) => html`<li>${x.pb}: ${x.text}</li>`)}</ul>`)}</details>` : ''}
    ${r.params?.length ? html`<h3 style="margin:12px 0 4px">기준값 의견</h3><div style="overflow:auto"><table class="data-table"><thead><tr><th>ID</th><th>기준 항목</th><th class="num">현재</th><th>근거</th><th class="num">낮게 / 적절 / 높게</th><th>제안값</th></tr></thead><tbody>
      ${r.params.map((p) => html`<tr><td class="note">${p.id}</td><td>${p.label}</td><td class="num">${p.current}${p.unit}</td><td>${basisLabel(p.basis)}</td><td class="num">${p.down} / ${p.same} / ${p.up}</td><td class="note">${p.values.join(', ') || '-'}</td></tr>`)}
    </tbody></table></div>` : ''}
    ${r.conflicts?.length ? html`<h3 style="margin:12px 0 4px">충돌 규칙 판단</h3>${r.conflicts.map((c) => html`<p class="small" style="margin:4px 0 2px"><b>${c.id} ${c.title}</b></p><ul class="evidence">${c.options.map((o) => html`<li>${o.label}${o.isDefault ? ' (현재 기준집)' : ''}: <b>${o.n}건</b></li>`)}</ul>`)}` : ''}
    <h3 style="margin:12px 0 4px">의견이 갈린 안건 (${r.splits.length})</h3>
    ${r.splits.length ? html`<table class="data-table"><tbody>${r.splits.map((s) => html`<tr><td>${s.title}</td><td class="num">일치 ${Math.round(s.consensus * 100)}%</td><td class="note">${s.dist.map((d) => `${d.label} ${d.n}`).join(', ')}</td></tr>`)}</tbody></table>` : html`<div class="empty">아직 없습니다.</div>`}
    <details style="margin-top:12px"><summary>주제로 분류되지 않은 의견 ${r.unclassified.length}건</summary>
      <p class="note" style="margin:4px 0">자동 후보에 잡히지 않습니다. 필요한 내용은 아래 회사정책에 직접 추가해 주세요.</p>
      <ul class="evidence">${r.unclassified.map((u) => html`<li>${u.pb} (${u.title}): ${u.text}</li>`)}</ul></details>
  </section>`;
}

function promptItem({ title, layer, op, itemId, text = '', category = '' }) {
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-label="${title}"><form class="win modal narrow" id="g-form">
    <div class="win-title">${title}</div>
    <label class="field"><span>분류</span><input class="input" name="category" value="${category}" maxlength="20"></label>
    <label class="field"><span>내용</span><textarea class="textarea" name="text" required maxlength="500">${text}</textarea></label>
    <label class="field"><span>변경 사유</span><input class="input" name="note" maxlength="200"></label>
    <div class="modal-actions"><button type="button" class="btn ghost" data-act="close-modal">취소</button><button class="btn pink">저장 → 새 버전</button></div>
  </form></div>`.s;
  document.getElementById('g-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/guidelines/edit', { layer, op, itemId, text: f.get('text'), category: f.get('category'), note: f.get('note') });
    modalRoot.innerHTML = '';
    toast('새 버전으로 저장했습니다');
    await viewGuidelines();
  }));
}

// ---------- 변경 이력 ----------
const KIND_LABELS = { feedback: ['피드백 반영', 'news'], manual: ['직접 수정', 'gray'], rollback: ['되돌림', 'assumed'], seed: ['초기 정책', 'blue'] };
const OP_LABELS = { add: '추가', edit: '수정', delete: '삭제', rollback: '복원', revert: '해제', restore: '재적용' };
const fmtTime = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

async function viewHistory(layer = 'company', pbId) {
  const target = layer === 'pb' ? Number(pbId) || state.me.id : null;
  const h = await api(layer === 'pb' ? `/api/guidelines/history/pb/${target}` : '/api/guidelines/history/company');
  state.history = h;
  const cur = h.versions[0];
  const count = (kind) => h.versions.filter((v) => v.kind === kind).length;
  const others = h.pbs.filter((p) => p.id !== state.me.id);
  const changeRow = (v, c) => {
    if (c.op === 'rollback') return html`<li class="hist-change"><b>${c.text}</b>${c.reason ? html`<div class="evidence">이유: ${c.reason}</div>` : ''}</li>`;
    return html`<li class="hist-change">
      <span class="tag gray">${OP_LABELS[c.op] || c.op}</span> <b>${c.id}</b>${c.category ? html` <span class="note">${c.category}</span>` : ''}
      ${c.op === 'edit' && c.before ? html`<div class="note">이전: ${c.before}</div>` : ''}
      <div>${c.text || c.before || ''}</div>
      ${['add', 'edit', 'restore'].includes(c.op) ? html`<span class="tag ${c.auto ? 'news' : 'gray'}">${c.auto ? '제안 엔진에 자동 적용' : '문구 기록 (Claude 모드에서 참고)'}</span> ${c.active ? '' : html`<span class="tag assumed">현재는 적용되지 않음</span>`}` : ''}
      ${c.evidence ? html`<div class="evidence">근거: ${c.evidence.summary || '평가 의견'}${c.evidence.pbs ? ` (${c.evidence.pbs.join(', ')})` : ''}</div>` : ''}
      ${c.evidence?.quotes?.length ? html`<ul class="evidence">${c.evidence.quotes.map((q) => html`<li>${q}</li>`)}</ul>` : ''}
      ${c.feedbackCount || c.evidence?.summary ? html`<button class="btn ghost sm" data-act="h-evidence" data-v="${v.id}" data-item="${c.id}">근거 평가 보기</button> ` : ''}
      ${h.canRollback && c.candidateStatus === 'reverted' ? html`<button class="btn ghost sm" data-act="h-reopen" data-id="${c.candidateId}">다시 후보로 올리기</button>` : ''}
      ${c.evidence ? html`<div class="hist-evidence" id="ev-${v.id}-${c.id}" hidden></div>` : ''}
    </li>`;
  };
  const seedLike = (v) => v.kind === 'seed';
  const entry = (v) => html`<article class="hist-row${v.current ? ' current' : ''}">
    <div class="hist-head">
      <b class="hist-ver">v${v.version}</b>
      <span class="tag ${KIND_LABELS[v.kind][1]}">${KIND_LABELS[v.kind][0]}</span>
      ${v.current ? html`<span class="tag pink">현재</span>` : ''}
      <span class="note">${fmtTime(v.createdAt)} · ${v.kind === 'feedback' ? '승인' : '작성'} ${v.author}</span>
      <span class="grow"></span>
      ${h.canRollback && !v.current ? html`<button class="btn ghost sm" data-act="h-rollback" data-v="${v.version}">이 시점으로 되돌리기</button>` : ''}
    </div>
    ${v.kind === 'manual' && v.note && !/^(add|edit|delete) /.test(v.note) ? html`<div class="note">사유: ${v.note}</div>` : ''}
    ${seedLike(v)
      ? html`<p class="note" style="margin:4px 0">${v.note}</p>`
      : html`<ul class="hist-changes">${v.changes.map((c) => changeRow(v, c))}</ul>`}
    <details><summary>이 시점의 전체 항목 ${v.items.length}개</summary>
      ${v.items.length ? html`<ul class="evidence">${v.items.map((i) => html`<li><b>${i.id}</b> ${i.text}</li>`)}</ul>` : html`<p class="note">항목이 없습니다.</p>`}
    </details>
  </article>`;
  app.innerHTML = shell('history', html`
    <section class="win">
      <div class="win-title">변경 이력</div>
      <p class="small" style="margin:0 0 8px">어떤 평가 때문에 무엇이 바뀌었는지 버전별로 확인합니다. 되돌려도 기록은 지워지지 않고 새 버전으로 쌓이므로, 되돌린 뒤에 더 최신 시점으로 다시 돌아갈 수도 있습니다.</p>
      <div class="toolbar">
        <a class="btn ${layer === 'company' ? '' : 'ghost'} sm" style="text-decoration:none" href="#/history/company">회사정책</a>
        <a class="btn ${layer === 'pb' && target === state.me.id ? '' : 'ghost'} sm" style="text-decoration:none" href="#/history/pb/${state.me.id}">내 PB 취향</a>
        ${others.length ? html`<select class="select" id="history-pb" aria-label="다른 PB 취향 이력" style="width:auto"><option value="">다른 PB 보기</option>${others.map((p) => html`<option value="${p.id}" ${new Raw(p.id === target ? 'selected' : '')}>${p.name}</option>`)}</select>` : ''}
      </div>
      ${cur
        ? html`<p class="note" style="margin:8px 0 0">현재 v${cur.version} · 항목 ${cur.items.length}개 · 피드백 반영 ${count('feedback')}회 · 직접 수정 ${count('manual')}회 · 되돌림 ${count('rollback')}회</p>`
        : html`<div class="empty">아직 변경 이력이 없습니다.</div>`}
    </section>
    ${layer === 'pb' ? html`<p class="note" style="margin:8px 2px 0">승인된 취향 변경만 기록합니다. 평가 제출로 움직이는 캐릭터 성장치는 제안에 쓰지 않으므로 이력과 되돌리기 대상이 아닙니다.</p>` : ''}
    <section class="paper section-gap" style="padding:6px 14px">
      ${h.versions.map(entry)}
      ${h.initial && h.canRollback ? html`<article class="hist-row"><div class="hist-head"><b class="hist-ver">초기 상태</b><span class="note">취향 항목이 없던 시점</span><span class="grow"></span><button class="btn ghost sm" data-act="h-rollback" data-v="initial">이 시점으로 되돌리기</button></div></article>` : ''}
    </section>`);
  document.getElementById('history-pb')?.addEventListener('change', (e) => {
    if (e.target.value) location.hash = `#/history/pb/${e.target.value}`;
  });
}

function openRollback(version) {
  const h = state.history;
  const initial = version === 'initial';
  const diff = initial ? h.initial : h.versions.find((v) => v.version === version).restore;
  const label = initial ? '초기 상태' : `v${version}`;
  const group = (title, list, line) => (list.length ? html`<h4 style="margin:8px 0 2px">${title} ${list.length}개</h4><ul class="evidence">${list.map(line)}</ul>` : '');
  const item = (i) => html`<li><b>${i.id}</b> ${i.text}</li>`;
  const empty = !diff.removed.length && !diff.restored.length && !diff.changed.length;
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-label="${label} 시점으로 되돌리기"><form class="win modal" id="rollback-form">
    <div class="win-title">${label} 시점으로 되돌리기</div>
    ${empty ? html`<p>현재 내용과 같아 되돌릴 것이 없습니다.</p>` : html`
      <div style="max-height:44vh;overflow:auto">
      ${group('적용을 중단할 항목', diff.removed, item)}
      ${group('다시 적용할 항목', diff.restored, item)}
      ${group('문구가 바뀔 항목', diff.changed, (i) => html`<li><b>${i.id}</b> ${i.before} → ${i.text}</li>`)}
      </div>
      ${h.layer === 'company' ? html`<p class="note">제출된 평가는 그대로 보존합니다.${h.openSessions?.open ? ` 진행 중인 평가 ${h.openSessions.open}건 중 대화를 시작한 ${h.openSessions.talked}건은 시작 당시 기준안을 유지하고, 나머지는 다시 열 때 새 기준안으로 바뀝니다.` : ''}</p>` : ''}
      <label class="field"><span>되돌리는 이유 (필수)</span><textarea class="textarea" name="reason" required maxlength="200"></textarea></label>`}
    <div class="modal-actions"><button type="button" class="btn ghost" data-act="close-modal">취소</button>${empty ? '' : html`<button class="btn pink">되돌리기 → 새 버전</button>`}</div>
  </form></div>`.s;
  document.getElementById('rollback-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/guidelines/rollback', { layer: h.layer, pbId: h.pbId ?? undefined, version, reason: new FormData(e.target).get('reason'), expected: h.versions[0].version });
    modalRoot.innerHTML = '';
    toast(`${label} 시점으로 되돌려 v${r.version}으로 기록했습니다`);
    state.meta = await api('/api/meta');
    await viewHistory(h.layer, h.pbId);
  }));
}

function evidenceRow(f) {
  const adj = [f.activityDelta ? `적극성 ${f.activityDelta > 0 ? '+' : ''}${f.activityDelta}` : '', f.boldnessDelta ? `과감성 ${f.boldnessDelta > 0 ? '+' : ''}${f.boldnessDelta}` : '', f.removed.length ? `제외: ${f.removed.join(', ')}` : '', f.added.length ? `추가: ${f.added.join(', ')}` : ''].filter(Boolean).join(' · ');
  return html`<div class="hist-fb">
    <div><b>${f.pbName}</b> <span class="note">${f.title} · ${fmtTime(f.createdAt)} · 평가 당시 정책 v${f.companyVersion}</span></div>
    <div class="small">새봄 기준안 '${f.baselineAction}' → 선호 '${f.preferredAction}'${adj ? html` <span class="note">(${adj})</span>` : ''}</div>
    <p style="margin:3px 0">${f.comment}</p>
    ${f.principle ? html`<p style="margin:0 0 3px"><span class="tag pink">원칙</span> ${f.principle}</p>` : ''}
    ${marketViewLine(f.marketView)}
    <a class="small" href="#/compare/${encodeURIComponent(f.scenario)}">이 안건 비교 보기</a>
  </div>`;
}

// ---------- 데이터·시나리오 ----------
async function viewData() {
  if (!state.me.isAdmin) {
    app.innerHTML = shell('data', html`<section class="win"><div class="win-title">데이터·시나리오</div><p>데이터 내보내기와 시나리오 편집은 관리자 권한이 필요합니다. 관리자 코드로 다시 입장해 주세요.</p></section>`);
    fixShell();
    return;
  }
  const a = await api('/api/assets');
  state.assets = a;
  app.innerHTML = shell('data', html`
    <section class="win">
      <div class="win-title">수집 데이터 내보내기</div>
      <p class="small" style="margin:0 0 8px">CSV는 평가 1건당 1행입니다. JSON에는 기준안, 최종 제안, 대화 전문이 포함되어 AI 학습 자료로 쓸 수 있습니다.</p>
      <button class="btn" data-act="export" data-kind="csv">CSV 내려받기</button> <button class="btn" data-act="export" data-kind="json">JSON 내려받기</button>
    </section>
    <section class="win section-gap">
      <div class="win-title">PB 비밀번호 초기화</div>
      <p class="small" style="margin:0 0 8px">비밀번호를 잊은 PB의 이름을 입력하세요. 해당 PB가 다음에 입장할 때 새 비밀번호를 정합니다. 평가 기록은 유지됩니다.</p>
      <div class="toolbar"><input class="input" id="reset-name" maxlength="30" aria-label="PB 이름" style="width:auto"><button class="btn" data-act="reset-password">초기화</button></div>
    </section>
    <section class="win section-gap">
      <div class="win-title">시나리오 편집</div>
      <p class="small" style="margin:0 0 8px">기존 항목을 고르거나 고유 id로 새 항목을 만들어 저장합니다. 시장과 고객을 추가하면 안건판에 조합이 자동으로 생깁니다. 저장해도 기존 평가의 스냅샷은 바뀌지 않습니다.</p>
      <div class="toolbar">
        <select class="select" id="asset-kind" style="width:auto"><option value="market">시장 시나리오</option><option value="client">고객 시나리오</option></select>
        <select class="select" id="asset-id" style="width:auto"></select>
        <button class="btn ghost" data-act="asset-load">불러오기</button>
        <span class="grow"></span>
        <button class="btn pink" data-act="asset-save">저장</button>
      </div>
      <textarea class="textarea code-area" id="asset-json" spellcheck="false" aria-label="시나리오 JSON"></textarea>
    </section>
    <section class="paper section-gap" style="padding:12px 14px">
      <h3>상품 유니버스 (${a.products.length}종)</h3>
      <p class="note" style="margin:0 0 6px">국내외 주식·ETF, ELS, 공모·사모펀드, 국채, 회사채. 선물·옵션·암호화폐는 제외했습니다. 편집은 data/products.json에서 합니다. ELS와 사모는 회차·펀드 지정 전 유형이며, 코드와 위험등급은 실제 사용 전 사내 기준으로 확인이 필요합니다.</p>
      <div style="max-height:320px;overflow:auto"><table class="data-table"><thead><tr><th>코드</th><th>이름</th><th>유형</th><th>위험등급</th><th>설명</th></tr></thead><tbody>
      ${a.products.map((p) => html`<tr><td class="note">${p.id}</td><td>${p.name}</td><td>${state.meta.typeLabels[p.type]}</td><td class="note">${p.risk} ${state.meta.riskLabels[p.risk]}</td><td class="note">${p.desc}</td></tr>`)}
      </tbody></table></div>
    </section>`);
  const fill = () => {
    const kind = document.getElementById('asset-kind').value;
    const list = kind === 'market' ? a.markets : a.clients;
    document.getElementById('asset-id').innerHTML = list.map((x) => `<option value="${esc(x.id)}">${esc(x.id)} ${esc(x.name)}</option>`).join('');
    loadAsset();
  };
  document.getElementById('asset-kind').addEventListener('change', fill);
  document.getElementById('asset-id').addEventListener('change', loadAsset);
  fill();
}

function loadAsset() {
  const kind = document.getElementById('asset-kind').value;
  const id = document.getElementById('asset-id').value;
  const list = kind === 'market' ? state.assets.markets : state.assets.clients;
  document.getElementById('asset-json').value = JSON.stringify(list.find((x) => x.id === id), null, 2);
}

async function download(kind) {
  const [url, name] = kind === 'archive' ? ['/api/export/archive.json', 'pb-archive-market-client.json'] : [`/api/export/feedback.${kind}`, `pb-feedback.${kind}`];
  const res = await fetch(url, { headers: { authorization: `Bearer ${state.token}` } });
  if (!res.ok) throw new Error('내보내기에 실패했습니다');
  const blob = kind === 'json' ? new Blob([JSON.stringify(await res.json(), null, 2)], { type: 'application/json' }) : await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- 이벤트 ----------
const actions = {
  logout,
  async 'reset-password'() {
    const input = document.getElementById('reset-name');
    await api('/api/admin/reset-password', { name: input.value });
    toast(`${input.value} PB의 비밀번호를 초기화했습니다`);
    input.value = '';
  },
  async open(el) {
    const s = await api('/api/sessions', { caseId: el.dataset.case });
    location.hash = `#/room/${s.id}`;
  },
  'board-cat'(el) {
    state.boardCat = el.value;
    document.querySelector('.board-pane').innerHTML = caseList(state.board).s;
  },
  tab(el) {
    state.tab = el.dataset.tab;
    const logText = document.getElementById('typing')?.textContent;
    renderRoom();
    if (logText) {
      const t = document.getElementById('typing');
      clearInterval(typeTimer);
      t.hidden = false;
      t.textContent = state.intro != null ? introSteps(state.session)[state.intro].line(state.session) : logText;
    }
  },
  'intro-next'() {
    const steps = introSteps(state.session);
    if (state.intro < steps.length - 1) {
      state.intro += 1;
      showIntro();
    } else {
      const line = steps[state.intro].line(state.session);
      state.intro = null;
      state.session.messages.push({ role: 'ai', text: line });
      renderRoom();
    }
  },
  'intro-skip'() {
    const steps = introSteps(state.session);
    const line = steps[steps.length - 1].line(state.session);
    clearInterval(typeTimer);
    state.intro = null;
    state.tab = 'proposal';
    state.mood = 'smile';
    state.session.messages.push({ role: 'ai', text: line });
    renderRoom();
  },
  chip(el) {
    return submitChat(el.dataset.text);
  },
  evaluate: () => openEvaluate(),
  'close-modal'() { modalRoot.innerHTML = ''; },
  'after-result'() {
    modalRoot.innerHTML = '';
    location.hash = '#/board';
  },
  async restart() {
    const s = state.session;
    const n = await api('/api/sessions', { caseId: s.caseId, restart: true });
    location.hash = `#/room/${n.id}`;
  },
  go(el) { location.hash = el.dataset.href; },
  async 'run-analysis'() {
    const r = await api('/api/analysis/run', {});
    toast(`후보 ${r.found}건 확인, 신규 ${r.added}건`);
    await viewGuidelines();
  },
  async cand(el) {
    const text = document.getElementById(`cand-${el.dataset.id}`)?.value;
    const r = await api(`/api/candidates/${el.dataset.id}/decide`, { decision: el.dataset.d, text });
    toast(r.version ? `v${r.version}으로 반영했습니다` : '반려했습니다');
    const meta = await api('/api/meta');
    state.meta = meta;
    await viewGuidelines();
  },
  'g-add'(el) { promptItem({ title: '가이드라인 항목 추가', layer: el.dataset.layer, op: 'add' }); },
  'g-edit'(el) { promptItem({ title: `${el.dataset.id} 수정`, layer: el.dataset.layer, op: 'edit', itemId: el.dataset.id, text: el.dataset.text, category: el.dataset.cat }); },
  async 'g-del'(el) {
    if (!confirm(`${el.dataset.id} 항목을 삭제할까요? 이전 버전은 이력에 남습니다.`)) return;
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
    box.innerHTML = html`${r.feedback.map(evidenceRow)}
      ${r.locked ? html`<p class="note" style="margin:4px 0">아직 평가하지 않은 안건의 평가 ${r.locked}건은 표시하지 않습니다. 해당 안건을 평가하면 볼 수 있습니다.</p>` : ''}
      ${r.total ? '' : html`<p class="note" style="margin:4px 0">이 변경에는 평가 기록이 연결되어 있지 않습니다.</p>`}`.s;
    box.hidden = false;
  },
  async 'h-reopen'(el) {
    await api(`/api/candidates/${el.dataset.id}/decide`, { decision: 'reopen' });
    toast('후보로 다시 올렸습니다. 가이드라인 화면에서 검토해 주세요');
    await viewHistory(state.history.layer, state.history.pbId);
  },
  export(el) { return download(el.dataset.kind); },
  'asset-load': () => loadAsset(),
  async 'asset-save'() {
    const kind = document.getElementById('asset-kind').value;
    let data;
    try { data = JSON.parse(document.getElementById('asset-json').value); } catch { throw new Error('JSON 형식이 올바르지 않습니다'); }
    await api('/api/assets', { kind, data });
    toast('저장했습니다');
    await viewData();
  },
};

document.addEventListener('click', guard(async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = actions[el.dataset.act];
  if (fn) await fn(el, e);
}));

// ---------- 라우팅 ----------
const route = guard(async () => {
  if (!state.token) return renderTitle();
  if (!state.meta) state.meta = await api('/api/meta');
  if (!state.me) state.me = await api('/api/me');
  modalRoot.innerHTML = '';
  const [, page = 'board', arg, arg2] = location.hash.split('/');
  if (page === 'room' && arg) return viewRoom(arg);
  if (page === 'compare') return viewCompare(arg && decodeURIComponent(arg));
  if (page === 'guidelines') return viewGuidelines();
  if (page === 'history') return viewHistory(arg === 'pb' ? 'pb' : 'company', arg2);
  if (page === 'data') return viewData();
  if (page === 'archive') return viewArchive();
  return viewBoard();
});
window.addEventListener('hashchange', route);
route();
