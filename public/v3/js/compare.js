// 화면 3: PB 의견 비교 (2단 분할) · 토론 스레드 · 익명 모드 · AI 쟁점 요약 · 최종 합의 확정
import { html, attr, S, api, toast, guard, ICON, fmtNum, fmtTime, page, registerActions } from './core.js';

export async function viewCompare(id) {
  if (id) return viewCompareDetail(id);
  const d = await api('/api/v3/compare');
  const s = d.summary;
  const openRows = d.rows.filter((r) => r.open);
  const lockRows = d.rows.filter((r) => !r.open);
  page('compare', html`
    <header class="page-head"><h1>PB 의견 비교</h1><p>같은 안건에 대한 PB들의 판단을 비교합니다. 다른 PB의 의견은 내가 평가를 제출한 안건부터 공개됩니다.</p></header>
    <div class="wrap wide">
      <section aria-label="요약" class="stats">
        <div class="card stat"><span class="k">PB 응답이 있는 안건</span><span class="v">${s.withResponses} <small>/ ${s.total}</small></span></div>
        <div class="card stat"><span class="k">누적 평가</span><span class="v">${s.feedback}<small>건</small></span></div>
        <div class="card stat"><span class="k">참여 PB</span><span class="v">${s.pbs}<small>명</small></span></div>
        <div class="card stat"><span class="k">의견이 갈린 안건</span><span class="v warn">${s.split}<small>건</small></span></div>
      </section>
      <div class="cmp-split">
        <section class="card" aria-labelledby="cmp-title">
          <div class="sec-head"><div class="t"><h2 id="cmp-title">내가 응답한 안건 <span class="cnt-pill">${openRows.length}</span></h2><span>일치도 = 가장 많이 선택된 제안 형태의 비율. 낮을수록 판단이 갈립니다.</span></div>
            <div class="legend"><span><i aria-hidden="true"></i>일치 80% 이상</span><span><i class="o" aria-hidden="true"></i>의견 갈림 (80% 미만)</span></div></div>
          <div class="tbl-wrap"><table class="ctbl"><thead><tr>
            <th scope="col">안건</th><th scope="col" style="width:56px;text-align:right">응답</th><th scope="col" style="width:160px">일치도</th><th scope="col" style="width:120px">다수 의견</th><th scope="col" style="width:100px"><span class="sr-only">동작</span></th>
          </tr></thead><tbody>
            ${openRows.length ? openRows.map((r) => html`<tr>
              <td><div class="t"><span>${r.title}</span><span>${r.id} · ${r.category}. ${r.categoryLabel}</span></div></td>
              <td style="text-align:right">${r.pbs}명</td>
              <td><div class="agree"><div class="bar" role="img" aria-label="일치도 ${r.agree}%"><div class="${r.agree < 80 ? 'o' : ''}" style="width:${r.agree}%"></div></div><span>${r.agree}%</span></div></td>
              <td style="color:#374151">${r.major}</td>
              <td><a class="btn sm" href="#/compare/${encodeURIComponent(r.id)}">의견 보기</a></td>
            </tr>`) : html`<tr><td colspan="5" class="empty">아직 평가를 제출한 안건이 없어요</td></tr>`}
          </tbody></table></div>
        </section>
        <section class="card" aria-labelledby="lock-title">
          <div class="sec-head"><div class="t"><h2 id="lock-title">내가 응답하지 않은 안건 <span class="cnt-pill">${lockRows.length}</span></h2><span>다른 PB가 먼저 평가한 안건이에요. 평가를 제출하면 의견이 공개돼요.</span></div></div>
          <div class="tbl-wrap"><table class="ctbl"><thead><tr>
            <th scope="col">안건</th><th scope="col" style="width:56px;text-align:right">응답</th><th scope="col" style="width:140px">일치도</th><th scope="col" style="width:130px"><span class="sr-only">동작</span></th>
          </tr></thead><tbody>
            ${lockRows.length ? lockRows.map((r) => html`<tr>
              <td><div class="t"><span>${r.title}</span><span>${r.id} · ${r.category}. ${r.categoryLabel}</span></div></td>
              <td style="text-align:right">${r.pbs}명</td>
              <td><span class="locked">${ICON.lock}평가 후 공개</span></td>
              <td><a class="btn sm outline" href="#/review/${encodeURIComponent(r.id)}">평가하고 보기</a></td>
            </tr>`) : html`<tr><td colspan="4" class="empty">모든 안건에 응답했어요</td></tr>`}
          </tbody></table></div>
          <div class="sec-foot"><a href="#/board">아무도 응답하지 않은 안건 ${d.noResponse}개는 평가할 안건에서 볼 수 있습니다</a></div>
        </section>
      </div>
    </div>`);
}

function distRows(dist, labels, n, mark) {
  const entries = Object.entries(labels).filter(([k]) => dist[k]).sort((x, y) => dist[y[0]] - dist[x[0]]);
  if (!entries.length) return html`<p class="help">응답 없음</p>`;
  return entries.map(([k, l]) => {
    const pct = n ? Math.round((dist[k] / n) * 100) : 0;
    return html`<div class="cd-row"><span class="l">${l}${mark === k ? html`<span class="ai-chip">AI PB</span>` : ''}</span><div class="bar" role="img" aria-label="${l} ${dist[k]}명"><div style="width:${pct}%"></div></div><span class="r"><b>${dist[k]}명</b> ${pct}%</span></div>`;
  });
}

function cdBlock(title, sub, body) {
  return html`<div class="cd-blk"><h3>${title}${sub ? html` <span class="sub">${sub}</span>` : ''}</h3>${body}</div>`;
}

let currentCompareId = null;

export async function viewCompareDetail(id) {
  currentCompareId = id;
  const [d, ex, disc] = await Promise.all([
    api(`/api/compare/${encodeURIComponent(id)}`),
    api(`/api/v3/compare/${encodeURIComponent(id)}/extras`),
    api(`/api/v3/discussions/${encodeURIComponent(id)}`),
  ]);
  const s = d.summary;
  const M = S.meta;
  const canPolicy = !!(S.me.isPolicy || S.me.isAdmin);
  const items = M.scoreItems.filter((it) => s.items[it.id]?.avg);
  const title = d.case.legacy ? `${d.market.name} × ${d.client.name}` : d.case.title;
  const prioN = ex.priority.상 + ex.priority.중 + ex.priority.하;
  const prioTop = prioN ? ['상', '중', '하'].sort((x, y) => ex.priority[y] - ex.priority[x])[0] : null;
  const extraOf = (fid) => ex.feedback.find((x) => x.id === fid) || {};
  const baseKey = Object.keys(M.actions).find((k) => M.actions[k] === d.baselineAction) || d.feedback[0]?.baselineAction;
  const top = s.topAction;
  const agree = Math.round((s.consensus || 0) * 100);
  const avg = items.length ? (items.reduce((t, it) => t + s.items[it.id].avg, 0) / items.length).toFixed(1) : '-';
  const stars = (v) => html`<span class="stars-ro" aria-label="${v}점">${'★'.repeat(Math.round(v))}<span class="off">${'★'.repeat(5 - Math.round(v))}</span></span>`;
  const cons = disc.consensus || {};
  const topComments = disc.comments.filter((c) => !c.parentId);
  const repliesOf = (pid) => disc.comments.filter((c) => c.parentId === pid);

  page('compare', html`
    <header class="page-head cd-head">
      <div>
        <a class="back" href="#/compare">${ICON.prev}PB 의견 비교</a>
        <h1>${title}</h1>
        <p>${d.case.id} · ${d.case.category}. ${d.case.categoryLabel}
          ${d.anonymous ? html` · <span class="badge xs draft">익명 비교·토론 모드</span>` : ''}
          ${cons.status === 'resolved' ? html` · <span class="badge xs done">합의 확정</span>` : cons.status === 'discussing' ? html` · <span class="badge xs prio">중재·토론 중</span>` : ''}
        </p>
      </div>
      ${d.case.legacy ? '' : html`<a class="btn" href="#/review/${encodeURIComponent(d.case.id)}">안건 다시 보기</a>`}
    </header>
    <div class="wrap wide cd">
      ${!s.n ? html`<section class="card panel-pad"><p class="empty">아직 제출된 평가가 없어요.</p></section>` : html`
      <section class="stats cd-kpi" aria-label="한눈에 보기">
        <div class="card stat"><span class="k">응답한 PB</span><span class="v">${s.n}<small>명</small></span></div>
        <div class="card stat"><span class="k">다수 의견 · 일치도</span><span class="v sm">${M.actions[top] || '-'} <small>${agree}%</small></span><span class="foot ${top === baseKey ? 'same' : 'diff'}">${top === baseKey ? 'AI PB 제안과 같아요' : `AI PB 제안(${d.baselineAction})과 달라요`}</span></div>
        <div class="card stat"><span class="k">영역별 점수 평균</span><span class="v">${avg}<small> / 5</small></span></div>
        <div class="card stat"><span class="k">우선순위 투표</span><span class="v sm">${prioTop ? `${prioTop} ` : '투표 없음'}${prioTop ? html`<small>${ex.priority[prioTop]}표</small>` : ''}</span></div>
      </section>
      <div class="cd-grid">
        <section class="card cd-card" aria-labelledby="cd-judge">
          <h2 id="cd-judge">판단은 어떻게 갈렸나요?</h2>
          ${cdBlock('바람직한 제안 형태', '', distRows(s.actionDist, M.actions, s.n, baseKey))}
          <div class="cd-2col">
            ${cdBlock('알림 시점', '', distRows(s.trigger, M.triggerViews, s.n))}
            ${cdBlock('우선순위', prioN ? `${prioN}표` : '', prioN ? distRows(ex.priority, { 상: '상', 중: '중', 하: '하' }, prioN) : html`<p class="help">아직 투표가 없어요</p>`)}
            ${cdBlock('연락 시점', '', distRows(s.timing, M.timings, s.n))}
            ${cdBlock('처리 방식', '', distRows(s.execution, M.executionModes, s.n))}
          </div>
        </section>
        <section class="card cd-card" aria-labelledby="cd-score">
          <h2 id="cd-score">점수와 기준 수치</h2>
          ${items.length ? cdBlock('영역별 점수', '5점 만점 평균', html`<div class="sc-list">${items.map((it) => html`<div class="sc"><span class="l">${it.label}</span>${stars(s.items[it.id].avg)}<b>${s.items[it.id].avg}</b></div>`)}</div>`) : ''}
          ${d.params.length ? cdBlock('기준 수치가 실무에 맞나요?', '', html`<div class="tbl-wrap"><table class="tbl cd-tbl"><thead><tr><th scope="col">기준 항목</th><th scope="col" class="num">더 낮게</th><th scope="col" class="num">적절</th><th scope="col" class="num">더 높게</th><th scope="col">제안값</th></tr></thead><tbody>
            ${d.params.map((p) => html`<tr><td><span class="s">${p.id}</span> ${p.label} <b>${fmtNum(p.value)}${p.unit}</b></td><td class="num">${p.votes.down}</td><td class="num b">${p.votes.same}</td><td class="num">${p.votes.up}</td><td class="s">${p.votes.values.join(', ') || '—'}</td></tr>`)}
          </tbody></table></div>`) : ''}
        </section>
        ${s.rejected.length || s.missing.length || ex.rules.length ? html`<section class="card cd-card cd-full" aria-labelledby="cd-fix">
          <h2 id="cd-fix">제안서에 대한 의견</h2><div class="cd-fix-body">
          ${s.rejected.length ? cdBlock('빼야 한다', '', html`<ul class="cd-list">${s.rejected.map((c) => html`<li><span>${c.kind}: ${c.text}</span><b>${c.n}명</b></li>`)}</ul>`) : ''}
          ${s.missing.length ? cdBlock('빠졌다', '', html`<ul class="cd-list">${s.missing.map((m) => html`<li><span>${m.text}</span><b>${m.pb}</b></li>`)}</ul>`) : ''}
          ${ex.rules.length ? cdBlock('시황별 상품 체크 규칙', '공용 규칙 후보', html`<ul class="cd-list">${ex.rules.map((r) => html`<li><span>${r.text}${r.reason ? ` · ${r.reason}` : ''}</span><b>${r.authorName}</b></li>`)}</ul>`) : ''}
        </div></section>` : ''}
      </div>`}

      <section class="card panel-pad" aria-label="쟁점 요약 및 합의">
        <div class="prop-top">
          <div>
            <h2 style="margin:0;font-size:17px">토론 중재 · 최종 합의안</h2>
            <p class="help" style="margin-top:4px">이견이 갈린 안건을 정리하고 전사 제안 기준으로 확정합니다.</p>
          </div>
          ${canPolicy ? html`<button type="button" class="btn sm" data-act="disc-summarize" data-id="${d.case.id}">AI 쟁점 요약 생성</button>` : ''}
        </div>
        ${cons.summary?.summary ? html`<div class="ev-box">
          <div><span class="badge xs draft">쟁점 요약 (${cons.summary.source === 'llm' ? 'AI' : '집계'})</span></div>
          <p style="margin:0">${cons.summary.summary}</p>
          ${cons.summary.majorityView ? html`<div class="small"><b>다수 의견:</b> ${cons.summary.majorityView} · <b>주요 이견:</b> ${cons.summary.minorityView || '-'}</div>` : ''}
          ${cons.summary.recommendedConsensus ? html`<div class="small"><b>권고 합의안:</b> ${cons.summary.recommendedConsensus}</div>` : ''}
        </div>` : ''}
        ${cons.status === 'resolved' ? html`<div class="ev-box" style="border:1px solid var(--green);background:#F4FBF6">
          <div class="tabs-row"><span class="badge sm done">합의 확정</span>${cons.finalActionLabel ? html`<b>${cons.finalActionLabel}</b>` : ''}<span class="muted small">${cons.decidedBy} · ${fmtTime(cons.decidedAt)}</span></div>
          <p style="margin:0">${cons.conclusion}</p>
          ${cons.candidateId ? html`<a class="small" href="#/guidelines">제안 기준 후보(#${cons.candidateId})에서 승인 진행 →</a>` : ''}
        </div>` : ''}
        ${canPolicy ? html`<details><summary class="small" style="cursor:pointer;color:var(--green);font-weight:600;min-height:36px;display:inline-flex;align-items:center">최종 합의안 확정 · 제안 기준 후보 생성</summary>
          <form id="consensus-form" style="display:flex;flex-direction:column;gap:10px;padding-top:10px">
            <div class="grid2">
              <label class="lbl"><span>합의된 제안 형태 <span class="n">선택</span></span><select class="select" name="finalAction">
                <option value="">형태 변경 없음 (공통 원칙으로 기록)</option>
                ${Object.entries(M.actions).map(([k, l]) => html`<option value="${k}" ${attr(cons.finalAction === k, 'selected')}>${l}</option>`)}
              </select></label>
              <label class="chk" style="align-self:end"><input type="checkbox" name="createCandidate" value="1" checked> 제안 기준 후보로 자동 등록 (리플레이 검증 포함)</label>
            </div>
            <label class="lbl"><span>최종 합의 결론</span><textarea class="textarea" name="conclusion" rows="2" required maxlength="1000" placeholder="예: 주택 잔금 등 단기 목적자금이 확인되면 수익성 제안보다 유동성 확보 안내를 우선한다">${cons.conclusion || ''}</textarea></label>
            <div><button type="submit" class="btn primary sm">최종 합의 확정 및 참여 PB 알림</button></div>
          </form>
        </details>` : ''}
      </section>

      <section class="card panel-pad" aria-label="PB 토론 스레드">
        <h2 style="margin:0;font-size:17px">PB 의견 토론 <span class="muted small">${disc.comments.length}건</span></h2>
        <form id="disc-form" style="display:flex;flex-direction:column;gap:10px">
          <div class="tabs-row">
            <label class="sr-only" for="disc-tag">말머리</label>
            <select class="select sm" id="disc-tag" name="tag">${disc.tags.map((t) => html`<option value="${t}">${t}</option>`)}</select>
            <span class="muted small">${disc.masked ? '익명 모드가 켜져 있어 동료에게는 가명(PB #)으로 표시됩니다.' : '이 안건을 평가한 PB와 정책관리자만 참여할 수 있습니다.'}</span>
          </div>
          <label class="lbl"><span class="sr-only">토론 의견 입력</span><textarea class="textarea" name="body" rows="2" required maxlength="1500" placeholder="다른 PB와 나누고 싶은 현장 판단 근거, 예외 조건, 이견을 남겨 주세요"></textarea></label>
          <div><button type="submit" class="btn primary sm">의견 남기기</button></div>
        </form>
        <div class="disc-list">
          ${topComments.length ? topComments.map((c) => html`<article class="disc-item">
            <div class="prop-top">
              <div class="tabs-row"><span class="badge xs draft">${c.tag}</span><b>${c.authorName}</b><span class="muted small">${fmtTime(c.createdAt)}</span></div>
              <div class="tabs-row">
                <button type="button" class="btn sm ${c.liked ? 'outline' : ''}" data-act="disc-like" data-id="${c.id}" aria-pressed="${String(!!c.liked)}">공감 ${c.likes}</button>
                <button type="button" class="btn sm" data-act="disc-reply-open" data-id="${c.id}">답글</button>
              </div>
            </div>
            <p style="margin:0;line-height:1.6;white-space:pre-line">${c.body}</p>
            <div id="reply-box-${c.id}" hidden></div>
            ${repliesOf(c.id).map((rep) => html`<div class="disc-reply">
              <div class="prop-top">
                <div class="tabs-row"><span class="badge xs todo">${rep.tag}</span><b>${rep.authorName}</b><span class="muted small">${fmtTime(rep.createdAt)}</span></div>
                <button type="button" class="btn sm ${rep.liked ? 'outline' : ''}" data-act="disc-like" data-id="${rep.id}" aria-pressed="${String(!!rep.liked)}">공감 ${rep.likes}</button>
              </div>
              <p style="margin:0;line-height:1.5;white-space:pre-line">${rep.body}</p>
            </div>`)}
          </article>`) : html`<p class="muted small" style="margin:0">아직 토론 글이 없어요. 첫 의견을 남겨 보세요.</p>`}
        </div>
      </section>

      <section aria-labelledby="cd-pbs" class="cd-pbs">
        <h2 id="cd-pbs" class="cd-sec-title">PB별 의견 <span class="cnt-pill">${d.feedback.length}</span></h2>
        <div class="pb-cards cd-cards">${d.feedback.map((f) => {
          const exItem = extraOf(f.id);
          const same = f.preferredAction === f.baselineAction;
          const meta = [['우선순위', exItem.priority], ['알림 시점', f.triggerView && M.triggerViews[f.triggerView]], ['연락 시점', f.timing && M.timings[f.timing]], ['처리 방식', f.execution && M.executionModes[f.execution]]].filter(([, v]) => v);
          return html`<article class="card cd-pb">
            <header><b>${f.pbName}${d.masked && !f.pbName.includes('(나)') ? '' : ' PB'}</b><span class="badge sm ${same ? 'done' : 'prio'}">${M.actions[f.preferredAction] || f.preferredAction}</span>${same ? '' : html`<span class="diff-note">AI PB와 다름</span>`}</header>
            ${exItem.revisionCount > 0 ? html`<p class="small-line"><b>최초 블라인드</b> ${M.actions[exItem.initialAction] || exItem.initialAction || '-'} → 개정 ${exItem.revisionCount}회</p>` : ''}
            ${f.comment ? html`<p class="cmt">${f.comment}</p>` : html`<p class="cmt none">남긴 근거가 없어요</p>`}
            ${f.principle ? html`<p class="principle"><span class="badge xs done">원칙</span>${f.principle}</p>` : ''}
            ${meta.length ? html`<dl class="cd-kv">${meta.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>` : ''}
            <div class="sc-list sm">${items.filter((it) => f.scores[it.id]).map((it) => html`<div class="sc"><span class="l">${it.label}</span>${stars(f.scores[it.id])}</div>`)}</div>
            ${f.components?.rejected?.length ? html`<p class="small-line"><b>뺄 것</b> ${f.components.rejected.map((c) => c.text).join(', ')}</p>` : ''}
            ${f.components?.missing ? html`<p class="small-line"><b>빠진 것</b> ${f.components.missing}</p>` : ''}
            ${f.messages.length ? html`<details class="cd-chat"><summary>AI와 나눈 대화 ${f.messages.length}건</summary><div class="ev-box">${f.messages.map((m) => html`<p style="margin:0"><b>${m.role === 'pb' ? 'PB' : 'AI PB'}:</b> ${m.text}</p>`)}</div></details>` : ''}
          </article>`;
        })}</div>
      </section>
    </div>`);

  document.getElementById('disc-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api(`/api/v3/discussions/${encodeURIComponent(id)}`, { tag: f.get('tag'), body: f.get('body') });
    toast('토론 의견을 남겼어요');
    await viewCompareDetail(id);
  }));

  document.getElementById('consensus-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api(`/api/v3/discussions/${encodeURIComponent(id)}/resolve`, {
      finalAction: f.get('finalAction'),
      conclusion: f.get('conclusion'),
      createCandidate: f.get('createCandidate') === '1',
    });
    toast('최종 합의안을 확정하고 참여 PB에게 알렸어요');
    await viewCompareDetail(id);
  }));
}

registerActions({
  async 'disc-like'(el) {
    await api(`/api/v3/discussions/like/${el.dataset.id}`, {});
    if (currentCompareId) await viewCompareDetail(currentCompareId);
  },
  'disc-reply-open'(el) {
    const pid = el.dataset.id;
    const box = document.getElementById(`reply-box-${pid}`);
    if (!box) return;
    if (!box.hidden) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = html`<form class="tabs-row" style="margin-top:6px" data-reply-form="${pid}">
      <label class="sr-only" for="reply-in-${pid}">답글 입력</label>
      <input class="input" id="reply-in-${pid}" style="flex:1" required maxlength="1500" placeholder="답글을 입력해 주세요">
      <button type="submit" class="btn primary sm">등록</button>
    </form>`.s;
    box.querySelector('form').addEventListener('submit', guard(async (e) => {
      e.preventDefault();
      const val = document.getElementById(`reply-in-${pid}`)?.value;
      await api(`/api/v3/discussions/${encodeURIComponent(currentCompareId)}`, { parentId: Number(pid), tag: '의견', body: val });
      toast('답글을 등록했어요');
      await viewCompareDetail(currentCompareId);
    }));
    document.getElementById(`reply-in-${pid}`)?.focus();
  },
  async 'disc-summarize'(el) {
    await api(`/api/v3/discussions/${encodeURIComponent(el.dataset.id)}/summarize`, {});
    toast('쟁점 요약을 생성했어요');
    await viewCompareDetail(el.dataset.id);
  },
});
