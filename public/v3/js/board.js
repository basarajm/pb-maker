// 화면 1: 고객별 평가할 안건 보드 + 보관함 + 캠페인 필터 + PB 현장 사례 제보
import { html, raw, attr, S, modalRoot, api, toast, guard, ICON, page, registerActions, registerInput, registerChange } from './core.js';

// 검색에 쓰는 계좌번호·연락처는 원본에 없는 항목이며, 시연을 위한 가상 데이터임.
const DEMO_CLIENTS = {
  '한○○ · 맞벌이 회계사': { account: '000-101-000001', phone: '010-0000-0101' },
  '오○○ · 사회초년생 투자자': { account: '000-101-000002', phone: '010-0000-0102' },
  '김○○ · IT 부장, 8개월 뒤 주택 잔금': { account: '000-101-000003', phone: '010-0000-0103' },
  '정○○ · 자영업자': { account: '000-101-000004', phone: '010-0000-0104' },
  '박○○ · 은퇴 교사': { account: '000-101-000005', phone: '010-0000-0105' },
  '윤○○ · 기업 대표': { account: '000-101-000006', phone: '010-0000-0106' },
  '최○○ · 고령 고객': { account: '000-101-000007', phone: '010-0000-0107' },
  '이○○ · 예금 만기 앞둔 첫 방문 고객': { account: '000-101-000008', phone: '010-0000-0108' },
};

const rank = (k) => (k.priority ? 0 : k.drafting ? 1 : 2);
export function ordered(list, sort) {
  return list.map((k, i) => ({ k, i })).sort((a, b) => {
    if (sort === 'pb' && b.k.responders !== a.k.responders) return b.k.responders - a.k.responders;
    return rank(a.k) - rank(b.k) || a.i - b.i;
  }).map((x) => x.k);
}

// 고객별 제안 목록에서 복수 고객 대상(그룹) 안건을 제외한다.
export const isGroupCase = (k) => /^대상 고객\s*\d+명/.test(String(k.client || '').trim());

// 안건 평가 내부의 이전/다음 이동도 고객별 안건만 대상으로 한다.
export const navOrderOf = (b) => [
  ...ordered(b.cases.filter((k) => !isGroupCase(k) && k.status === 'todo'), 'default'),
  ...ordered(b.cases.filter((k) => !isGroupCase(k) && k.status === 'done'), 'default'),
].map((k) => k.id);

const searchKey = (s) => String(s ?? '').toLowerCase().replace(/[\s\-().]/g, '');

function customersOfBoard() {
  const f = S.filters;
  const campId = f.campaign !== 'all' ? Number(f.campaign) : null;
  const map = new Map();
  for (const k of S.board.cases) {
    if (isGroupCase(k)) continue;
    if (campId && !(k.campaignIds || []).includes(campId)) continue;
    const key = k.client || '고객 미지정';
    if (!map.has(key)) {
      const [name, ...parts] = key.split(' · ');
      const demo = DEMO_CLIENTS[key] || {};
      map.set(key, {
        key,
        name,
        detail: parts.join(' · ') || '고객',
        account: k.accountNo || k.accountNumber || demo.account || '',
        phone: k.phone || k.contact || demo.phone || '',
        cases: [],
      });
    }
    map.get(key).cases.push(k);
  }
  return Array.from(map.values());
}

export async function viewBoard() {
  const b = await api('/api/v3/board');
  S.board = b;
  S.unreadCount = b.unreadNotifications ?? S.unreadCount;
  S.navOrder = navOrderOf(b);
  const f = S.filters;
  const camps = b.campaigns || [];
  if (f.campaign !== 'all' && !camps.some((c) => String(c.id) === String(f.campaign))) f.campaign = 'all';
  page('board', html`<div class="board-wrap customer-board">
    <header class="board-head">
      <h1>${S.me.name} PB님, AI PB의 제안을 함께 살펴볼까요?</h1>
      <p>고객을 선택하고 제안 내용을 검토해 주세요. PB님의 평가는 AI PB 정확도에 도움이 됩니다.</p>
    </header>
    <section class="board-sec" aria-label="평가할 안건">
      <div class="customer-tools">
        <label class="customer-search">${ICON.search}<span class="sr-only">고객 검색</span>
          <input type="search" id="q" data-in="q" value="${f.q}" autocomplete="off" placeholder="고객 이름, 계좌번호, 연락처 검색" aria-label="고객 이름, 계좌번호 또는 연락처로 검색">
        </label>
        <div class="customer-tools-right">
          ${camps.length ? html`<label class="tool"><span class="tl">캠페인</span><select id="camp" data-ch="campaign">
            <option value="all">전체 안건</option>
            ${camps.map((c) => html`<option value="${c.id}" ${attr(String(f.campaign) === String(c.id), 'selected')}>${c.title} (${c.myDone}/${c.totalCases}${c.dueDate ? ` · ~${c.dueDate}` : ''})</option>`)}
          </select></label>` : ''}
          <p class="demo-notice">※ 계좌번호·연락처는 시연용 가상 정보입니다.</p>
        </div>
      </div>
      <div class="customer-overview" id="customer-overview">${raw(customerOverview())}</div>
      <div class="customer-list" id="columns" aria-label="고객별 제안 목록">${raw(boardColumns())}</div>
      <div class="board-foot">
        <span>고객 카드를 클릭하면 그 고객의 평가 화면으로 이동합니다. 완료된 안건은 PB 의견 비교 화면으로 이동합니다.</span>
        <div class="tabs-row">
          <button type="button" class="btn sm" data-act="propose-case">＋ 현장 사례 제보</button>
          <a href="#/archive">보관함 열기 (이전 종합 점검 ${b.archive.scenarios}개)</a>
        </div>
      </div>
    </section>
  </div>`, 'page-fixed board');
  syncCustomerSlideNav();
}

function matchingCustomers() {
  const q = searchKey(S.filters.q.trim());
  const all = customersOfBoard();
  if (!q) return all;
  return all.filter((c) => [c.name, c.key, c.account, c.phone].some((field) => searchKey(field).includes(q)));
}

function customerOverview() {
  const customers = matchingCustomers();
  const waiting = customers.reduce((n, c) => n + c.cases.filter((k) => k.status !== 'done').length, 0);
  const completed = customers.reduce((n, c) => n + c.cases.filter((k) => k.status === 'done').length, 0);
  return html`<h2>고객 목록 <span class="c-total">${customers.length}명</span></h2>
    <p>미평가 ${waiting}건 <span class="sep">·</span> 평가 완료 ${completed}건</p>`.s;
}

export function boardColumns() {
  const customers = matchingCustomers();
  if (!customers.length) {
    return html`<div class="customer-none"><b>검색 결과가 없습니다</b><span>고객 이름, 계좌번호 또는 연락처를 다시 확인해 주세요.</span></div>`.s;
  }
  return html`${customers.map((c) => {
    const todo = c.cases.filter((k) => k.status !== 'done').length;
    const done = c.cases.length - todo;
    const next = c.cases.find((k) => k.status !== 'done') || c.cases[0];
    return html`<a class="customer-card customer-info" href="${next ? `#/review/${encodeURIComponent(next.id)}` : '#/board'}" aria-label="${c.name} 고객, 미평가 ${todo}건, 평가 완료 ${done}건">
      <div class="customer-ident"><span class="customer-avatar" aria-hidden="true">${c.name.charAt(0)}</span>
        <div><h3>${c.name}</h3><p>${c.detail}</p></div></div>
      <dl class="customer-contacts">
        <div><dt>계좌번호</dt><dd>${c.account || '—'}</dd></div>
        <div><dt>연락처</dt><dd>${c.phone || '—'}</dd></div>
      </dl>
      <div class="customer-stats"><span class="cs-badge wait ${todo ? '' : 'zero'}">미평가 <strong>${todo}건</strong></span><span class="cs-badge done ${done ? '' : 'zero'}">평가 완료 <strong>${done}건</strong></span></div>
    </a>`;
  })}`.s;
}

export function refreshColumns() {
  const el = document.getElementById('columns');
  if (el) el.innerHTML = boardColumns();
  const overview = document.getElementById('customer-overview');
  if (overview) overview.innerHTML = customerOverview();
  syncCustomerSlideNav();
}

function syncCustomerSlideNav() {
  document.querySelectorAll('.customer-right').forEach((row) => {
    const track = row.querySelector('.customer-proposals');
    const prev = row.querySelector('.customer-slide-btn[data-dir="-1"]');
    const next = row.querySelector('.customer-slide-btn[data-dir="1"]');
    if (!track || !prev || !next) return;
    const update = () => {
      prev.disabled = track.scrollLeft < 2;
      next.disabled = track.scrollLeft >= track.scrollWidth - track.clientWidth - 2;
    };
    track.addEventListener('scroll', update, { passive: true });
    update();
  });
}

function openProposeCaseModal() {
  const cats = Object.entries(S.board?.categories || S.meta?.categories || {}).filter(([c]) => c !== 'Z');
  const acts = Object.entries(S.meta?.actions || {});
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="prop-case-title"><form class="card modal" id="propose-case-form">
    <h2 id="prop-case-title">현장 사례 제보</h2>
    <p class="help">실제 고객 상담에서 판단이 애매했거나 전사 기준이 필요한 사례를 남겨 주세요. 실제 고객 이름·계좌번호는 넣지 마세요.</p>
    <label class="lbl"><span>안건 제목</span><input class="input" name="title" required maxlength="100" placeholder="예: 해외주식 양도세 직전 손실 종목 교체 문의"></label>
    <div class="grid2">
      <label class="lbl"><span>대분류</span><select class="select" name="category" required>
        ${cats.map(([c, l]) => html`<option value="${c}">${c}. ${l}</option>`)}
      </select></label>
      <label class="lbl"><span>권장 제안 형태</span><select class="select" name="suggestedAction">
        ${acts.map(([k, l]) => html`<option value="${k}">${l}</option>`)}
      </select></label>
    </div>
    <label class="lbl"><span>감지 계기 · 핵심 상황 요약</span><textarea class="textarea" name="trigger" required maxlength="300" rows="2" placeholder="어떤 상황에서 PB의 판단이 필요한지 한두 문장으로 적어 주세요"></textarea></label>
    <label class="lbl"><span>세부 사실 (줄바꿈으로 구분)</span><textarea class="textarea" name="situation" rows="3" placeholder="예: 올해 미국주식 실현이익 4,500만원&#10;평가손실 종목 2개 보유 중"></textarea></label>
    <label class="lbl"><span>고객 상황 요약 <span class="n">선택 (가명/유형)</span></span><input class="input" name="clientSummary" maxlength="300" placeholder="예: 50대 직장인, 적극투자형, 연말 세무 민감"></label>
    <label class="lbl"><span>제보 의견 <span class="n">선택</span></span><textarea class="textarea" name="note" maxlength="500" rows="2"></textarea></label>
    <div class="acts"><button type="button" class="btn" data-act="close-modal">취소</button><button class="btn primary" type="submit">정책관리자에게 제보</button></div>
  </form></div>`.s;
  document.getElementById('propose-case-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/v3/case-proposals', {
      title: f.get('title'), category: f.get('category'), suggestedAction: f.get('suggestedAction'),
      trigger: f.get('trigger'), situation: f.get('situation'), clientSummary: f.get('clientSummary'), note: f.get('note'),
    });
    modalRoot.innerHTML = '';
    toast('현장 사례를 제보했어요. 정책관리자 검토 후 알림으로 안내해 드려요.');
  }));
}

export async function viewArchive() {
  const sc = await api('/api/scenarios');
  page('board', html`
    <header class="page-head"><a class="back" href="#/board">${ICON.prev}평가할 안건</a><h1>보관함: 시장×고객 종합 점검</h1>
      <p>기준집 안건을 도입하기 전에 쓰던 시나리오입니다. 시나리오 ${sc.archive.scenarios}개 · 평가 ${sc.archive.feedback}건 · 참여 PB ${sc.archive.pbs}명</p></header>
    <div class="wrap" style="max-width:none">
      <section class="card panel-pad"><p class="help">수집한 평가와 그 평가로 만든 기준은 그대로 유지됩니다. 지난 평가를 다시 보거나 이어서 평가할 수 있어요.</p>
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

registerActions({
  'customer-scroll'(el) {
    const track = el.closest('.customer-right')?.querySelector('.customer-proposals');
    if (!track) return;
    const card = track.querySelector('.customer-proposal');
    const gap = parseFloat(getComputedStyle(track).columnGap) || 10;
    const step = (card?.getBoundingClientRect().width || track.clientWidth) + gap;
    track.scrollBy({ left: (Number(el.dataset.dir) || 1) * step, behavior: 'smooth' });
  },
  'propose-case': () => openProposeCaseModal(),
});

registerInput((key, el) => {
  if (key === 'q') {
    S.filters.q = el.value;
    refreshColumns();
    return true;
  }
  return false;
});

registerChange((key, el) => {
  if (key === 'campaign') {
    S.filters.campaign = el.value;
    refreshColumns();
    return true;
  }
  return false;
});
