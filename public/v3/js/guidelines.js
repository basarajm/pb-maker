// 제안 기준 · 변경 이력 · 되돌리기 (와이드 2단 레이아웃 + 3단계 RBAC + 2인 승인 + 리플레이 회귀 사유)
import { html, attr, S, modalRoot, api, toast, guard, fmtNum, fmtTime, isTemp, page, registerActions, registerChange } from './core.js';

const CAND_SOURCE = { llm_reflect: ['AI 분석', 'done'], market_rule: ['시황 규칙', 'draft'], consensus: ['토론 합의', 'done'] };
const KIND = { feedback: ['피드백 반영', 'done'], auto: ['자동 반영', 'done'], manual: ['직접 수정', 'todo'], rollback: ['되돌림', 'prio'], seed: ['초기 정책', 'draft'] };
const OPS = { add: '추가', edit: '수정', delete: '삭제', rollback: '복원', revert: '해제', restore: '재적용' };

export async function viewGuidelines() {
  const canPolicy = !!(S.me.isPolicy || S.me.isAdmin);
  const [g, cands, review, metrics] = await Promise.all([
    api('/api/guidelines'),
    api('/api/candidates'),
    canPolicy ? api('/api/review') : null,
    canPolicy ? api('/api/agent/metrics') : null,
  ]);
  const pending = cands.filter((c) => c.status === 'pending' || c.status === 'pending_second_approval');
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
      ${imp.affectedCases?.length ? html`<details><summary class="small impact-sum">변경될 안건 미리보기 (${imp.affectedCases.length})</summary><ul class="list-plain">${imp.affectedCases.map((a) => html`<li><b>${a.caseId}</b> ${a.title} — ${a.changes.join(' · ')}</li>`)}</ul></details>` : ''}
      ${imp.regressions?.length ? html`<ul class="list-plain impact-warn">${imp.regressions.map((w) => html`<li><b>${w.caseId}</b> ${w.reason}</li>`)}</ul>` : ''}
    </div>`;
  };

  const candCard = (c) => {
    const can = c.layer === 'company' ? canPolicy : canPolicy || c.pbId === S.me.id;
    const src = CAND_SOURCE[c.source];
    const isSecond = c.status === 'pending_second_approval';
    const sameApprover = isSecond && c.firstApprovedBy === S.me.name;
    const needsRegReason = c.layer === 'company' && (c.impact?.regressionCount || 0) > 0 && !c.approvalReason;
    const approveLabel = isSecond ? '2차 최종 승인 → 새 버전' : (S.meta?.twoPersonApproval && c.layer === 'company' ? '1차 승인' : '승인 → 새 버전');
    return html`<article class="cand">
      <div class="tabs-row">
        <span class="badge sm ${c.layer === 'company' ? 'draft' : 'prio'}">${c.category}</span>
        ${src ? html`<span class="badge xs ${src[1]}">${src[0]}</span>` : ''}
        ${isSecond ? html`<span class="badge xs prio">1차 승인 완료 (${c.firstApprovedBy}) · 2차 대기</span>` : ''}
        ${c.pbName ? html`<span class="muted small">${c.pbName} PB</span>` : ''}
      </div>
      ${can ? html`<label class="lbl"><span class="sr-only">후보 문구</span><textarea class="textarea" id="cand-${c.id}" rows="2">${c.firstApprovedText || c.text}</textarea></label>` : html`<p style="margin:0">${c.text}</p>`}
      <div class="ev">근거: ${c.evidence.summary || ''}${c.evidence.pbs?.length ? ` (${c.evidence.pbs.join(', ')})` : ''}${c.rule ? ' · 승인하면 제안 엔진에 바로 반영' : ' · 승인하면 교정 기억으로 반영'}</div>
      ${impactBlock(c.impact)}
      ${can && needsRegReason ? html`<label class="lbl"><span class="small impact-warn">회귀 경고 승인 사유 (필수)</span><input class="input" id="cand-reason-${c.id}" maxlength="300" placeholder="회귀를 감수하고 승인하는 사유를 입력해 주세요" value="${c.approvalReason || ''}"></label>` : ''}
      ${c.approvalReason ? html`<div class="ev">기록된 승인 사유: ${c.approvalReason}</div>` : ''}
      ${can ? html`<div class="acts">
        <button type="button" class="btn sm" data-act="cand" data-id="${c.id}" data-d="reject">반려</button>
        <button type="button" class="btn sm primary" data-act="cand" data-id="${c.id}" data-d="approve" ${attr(sameApprover, 'disabled')} title="${sameApprover ? '다른 정책·시스템관리자의 2차 승인이 필요합니다' : ''}">${sameApprover ? '다른 승인자 대기' : approveLabel}</button>
      </div>` : html`<p class="ev" style="margin:0">정책관리자 승인 대기 중</p>`}
    </article>`;
  };

  const itemCards = (layer, ver, editable) => (ver?.items?.length ? html`<div class="gi-grid">${ver.items.map((i) => html`<article class="gi">
    <div class="gi-top">
      <span class="id">${i.id}</span>
      <span class="badge xs todo">${i.category}</span>
      ${i.rule ? html`<span class="badge xs done">자동 적용</span>` : ''}
      ${i.auto ? html`<span class="badge xs draft">자동 반영</span>` : ''}
      ${editable ? html`<span class="acts"><button type="button" class="btn sm" data-act="g-edit" data-layer="${layer}" data-id="${i.id}" data-text="${i.text}" data-cat="${i.category}" aria-label="${i.id} 수정">수정</button><button type="button" class="btn sm" data-act="g-del" data-layer="${layer}" data-id="${i.id}" aria-label="${i.id} 삭제">삭제</button></span>` : ''}
    </div>
    <p>${i.text}</p>
  </article>`)}</div>` : '');

  const metricsBlock = (m) => {
    if (!m) return '';
    return html`<section class="card"><div class="sec-head"><div class="t"><h2>자기개선 현황 <span class="muted small">정책관리자</span></h2><span>회사정책 버전별 1차 제안 수용률과 개별 PB 자동 반영 유지 현황입니다.</span></div>
      <span class="badge sm ${m.llm ? 'done' : 'todo'}">${m.llm ? (m.llmInfo?.label || 'AI 분석 연결됨') : '규칙 엔진 모드'}</span></div>
      <div class="panel-pad">
        <div class="tabs-row"><span class="badge sm draft">공용 교정 기억 ${m.memories.company}건</span><span class="badge sm prio">PB 개인 교정 기억 ${m.memories.pb}건</span><span class="badge sm todo">PB 자동 반영 ${m.pbAuto.active}/${m.pbAuto.total}건 유지${m.pbAuto.retentionRate != null ? ` (${m.pbAuto.retentionRate}%)` : ''}</span>${S.meta?.twoPersonApproval ? html`<span class="badge sm done">준법 2인 승인 활성화</span>` : ''}</div>
        ${m.versions.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">정책 버전</th><th scope="col" class="num">평가 건수</th><th scope="col" class="num">1차 수용률</th><th scope="col" class="num">평균 별점</th><th scope="col" class="num">평균 수정 횟수</th></tr></thead><tbody>
          ${m.versions.map((v) => html`<tr><td class="b">v${v.version}</td><td class="num">${v.feedbackCount}건</td><td class="num">${v.acceptanceRate}%</td><td class="num">${v.avgScore ?? '-'}</td><td class="num">${v.avgRevisions}회</td></tr>`)}
        </tbody></table></div>` : html`<p class="muted small" style="margin:0">아직 집계된 평가가 없어요.</p>`}
      </div></section>`;
  };

  const total = pending.length;
  page('guidelines', html`
    <header class="page-head"><h1>제안 기준</h1><p>PB 평가에서 모인 의견이 AI PB의 제안 기준이 됩니다. 회사정책은 모든 PB에게, PB 취향은 내 수정안에만 적용됩니다.</p></header>
    <div class="wrap wide">
      ${metricsBlock(metrics)}
      ${review ? reviewBlock(review) : ''}
      <div class="gl-grid">
        <section class="card gl-main" aria-labelledby="gl-company">
          <div class="gl-head"><div><h2 id="gl-company">회사정책 <span class="badge sm draft">v${g.company.version}</span> <span class="cnt-pill">${g.company.items.length}개</span></h2>
            <p>모든 PB에게 공통으로 적용합니다. 초기 항목은 준법 부서 검토 전 초안입니다.</p></div>
            <div class="gl-acts">${canPolicy ? html`<button type="button" class="btn sm" data-act="g-add" data-layer="company">＋ 항목 추가</button>` : ''}<a class="small" href="#/history/company">변경 이력과 되돌리기 →</a></div></div>
          ${itemCards('company', g.company, canPolicy) || html`<p class="empty">아직 항목이 없어요.</p>`}
        </section>
        <div class="gl-side">
          <section class="card gl-card" aria-labelledby="gl-pb">
            <div class="gl-head"><div><h2 id="gl-pb">${S.me.name} PB 취향 <span class="badge sm prio">${g.pb ? `v${g.pb.version}` : '없음'}</span></h2>
              <p>AI와 제안서를 고칠 때만 반영합니다. 회사정책을 넘어설 수 없습니다.</p></div></div>
            ${g.pb?.items?.length ? html`<div class="gi-list">${itemCards('pb', g.pb, true)}</div>` : html`<div class="gl-empty"><b>아직 내 취향 항목이 없어요</b><span>안건 검토에서 AI와 제안서를 고치면 자주 쓰는 요청이 여기에 쌓여요. 직접 추가할 수도 있어요.</span></div>`}
            <div class="gl-foot"><button type="button" class="btn sm" data-act="g-add" data-layer="pb">＋ 항목 추가</button><a class="small" href="#/history/pb/${S.me.id}">변경 이력과 되돌리기 →</a></div>
          </section>
          <section class="card gl-card" aria-labelledby="gl-cand">
            <div class="gl-head"><div><h2 id="gl-cand">피드백 반영 후보 <span class="cnt-pill">${total}건</span></h2>
              <p>PB ${S.meta.thresholds.minPbs}명 이상 평가한 안건에서 ${Math.round(S.meta.thresholds.consensus * 100)}% 이상 일치하면 후보가 됩니다.</p></div>
              ${canPolicy ? html`<button type="button" class="btn sm primary" data-act="run-analysis">분석 실행</button>` : ''}</div>
            <ul class="cand-sum">${groups.map(([t, list]) => html`<li><span>${t.replace(/ \(.*\)$/, '')}</span><b class="${list.length ? 'on' : ''}">${list.length}</b></li>`)}</ul>
            ${total ? groups.filter(([, l]) => l.length).map(([t, list]) => html`<div class="cd-blk"><h3>${t.replace(/ \(.*\)$/, '')}</h3>${list.map(candCard)}</div>`) : html`<p class="gl-note">지금은 대기 중인 후보가 없어요.${canPolicy ? '' : ' 분석 실행은 정책관리자 권한입니다.'}</p>`}
          </section>
        </div>
      </div>
    </div>`);
}

function reviewBlock(r) {
  const tags = (list) => list.map((x) => `${x.label} ${x.n}`).join(', ') || '-';
  return html`<section class="card"><div class="sec-head"><div class="t"><h2>피드백 현황 <span class="muted small">정책관리자</span></h2><span>후보 기준에 못 미쳐도 판단에 필요한 현황입니다.</span></div></div>
    <div class="panel-pad">
      ${r.params?.length ? html`<div class="dist"><h3>기준 수치 의견</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">ID</th><th scope="col">기준 항목</th><th scope="col" class="num">현재</th><th scope="col" class="num">낮게 / 적절 / 높게</th><th scope="col">제안값</th></tr></thead><tbody>
        ${r.params.map((p) => html`<tr><td class="s">${p.id}</td><td>${p.label}${isTemp(p.basis) ? html` <span class="badge xs prio">임시값</span>` : ''}</td><td class="num">${fmtNum(p.current)}${p.unit}</td><td class="num">${p.down} / ${p.same} / ${p.up}</td><td class="s">${p.values.join(', ') || '-'}</td></tr>`)}
      </tbody></table></div></div>` : ''}
      <div class="dist"><h3>의견이 갈린 안건 (${r.splits.length})</h3>${r.splits.length ? html`<div class="tbl-wrap"><table class="tbl"><tbody>${r.splits.map((s) => html`<tr><td>${s.title}</td><td class="num">일치 ${Math.round(s.consensus * 100)}%</td><td class="s">${s.dist.map((x) => `${x.label} ${x.n}`).join(', ')}</td></tr>`)}</tbody></table></div>` : html`<p class="muted small" style="margin:0">아직 없어요.</p>`}</div>
      ${r.markets?.length ? html`<div class="dist"><h3>시장 판단 (보관 시나리오)</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">시장</th><th scope="col" class="num">PB</th><th scope="col">낙관 / 같음 / 신중</th><th scope="col">유리</th><th scope="col">불리</th></tr></thead><tbody>
        ${r.markets.map((m) => html`<tr><td>${m.name}</td><td class="num">${m.pbs}</td><td>${m.stance.up} / ${m.stance.same} / ${m.stance.down}</td><td class="s">${tags(m.up)}</td><td class="s">${tags(m.down)}</td></tr>`)}
      </tbody></table></div></div>` : ''}
      <details><summary class="small" style="cursor:pointer;color:var(--green);font-weight:600;min-height:32px;display:inline-flex;align-items:center">주제로 분류되지 않은 의견 ${r.unclassified.length}건</summary>
        <ul class="list-plain">${r.unclassified.map((u) => html`<li>${u.pb} (${u.title}): ${u.text}</li>`)}</ul></details>
    </div></section>`;
}

function promptItem({ title, layer, op, itemId, text = '', category = '' }) {
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="m-title"><form class="card modal" id="g-form">
    <h2 id="m-title">${title}</h2>
    <label class="lbl"><span>분류</span><input class="input" name="category" value="${category}" maxlength="20"></label>
    <label class="lbl"><span>내용</span><textarea class="textarea" name="text" required maxlength="500" rows="4">${text}</textarea></label>
    <label class="lbl"><span>변경 사유</span><input class="input" name="note" maxlength="200"></label>
    <div class="acts"><button type="button" class="btn" data-act="close-modal">취소</button><button class="btn primary">저장 → 새 버전</button></div>
  </form></div>`.s;
  modalRoot.querySelector('input,textarea')?.focus();
  document.getElementById('g-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/guidelines/edit', { layer, op, itemId, text: f.get('text'), category: f.get('category'), note: f.get('note') });
    modalRoot.innerHTML = '';
    toast('새 버전으로 저장했어요');
    await viewGuidelines();
  }));
}

export async function viewHistory(layer = 'company', pbId) {
  const target = layer === 'pb' ? Number(pbId) || S.me.id : null;
  const h = await api(layer === 'pb' ? `/api/guidelines/history/pb/${target}` : '/api/guidelines/history/company');
  S.history = h;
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
  const [co, mine] = await Promise.all([
    layer === 'company' ? h : api('/api/guidelines/history/company'),
    layer === 'pb' && target === S.me.id ? h : api(`/api/guidelines/history/pb/${S.me.id}`),
  ]);
  const navItem = (href, label, sub, on) => html`<a class="hn ${on ? 'on' : ''}" href="${href}" ${attr(on, 'aria-current="page"')}><b>${label}</b><span>${sub}</span></a>`;
  const subOf = (x) => (x.versions.length ? `현재 v${x.versions[0].version} · 항목 ${x.versions[0].items.length}개 · 버전 ${x.versions.length}개` : '아직 기록 없음');
  page('history', html`
    <header class="page-head"><h1>변경 이력</h1><p>어떤 평가 때문에 무엇이 바뀌었는지 버전별로 확인합니다. 되돌려도 기록은 지워지지 않고 새 버전으로 쌓입니다.</p></header>
    <div class="wrap wide">
      <div class="hs-grid">
        <nav class="card hs-nav" aria-label="이력 대상">
          <span class="hs-cap">이력 대상</span>
          ${navItem('#/history/company', '회사정책', subOf(co), layer === 'company')}
          ${navItem(`#/history/pb/${S.me.id}`, '내 PB 취향', subOf(mine), layer === 'pb' && target === S.me.id)}
          ${others.length ? html`<label class="lbl"><span>다른 PB 취향</span><select class="select" id="history-pb" data-ch="history-pb"><option value="">PB 선택</option>${others.map((p) => html`<option value="${p.id}" ${attr(p.id === target, 'selected')}>${p.name}</option>`)}</select></label>` : ''}
          <a class="small hs-link" href="#/guidelines">제안 기준 보러 가기 →</a>
        </nav>
        <section class="hs-main" aria-label="버전 기록">
          ${h.versions.length ? h.versions.map((v) => html`<article class="card hs-ver">
            <div class="hh"><span class="ver">v${v.version}</span><span class="badge sm ${(KIND[v.kind] || KIND.manual)[1]}">${(KIND[v.kind] || KIND.manual)[0]}</span>${v.current ? html`<span class="badge sm done">현재</span>` : ''}
              <span class="muted small">${fmtTime(v.createdAt)} · ${v.kind === 'feedback' ? '승인' : '작성'} ${v.author}</span><span class="grow"></span>
              ${h.canRollback && !v.current ? html`<button type="button" class="btn sm" data-act="h-rollback" data-v="${v.version}">이 시점으로 되돌리기</button>` : ''}</div>
            ${v.kind === 'seed' ? html`<p class="hs-note">${v.note}</p>` : html`<ul class="list-plain" style="gap:10px">${v.changes.map((c) => change(v, c))}</ul>`}
            ${v.current ? html`<div class="hs-items"><h3>이 버전의 전체 항목 <span class="cnt-pill">${v.items.length}개</span></h3><div class="gi-grid">${v.items.map((i) => html`<article class="gi"><div class="gi-top"><span class="id">${i.id}</span>${i.category ? html`<span class="badge xs todo">${i.category}</span>` : ''}</div><p>${i.text}</p></article>`)}</div></div>`
              : html`<details><summary>이 시점의 전체 항목 ${v.items.length}개</summary><ul class="list-plain">${v.items.map((i) => html`<li><b>${i.id}</b> ${i.text}</li>`)}</ul></details>`}
          </article>`) : html`<div class="card gl-empty big"><b>${layer === 'pb' ? '아직 PB 취향 변경 기록이 없어요' : '아직 변경 이력이 없어요'}</b><span>${layer === 'pb' ? '안건 검토에서 AI와 제안서를 고치거나, 제안 기준에서 취향 항목을 추가하면 버전이 쌓여요.' : '피드백이 승인되면 새 버전이 기록돼요.'}</span><a class="btn sm" href="#/guidelines">제안 기준으로 가기</a></div>`}
          ${h.initial && h.canRollback ? html`<article class="card hs-ver"><div class="hh"><span class="ver">초기 상태</span><span class="muted small">취향 항목이 없던 시점</span><span class="grow"></span><button type="button" class="btn sm" data-act="h-rollback" data-v="initial">이 시점으로 되돌리기</button></div></article>` : ''}
        </section>
      </div>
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
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="m-title"><form class="card modal" id="rollback-form">
    <h2 id="m-title">${label} 시점으로 되돌리기</h2>
    ${empty ? html`<p>현재 내용과 같아 되돌릴 것이 없어요.</p>` : html`
      <div style="max-height:44vh;overflow:auto">${group('적용을 중단할 항목', diff.removed, item)}${group('다시 적용할 항목', diff.restored, item)}${group('문구가 바뀔 항목', diff.changed, (i) => html`<li><b>${i.id}</b> ${i.before} → ${i.text}</li>`)}</div>
      <label class="lbl"><span>되돌리는 이유 (필수)</span><textarea class="textarea" name="reason" required maxlength="200" rows="3"></textarea></label>`}
    <div class="acts"><button type="button" class="btn" data-act="close-modal">취소</button>${empty ? '' : html`<button class="btn primary">되돌리기 → 새 버전</button>`}</div>
  </form></div>`.s;
  document.getElementById('rollback-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/guidelines/rollback', { layer: h.layer, pbId: h.pbId ?? undefined, version, reason: new FormData(e.target).get('reason'), expected: h.versions[0].version });
    modalRoot.innerHTML = '';
    toast(`${label} 시점으로 되돌려 v${r.version}으로 기록했어요`);
    S.meta = await api('/api/meta');
    await viewHistory(h.layer, h.pbId);
  }));
}

registerActions({
  async 'run-analysis'() {
    const r = await api('/api/analysis/run', {});
    const parts = [`통계 ${r.statFound ?? r.found}`, r.marketRulesFound ? `시황 규칙 ${r.marketRulesFound}` : '', r.llmRan ? `AI 분석 ${r.llmFound}` : ''].filter(Boolean).join(' · ');
    toast(`후보 ${r.found}건 확인 (${parts}), 신규 ${r.added}건`);
    await viewGuidelines();
  },
  async cand(el) {
    const id = el.dataset.id;
    const text = document.getElementById(`cand-${id}`)?.value;
    const reason = document.getElementById(`cand-reason-${id}`)?.value;
    const r = await api(`/api/candidates/${id}/decide`, { decision: el.dataset.d, text, reason });
    if (r.status === 'pending_second_approval') toast('1차 승인을 기록했어요. 다른 승인자의 최종 확인을 기다립니다.');
    else toast(r.version ? `v${r.version}으로 반영했어요` : '반려했어요');
    S.meta = await api('/api/meta');
    await viewGuidelines();
  },
  'g-add'(el) { promptItem({ title: '제안 기준 항목 추가', layer: el.dataset.layer, op: 'add' }); },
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
    box.innerHTML = html`${r.feedback.map((f) => html`<div><b>${f.pbName}</b> <span class="muted">${f.title} · ${fmtTime(f.createdAt)}</span><br>AI PB '${f.baselineAction}' → PB '${f.preferredAction}'<br>${f.comment}</div>`)}
      ${r.locked ? html`<p style="margin:0" class="muted">아직 평가하지 않은 안건의 평가 ${r.locked}건은 표시하지 않아요.</p>` : ''}
      ${r.total ? '' : html`<p style="margin:0" class="muted">이 변경에는 평가 기록이 연결되어 있지 않아요.</p>`}`.s;
    box.hidden = false;
  },
  async 'h-reopen'(el) {
    await api(`/api/candidates/${el.dataset.id}/decide`, { decision: 'reopen' });
    toast('후보로 다시 올렸어요. 제안 기준 화면에서 검토해 주세요');
    await viewHistory(S.history.layer, S.history.pbId);
  },
});

registerChange((key, el) => {
  if (key === 'history-pb' && el.value) {
    location.hash = `#/history/pb/${el.value}`;
    return true;
  }
  return false;
});
