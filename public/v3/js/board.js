// 화면 1: 평가할 안건 보드 + 보관함 + 캠페인 필터 + PB 현장 사례 제보
import { html, raw, attr, S, modalRoot, api, toast, guard, ICON, page, registerActions, registerInput, registerChange } from './core.js';

const LIMIT = { todo: 16, done: 12 };
const rank = (k) => (k.priority ? 0 : k.drafting ? 1 : 2);

export function ordered(list, sort) {
  return list.map((k, i) => ({ k, i })).sort((a, b) => {
    if (sort === 'pb' && b.k.responders !== a.k.responders) return b.k.responders - a.k.responders;
    return rank(a.k) - rank(b.k) || a.i - b.i;
  }).map((x) => x.k);
}

// 이전/다음 안건은 목록을 불러온 시점의 미평가 순서를 따른다. 제출해도 순서가 흔들리지 않는다.
export const navOrderOf = (b) => [
  ...ordered(b.cases.filter((k) => k.status === 'todo'), 'default'),
  ...ordered(b.cases.filter((k) => k.status === 'done'), 'default'),
].map((k) => k.id);

export async function viewBoard() {
  const b = await api('/api/v3/board');
  S.board = b;
  S.unreadCount = b.unreadNotifications ?? S.unreadCount;
  S.navOrder = navOrderOf(b);
  const f = S.filters;
  const camps = b.campaigns || [];
  if (f.campaign !== 'all' && !camps.some((c) => String(c.id) === String(f.campaign))) f.campaign = 'all';
  page('board', html`<div class="board-wrap">
    <header class="board-head">
      <h1>${S.me.name} PB님, AI PB의 제안을 함께 살펴볼까요?</h1>
      <p>AI PB의 판단과 제안에 의견을 남겨 주세요. PB님의 현장 경험이 쌓일수록 AI PB의 제안 기준이 더 정교해져요.</p>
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
        ${camps.length ? html`<label class="tool"><span class="tl">캠페인</span><select id="camp" data-ch="campaign">
          <option value="all">전체 안건</option>
          ${camps.map((c) => html`<option value="${c.id}" ${attr(String(f.campaign) === String(c.id), 'selected')}>${c.title} (${c.myDone}/${c.totalCases}${c.dueDate ? ` · ~${c.dueDate}` : ''})</option>`)}
        </select></label>` : ''}
      </div>
      <div class="columns" id="columns">${raw(boardColumns())}</div>
      <div class="board-foot">
        <span>안건을 열어 보기만 해서는 상태가 바뀌지 않아요. 평가를 제출하면 평가 완료로 옮겨져요.</span>
        <div class="tabs-row">
          <button type="button" class="btn sm" data-act="propose-case">＋ 현장 사례 제보</button>
          <a href="#/archive">보관함 열기 (이전 종합 점검 ${b.archive.scenarios}개)</a>
        </div>
      </div>
    </section>
  </div>`, 'page-fixed board');
}

export function boardColumns() {
  const b = S.board;
  const f = S.filters;
  const q = f.q.trim().toLowerCase();
  const campId = f.campaign !== 'all' ? Number(f.campaign) : null;
  const match = (k) => (f.cat === 'all' || k.category === f.cat)
    && (!campId || (k.campaignIds || []).includes(campId))
    && (!q || [k.id, k.title, k.desc, k.client, ...(k.ruleIds || [])].join(' ').toLowerCase().includes(q));
  const todo = ordered(b.cases.filter((k) => k.status === 'todo' && match(k)), f.sort);
  const done = ordered(b.cases.filter((k) => k.status === 'done' && match(k)), f.sort);
  const item = (k, isDone) => html`<li><a class="item" href="${isDone ? `#/compare/${encodeURIComponent(k.id)}` : `#/review/${encodeURIComponent(k.id)}`}">
    <div class="top">
      ${k.priority && !isDone ? html`<span class="badge prio">우선</span>` : ''}
      ${k.drafting ? html`<span class="badge draft">작성 중</span>` : ''}
      ${isDone && k.policyChanged ? html`<span class="badge prio">기준 변경 · 재평가</span>` : ''}
      <span class="cl">${k.client}</span>
    </div>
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
        ${list.length ? '' : html`<li class="full empty">${isDone ? '아직 평가를 제출한 안건이 없어요' : q || f.cat !== 'all' || campId ? '조건에 맞는 안건이 없어요' : '모든 안건을 평가했어요'}</li>`}
        ${rest > 0 ? html`<li class="full more"><button type="button" data-act="more" data-col="${key}">나머지 ${rest}건 더 보기</button></li>` : ''}
      </ul>
    </section>`;
  };
  return html`${col('todo', '미평가', '평가를 제출하기 전까지는 여기에 남아 있어요. 쓰다 만 평가서는 작성 중으로 표시돼요.', todo, false)}${col('done', '평가 완료', '다른 PB의 의견을 비교할 수 있어요', done, true)}`.s;
}

export function refreshColumns() {
  const el = document.getElementById('columns');
  if (el) el.innerHTML = boardColumns();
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
  more(el) {
    S.filters.more[el.dataset.col] = true;
    refreshColumns();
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
  if (key === 'cat' || key === 'sort' || key === 'campaign') {
    S.filters[key] = el.value;
    refreshColumns();
    return true;
  }
  return false;
});
