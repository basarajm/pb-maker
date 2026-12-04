// 화면 2: 안건 검토 (고객 상황 + AI 제안서 + 접히는 평가서 / AI 수정 대화)
import { T, html, raw, attr, S, api, toast, ICON, fmtVal, fmtTime, signed, pctCls, isTemp, page, registerActions, registerInput, registerChange } from './core.js';
import { navOrderOf } from './board.js';

const ALERTS = [['right', '적절한 시점'], ['late', '더 일찍 알렸어야'], ['noise', '알릴 필요 없음']];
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

export async function viewReview(caseId, opts = {}) {
  await flushDraft();
  const d = await api('/api/v3/review', { caseId, reevaluate: !!opts.reevaluate });
  if (!S.board) {
    try {
      S.board = await api('/api/v3/board');
      S.navOrder = navOrderOf(S.board);
    } catch { /* 목록 없이도 검토는 할 수 있다 */ }
  }
  const submitted = d.session.status === 'submitted';
  const ths = d.session.baseline.situation?.thresholds || [];
  S.R = {
    caseId: d.session.caseId, d, submitted, amending: false, amendReason: '', status: d.status, panelOpen: S.R?.panelOpen ?? true, mode: 'eval',
    docTab: 'both',
    form: mergeForm(emptyForm(ths), submitted ? d.submittedForm : d.draft), legacySubmit: submitted && !d.submittedForm,
    open: { basic: true, rules: false, mine: false, polish: false }, chatDraft: '', log: d.reviseLog || [], sending: false,
    proposal: d.session.proposal, rev: d.revision, lastDiff: [], recentAutoLearned: [],
    pbPreviewOn: false, pbPreview: null, pbPreviewLoading: false,
  };
  renderReview();
}

function statusBadge(R) {
  if (R.submitted || R.status === 'done') return html`<span class="badge done" id="rv-status">평가 완료</span>`;
  if (hasContent(R.form)) return html`<span class="badge draft" id="rv-status">작성 중</span>`;
  return html`<span class="badge todo" id="rv-status">미평가</span>`;
}

function nextCaseId(R) {
  const order = S.navOrder;
  const i = order.indexOf(R.caseId);
  return i >= 0 && i < order.length - 1 ? order[i + 1] : null;
}

function caseNav(R) {
  const order = S.navOrder;
  const i = order.indexOf(R.caseId);
  const prev = i > 0 ? order[i - 1] : null;
  const next = nextCaseId(R);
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
        <div class="doc-tabs" role="group" aria-label="문서 보기 전환">
          <button type="button" class="chip" data-act="doc-tab" data-v="both" aria-pressed="${String(R.docTab === 'both')}">나란히 보기</button>
          <button type="button" class="chip" data-act="doc-tab" data-v="sit" aria-pressed="${String(R.docTab === 'sit')}">고객 상황</button>
          <button type="button" class="chip" data-act="doc-tab" data-v="prop" aria-pressed="${String(R.docTab === 'prop')}">AI 제안서</button>
        </div>
        <div class="docs doc-mode-${R.docTab}" id="docs-grid">${situationDoc(R)}<div id="prop-slot" style="display:contents">${proposalDoc(R)}</div></div>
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
  return html`<section class="card doc sit-doc" aria-label="고객 상황" tabindex="0">
    <span class="pill-label">고객 상황</span>
    <div class="blk g16"><h2>고객님은 지금 이런 상황이에요!</h2><ul class="facts">${facts.map((x) => html`<li>${x}</li>`)}</ul></div>
    ${st.thresholds?.length ? html`<div class="blk g10">
      <div style="display:flex;align-items:center;gap:8px"><h3 style="font-size:16px">적용한 기준값</h3>${st.fired ? html`<span class="badge sm done">기준 충족</span>` : html`<span class="badge sm todo">기준 미달</span>`}</div>
      <div class="tbl-wrap"><table class="tbl" style="min-width:480px"><thead><tr><th scope="col" style="width:56px">ID</th><th scope="col">기준 항목</th><th scope="col" class="num">현재 값</th><th scope="col" class="last-l">근거</th></tr></thead><tbody>
        ${st.thresholds.map((t) => html`<tr><td class="s" style="font-size:14px">${t.id}</td><td>${t.label}</td><td class="num b">${fmtVal(t)}</td><td class="last-l c374">${isTemp(t.basis) ? html`<span class="badge sm prio">임시값 · 의견 필요</span>` : t.basis || ''}</td></tr>`)}
      </tbody></table></div>
      ${st.thresholds.some((t) => isTemp(t.basis)) ? html`<p class="help">임시값은 현업 원문에 수치가 없어 임시로 정한 값입니다. 평가서에서 적절한지 알려 주세요.</p>` : ''}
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
        <div class="blk"><h3 class="h14">금융 이벤트</h3>${c.events?.length ? c.events.map((e) => html`<p style="margin:0;font-size:14px"><strong>${e.when}</strong> ${e.title}${e.amount ? ` · ${e.amount}` : ''}</p>`) : html`<p class="help" style="font-size:14px">파악된 이벤트가 없어요.</p>`}</div>
        <div class="blk"><h3 class="h14">우려 · 기대 · 관심</h3><dl class="kv k64">
          <dt>우려</dt>${none(c.concerns?.join(' / '))}<dt>기대</dt>${none(c.hopes?.join(' / '))}<dt>최근 관심</dt>${none(c.interests?.join(' / '))}
        </dl></div>
      </div>
    </div>
    <div class="blk"><h3 class="h14">보유 상품</h3>
      ${c.holdings?.length ? html`<div class="tbl-wrap"><table class="tbl" style="min-width:480px"><thead><tr><th scope="col">상품</th><th scope="col" class="num">비중</th><th scope="col" class="num">평가손익</th><th scope="col" class="last-l">메모</th></tr></thead><tbody>
        ${c.holdings.map((h) => html`<tr><td>${h.name}</td><td class="num">${h.weight}%</td><td class="num ${pctCls(h.currentReturn)}">${signed(h.currentReturn)}</td><td class="last-l c374">${h.note || ''}</td></tr>`)}
      </tbody></table></div>` : html`<p class="help" style="font-size:14px">당사 보유 내역이 없어요.</p>`}
    </div>
    <div class="blk" style="gap:6px"><h3 class="h14">상담 메모</h3>
      ${c.notes?.length ? c.notes.map((n) => html`<p style="margin:0;font-size:14px;line-height:1.6">${n.date} · ${n.text}</p>`) : html`<p class="help" style="font-size:14px">상담 메모가 없어요.</p>`}
    </div>
  </div>`;
}

const SIDE = { buy: '매수·운용', reduce: '축소', inform: '안내' };
function tableBlock(t) {
  if (!t || !t.rows?.length) return '';
  return html`<div class="blk"><h3>${t.title}</h3><div class="tbl-wrap"><table class="tbl"><thead><tr>${t.columns.map((c) => html`<th scope="col">${c}</th>`)}</tr></thead><tbody>${t.rows.map((r) => html`<tr>${r.map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody></table></div></div>`;
}
function proposalDoc(R) {
  const preview = R.pbPreviewOn && R.pbPreview;
  const p = preview ? R.pbPreview.proposal : R.proposal;
  const pbCount = R.d.pbProfile?.count || 0;
  const cites = p.citations || [];
  const lessons = p.appliedLessons || [];
  const list = (title, arr, ordered = false) => (arr?.length ? html`<div class="blk"><h3>${title}</h3>${raw(ordered ? '<ol class="plain">' : '<ul class="plain">')}${arr.map((x) => html`<li>${x.text ?? x}</li>`)}${raw(ordered ? '</ol>' : '</ul>')}</div>` : '');
  return html`<section class="card doc prop" id="prop-doc" aria-label="AI 제안서" tabindex="0">
    <div class="prop-top">
      <div class="prop-tags"><span class="pill-label green">AI 제안서</span>${!preview && R.rev > 1 ? html`<span class="badge sm draft">수정본 v${R.rev}</span>` : ''}</div>
      <button type="button" class="chip pv-toggle" id="pb-preview-toggle" data-act="toggle-pb-preview" aria-pressed="${String(!!R.pbPreviewOn)}" ${attr(R.pbPreviewLoading, 'disabled')}>${R.pbPreviewLoading ? '미리보기 불러오는 중…' : `내 취향 미리보기${pbCount ? ` (${pbCount})` : ''}`}</button>
    </div>
    <h2>AI PB는 이렇게 제안했어요!</h2>
    ${cites.length || lessons.length ? html`<div class="cite-bar">
      <span class="badge xs todo">회사정책 v${R.d.session.companyVersion}</span>
      <span class="badge xs ${p.source === 'llm' ? 'done' : 'todo'}">${p.source === 'llm' ? 'AI 정제' : '규칙 엔진'}</span>
      ${cites.slice(0, 6).map((c) => html`<span class="badge xs ${c.layer === 'pb' ? 'prio' : 'draft'}" title="${c.text || ''}">${c.id}</span>`)}
      ${lessons.length ? html`<span class="badge xs done" title="${lessons.join(' / ')}">교정 기억 ${lessons.length}건 반영</span>` : ''}
    </div>` : ''}
    ${!preview && R.lastDiff?.length ? html`<div class="diff-box">
      <div class="prop-top"><span class="badge xs draft">수정본 v${R.rev} 변경점</span><button type="button" class="btn sm" data-act="clear-diff">닫기</button></div>
      <ul class="plain">${R.lastDiff.map((df) => html`<li><b>${df.field}</b>: ${df.before ? html`<span class="diff-del">${df.before}</span>` : ''}${df.before && df.after ? ' → ' : ''}${df.after ? html`<span class="diff-add">${df.after}</span>` : ''}</li>`)}</ul>
    </div>` : ''}
    ${R.recentAutoLearned?.length ? html`<div class="auto-learn-banner">
      <div class="prop-top"><b>AI가 새 PB 취향 ${R.recentAutoLearned.length}건을 자동 반영했어요</b><button type="button" class="btn sm" data-act="dismiss-learned">확인</button></div>
      ${R.recentAutoLearned.map((item) => {
        const lid = item.itemId || item.id || '';
        return html`<div class="tabs-row" style="justify-content:space-between">
          <span class="small">${lid ? `${lid} · ` : ''}${item.text}</span>
          ${lid ? html`<button type="button" class="btn sm" data-act="undo-learned" data-item-id="${lid}">철회(Undo)</button>` : ''}
        </div>`;
      })}
    </div>` : ''}
    ${preview ? html`<div class="grey pv-banner"><span class="k">내 PB 취향 적용 미리보기 ${R.pbPreview.pbVersion ? `· v${R.pbPreview.pbVersion} (${R.pbPreview.pbItemCount}개 기준)` : '· 등록된 기준 없음'}</span>
      <span class="v">${R.pbPreview.pbItemCount ? '개인 기준을 적용한 참고안입니다. 평가 제출은 회사정책 기준안으로 기록돼요.' : '아직 자동 반영된 개인 기준이 없어 회사정책 기준안과 동일합니다.'}</span>
      ${R.pbPreview.appliedPbRules?.length || R.pbPreview.appliedMemories?.length ? html`<ul class="plain" style="margin-top:4px">${R.pbPreview.appliedPbRules.map((x) => html`<li>${x.id}: ${x.text}</li>`)}${R.pbPreview.appliedMemories.map((m) => html`<li>교정 기억: ${m}</li>`)}</ul>` : ''}
    </div>` : ''}
    ${list('제안 이유', p.rationale)}
    ${p.alerts?.length ? html`<div class="alert">${p.alerts.map((a) => html`<div>${a.text}</div>`)}</div>` : ''}
    ${list('고객에게 먼저 여쭐 것', p.questions, true)}
    ${list(p.action === 'briefing' ? '브리핑 포인트' : '상담 포인트', p.points)}
    ${tableBlock(p.table)}${tableBlock(p.extraTable)}
    ${p.items?.length ? html`<div class="blk"><h3>대상 상품 ${p.action === 'question' ? html`<span style="font-size:13px;font-weight:500;color:var(--sub)">답변 확인 후 검토</span>` : ''}</h3>
      <div class="tbl-wrap"><table class="tbl" style="min-width:520px"><thead><tr><th scope="col">상품</th><th scope="col">위험등급</th><th scope="col">이유</th></tr></thead><tbody>
        ${p.items.map((i) => html`<tr><td><div class="b">${i.name}</div><div class="s">${i.typeLabel} · ${SIDE[i.side] || i.side}${i.weightText && i.side !== 'inform' ? ` · ${i.weightText}` : ''}</div></td><td>${i.riskLabel}</td><td class="c374">${i.why}</td></tr>`)}
      </tbody></table></div></div>` : ''}
    ${p.referral ? html`<div class="blk"><h3>전문가 연결</h3><p style="margin:0;font-size:14px;line-height:1.6"><strong>${p.referral.to}</strong> ${p.referral.text}</p></div>` : ''}
    ${p.todos?.length || p.risks?.length ? html`<div class="row2">
      <div><h3>할 일</h3>${p.todos?.length ? p.todos.map((t) => html`<p style="margin:0;font-size:14px;line-height:1.6"><strong>${t.when}</strong> ${t.text}</p>`) : html`<p class="help" style="font-size:14px">없음</p>`}</div>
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

const btnId = (group, v, i) => (/^[a-z_]+$/i.test(String(v)) ? `${group}-${v}` : `${group}-${i}`);
function segBtns(group, opts, cur, dis) {
  return opts.map(([v, l], i) => html`<button type="button" id="${btnId(group, v, i)}" data-act="${group}" data-v="${v}" aria-pressed="${String(cur === v)}" ${attr(dis, 'disabled')}>${l}</button>`);
}
function chipBtns(group, opts, cur, dis, aiMark) {
  return opts.map(([v, l], i) => html`<button type="button" class="chip" id="${btnId(group, v, i)}" data-act="${group}" data-v="${v}" aria-pressed="${String(cur === v)}" ${attr(dis, 'disabled')}>${l}${aiMark === v ? html`<span class="ai-mark">AI PB</span>` : ''}</button>`);
}

function evalPanel(R) {
  const f = R.form;
  const dis = R.submitted && !R.amending;
  const M = S.meta;
  const s = R.d.session;
  const ths = thresholdsOf(R);
  const n = progress(R);
  const comps = [...new Map([...(s.baseline.components || []), ...(R.proposal.components || [])].map((c) => [c.id, c])).values()];
  const sec = (key, title, extra, body) => html`<details data-sec="${key}" ${attr(R.open[key], 'open')}>
    <summary><span>${title} ${extra}</span>${ICON.chevron}</summary><div class="sec">${body}</div></details>`;
  const ready = n === 5;
  const nextId = nextCaseId(R);
  return html`
    <div class="panel-head"><h2>평가서${R.amending ? html` <span class="badge xs prio">개정 중</span>` : ''}</h2><div class="r"><span>PB 응답 ${R.d.responders}명</span>
      <button type="button" class="icon-btn" id="collapse" data-act="collapse" aria-label="평가서 접고 제안서 넓게 보기" aria-controls="eval-panel" aria-expanded="true" title="평가서 접기">${ICON.fold}</button></div></div>
    <div class="panel-body" id="panel-body">
      ${R.legacySubmit ? html`<p class="help" style="padding:12px 20px 0">이전 화면에서 제출한 평가입니다. 제출 내용은 PB 의견 비교에서 볼 수 있어요.</p>` : ''}
      ${R.amending ? html`<div class="amend-box"><p class="help" style="margin:0">최초 블라인드 제출 원본은 그대로 보존되며, 수정 내역이 개정 이력으로 추가 기록됩니다.</p>
        <label class="lbl"><span>수정 사유 (필수)</span><input class="input" id="amend-reason" data-in="amend-reason" maxlength="300" value="${R.amendReason}" placeholder="예: 동료 의견 확인 후 연락 시점을 즉시로 조정"></label></div>` : ''}
      ${R.d.revisionsHistory?.length > 1 ? html`<div style="padding:10px 20px 0"><details><summary class="small" style="cursor:pointer;color:var(--green);font-weight:600">평가 개정 이력 (${R.d.revisionsHistory.length}건)</summary>
        <ul class="list-plain" style="margin-top:6px">${R.d.revisionsHistory.map((h) => html`<li class="small"><b>v${h.revNo} (${h.kind === 'initial' ? '최초 블라인드' : '개정'})</b> · ${h.preferredActionLabel} · ${h.reason} <span class="muted">${fmtTime(h.createdAt)}</span></li>`)}</ul></details></div>` : ''}
      ${sec('basic', '1. 기본 평가', html`<span class="req">필수</span>`, html`
        <fieldset class="fs"><legend class="tight">이 안건, 얼마나 우선해서 다뤄야 할까요?</legend>
          <p class="help">PB들의 투표를 모아 안건 우선순위를 정해요.</p>
          <div class="seg cols3" role="group" aria-label="안건 우선순위">${segBtns('prio', PRIOS.map((x) => [x, x]), f.prio, dis)}</div></fieldset>
        <fieldset class="fs"><legend>알림 시점이 적절했나요?</legend>
          <div class="chips" role="group" aria-label="알림 시점">${chipBtns('alert', ALERTS, f.alert, dis)}</div></fieldset>
        <div class="fs" role="group" aria-labelledby="th-title"><span class="lg" id="th-title" style="padding:0">아래 기준 수치가 실무에 적절한가요?</span>
          <p class="help">기준 수치가 현업 감각에 맞는지 평가해 주세요.</p>
          ${ths.length ? ths.map((t) => {
            const v = f.th[t.id] || { dir: null, value: '' };
            return html`<div class="param"><div class="nm"><span class="id">${t.id}</span><span>${t.label}</span><strong>${fmtVal(t)}</strong>${isTemp(t.basis) ? html`<span class="badge xs prio">임시값</span>` : ''}</div>
              <div class="ctl"><div class="seg w76" role="group" aria-label="${t.id} ${t.label} 의견">${DIRS.map(([dv, l], di) => html`<button type="button" id="th-${t.id}-${di}" data-act="th" data-id="${t.id}" data-v="${dv}" aria-pressed="${String(v.dir === dv)}" ${attr(dis, 'disabled')}>${l}</button>`)}</div>
                ${v.dir === -1 || v.dir === 1 ? html`<label class="pv"><span class="sr-only">${t.label} 제안값</span><input type="text" inputmode="decimal" id="thv-${t.id}" data-in="thv" data-id="${t.id}" value="${v.value}" placeholder="제안값" ${attr(dis, 'disabled')}><span>${t.unit || ''}</span></label>` : ''}
              </div></div>`;
          }) : html`<p class="help">이 안건에는 평가할 기준 수치가 없어요.</p>`}
        </div>
        <fieldset class="fs"><legend>영역별 점수</legend>
          ${SCORES.map(([id, label]) => html`<div class="score-row"><span>${label}</span><div class="stars" role="group" aria-label="${label} 별점">
            ${[1, 2, 3, 4, 5].map((nn) => html`<button type="button" class="star ${f.scores[id] >= nn ? 'on' : ''}" id="star-${id}-${nn}" data-act="star" data-k="${id}" data-v="${nn}" aria-label="${label} ${nn}점" aria-pressed="${String(f.scores[id] === nn)}" ${attr(dis, 'disabled')}>★</button>`)}
          </div></div>`)}</fieldset>
        <label class="lbl"><span class="head">어떤 근거로 평가하셨나요?</span>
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
          ${comps.length ? comps.map((c, ci) => html`<label class="chk"><input type="checkbox" id="rej-${ci}" data-ch="reject" value="${c.id}" ${attr(f.rejected.includes(c.id), 'checked')} ${attr(dis, 'disabled')}>${c.kind}: ${c.text}</label>`) : html`<p class="help">제안서에 뺄 요소가 없어요.</p>`}
        </fieldset>
        <label class="lbl"><span>빠진 것 <span class="n">놓친 질문·자료·할 일</span></span><textarea class="textarea" rows="2" id="missing" data-in="missing" maxlength="500" ${attr(dis, 'disabled')}>${f.missing}</textarea></label>
        ${TEND.map(([key, label, opts]) => html`<fieldset class="fs"><legend>${label} <span class="n">현재 제안 대비</span></legend>
          <div class="seg flex" role="group" aria-label="${label}">${opts.map((l, i) => html`<button type="button" id="${key}-${i}" data-act="tend" data-k="${key}" data-v="${i - 2}" aria-pressed="${String(f[key] === i - 2)}" ${attr(dis, 'disabled')}>${l}</button>`)}</div></fieldset>`)}
        <label class="lbl"><span>일반 원칙으로 남길 내용 <span class="n">비슷한 상황에 늘 적용할 나만의 기준</span></span><textarea class="textarea" rows="2" id="principle" data-in="principle" maxlength="500" ${attr(dis, 'disabled')}>${f.principle}</textarea></label>
      `)}
    </div>
    <div class="panel-foot">
      ${R.amending
        ? html`<div class="tabs-row" style="width:100%"><button type="button" class="btn" style="flex:1" data-act="cancel-amend">수정 취소</button><button type="button" class="submit" style="flex:2" id="save-amend-btn" data-act="save-amend" aria-disabled="${String(!ready || !R.amendReason.trim())}">개정본 저장</button></div>`
        : R.submitted
          ? html`<p role="status" class="done-box">${ICON.check}평가 완료${R.d.revisionCount ? ` (개정 ${R.d.revisionCount}회)` : ''}</p>`
          : html`<button type="button" class="submit" id="submit-btn" data-act="submit" aria-disabled="${String(!ready)}">평가 제출 <span class="cnt" id="submit-cnt">(기본 평가 ${n}/5)</span></button>`}
      ${!R.amending ? html`<button type="button" class="chat-btn" id="chat-btn" data-act="open-chat" aria-disabled="${String(!R.submitted)}">${ICON.chat}(선택) AI와 대화하며 제안서 고치기</button>` : ''}
      ${R.submitted && !R.amending ? html`<div class="tabs-row" style="width:100%">
        ${!R.legacySubmit ? html`<button type="button" class="btn sm" style="flex:1" data-act="start-amend">평가 수정(개정)</button>` : ''}
        ${R.d.canReevaluate ? html`<button type="button" class="btn sm outline" style="flex:1" data-act="reevaluate">새 기준(v${s.latestCompanyVersion}) 재평가</button>` : ''}
        ${nextId ? html`<a class="btn sm" style="flex:1" href="#/review/${encodeURIComponent(nextId)}">다음 안건 ${ICON.next}</a>` : ''}
      </div>` : ''}
      <p class="foot-note">${R.submitted ? '평가 완료로 옮겨졌어요. 제안서 수정은 선택이에요.' : '2~4번은 선택 · 평가를 제출하면 AI와 제안서를 고칠 수 있어요'}</p>
    </div>`;
}

function rulesSection(R, dis) {
  const f = R.form;
  const r = f.rule;
  const ok = ruleReady(r);
  return html`
    <p class="help">“이런 시황이면 이 상품을 챙겨야 한다”는 경험을 빈칸만 채워 남겨 주세요. 만든 규칙은 AI PB가 모든 PB와 같이 써요.</p>
    <fieldset class="fs"><legend>어떤 시황일 때</legend>
      <div class="chips" role="group" aria-label="시황 지표">${chipBtns('r-ind', R_IND.map((x) => [x, x]), r.ind, dis)}</div>
      <div class="rule-cond">
        <label style="display:flex"><span class="sr-only">변동 폭</span><input class="input" type="text" id="r-val" data-in="r-val" value="${r.val}" placeholder="예: 3%" maxlength="20" ${attr(dis, 'disabled')}></label>
        <div class="seg cols3" role="group" aria-label="움직임">${segBtns('r-dir', R_DIR.map((x) => [x, x]), r.dir, dis)}</div>
      </div></fieldset>
    <label class="lbl"><span>어떤 상품을</span><input class="input" type="text" id="r-prod" data-in="r-prod" value="${r.prod}" placeholder="예: 미국 국채 ETF, 달러 RP" maxlength="100" ${attr(dis, 'disabled')}></label>
    <fieldset class="fs"><legend>어떻게 챙길까요</legend>
      <div class="chips" role="group" aria-label="할 일">${chipBtns('r-act', R_ACT.map((x) => [x, x]), r.act, dis)}</div></fieldset>
    <label class="lbl"><span>이유 <span class="n">선택</span></span><input class="input" type="text" id="r-why" data-in="r-why" value="${r.why}" placeholder="예: 환차익 실현 타이밍을 놓치기 쉬워요" maxlength="300" ${attr(dis, 'disabled')}></label>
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
    <div class="chat-head"><div class="t"><h2>AI와 제안서 고치기</h2><span>평가 완료 · 고치지 않아도 괜찮아요</span></div>
      <button type="button" class="btn sm" id="back-eval" data-act="back-eval">제출한 평가서 보기</button></div>
    <div class="chat-log" id="chat-log" aria-live="polite">
      <div class="bubble-row"><div class="avatar" aria-hidden="true">PB</div><p class="bubble first">평가해 주셔서 감사해요. 제안서에서 바꾸고 싶은 부분을 말씀해 주시면 바로 고쳐서 왼쪽 AI 제안서에 반영할게요. 고친 제안은 정답 데이터로 쌓여요.</p></div>
      ${R.log.map((m) => html`<div class="bubble-row ${m.who === 'me' ? 'me' : ''}"><p class="bubble"><span class="sr-only">${m.who === 'me' ? '나: ' : 'AI PB: '}</span>${m.text}</p></div>`)}
      ${R.sending ? html`<div class="bubble-row"><p class="bubble">제안서를 고치는 중이에요…</p></div>` : ''}
    </div>
    <div class="chat-foot">
      <div class="chips">${SUGGEST.map((q) => html`<button type="button" class="sugg" data-act="sugg" data-v="${q}">${q}</button>`)}</div>
      <div class="compose"><label><span class="sr-only">수정 요청 내용</span><textarea class="textarea" rows="3" id="chat-draft" data-in="chat" placeholder="예: SK텔레콤은 빼고, 육아휴직 기간 적립 계획을 먼저 여쭤 봐">${R.chatDraft}</textarea></label>
        <button type="button" class="send" id="send-btn" data-act="send" aria-disabled="${String(!can)}">보내기</button></div>
    </div>`;
}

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
  const saveAmend = document.getElementById('save-amend-btn');
  if (saveAmend) saveAmend.setAttribute('aria-disabled', String(n !== 5 || !R.amendReason.trim()));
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
export async function flushDraft() {
  clearTimeout(saveTimer);
  const job = savePending;
  savePending = null;
  if (!job || !S.token) return;
  try {
    const r = await api(`/api/v3/drafts/${encodeURIComponent(job.caseId)}`, { data: job.data }, { keepalive: true });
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
    toast(`기본 평가 ${n}/5 · ${missingLabel(R)} 항목을 채워 주세요`);
    return;
  }
  const f = R.form;
  const ths = thresholdsOf(R);
  const res = await api(`/api/v3/sessions/${R.d.session.id}/submit`, {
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
    R.recentAutoLearned = res.autoLearned;
    R.d.pbProfile = { version: res.autoLearned.at(-1).version, count: (R.d.pbProfile?.count || 0) + res.autoLearned.length };
    rerenderProposal();
  }
  const k = S.board?.cases.find((x) => x.id === R.caseId);
  if (k) Object.assign(k, { status: 'done', drafting: false });
  S.board = null;
  rerenderPanel();
  toast(res.autoLearned?.length ? `평가를 제출했고, 내 PB 취향에 ${res.autoLearned.length}건을 자동 반영했어요.` : '평가를 제출했어요. 평가 완료로 옮겨졌어요.');
}

export async function sendChat() {
  const R = S.R;
  if (!R) return;
  const text = R.chatDraft.trim();
  if (!text || R.sending) return;
  R.log.push({ who: 'me', text });
  R.chatDraft = '';
  R.sending = true;
  rerenderPanel();
  scrollChat();
  try {
    const r = await api(`/api/v3/sessions/${R.d.session.id}/revise`, { text });
    R.log.push({ who: 'ai', text: r.reply });
    if (r.autoLearned?.length) {
      R.pbPreview = null;
      R.recentAutoLearned = r.autoLearned;
      R.d.pbProfile = { version: r.autoLearned.at(-1).version, count: (R.d.pbProfile?.count || 0) + r.autoLearned.length };
      R.log.push({ who: 'ai', text: `[내 PB 취향 자동 반영 · v${r.autoLearned.at(-1).version}] ${r.autoLearned.map((x) => x.text).join(' / ')} (제안서 상단에서 바로 철회할 수 있어요)` });
    }
    R.proposal = r.proposal;
    R.lastDiff = r.diff || [];
    R.rev = r.revision;
    R.pbPreviewOn = false;
    rerenderProposal();
  } catch (e) {
    R.log.push({ who: 'ai', text: `제안서를 고치지 못했어요: ${e.message}` });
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

registerActions({
  'doc-tab'(el) {
    if (!S.R) return;
    S.R.docTab = el.dataset.v;
    const grid = document.getElementById('docs-grid');
    if (grid) grid.className = `docs doc-mode-${S.R.docTab}`;
    document.querySelectorAll('[data-act="doc-tab"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === S.R.docTab)));
  },
  prio(el) { if (S.R.submitted && !S.R.amending) return; S.R.form.prio = el.dataset.v; formChanged(); },
  alert(el) { if (S.R.submitted && !S.R.amending) return; S.R.form.alert = el.dataset.v; formChanged(); },
  th(el) {
    if (S.R.submitted && !S.R.amending) return;
    const v = S.R.form.th[el.dataset.id];
    v.dir = Number(el.dataset.v);
    if (v.dir === 0) v.value = '';
    formChanged();
    if (v.dir !== 0) document.getElementById(`thv-${el.dataset.id}`)?.focus();
  },
  star(el) { if (S.R.submitted && !S.R.amending) return; S.R.form.scores[el.dataset.k] = Number(el.dataset.v); formChanged(); },
  'r-ind'(el) { if (S.R.submitted && !S.R.amending) return; S.R.form.rule.ind = el.dataset.v; formChanged(); },
  'r-dir'(el) { if (S.R.submitted && !S.R.amending) return; S.R.form.rule.dir = el.dataset.v; formChanged(); },
  'r-act'(el) { if (S.R.submitted && !S.R.amending) return; S.R.form.rule.act = el.dataset.v; formChanged(); },
  'add-rule'() {
    const f = S.R.form;
    if ((S.R.submitted && !S.R.amending) || !ruleReady(f.rule)) return;
    f.rules.push({ ...f.rule, val: f.rule.val.trim(), prod: f.rule.prod.trim(), why: f.rule.why.trim(), text: ruleText(f.rule) });
    f.rule = { ind: null, val: '', dir: null, prod: '', act: null, why: '' };
    formChanged();
    toast('규칙을 추가했어요');
  },
  'del-rule'(el) {
    if (S.R.submitted && !S.R.amending) return;
    S.R.form.rules.splice(Number(el.dataset.i), 1);
    formChanged();
    document.getElementById('add-rule')?.focus();
  },
  action(el) { if (S.R.submitted && !S.R.amending) return; const f = S.R.form; f.action = f.action === el.dataset.v ? null : el.dataset.v; formChanged(); },
  exec(el) { if (S.R.submitted && !S.R.amending) return; const f = S.R.form; f.exec = f.exec === el.dataset.v ? null : el.dataset.v; formChanged(); },
  timing(el) { if (S.R.submitted && !S.R.amending) return; const f = S.R.form; f.timing = f.timing === el.dataset.v ? null : el.dataset.v; formChanged(); },
  tend(el) { if (S.R.submitted && !S.R.amending) return; S.R.form[el.dataset.k] = Number(el.dataset.v); formChanged(); },
  submit: () => submitEval(),
  'start-amend'() {
    if (!S.R?.submitted) return;
    S.R.amending = true;
    S.R.amendReason = '';
    rerenderPanel();
    document.getElementById('amend-reason')?.focus();
  },
  'cancel-amend'() {
    if (!S.R) return;
    return viewReview(S.R.caseId);
  },
  async 'save-amend'() {
    const R = S.R;
    if (!R?.amending) return;
    if (!R.amendReason.trim()) { toast('수정 사유를 입력해 주세요'); return; }
    const n = progress(R);
    if (n !== 5) { toast(`기본 평가 ${n}/5 · ${missingLabel(R)} 항목을 채워 주세요`); return; }
    const f = R.form;
    const ths = thresholdsOf(R);
    await api(`/api/v3/sessions/${R.d.session.id}/amend`, {
      amendReason: R.amendReason.trim(),
      priority: f.prio, triggerView: f.alert,
      thresholdViews: Object.fromEntries(ths.map((t) => [t.id, { dir: f.th[t.id].dir, value: f.th[t.id].value }])),
      scores: f.scores, comment: f.reason,
      preferredAction: f.action, execution: f.exec, timing: f.timing, activityDelta: f.act, boldnessDelta: f.bold,
      rejected: f.rejected, missing: f.missing, principle: f.principle, form: f,
    });
    S.board = null;
    toast('개정본을 저장했어요 (최초 블라인드 원본은 보존됩니다)');
    await viewReview(R.caseId);
  },
  async reevaluate() {
    if (!S.R) return;
    toast('새 회사정책 기준안으로 재평가 세션을 열었어요');
    await viewReview(S.R.caseId, { reevaluate: true });
  },
  collapse() { S.R.panelOpen = false; rerenderPanel(); document.getElementById('rail')?.focus(); },
  expand() { S.R.panelOpen = true; rerenderPanel(); document.getElementById('collapse')?.focus(); },
  'open-chat'() {
    if (!S.R.submitted) {
      toast('평가를 제출하면 AI와 제안서를 고칠 수 있어요');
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
  'clear-diff'() {
    if (!S.R) return;
    S.R.lastDiff = [];
    rerenderProposal();
  },
  'dismiss-learned'() {
    if (!S.R) return;
    S.R.recentAutoLearned = [];
    rerenderProposal();
  },
  async 'undo-learned'(el) {
    const itemId = el.dataset.itemId;
    await api('/api/guidelines/edit', { layer: 'pb', op: 'delete', itemId, note: 'PB 원클릭 자동 반영 철회' });
    if (S.R) {
      S.R.recentAutoLearned = (S.R.recentAutoLearned || []).filter((x) => (x.itemId || x.id) !== itemId);
      S.R.pbPreview = null;
      S.R.d.pbProfile = { ...(S.R.d.pbProfile || {}), count: Math.max(0, (S.R.d.pbProfile?.count || 1) - 1) };
      rerenderProposal();
    }
    toast(`${itemId} 자동 반영을 철회했어요 (앞으로 같은 기준은 다시 자동 반영하지 않아요)`);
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
        R.pbPreview = await api('/api/v3/review/preview', { caseId: R.caseId });
      } finally {
        R.pbPreviewLoading = false;
      }
    }
    R.pbPreviewOn = true;
    rerenderProposal();
    document.getElementById('pb-preview-toggle')?.focus();
  },
});

registerInput((key, el) => {
  const R = S.R;
  if (!R) return false;
  if (key === 'chat') {
    R.chatDraft = el.value;
    refreshLive();
    return true;
  }
  if (key === 'amend-reason') {
    R.amendReason = el.value;
    refreshLive();
    return true;
  }
  if (R.submitted && !R.amending) return false;
  const f = R.form;
  if (key === 'reason' || key === 'missing' || key === 'principle') f[key] = el.value;
  else if (key === 'thv') f.th[el.dataset.id].value = el.value;
  else if (key === 'r-val') f.rule.val = el.value;
  else if (key === 'r-prod') f.rule.prod = el.value;
  else if (key === 'r-why') f.rule.why = el.value;
  else return false;
  formChanged(false);
  return true;
});

registerChange((key, el) => {
  if (key === 'reject' && S.R && (!S.R.submitted || S.R.amending)) {
    const set = new Set(S.R.form.rejected);
    if (el.checked) set.add(el.value);
    else set.delete(el.value);
    S.R.form.rejected = [...set];
    formChanged(false);
    return true;
  }
  return false;
});
