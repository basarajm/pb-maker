// 화면 2: 2단계 안건 검토 (1단계 고객 분석 통합뷰·가계도·자산구성 + 2단계 AI PB 제안 리스트·평가서 + 문구/영역 주석 + AI 대화 수정)
import { T, html, raw, attr, store, S, api, toast, ICON, fmtVal, isTemp, page, registerActions, registerInput, registerChange } from './core.js';
import { isGroupCase, navOrderOf } from './board.js';

const go = (h) => { location.hash = h; };

const ALERTS = [['right', '적절한 시점'], ['late', '더 일찍 알렸어야'], ['noise', '알릴 필요 없음']];
const DIRS = [[-1, '더 낮게'], [0, '적절'], [1, '더 높게']];
const SCORES = [['fit', '제안 적합성'], ['product', '상품 선정'], ['risk', '리스크·고지'], ['talk', '고객 대화']];
const SIT = [['ok', '정확해요'], ['some', '일부 틀려요'], ['many', '많이 틀려요']];
const SIT_WHERE = ['핵심 상황 요약', '기본 정보', '금융 이벤트', '우려·기대·관심', '보유 상품', '상담 메모', '적용한 기준값'];
const SIT_TYPE = ['사실과 달라요', '근거 없는 추측', '빠진 정보', '오래된 정보'];
const JUDGE = [['ok', '맞아요'], ['some', '일부 달라요'], ['wrong', '틀려요']];
const R_IND = ['코스피', '미국 증시', '기준금리', '원/달러 환율', '유가', '금 시세'];
const R_DIR = ['오르면', '내리면', '급변하면'];
const R_ACT = ['보유 고객에게 알림', '비중 점검 제안', '신규 매수 검토', '매도·축소 검토'];
const MEANING = [['very', '매우 그래요'], ['some', '어느 정도'], ['little', '별로예요'], ['none', '전혀 아님']];
const ENOUGH = [['ok', '충분해요'], ['some', '약간 부족해요'], ['many', '많이 부족해요']];
const SUGGEST = ['더 보수적으로', '더 적극적으로', '확인 질문부터', '지금은 보류', 'No Action이 맞다', '고객 상황을 놓쳤다'];

const ruleText = (r) => `${r.ind || '[시황]'} ${r.val.trim() ? `${r.val.trim()} 이상 ` : ''}${r.dir || '[움직임]'} → ${r.prod.trim() || '[상품]'} · ${r.act || '[할 일]'}`;
const ruleReady = (r) => !!(r.ind && r.dir && r.prod.trim() && r.act);
const isNum = (v) => String(v ?? '').trim() !== '' && Number.isFinite(Number(String(v).replace(/[,\s]/g, '')));

function emptyForm(ths) {
  return {
    prio: null, alert: null, th: Object.fromEntries(ths.map((t) => [t.id, { dir: null, value: '' }])), scores: { fit: 0, product: 0, risk: 0, talk: 0 }, reason: '',
    sit: null, sitWhere: [], sitType: [], sitFix: '', judge: null, judgeFix: '',
    rule: { ind: null, val: '', dir: null, prod: '', act: null, why: '' }, rules: [],
    action: null, exec: null, timing: null, rejected: [], missing: '', act: 0, bold: 0, principle: '', referenceMemo: '',
    meaning: null, basis: null, pick: null, pickWhy: '', better: '',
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
  out.sitWhere = Array.isArray(saved.sitWhere) ? saved.sitWhere : [];
  out.sitType = Array.isArray(saved.sitType) ? saved.sitType : [];
  for (const k of ['reason', 'missing', 'principle', 'sitFix', 'judgeFix', 'referenceMemo', 'pickWhy', 'better']) out[k] = String(out[k] ?? '');
  return out;
}

const thresholdsOf = (R) => R.d.session.baseline.situation?.thresholds || [];
function thDone(R) {
  const f = R.form;
  return thresholdsOf(R).every((t) => {
    const v = f.th[t.id];
    return v && v.dir != null && (v.dir === 0 || isNum(v.value));
  });
}
function p1(R) {
  const f = R.form;
  const sitOk = f.sit === 'ok' || (!!f.sit && f.sitWhere.length > 0);
  const judgeOk = f.judge === 'ok' || (!!f.judge && f.judgeFix.trim() !== '');
  return (sitOk ? 1 : 0) + (judgeOk ? 1 : 0) + (f.alert ? 1 : 0) + (thDone(R) ? 1 : 0);
}
function p2(R) {
  const f = R.form;
  return (f.meaning ? 1 : 0) + (f.basis ? 1 : 0) + (f.pick ? 1 : 0);
}
function secFlags(R) {
  const f = R.form;
  return { basic: p2(R) === 3, rules: f.rules.length > 0, mine: !!(f.action && f.exec && f.timing) };
}
function autoOpen(R) {
  const now = secFlags(R);
  const prev = R.flags || now;
  R.flags = now;
  const order = [...(R.d.showMarketRules ? ['basic', 'rules'] : ['basic']), 'mine', 'polish'];
  let opened = false;
  for (let i = 0; i < order.length - 1; i++) {
    const k = order[i];
    if (now[k] && !prev[k] && !R.open[order[i + 1]]) { R.open[order[i + 1]] = true; opened = true; }
  }
  return opened;
}
function missingLabel(R) {
  const f = R.form;
  if (p1(R) < 4) {
    if (!(f.sit === 'ok' || (f.sit && f.sitWhere.length))) return '고객 상황 정확도';
    if (!(f.judge === 'ok' || (f.judge && f.judgeFix.trim()))) return 'AI PB의 고객 판단';
    if (!f.alert) return '알림 시점';
    return '기준 수치';
  }
  if (!f.meaning) return '영업·고객관리 기회 여부';
  if (!f.basis) return '실제 상황 기반 여부';
  return '가장 적합한 제안 선택';
}
const hasContent = (f) => !!(f.meaning || f.basis || f.pick || f.pickWhy?.trim() || f.better?.trim()
  || f.sit || f.judge || f.sitWhere?.length || f.sitType?.length || f.sitFix?.trim() || f.judgeFix?.trim()
  || f.prio || f.alert || Object.values(f.th).some((v) => v.dir != null || v.value)
  || Object.values(f.scores).some((v) => v > 0) || f.reason.trim()
  || f.rules.length || f.rule.ind || f.rule.dir || f.rule.act || f.rule.prod.trim() || f.rule.val.trim() || f.rule.why.trim()
  || f.action || f.exec || f.timing || f.rejected.length || f.missing.trim() || f.act || f.bold || f.principle.trim());

function historyToReviewForm(record, ths) {
  if (!record) return null;
  const th = {};
  for (const t of ths) {
    const item = record.thresholdViews?.[t.id];
    if (item) th[t.id] = { dir: item.dir ?? null, value: String(item.value ?? '') };
  }
  return {
    alert: record.triggerView || null,
    th,
    scores: {
      fit: record.scores?.fit || 0,
      product: record.scores?.product || 0,
      risk: record.scores?.risk || 0,
    },
    reason: record.comment || '',
    action: record.preferredAction || null,
    exec: record.execution || null,
    timing: record.timing || null,
    rejected: (record.components?.rejected || []).map((v) => v.id).filter(Boolean),
    missing: record.components?.missing || '',
    act: record.activityDelta ?? 0,
    bold: record.boldnessDelta ?? 0,
    principle: record.principle || '',
  };
}

function finishedDateText(R) {
  const date = R.historyFeedback?.createdAt || R.d.session?.feedback?.createdAt;
  if (!date) return '';
  try { return `${new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(date))} 제출`; }
  catch { return ''; }
}

// ---------- 고객 단위 평가 상태 (브라우저 로컬 저장 + 제출 시 서버에도 기록) ----------
const CLIENT_REVIEW_STORAGE = 'pbm_client_review_separate_v1';
const CLIENT_REVIEW_DATA = (() => { try { return JSON.parse(store.get(CLIENT_REVIEW_STORAGE) || '{}') || {}; } catch { return {}; } })();
function clientReviewKey(R) { return String(R?.d?.session?.client?.id || R?.d?.session?.client?.name || R?.caseId || ''); }
function clientCheckOf(R) {
  const id = clientReviewKey(R);
  if (!CLIENT_REVIEW_DATA[id]) CLIENT_REVIEW_DATA[id] = { sit: null, enough: null, grasp: null, where: [], type: [], fix: '', judge: null, judgeFix: '', miss: '', referenceMemo: '', done: false };
  return CLIENT_REVIEW_DATA[id];
}
function clientCheckSave() { store.set(CLIENT_REVIEW_STORAGE, JSON.stringify(CLIENT_REVIEW_DATA)); }
function clientReviewCount(x) { return Number(!!x.sit) + Number(!!x.enough) + Number(!!x.grasp); }
let CLIENT_BOX_OPEN = false;

function clientStageDone(R) { return !!(R?.submitted || clientCheckOf(R).done); }
function clientEvalVisible(R) { const x = clientCheckOf(R); return !clientStageDone(R) || !!x.editing; }

// ---------- 문구 선택 및 영역 지정 수정 의견 (주석) ----------
const NOTE_STORAGE = 'pb_maker_annotation_v1';
const REF_STORAGE = 'pb_maker_reference_v1';
let NOTE_MEMORY = [];
let REF_MEMORY = {};
let notePending = null;
let noteDrawerKind = null;
let areaMode = null;
let commentMode = { customer: false, proposal: false };
let noteTouchSelecting = false;
let noteTouchSince = 0;
let noteLastTouchEnd = 0;
let noteSelectionTimer = null;

function stopTouchNoteQueue() {
  if (noteSelectionTimer !== null) clearTimeout(noteSelectionTimer);
  noteSelectionTimer = null;
}
function queueTouchNoteFromSelection(delay = 500) {
  if (!S.R || !(commentMode.customer || commentMode.proposal)) return;
  stopTouchNoteQueue();
  noteSelectionTimer = setTimeout(() => {
    noteSelectionTimer = null;
    if (noteTouchSelecting || document.getElementById('note-popover')) return;
    maybeOpenNoteFromSelection({ target: document.activeElement });
  }, delay);
}
function notesRead() {
  try { const stored = store.get(NOTE_STORAGE); if (stored === null) return NOTE_MEMORY; const v = JSON.parse(stored); return Array.isArray(v) ? v : NOTE_MEMORY; }
  catch { return NOTE_MEMORY; }
}
function notesWrite(items) {
  NOTE_MEMORY = items;
  store.set(NOTE_STORAGE, JSON.stringify(items));
}
function getReferenceMap() {
  try { const stored = store.get(REF_STORAGE); if (stored === null) return REF_MEMORY; const a = JSON.parse(stored); return a && typeof a === 'object' ? a : REF_MEMORY; }
  catch { return REF_MEMORY; }
}
function getReviewReference(caseId) { return String(getReferenceMap()[caseId] || ''); }
function saveReviewReference(caseId, value) {
  REF_MEMORY = { ...getReferenceMap(), [caseId]: String(value) };
  store.set(REF_STORAGE, JSON.stringify(REF_MEMORY));
}
function noteScopeId(R, kind) {
  const c = R?.d.session.client || {};
  return kind === 'customer' ? String(c.id || c.name || R.caseId) : R.caseId;
}
function activeNotes(kind) {
  if (!S.R) return [];
  const id = noteScopeId(S.R, kind);
  return notesRead().filter((n) => n.kind === kind && n.scope === id).sort((a, b) => a.time - b.time);
}
function readableNoteTime(iso) {
  try { return new Date(iso).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch { return ''; }
}
function eligibleTextNodes(region) {
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
  const out = [];
  let node;
  while ((node = walker.nextNode())) {
    if (!node.textContent.length) continue;
    const pa = node.parentElement;
    if (!pa || pa.closest('button,a,textarea,input,select,summary,.switcher-menu,[data-annotation-ui]')) continue;
    out.push(node);
  }
  return out;
}
function regionText(region) { return eligibleTextNodes(region).map((n) => n.textContent).join(''); }
function noteOffset(region, node, offset) {
  let pos = 0;
  for (const part of eligibleTextNodes(region)) {
    if (part === node) return pos + offset;
    pos += part.textContent.length;
  }
  return -1;
}
function unwrapAnnotationMarks(pane) {
  const arr = [...pane.querySelectorAll('mark.annotation-mark')];
  for (const mark of arr.reverse()) mark.replaceWith(document.createTextNode(mark.textContent));
  pane.normalize();
}
function drawAnnotation(region, note) {
  const all = eligibleTextNodes(region);
  const full = all.map((n) => n.textContent).join('');
  let start = note.start;
  let end = note.end;
  if (start < 0 || end <= start || full.slice(start, end) !== note.quote) {
    const matches = full.indexOf(note.quote);
    if (matches < 0 || full.indexOf(note.quote, matches + 1) >= 0) return false;
    start = matches;
    end = matches + note.quote.length;
  }
  let offset = 0;
  const chunks = [];
  for (const n of all) {
    const nodeStart = offset;
    const nodeEnd = offset + n.textContent.length;
    const a = Math.max(nodeStart, start);
    const b = Math.min(nodeEnd, end);
    if (b > a) chunks.push({ node: n, start: a - nodeStart, end: b - nodeStart });
    offset = nodeEnd;
  }
  for (const ch of chunks.reverse()) {
    try {
      const r = document.createRange();
      r.setStart(ch.node, ch.start);
      r.setEnd(ch.node, ch.end);
      const mark = document.createElement('mark');
      mark.className = 'annotation-mark';
      mark.dataset.noteId = note.id;
      mark.title = '수정 의견 보기';
      mark.tabIndex = 0;
      r.surroundContents(mark);
    } catch { /* 중첩 선택 제한 시 건너뜀 */ }
  }
  return chunks.length > 0;
}
function drawAreaAnnotation(pane, note) {
  const box = document.createElement('div');
  box.className = 'area-annotation-box';
  box.dataset.annotationUi = '';
  box.style.left = `${note.area.x}px`;
  box.style.top = `${note.area.y}px`;
  box.style.width = `${note.area.width}px`;
  box.style.height = `${note.area.height}px`;
  const pin = document.createElement('button');
  pin.type = 'button';
  pin.className = 'area-annotation-pin';
  pin.textContent = '✎';
  pin.dataset.noteId = note.id;
  pin.dataset.act = 'note-area-open';
  pin.setAttribute('aria-label', '지정한 영역 수정 의견 보기');
  pin.title = '지정한 영역에 남긴 의견';
  box.appendChild(pin);
  pane.appendChild(box);
}
function initReviewAnnotations() {
  if (!S.R) return;
  for (const kind of ['customer', 'proposal']) {
    const pane = document.querySelector(kind === 'customer' ? '.customer-pane' : '.proposal-pane');
    if (!pane) continue;
    pane.setAttribute('data-touch-comment-enabled', String(!!commentMode[kind]));
    unwrapAnnotationMarks(pane);
    pane.querySelectorAll('.area-annotation-box').forEach((el) => el.remove());
    let regions = 0;
    for (const node of [...pane.children]) {
      if (node.matches('.proposal-toolbar,.note-annotation-hint,.customer-tab-nav')) continue;
      node.dataset.annotRegion = `${kind}-${regions++}`;
    }
    const available = activeNotes(kind);
    available.forEach((note) => {
      if (note.mode === 'area' && note.area) { drawAreaAnnotation(pane, note); return; }
      const region = pane.querySelector(`[data-annot-region="${note.region}"]`);
      if (region) drawAnnotation(region, note);
    });
    document.querySelectorAll(`[data-note-count="${kind}"]`).forEach((c) => { c.textContent = available.length; });
  }
  if (noteDrawerKind) drawNoteDrawer(noteDrawerKind);
}
export function removeNotePopover() { document.getElementById('note-popover')?.remove(); notePending = null; }
function positionNotePopover(element, rect) {
  if (!rect) return;
  const w = Math.min(370, window.innerWidth - 24);
  const left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left));
  const desiredTop = rect.bottom + 12;
  const top = Math.max(12, Math.min(window.innerHeight - 360, desiredTop));
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
}
function startNotePopover({ kind, region, start, end, quote, rect, mode = 'text', area = null }) {
  removeNotePopover();
  notePending = { kind, region, start, end, quote, scope: noteScopeId(S.R, kind), caseId: S.R.caseId, mode, area };
  const el = document.createElement('div');
  el.id = 'note-popover';
  el.className = 'note-popover';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', '선택한 내용 수정 의견 작성');
  el.dataset.annotationUi = '';
  el.innerHTML = html`
    <div class="note-top"><b>선택한 내용에 수정 의견</b><button type="button" class="note-close" data-act="note-cancel" aria-label="닫기">×</button></div>
    <span class="note-kind">${kind === 'customer' ? '고객 통합뷰' : 'AI PB 제안'}</span>
    <div class="note-quote">${mode === 'area' ? '지정한 화면 영역에 수정 의견을 남깁니다.' : (quote.length > 280 ? `${quote.slice(0, 280)}…` : quote)}</div>
    <label for="note-input">어떻게 수정하면 좋을까요?<textarea id="note-input" maxlength="1000" placeholder="예: 이 내용은 지난 상담에서 변경되어 수정이 필요합니다."></textarea></label>
    <div class="note-actions"><span class="note-demo">평가 제출 시 서버에도 함께 저장</span><button type="button" class="note-send" data-act="note-send">의견 보내기</button></div>
  `.s;
  document.body.appendChild(el);
  positionNotePopover(el, rect);
  setTimeout(() => document.getElementById('note-input')?.focus({ preventScroll: true }), 0);
}
function selectionTargetRegion(node) {
  const el = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  return el?.closest?.('[data-annot-region]');
}
function maybeOpenNoteFromSelection(e = {}) {
  if (!S.R || document.getElementById('note-popover') || document.getElementById('note-drawer') || e.target?.closest?.('#note-popover,#note-drawer,.panel')) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) return;
  const range = selection.getRangeAt(0);
  const a = selectionTargetRegion(range.startContainer);
  const b = selectionTargetRegion(range.endContainer);
  if (!a || !b) return;
  if (a !== b) { toast('수정할 문구를 한 영역 안에서 선택해 주세요'); return; }
  const pane = a.closest('.customer-pane,.proposal-pane');
  if (!pane) return;
  const kind = pane.matches('.customer-pane') ? 'customer' : 'proposal';
  if (!commentMode[kind]) return;
  const start = noteOffset(a, range.startContainer, range.startOffset);
  const end = noteOffset(a, range.endContainer, range.endOffset);
  const quote = regionText(a).slice(start, end);
  if (start < 0 || end <= start || !quote.trim()) return;
  const rect = range.getBoundingClientRect();
  startNotePopover({ kind, region: a.dataset.annotRegion, start, end, quote, rect });
  selection.removeAllRanges();
}
function submitSelectedNote() {
  const input = document.getElementById('note-input');
  const comment = input?.value.trim();
  if (!notePending || !comment) { toast('수정 의견을 입력해 주세요'); input?.focus(); return; }
  const note = { ...notePending, id: `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, comment, time: Date.now() };
  notesWrite([...notesRead(), note]);
  removeNotePopover();
  initReviewAnnotations();
  toast('수정 의견을 등록했습니다. 표시된 문구나 의견 내역에서 확인할 수 있습니다.');
}
function drawNoteDrawer(kind) {
  noteDrawerKind = kind;
  let drawer = document.getElementById('note-drawer');
  if (!drawer) {
    drawer = document.createElement('aside');
    drawer.id = 'note-drawer';
    drawer.className = 'note-drawer';
    drawer.dataset.annotationUi = '';
    drawer.setAttribute('aria-label', '보낸 수정 의견 목록');
    document.body.appendChild(drawer);
  }
  const customer = activeNotes('customer');
  const proposal = activeNotes('proposal');
  const notes = kind === 'customer' ? customer : proposal;
  drawer.innerHTML = html`<div class="note-drawer-head"><div><h2>보낸 수정 의견</h2><p>선택한 고객·제안에 연결된 의견을 확인할 수 있습니다.</p></div><button type="button" class="note-close" data-act="note-close-drawer" aria-label="닫기">×</button></div>
    <div class="note-drawer-tabs"><button type="button" data-act="note-tab" data-kind="customer" class="${kind === 'customer' ? 'active' : ''}">고객 통합뷰 ${customer.length}</button><button type="button" data-act="note-tab" data-kind="proposal" class="${kind === 'proposal' ? 'active' : ''}">AI PB 제안 ${proposal.length}</button></div>
    <div class="note-drawer-list">${notes.length ? notes.slice().reverse().map((n) => html`<div class="note-entry" data-note-entry="${n.id}"><span class="when">${readableNoteTime(n.time)} · ${n.caseId === S.R.caseId ? '현재 안건' : '같은 고객의 다른 안건'}${n.mode === 'area' ? ' · 영역 지정' : ''}</span><blockquote>${n.mode === 'area' ? '화면에서 지정한 영역' : n.quote}</blockquote><div class="body">${n.comment}</div><div class="note-entry-acts"><button class="note-jump" type="button" data-act="note-jump" data-note-id="${n.id}">원문 위치 보기 →</button><button class="note-del" type="button" data-act="note-delete" data-note-id="${n.id}">삭제</button></div></div>`) : html`<div class="note-drawer-empty">아직 남긴 수정 의견이 없습니다.<br>왼쪽 또는 가운데 영역에서 문구를 드래그해 보세요.</div>`}</div>`.s;
}
export function closeNoteDrawer() { document.getElementById('note-drawer')?.remove(); noteDrawerKind = null; }
function focusAnnotationNote(noteId) {
  let mark = [...document.querySelectorAll('mark.annotation-mark,.area-annotation-pin')].find((m) => m.dataset.noteId === noteId);
  const tab = mark?.closest('[data-client-tab]')?.dataset.clientTab;
  if (tab && selectedClientTab(S.R) !== tab) switchClientTab(tab);
  mark = [...document.querySelectorAll('mark.annotation-mark,.area-annotation-pin')].find((m) => m.dataset.noteId === noteId);
  if (!mark) { toast('원문 위치가 변경되어 표시할 수 없습니다. 의견 내역은 유지됩니다.'); return; }
  closeNoteDrawer();
  mark.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  mark.focus({ preventScroll: true });
  mark.classList.add('note-active');
  setTimeout(() => mark.classList.remove('note-active'), 1600);
}
export function cancelAreaMode() {
  areaMode = null;
  document.getElementById('area-mode-layer')?.remove();
  document.getElementById('area-mode-preview')?.remove();
  document.querySelectorAll('.note-area-btn').forEach((b) => b.setAttribute('aria-pressed', 'false'));
}
export function cleanupReviewUi() {
  removeNotePopover();
  closeNoteDrawer();
  cancelAreaMode();
}

// ---------- 메인 진입: viewReview ----------
export async function viewReview(caseId, opts = {}) {
  await flushDraft();
  const previousClientId = S.R?.d?.session?.client?.id;
  const previousClientPanelOpen = S.R?.clientPanelOpen;
  const d = await api('/api/v3/review', { caseId, reevaluate: !!opts.reevaluate });
  if (!S.board) {
    try {
      S.board = await api('/api/v3/board');
      S.navOrder = navOrderOf(S.board);
    } catch { /* 목록 없이도 검토는 할 수 있다 */ }
  }
  const submitted = d.session.status === 'submitted' || d.status === 'done';
  const ths = d.session.baseline.situation?.thresholds || [];
  const historyFeedback = submitted && !d.submittedForm ? (d.session.feedback || null) : null;
  const readForm = submitted ? (d.submittedForm || historyToReviewForm(historyFeedback, ths)) : d.draft;
  S.R = {
    caseId: d.session.caseId, d, submitted, status: d.status, panelOpen: S.R?.panelOpen ?? true, mode: 'eval',
    form: mergeForm(emptyForm(ths), readForm), legacySubmit: submitted && !d.submittedForm,
    historyFeedback,
    open: { basic: true, rules: submitted && !!d.showMarketRules, mine: submitted, polish: submitted }, chatDraft: '', log: d.reviseLog || [], sending: false,
    proposal: d.session.proposal, rev: d.revision,
  };
  S.R.form.referenceMemo = getReviewReference(S.R.caseId) || S.R.form.referenceMemo || '';
  commentMode = { customer: false, proposal: false };
  S.R.step = clientStageDone(S.R) ? 2 : 1;
  S.R.workflowMode = clientStageDone(S.R) ? 'proposal' : 'customer';
  S.R.panelOpen = true;
  S.R.clientPanelOpen = previousClientId && previousClientId === d.session.client?.id && typeof previousClientPanelOpen === 'boolean'
    ? previousClientPanelOpen : !clientStageDone(S.R);
  S.R.flags = secFlags(S.R);
  renderReview();
}

function statusBadge(R) {
  if (R.submitted || R.status === 'done') return html`<span class="badge done" id="rv-status">평가 완료</span>`;
  if (hasContent(R.form)) return html`<span class="badge draft" id="rv-status">작성 중</span>`;
  return html`<span class="badge todo" id="rv-status">미평가</span>`;
}
function statusTextOfCase(k) { return k.status === 'done' ? '평가 완료' : (k.drafting ? '작성 중' : '미평가'); }
function reviewClientKey(R) { const c = R.d.session.client || {}; return c.id || c.name || ''; }
function sameClientCases(R) {
  const c = R.d.session.client || {};
  const name = String(c.name || '').trim();
  if (!S.board || !name) {
    const cur = S.board?.cases.find((k) => k.id === R.caseId);
    return cur ? [cur] : [{ id: R.caseId, title: R.d.session.case?.title || R.caseId, categoryLabel: R.d.session.case?.categoryLabel || 'AI 감지', status: R.submitted ? 'done' : R.status }];
  }
  const matched = S.board.cases.filter((k) => !isGroupCase(k) && String(k.client || '').startsWith(name));
  return matched.length ? matched : [{ id: R.caseId, title: R.d.session.case?.title || R.caseId, categoryLabel: R.d.session.case?.categoryLabel || 'AI 감지', status: R.submitted ? 'done' : R.status }];
}

// ---------- 고객 통합뷰 · 가계도 · 자산구성 ----------
function reviewStory(R) {
  const c = R.d.session.client || {};
  const p = c.profile || {};
  const id = c.id;
  const nm = c.name || '고객';
  const knownFamily = {
    c06: [['배우자', '배우자', '가족', ''], ['예정 자녀', '출산 예정', '가족', '']],
    c08: [['부모', '부모님', '가족', '']],
    c02: [['배우자', '배우자', '가족', ''], ['자녀', '중학생 자녀', '가족', '']],
    c05: [['배우자', '배우자', '가족', ''], ['자녀', '대학생 자녀', '가족', '']],
    c03: [['배우자', '배우자', '가족', ''], ['자녀', '자녀 1', '가족', ''], ['차녀', '차녀', '가족', ''], ['손자', '손자', '손주', '상담 메모 확인']],
    c07: [['배우자', '배우자', '가족', ''], ['장남', '장남 (29세)', '가족', ''], ['차녀', '차녀 (26세)', '가족', '']],
    c04: [['배우자', '배우자', '가족', ''], ['자녀', '자녀 1', '가족', ''], ['자녀', '자녀 2', '가족', '']],
    c01: [],
  };
  const extras = (knownFamily[id] || []).map(([role, name, group, detail]) => ({ role, name, group, detail }));
  const shortIssues = [];
  const longIssues = [];
  const addShort = (label, text, demo = false) => { if (text) shortIssues.push({ label, text, demo }); };
  const addLong = (label, text, demo = false) => { if (text) longIssues.push({ label, text, demo }); };
  (c.events || []).filter((e) => (e.months == null || e.months <= 12) && !(e.months < 0)).slice(0, 2).forEach((e) => addShort(e.when || '예정 이벤트', [e.title, e.amount].filter(Boolean).join(' · ')));
  (c.concerns || []).slice(0, 2).forEach((t) => addShort('상담상 유의', t));
  if (!shortIssues.length) (c.notes || []).slice(0, 2).forEach((n) => addShort(n.date || '최근 상담', n.text));
  if (c.goal) addLong('장기 재무 목표', c.goal);
  (c.hopes || []).slice(0, 2).forEach((t) => addLong('고객 기대', t));
  if (id === 'c07') {
    shortIssues.unshift({ label: '가족 관계 민감 이슈', text: '최근 딸과 사이가 좋지 않아 딸 이야기를 먼저 꺼내지 않기를 원하십니다.', demo: true });
    longIssues.unshift({ label: '장기 증여 희망', text: '30년 뒤 손녀에게 약 30억 원을 증여하고 싶어 하십니다.', demo: true });
    extras.push({ role: '손녀', name: '손녀 (예시)', group: '손주', detail: '가상 인물', demo: true });
  }
  const familyMembers = [{ role: '본인', name: nm, group: '본인', detail: p.age ? `${p.age}세` : '' }, ...extras];
  const insights = familyPersonInsights(c);
  const family = familyMembers.map((m, i) => ({
    ...m, memberKey: `person-${i}`,
    ...(insights[m.role] || {}),
    demo: !!(m.demo || (insights[m.role] || {}).demo),
  }));
  return {
    overview: c.tagline || '고객 현황과 예정 이벤트를 함께 검토합니다.',
    family,
    traits: [c.riskLabel, c.familiarityLabel, c.expectation, ...(c.flags || []).slice(0, 2)].filter(Boolean),
    shortIssues: shortIssues.slice(0, 4),
    longIssues: longIssues.slice(0, 3),
    attention: (c.notes || [])[0]?.text || (c.concerns || [])[0] || '고객 선호와 연락 방식을 먼저 확인해 주세요.',
  };
}

function familyPersonInsights(c) {
  const base = {
    본인: {
      badge: c.goal ? (c.goal.length > 13 ? `${c.goal.slice(0, 13)}…` : c.goal) : '재무 목표 확인',
      traits: [c.riskLabel, c.goal].filter(Boolean),
      detail: (c.notes || [])[0]?.text || c.goal || '고객의 추가 상담 메모가 등록되지 않았습니다.',
      source: '고객 정보·상담 기록',
    },
  };
  const byClient = {
    c06: {
      배우자: { badge: '맞벌이 가구', traits: ['배우자 소득 별도', '출산·육아휴직 예정'], detail: '배우자 소득은 별도로 관리됩니다. 내년 출산과 육아휴직이 예정되어 있어 부부의 납입 계획 조정이 중요합니다.', source: '고객 기본정보·금융 이벤트' },
      '예정 자녀': { badge: '내년 출산 예정', traits: ['내년 4월 출산 예정'], detail: '출산·육아휴직 시작 시점에 소득 감소가 예상되어 교육비 적립·납입액을 함께 검토해야 합니다.', source: '금융 이벤트' },
    },
    c02: {
      배우자: { badge: '잔금 조기 확보 희망', traits: ['주택 잔금 안전성 중시'], detail: '지난 상담에서 배우자는 주택 잔금에 필요한 자금을 미리 확보하기를 원한다고 언급되었습니다.', source: '9월 상담 메모' },
      자녀: { badge: '중학생 자녀', traits: ['중학생 자녀 1명'], detail: '가족 현황에 중학생 자녀 1명이 등록되어 있습니다. 추가적인 개인 성향은 확인되지 않았습니다.', source: '고객 기본정보' },
    },
    c05: {
      자녀: { badge: '등록금 지출 예정', traits: ['대학생', '내년 3월 등록금'], detail: '내년 3월 자녀 등록금과 종합소득세 납부가 예정되어 있습니다. 해당 자금 사용 계획이 투자 제안에 영향을 줍니다.', source: '고객 기본정보·상담 메모' },
    },
    c03: {
      배우자: { badge: '부부 여행 예정', traits: ['내년 봄 유럽 여행'], detail: '내년 봄 부부 유럽 여행이 예정되어 있으며 여행 예산은 약 1,200만 원입니다.', source: '금융 이벤트' },
      차녀: { badge: '결혼 예정', traits: ['내년 5월 결혼', '지원금 8천만 원'], detail: '차녀의 내년 5월 결혼 지원이 예정되어 있고 필요한 자금 8천만 원은 이미 준비된 상태입니다.', source: '금융 이벤트' },
      손자: { badge: '돌잔치 언급', traits: ['돌잔치 사진 공유'], detail: '고객이 지난 7월 손자 돌잔치 사진을 PB에게 보여주셨다는 상담 기록이 있습니다.', source: '7월 상담 메모' },
    },
    c07: {
      장남: { badge: '가업 참여 · 증여 검토', traits: ['29세 · 회사 입사', '증여 약 10억 원 검토'], detail: '장남이 회사에 입사했으며, 내년 상반기에 약 10억 원 규모의 증여가 검토 중입니다.', source: '고객 기본정보·금융 이벤트' },
      차녀: { badge: '해외 유학 중', demoBadge: '관계 유의 (예시)', traits: ['26세 · 유학', '달러 송금 상담'], detail: '차녀는 유학 중이며, 8월 상담에서 자녀 유학비 달러 송금과 환전 우대 문의가 있었습니다. ‘최근 딸과 사이가 좋지 않아 언급을 피한다’는 내용은 화면 시연용 예시입니다.', source: '고객 정보·상담 기록 / 시연용 예시' },
      손녀: { badge: '장기 증여 목표 예시', traits: ['30년 뒤 30억 증여 목표', '시연용 예시'], detail: '30년 뒤 손녀에게 30억 원을 증여하고 싶다는 내용은 실제 고객 기록이 아닌 화면 시연용 예시입니다.', source: '시연용 예시', demo: true },
    },
    c04: {
      자녀: { badge: '독립한 자녀', traits: ['독립하여 생활'], detail: '자녀 2명은 독립해 생활 중입니다. 고객은 자녀와 함께 상담하는 것은 원하지 않는다고 밝힌 기록이 있습니다.', source: '고객 기본정보·10월 상담 메모' },
    },
    c08: {
      부모: { badge: '가족 정보 미확인', traits: [], detail: '현재 고객 기록에는 부모의 특성이나 자산 관련 역할이 확인되지 않습니다.', source: '미등록 정보' },
    },
  };
  return { ...base, ...(byClient[c.id] || {}) };
}

const familyMemberSelected = {};
function familySelectedMemberKey(clientKey, members) {
  const chosen = familyMemberSelected[clientKey];
  return members.some((m) => m.memberKey === chosen) ? chosen : (members[0]?.memberKey || '');
}
function graphPerson(m, focus = false, active = false) {
  return html`<button type="button" class="family-person ${focus ? 'focus' : ''} ${m.demo ? 'demo' : ''} ${active ? 'selected' : ''}" data-act="family-select" data-family-member="${m.memberKey}" aria-label="${m.role} ${m.name}, 가족 특징 확인" aria-pressed="${String(active)}">
    <span class="family-avatar"><svg viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="18" cy="12" r="6"/><path d="M5.5 32c0-7 5.4-12 12.5-12s12.5 5 12.5 12" stroke-linecap="round"/></svg></span>
    <span class="family-role">${m.role}</span><span class="family-name">${m.name}</span>
    ${m.badge ? html`<span class="family-trait-chip ${m.demo ? 'is-demo' : ''}">${m.badge}</span>` : ''}
    ${m.demoBadge ? html`<span class="family-trait-chip is-demo">${m.demoBadge}</span>` : ''}
  </button>`;
}
function familyDetailHtml(m) {
  if (!m) return html``;
  return html`<div class="family-detail-top"><span class="family-detail-person"><b>${m.name}</b><span>${m.role}</span></span><span class="family-detail-source ${m.demo ? 'is-demo' : ''}">${m.source || '추가 정보 미등록'}</span></div>
    ${(m.traits || []).length || m.demoBadge ? html`<div class="family-detail-tags">${(m.traits || []).map((t) => html`<span>${t}</span>`)}${m.demoBadge ? html`<span class="is-demo">${m.demoBadge}</span>` : ''}</div>` : ''}
    <p>${m.detail && m.detail !== '' ? m.detail : '해당 가족 구성원의 별도 특징은 아직 기록되지 않았습니다.'}</p>`;
}
function familyDiagram(members, clientKey) {
  const focus = members.find((m) => m.group === '본인') || members[0];
  const spouse = members.find((m) => m.role === '배우자');
  const parent = (!spouse && members.find((m) => m.role === '부모')) || null;
  const topPartner = spouse || parent;
  const kids = members.filter((m) => m !== focus && m !== topPartner && m.group !== '손주' && m.role !== '예정 자녀');
  const future = members.find((m) => m.role === '예정 자녀');
  if (future) kids.push(future);
  const grands = members.filter((m) => m.group === '손주');
  const upperA = parent || focus;
  const upperB = parent ? null : topPartner;
  const upperChildren = parent ? [focus] : kids;
  const hasCouple = !!upperB;
  const current = familySelectedMemberKey(clientKey, members);
  const person = (m) => graphPerson(m, m === focus, m.memberKey === current);
  const selected = members.find((m) => m.memberKey === current) || focus;
  return html`<div class="family-graph" aria-label="가족 구성원 관계도">
    <div class="family-tier-top ${hasCouple ? 'partnered' : (upperChildren.length ? 'solo-with-child' : '')}">${person(upperA)}${upperB ? person(upperB) : ''}</div>
    ${upperChildren.length ? html`<div class="family-tier-kids ${upperChildren.length > 1 ? 'multiple' : ''}" style="--kidcount:${upperChildren.length}">${upperChildren.map((m) => person(m))}</div>` : ''}
    ${grands.length ? html`<div class="family-grandchild-branch"><span class="family-grandchild-line" aria-hidden="true"></span>${grands.map((m) => person(m))}</div>` : ''}
  </div>
  <div id="family-member-detail" class="family-member-detail" aria-live="polite">${familyDetailHtml(selected)}</div>`;
}

function issueGroup(kind, entries) {
  const isShort = kind === 'short';
  return html`<div class="issue-group ${isShort ? 'short' : 'long'}">
    <h3><span class="type">${isShort ? '단기 이슈' : '장기 이슈'}</span><span style="color:#7A8896;font-size:11px;font-weight:500">${isShort ? '현재 상담·가까운 일정' : '지속 목표·선호'}</span></h3>
    ${(entries?.length ? entries : [{ label: '확인 필요', text: '등록된 이슈가 없습니다.' }]).map((it) => html`<div class="issue-row"><span class="label">${it.label}${it.demo ? html`<span class="demo-note">시연용 예시</span>` : ''}</span><span class="text">${it.text}</span></div>`)}
  </div>`;
}

function detailText(v) { return v || '확인된 정보 없음'; }
function detailKv(k, v) { return html`<div class="detail-kv"><span class="dk">${k}</span><span class="dv">${detailText(v)}</span></div>`; }
function detailBullets(items, isWarning = false) { return html`<div class="detail-tags">${items.map((x) => html`<span class="${isWarning ? 'warning' : ''}">${x}</span>`)}</div>`; }
function detailProse(items) { return html`<ul class="client-prose-list">${items.map((x) => html`<li>${x}</li>`)}</ul>`; }

function clientAssetAmount(value) {
  if (value == null || value === '') return '확인 필요';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '확인 필요';
  if (n >= 10000) return `${Number((n / 10000).toFixed(2)).toLocaleString('ko-KR')}억 원`;
  return `${n.toLocaleString('ko-KR')}만 원`;
}
const CLIENT_ASSET_TYPES = { stock: '주식', etf: 'ETF', fund: '펀드', bond: '채권', els: 'ELS/ELB', private: '사모펀드', cash: '현금성', wrap: 'WRAP', other: '기타' };
const CLIENT_ASSET_COLORS = ['#3E9B7A', '#507FB7', '#9484C9', '#D39A56', '#BD8093', '#82A9AC', '#7283A4', '#B7A67B'];

function clientAssetComposition(c) {
  const items = c.holdings || [];
  const totals = new Map();
  for (const h of items) {
    const w = Number(h.weight);
    if (!Number.isFinite(w) || w <= 0) continue;
    const label = CLIENT_ASSET_TYPES[h.type] || h.typeLabel || '기타';
    totals.set(label, (totals.get(label) || 0) + w);
  }
  const groups = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const total = groups.reduce((sum, g) => sum + g[1], 0);
  if (!total) return html`<div class="asset-allocation-composition"><div class="asset-comp-head"><h3>자산 구성 비율</h3></div><p class="data-note">보유상품별 비중이 등록되지 않아 구성 비율을 표시할 수 없습니다.</p></div>`;
  const parts = groups.map(([name, weight], i) => ({ name, share: (weight / total) * 100, color: CLIENT_ASSET_COLORS[i % CLIENT_ASSET_COLORS.length] }));
  return html`<div class="asset-allocation-composition" aria-label="당사 보유상품의 상품 유형별 구성 비율">
    <div class="asset-comp-head"><h3>자산 구성 비율</h3><small>상품 유형별</small></div>
    <div class="asset-comp-stack" role="img" aria-label="${parts.map((g) => `${g.name} ${Number(g.share.toFixed(1))}%`).join(', ')}">
      ${parts.map((g) => html`<span class="asset-comp-segment" style="width:${g.share}%;background:${g.color}" title="${g.name} ${Number(g.share.toFixed(1))}%"></span>`)}
    </div>
    <div class="asset-comp-legend">${parts.map((g) => html`<span class="asset-comp-legend-item"><i class="asset-comp-dot" style="background:${g.color}"></i>${g.name}<strong class="asset-comp-pct">${Number(g.share.toFixed(1))}%</strong></span>`)}</div>
    <span class="asset-comp-info">당사 등록 보유상품의 비중을 상품 유형별로 합산했습니다. 외부 보유자산은 포함되지 않을 수 있습니다.</span>
  </div>`;
}
function clientAssetSnapshot(R, c) {
  return html`<div class="detail-section" data-client-tab="assets" ${clientTabAttr(R, 'assets')} aria-label="총자산과 자산 구성 비율">
    <div class="asset-total-summary"><div><span class="asset-total-label">총자산 <small>(당사 기준)</small></span><strong class="asset-total-amount">${clientAssetAmount(c.totalAssets)}</strong><span class="asset-total-source">${c.assetsNote || '총자산 자료 없음'}</span></div><span class="asset-count-note">${(c.holdings || []).length}개 보유상품</span></div>
    ${clientAssetComposition(c)}
  </div>`;
}

function moreClientDetails(R) {
  const c = R.d.session.client || {};
  const p = c.profile || {};
  const holdings = c.holdings || [];
  const events = c.events || [];
  const notes = c.notes || [];
  const st = R.d.session.baseline?.situation || {};
  return html`
    ${clientAssetSnapshot(R, c)}
    <div class="detail-section" data-client-tab="assets" id="customer-tab-panel-assets" role="tabpanel" aria-labelledby="customer-tab-assets" ${clientTabAttr(R, 'assets')} aria-label="고객의 재무 목표와 고려 사항">
      <h3>재무 목표와 고객의 기대</h3>
      <div class="detail-grid">
        ${detailKv('자산 관리 목표', c.goal)}
        ${detailKv('기대 수익·연락 선호', c.expectation)}
        ${detailKv('연 소득', p.income)}
        ${detailKv('가족 현황', p.family)}
      </div>
      ${c.concerns?.length ? html`<div><p class="detail-subhead">걱정하는 부분</p>${detailProse(c.concerns)}</div>` : ''}
      ${c.hopes?.length ? html`<div><p class="detail-subhead">기대하는 부분</p>${detailBullets(c.hopes)}</div>` : ''}
      ${c.interests?.length ? html`<div><p class="detail-subhead">최근 관심사</p>${detailBullets(c.interests)}</div>` : ''}
      ${c.flags?.length ? html`<div><p class="detail-subhead">주의 깊게 볼 포인트</p>${detailProse(c.flags)}</div>` : ''}
    </div>
    ${holdings.length ? html`<div class="detail-section" data-client-tab="assets" ${clientTabAttr(R, 'assets')} aria-label="고객 보유 자산">
      <h3>보유 자산 구성 <small>당사 보유 상품 기준</small></h3>
      <div class="allocation-list">${holdings.map((h) => html`<div class="allocation-item">
        <div class="allocation-head"><span class="name">${h.name}</span><span class="num">${h.weight}% · ${typeof h.currentReturn === 'number' ? `${h.currentReturn > 0 ? '+' : ''}${h.currentReturn}%` : '수익률 확인 필요'}</span></div>
        <div class="allocation-bar"><b style="width:${Math.max(0, Math.min(100, Number(h.weight) || 0))}%"></b></div>
        ${h.note ? html`<span class="allocation-sub">${h.note}</span>` : ''}
      </div>`)}</div>
    </div>` : ''}
    ${events.length ? html`<div class="detail-section" data-client-tab="activity" ${clientTabAttr(R, 'activity')} aria-label="고객 예정 금융 이벤트">
      <h3>금융 이벤트 <small>${events.length}건</small></h3>
      <div class="mini-timeline">${events.map((e) => html`<div class="mini-event"><span class="date">${e.when || '시점 확인 필요'}</span><div class="body"><strong>${e.title}</strong>${e.amount ? ` · ${e.amount}` : ''}</div></div>`)}</div>
    </div>` : ''}
    ${notes.length ? html`<div class="detail-section" data-client-tab="activity" ${clientTabAttr(R, 'activity')} aria-label="과거 상담 기록">
      <h3>상담 메모 <small>최근 기록 순</small></h3>
      ${notes.map((n) => html`<div class="source-memo"><small>${n.date}</small>${n.text}</div>`)}
    </div>` : ''}
    ${(c.unknowns?.length || st.thresholds?.length) ? html`<div class="detail-section" data-client-tab="assets" ${clientTabAttr(R, 'assets')} aria-label="확인해야 할 고객 정보">
      <h3>추가 확인이 필요한 정보</h3>
      ${c.unknowns?.length ? detailBullets(c.unknowns, true) : ''}
      ${st.thresholds?.length ? html`<div><p class="detail-subhead">현재 제안에 적용한 기준</p>${st.thresholds.map((t) => html`<div class="detail-kv" style="margin-top:7px"><span class="dk">${t.label}</span><span class="dv">${t.value ?? '—'}${t.unit || ''}${t.basis ? ` · ${t.basis}` : ''}</span></div>`)}</div>` : ''}
    </div>` : ''}
    <p class="data-note" data-client-tab="assets" ${clientTabAttr(R, 'assets')}>고객 세부 정보·보유 자산·상담 기록은 등록된 시나리오 데이터 기준입니다. 가계도에 별도로 표시된 예시는 가상 정보입니다.</p>
  `;
}

const CLIENT_TABS = [['overview', '한눈에 보기'], ['family', '가족·특성'], ['assets', '자산·목표'], ['activity', '이슈·상담']];
const CLIENT_TAB_SELECTED = Object.create(null);
function selectedClientTab(R) { return CLIENT_TAB_SELECTED[reviewClientKey(R)] || 'overview'; }
function clientTabNav(R) {
  const selected = selectedClientTab(R);
  return html`<nav class="customer-tab-nav" role="tablist" aria-label="고객 통합뷰 상세 정보">
    ${CLIENT_TABS.map(([id, label]) => html`<button type="button" id="customer-tab-${id}" role="tab" aria-controls="customer-tab-panel-${id}" data-act="client-tab" data-client-view="${id}" aria-selected="${String(selected === id)}" tabindex="${selected === id ? '0' : '-1'}">${label}</button>`)}
  </nav>`;
}
function clientTabAttr(R, id) { return attr(selectedClientTab(R) !== id, 'hidden'); }

const INFO_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2v3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="5" r=".85" fill="currentColor"/></svg>';
function srcInfo(key, items) {
  return html`<span class="src-wrap"><button type="button" class="src-info" data-act="src-toggle" data-v="${key}" aria-expanded="false" aria-controls="src-pop-${key}" aria-label="정보 출처 보기">${raw(INFO_SVG)}</button>
    <span class="src-pop" id="src-pop-${key}" role="dialog" aria-label="정보 출처" hidden><span class="src-pop-h">이 정보의 출처<button type="button" class="src-close" data-act="src-toggle" data-v="${key}" aria-label="닫기">×</button></span>
      <ul>${items.map(([t, d]) => html`<li><b>${t}</b>${d ? html`<span>${d}</span>` : ''}</li>`)}</ul>
      <span class="src-foot">AI PB가 위 데이터를 종합해 정리한 내용이에요.</span></span></span>`;
}
function srcJudge(R) {
  const c = R.d.session.client || {};
  const read = R.proposal?.clientRead || {};
  const notes = c.notes || [];
  const out = [];
  if (read.summary) out.push(['AI PB 고객 분석', '상담 기록과 거래 데이터를 바탕으로 생성']);
  out.push(['고객 기본 정보', 'CRM 고객 프로필 · 직업, 가족, 소득']);
  if (c.riskLabel) out.push(['투자성향 진단', c.riskLabel]);
  if (notes.length) out.push([`상담 기록 ${notes.length}건`, notes[0]?.date ? `최근 ${notes[0].date}` : '']);
  if ((c.holdings || []).length || c.assetsNote) out.push(['보유 자산·거래 내역', '계좌 잔고 및 최근 거래']);
  return out;
}
function srcIssue(R) {
  const c = R.d.session.client || {};
  const notes = c.notes || [];
  const ev = c.events || [];
  const out = [];
  if (ev.length) out.push([`금융 이벤트 일정 ${ev.length}건`, '만기·납입·상환 등 예정 일정']);
  if (notes.length) out.push([`상담 기록 ${notes.length}건`, notes[0]?.date ? `최근 ${notes[0].date}` : '']);
  if ((c.concerns || []).length || (c.hopes || []).length) out.push(['고객 우려·기대', '상담 메모에서 추출']);
  if (c.goal) out.push(['재무 목표', 'CRM 고객 목표 정보']);
  if (!out.length) out.push(['고객 기본 정보', 'CRM 고객 프로필']);
  return out;
}
function clientQuickOverview(R) {
  const c = R.d.session.client || {};
  const st = reviewStory(R);
  const read = R.proposal?.clientRead || {};
  const key = (title, value) => html`<div class="overview-key"><span class="label">${title}</span><span class="value">${value || '확인된 정보 없음'}</span></div>`;
  const issues = (title, which, arr) => html`<div class="overview-issue ${which}"><h4>${title}</h4>
    ${(arr || []).length ? arr.slice(0, 2).map((it) => html`<p><b>${it.label}</b>${it.demo ? html`<span class="demo-note">시연용 예시</span>` : ''}<span style="display:block;margin-top:3px">${it.text}</span></p>`) : html`<p>등록된 내용이 없습니다.</p>`}
  </div>`;
  const check = [...(c.flags || []), ...(c.unknowns || [])].filter(Boolean);
  return html`<div class="side-section customer-overview-pane" data-client-tab="overview" id="customer-tab-panel-overview" role="tabpanel" aria-labelledby="customer-tab-overview" ${clientTabAttr(R, 'overview')}>
    <div class="overview-section-head"><h3>AI PB의 종합 판단${srcInfo('judge', srcJudge(R))}</h3><p>고객의 현황과 투자 의사결정에 영향을 주는 맥락을 먼저 확인합니다.</p></div>
    <div class="overview-judgment"><span class="eyebrow">고객 핵심 상황</span><p>${read.summary || c.tagline || st.overview}</p>
      ${(read.points || []).length ? html`<ul>${read.points.slice(0, 3).map((t) => html`<li>${t}</li>`)}</ul>` : ''}
    </div>
    <div class="overview-keygrid">
      ${key('재무·투자 목표', c.goal)}
      ${key('자산 현황', c.assetsNote)}
      ${key('투자 기간', c.horizonMonths ? (c.horizonMonths >= 12 ? `${Math.round(c.horizonMonths / 12)}년` : `${c.horizonMonths}개월`) : '확인 필요')}
      ${key('고객의 기대', c.expectation)}
    </div>
    <div class="overview-section-head"><h3>지금 알아야 할 이슈${srcInfo('issue', srcIssue(R))}</h3><p>상담 직전에 단기 상황과 장기 목표를 함께 확인할 수 있습니다.</p></div>
    <div class="overview-two">${issues('단기 이슈', 'short', st.shortIssues)}${issues('장기 이슈', 'long', st.longIssues)}</div>
    ${check.length ? html`<div class="attention-note"><strong>확인 필요</strong> · ${check.slice(0, 2).join(' / ')}</div>` : ''}
    <p class="overview-hint">자세한 가족 관계, 보유 자산, 상담 기록은 상단 탭에서 확인할 수 있습니다.</p>
  </div>`;
}
function switchClientTab(id, moveFocus = false) {
  if (!S.R || !CLIENT_TABS.some((x) => x[0] === id)) return;
  CLIENT_TAB_SELECTED[reviewClientKey(S.R)] = id;
  const pane = document.querySelector('.customer-pane');
  if (!pane) return;
  pane.querySelectorAll('[data-client-tab]').forEach((el) => { el.hidden = el.dataset.clientTab !== id; });
  pane.querySelectorAll('.customer-tab-nav [data-client-view]').forEach((el) => {
    const isSelected = el.dataset.clientView === id;
    el.setAttribute('aria-selected', String(isSelected));
    el.tabIndex = isSelected ? 0 : -1;
  });
  const tabScroller = pane.querySelector('.customer-tab-scroll');
  if (tabScroller) tabScroller.scrollTop = 0;
  if (moveFocus) pane.querySelector(`.customer-tab-nav [data-client-view="${id}"]`)?.focus({ preventScroll: true });
}

function sideCustomer(R) {
  const c = R.d.session.client || {};
  const p = c.profile || {};
  const st = reviewStory(R);
  return html`<section class="side-pane customer-pane" aria-label="고객 통합뷰">
    <div class="customer-fixed">
      <div class="side-section">
        <div class="note-annotation-hint" data-annotation-ui ${attr(!commentMode.customer, 'hidden')}>밑에 문구를 드래그하여 의견을 남겨주세요. <span class="note-touch-help">태블릿에서는 길게 눌러 선택해 주세요.</span></div>
        <div class="customer-head compact-customer-head"><div class="avatar">${(c.name || '고').charAt(0)}</div>
          <div class="customer-identity"><h2>${c.name || '고객'}</h2>
            <div class="quick-facts-viewport" aria-label="나이, 직업, 투자성향, 총자산, 거래기간">
              <div class="quick-facts-line">
                <span class="quick-fact" title="나이">${p.age ? `${p.age}세` : p.ageHint || '나이 미확인'}</span>
                <span class="quick-fact" title="직업">${p.job || '직업 미확인'}</span>
                <span class="quick-fact" title="투자성향">${c.riskLabel || '투자성향 미확인'}</span>
                <span class="quick-fact featured" title="총자산(당사 기준)">총자산 ${clientAssetAmount(c.totalAssets)}</span>
                <span class="quick-fact" title="거래기간">${c.familiarityLabel || '거래기간 미확인'}</span>
              </div>
            </div>
          </div>
        </div>
        ${st.overview ? html`<p class="customer-one-line-comment" title="${st.overview}">${st.overview}</p>` : ''}
      </div>
      ${clientTabNav(R)}
    </div>
    <div class="customer-tab-scroll" role="region" aria-label="선택한 고객 정보 탭의 내용" tabindex="0">
      <div class="side-section" data-client-tab="family" id="customer-tab-panel-family" role="tabpanel" aria-labelledby="customer-tab-family" ${clientTabAttr(R, 'family')}>
        <div class="side-title"><h2>가계도</h2><span class="micro">가족 관계 · 특징</span></div>
        <p class="family-feature-intro">각 인물 아래에서 핵심 특징을 확인하고, 인물을 선택하면 관련 상담 메모를 볼 수 있습니다.</p>
        ${familyDiagram(st.family, reviewClientKey(R))}
        <div class="family-note-bar"><span class="circle"></span> 초록색은 현재 고객 · 선은 가족 관계 · 특징은 확인된 정보 기준</div>
        ${st.family.some((m) => m.demo) ? html`<p class="family-desc">점선 원으로 표시한 가족은 화면 구성 예시이며 실제 고객 정보가 아닙니다.</p>` : ''}
      </div>
      <div class="side-section" data-client-tab="family" ${clientTabAttr(R, 'family')}>
        <div class="side-title"><h2>고객 특성</h2></div>
        <ul class="client-prose-list" aria-label="고객 특성">${st.traits.map((t) => html`<li>${t}</li>`)}</ul>
        <div class="attention-note"><strong>상담 참고</strong> · ${st.attention}</div>
      </div>
      <div class="side-section" data-client-tab="activity" id="customer-tab-panel-activity" role="tabpanel" aria-labelledby="customer-tab-activity" ${clientTabAttr(R, 'activity')}>
        <div class="side-title"><h2>최근 이슈</h2><span class="micro">단기 / 장기</span></div>
        <div class="issue-column">${issueGroup('short', st.shortIssues)}${issueGroup('long', st.longIssues)}</div>
      </div>
      ${moreClientDetails(R)}
      ${clientQuickOverview(R)}
    </div>
  </section>`;
}

// ---------- 2단계: AI PB 제안 리스트 · 상세 ----------
const mergeOpenDetails = {};
const mergeSelectedAction = Object.create(null);
const mergeText = (v) => String(v == null ? '' : (typeof v === 'object' ? (v.text || v.title || '') : v));

function mergeField(key, value, options = {}) {
  const tag = options.tag === 'li' ? 'li' : 'div';
  return html`<${tag} class="merge-field" data-merge-key="${key}"><span class="merge-field-value">${mergeText(value)}</span></${tag}>`;
}
const mergeFieldList = (items, prefix, label) => html`<ul>${items.map((it, i) => mergeField(`${prefix}|${i}`, mergeText(it), { tag: 'li', label }))}</ul>`;
function mergeDetails(name, summary, contents) {
  return html`<details class="merge-expand" data-merge-details="${name}" ${attr(!!mergeOpenDetails[name], 'open')}><summary>${summary}</summary><div class="merge-exp-content">${contents}</div></details>`;
}
function mergeProposalTable(t, title, caseId, index) {
  if (!t?.rows?.length || !t?.columns?.length) return '';
  const prefix = `${caseId}|table${index}`;
  return html`<div class="subsection"><strong>${title || t.title}</strong><div class="table-overflow"><table><thead><tr>${t.columns.map((c) => html`<th>${c}</th>`)}</tr></thead><tbody>${t.rows.map((r, i) => html`<tr>${r.map((cell, j) => html`<td>${mergeField(`${prefix}|${i}|${j}`, cell, { label: '표 내용' })}</td>`)}</tr>`)}</tbody></table></div></div>`;
}
function mergeActionItems(p) {
  const arr = [];
  const add = (kind, label, values, format) => (values || []).forEach((v, i) => {
    const t = mergeText(v);
    if (!t) return;
    arr.push({ id: `${kind}-${i}`, kind, label, text: format ? format(v, t) : t, index: i });
  });
  add('question', '먼저 확인할 질문', p.questions);
  add('point', p.action === 'briefing' ? '브리핑 포인트' : '상담 포인트', p.points);
  add('todo', '실행할 일', p.todos, (v, t) => [v?.when || '', t].filter(Boolean).join(' · '));
  add('hold', '보류·제외 사항', p.holds);
  if (p.nextStep) arr.push({ id: 'next-0', kind: 'next', label: '다음 단계', text: mergeText(p.nextStep), index: 0 });
  return arr;
}
function mergeKeywords(text) {
  const stop = new Set(['이렇게', '합니다', '있습니다', '위해', '대한', '고객', '먼저', '해당', '그대로', '다시', '내용', '제안', '확인', '기준', '진행', '예정', '현재', '경우', '부분', '조금', '그리고', '정도', '있어', '것은', '것이', '점검']);
  return [...new Set(String(text || '').toLowerCase().match(/[가-힣a-z0-9]+/g) || [])].filter((x) => x.length >= 3 && !stop.has(x));
}
function mergeReasonRelevance(action, sentence) {
  const a = String(action.text || '').toLowerCase();
  const r = String(sentence || '').toLowerCase();
  let score = 0;
  for (const kw of mergeKeywords(a)) {
    if (r.includes(kw)) score += kw.length > 4 ? 4 : 2;
    else if (kw.length >= 4 && r.includes(kw.slice(0, 3))) score += 1;
  }
  const dictionary = {
    question: ['상담', '목적', '확인', '사용', '일정', '의향', '이해', '필요'],
    point: ['판단', '수익', '이익', '손실', '목적', '투자', '상품', '우선'],
    todo: ['일정', '기간', '도달', '지급', '만기', '준비', '자금', '연락'],
    hold: ['제약', '손실', '위험', '미확보', '부족', '안전', '유동성', '재진단', '보호', '먼저'],
    next: ['시점', '상담', '기간', '지급', '만기', '필요', '준비', '연락'],
  };
  const words = dictionary[action.kind] || [];
  score += words.reduce((n, w) => n + (a.includes(w) && r.includes(w) ? 3 : 0), 0);
  return score;
}
function mergeRelatedReasons(R, action) {
  const p = R.proposal || {};
  const k = R.d.session.case || {};
  const reasons = (p.rationale || []).map(mergeText).filter(Boolean);
  const base = (reasons.length ? reasons : [k.trigger, ...(k.situation || [])]).filter(Boolean);
  const ranked = base.map((text, i) => ({ text, source: '제안 판단 근거', i, score: mergeReasonRelevance(action, text) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const result = ranked.slice(0, 2);
  const item = (p.items || []).find((it) => String(action.text).includes(it.name) || String(action.text).includes(it.productId));
  if (item?.why && !result.some((r) => r.text === item.why)) result.unshift({ text: mergeText(item.why), source: '상품 선정 근거' });
  const facts = (k.situation || []).map(mergeText).filter(Boolean).map((text, i) => ({ text, source: '고객 상황', i, score: mergeReasonRelevance(action, text) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  if (facts.length && facts[0].score > 0 && !result.some((r) => r.text === facts[0].text)) result.push(facts[0]);
  return result.slice(0, 3);
}
function proposalOptions(R) {
  const p = R.proposal || {};
  const k = R.d.session.case || {};
  const head = mergeText(p.headline || p.nextStep || k.trigger || '');
  const acts = mergeActionItems(p).filter((a) => a.text !== head);
  const list = [...(head ? [{ id: 'rec-0', kind: 'point', label: '추천 제안', text: head, rec: true }] : []), ...acts].slice(0, 6);
  return list.map((x, i) => ({ ...x, letter: String.fromCharCode(65 + i) }));
}
function aiPickOf(R) { return (proposalOptions(R).find((o) => o.rec) || {}).letter || 'A'; }
function ppReasons(R, o) {
  const facts = mergeRelatedReasons(R, o);
  if (!facts.length) return html`<p class="merge-reason-empty">확인 가능한 판단 근거가 없습니다.</p>`;
  return html`<div class="pp-reason-list">${facts.map((r, i) => html`<div class="merge-reason-row"><span class="merge-reason-num">${i + 1}</span><div><span class="merge-reason-source">${r.source}</span><p>${r.text}</p></div></div>`)}</div>`;
}

function sideProposal(R) {
  const k = R.d.session.case;
  const p = R.proposal || {};
  const strip = R.d.strip || {};
  const prefix = R.caseId;
  const txt = (a) => (a || []).map((x) => mergeText(x)).filter(Boolean);
  const why = txt(p.rationale);
  const risks = txt(p.risks);
  const records = txt(p.records);
  const execution = [p.actionLabel || '', (S.meta?.timings || {})[p.timing] || p.timing || '', (S.meta?.executionModes || {})[p.mode] || p.mode || ''].filter(Boolean);
  const sourceN = (strip.facts?.length ? 1 : 0) + (R.d.session.baseline?.situation?.thresholds?.length ? 1 : 0) + (p.clientRead?.summary ? 1 : 0) + (p.marketRead?.summary ? 1 : 0) + (R.d.session.market ? 1 : 0) + (k.ruleIds?.length ? 1 : 0);
  const detailN = [p.table?.rows?.length, p.extraTable?.rows?.length, p.items?.length, p.referral, p.risks?.length, p.records?.length, p.script].filter(Boolean).length;
  const evidence = html`
    ${strip.facts?.length ? html`<div class="subsection"><strong>확인된 주요 수치</strong><div class="merge-chiprow">${strip.facts.map(([label, value]) => html`<span class="merge-chip">${label} · ${value}</span>`)}</div></div>` : ''}
    ${R.d.session.baseline?.situation?.thresholds?.length ? html`<div class="subsection"><strong>적용한 기준값</strong><div class="table-overflow"><table><thead><tr><th>ID</th><th>기준 항목</th><th>현재 값</th><th>근거</th></tr></thead><tbody>${R.d.session.baseline.situation.thresholds.map((t) => html`<tr><td>${t.id}</td><td>${t.label}</td><td>${fmtVal(t)}</td><td>${t.basis || ''}</td></tr>`)}</tbody></table></div></div>` : ''}
    ${p.clientRead?.summary ? html`<div class="subsection"><strong>AI PB의 고객 판단</strong>${mergeField(`${prefix}|clientRead`, p.clientRead.summary, { label: '고객 판단' })}</div>` : ''}
    ${p.marketRead?.summary ? html`<div class="subsection"><strong>AI PB의 시장 판단</strong>${mergeField(`${prefix}|marketRead`, p.marketRead.summary, { label: '시장 판단' })}${p.marketRead.points?.length ? mergeFieldList(p.marketRead.points, `${prefix}|marketPoint`, '시장 판단') : ''}</div>` : ''}
    ${R.d.session.market ? html`<div class="subsection"><strong>시장 상황</strong><p>${R.d.session.market.summary || ''}</p></div>` : ''}
    ${k.ruleIds?.length ? html`<div class="subsection"><strong>관련 기준 규칙</strong><p>${k.ruleIds.join(' · ')}</p></div>` : ''}`;
  const more = html`
    ${mergeProposalTable(p.table, '제안 근거표', prefix, 1)}
    ${mergeProposalTable(p.extraTable, '추가 비교표', prefix, 2)}
    ${p.items?.length ? html`<div class="subsection"><strong>대상 상품</strong><div class="table-overflow"><table><thead><tr><th>상품</th><th>위험등급</th><th>선정 이유</th></tr></thead><tbody>${p.items.map((x, i) => html`<tr><td>${x.name}<div style="font-size:11px;color:#8A93A0">${x.typeLabel || ''} · ${x.side || ''}</div></td><td>${x.riskLabel || ''}</td><td>${mergeField(`${prefix}|item|${i}`, x.why, { label: '상품 선정 이유' })}</td></tr>`)}</tbody></table></div></div>` : ''}
    ${p.referral ? html`<div class="subsection"><strong>전문가 연결</strong>${mergeField(`${prefix}|referral`, `${p.referral.to} · ${p.referral.text}`, { label: '전문가 연결' })}</div>` : ''}
    ${risks.length ? html`<div class="subsection"><strong>리스크 고지</strong>${mergeFieldList(risks, `${prefix}|risk`, '리스크')}</div>` : ''}
    ${records.length ? html`<div class="subsection"><strong>고객 정보 기록</strong>${mergeFieldList(records, `${prefix}|record`, '고객 정보 기록')}</div>` : ''}
    ${p.script ? html`<div class="subsection"><strong>고객 대화 예시</strong>${mergeField(`${prefix}|script`, p.script, { label: '고객 대화 예시' })}</div>` : ''}`;
  const opts = proposalOptions(R);
  const rec = opts.find((o) => o.rec) || opts[0];
  const openId = mergeSelectedAction[R.caseId] ?? '';
  const agendaDesc = [k.trigger, ...(k.situation || []).slice(0, 1)].map(mergeText).filter(Boolean);
  return html`<section class="side-pane proposal-pane pp" aria-label="안건과 AI PB 제안">
    <div class="note-annotation-hint" data-annotation-ui ${attr(!commentMode.proposal, 'hidden')}>밑에 문구를 드래그하여 의견을 남겨주세요. <span class="note-touch-help">태블릿에서는 길게 눌러 선택해 주세요.</span></div>
    <section class="pp-block pp-agenda" aria-label="안건">
      <div class="pp-label">안건</div>
      <span class="merge-kicker">${k.categoryLabel || '고객별 제안'}${k.natureLabel ? ` · ${k.natureLabel}` : ''}</span>
      <div class="merge-title-row"><h2>${k.title}</h2>${statusBadge(R)}</div>
      ${agendaDesc.length ? html`<ul class="pp-agenda-desc">${agendaDesc.map((t) => html`<li>${t}</li>`)}</ul>` : ''}
    </section>
    <section class="pp-block pp-rec" aria-label="AI가 가장 추천하는 제안">
      <div class="pp-label">AI가 가장 추천하는 제안 ${rec ? html`<span class="pp-letter">${rec.letter}</span>` : ''}</div>
      <strong class="pp-rec-title">${rec?.text || ''}</strong>
      ${execution.length ? html`<div class="merge-chiprow">${execution.map((x) => html`<span class="merge-chip green">${x}</span>`)}</div>` : ''}
      ${why.length ? html`<p class="pp-rec-why"><span>핵심 근거</span>${why.slice(0, 2).join(' · ')}</p>` : ''}
    </section>
    <section class="pp-block pp-list" aria-label="제안 리스트">
      <div class="pp-label">제안 리스트 <span class="pp-sub">제안을 누르면 근거가 펼쳐져요</span></div>
      <div class="pp-items">${opts.map((o) => {
        const open = o.id === openId;
        return html`<div class="pp-item ${open ? 'is-open' : ''} ${o.rec ? 'is-rec' : ''}">
          <button type="button" class="pp-head" data-act="pp-toggle" data-v="${o.id}" aria-expanded="${String(open)}">
            <span class="pp-l">${o.letter}</span>
            <span class="pp-copy"><span class="pp-meta">${o.rec ? html`<span class="pp-ai">AI 추천</span>` : ''}<span class="pp-type">${o.label}</span></span><span class="pp-txt">${o.text}</span></span>
            <span class="pp-chev" aria-hidden="true">${open ? '⌃' : '⌄'}</span>
          </button>
          ${open ? html`<div class="pp-reason">${ppReasons(R, o)}</div>` : ''}
        </div>`;
      })}</div>
    </section>
    <section class="pp-block pp-ref" aria-label="참고사항">
      <div class="pp-label">참고사항</div>
      ${p.alerts?.length ? html`<div class="merge-alert">${p.alerts.map((x) => html`<div>${mergeText(x)}</div>`)}</div>` : ''}
      ${strip.facts?.length ? html`<div class="merge-chiprow">${strip.facts.slice(0, 6).map(([a, b]) => html`<span class="merge-chip">${a} ${b}</span>`)}</div>` : ''}
      ${detailN ? mergeDetails(`${prefix}|detail`, `제안서 상세 ${detailN}개`, more) : ''}
      ${sourceN ? mergeDetails(`${prefix}|evidence`, `기준·데이터 근거 ${sourceN}개`, evidence) : ''}
      ${!p.alerts?.length && !strip.facts?.length && !detailN && !sourceN ? html`<p class="merge-reason-empty">추가 참고사항이 없어요.</p>` : ''}
    </section>
  </section>`;
}

function areaNoteHelp(text, emph, _d, kind = 'customer', demo = false) {
  return html`<div class="area-note ${emph ? 'is-emph' : ''}"><div class="an-cap"><p>${text}</p>${demo ? html`<span class="mini-demo" aria-hidden="true"><span class="md-line"><i class="md-sel"></i></span><span class="md-line s"></span><svg class="md-finger" viewBox="0 0 16 16" width="11" height="11"><circle cx="8" cy="8" r="5" fill="#3F4652" fill-opacity=".35" stroke="#3F4652" stroke-width="1.4"/></svg></span>` : ''}</div>
    <div class="an-row"><div class="an-btn-wrap"><button class="note-mode-btn an-btn" type="button" data-act="note-mode" data-kind="${kind}" aria-pressed="${String(commentMode[kind])}"><span class="t-off">드래그해서 의견 남기기</span><span class="t-on">의견 남기기 완료</span></button></div></div></div>`;
}

function reviewProgressBar(R, reviewed, proposals, completed) {
  const x = clientCheckOf(R);
  const cn = reviewed ? 3 : clientReviewCount(x);
  const tot = proposals.length || 0;
  const cDone = reviewed;
  const pDone = tot > 0 && completed === tot;
  const step = (no, label, val, max, done, active) => html`<div class="rp-step ${done ? 'is-done' : ''} ${active ? 'is-active' : ''}">
    <div class="rp-top"><span class="rp-no">${done ? '✓' : no}</span><b>${label}</b><span class="rp-val">${val}/${max}</span></div>
    <div class="rp-bar"><span style="width:${max ? Math.round((val / max) * 100) : 0}%"></span></div></div>`;
  return html`<div class="review-progress" aria-label="평가 진행 상황">${step(1, '고객 분석', cn, 3, cDone, !cDone)}<span class="rp-arrow" aria-hidden="true">›</span>${step(2, 'AI PB', completed, tot, pDone, cDone && !pDone)}</div>`;
}

function proposalList(R) {
  const list = sameClientCases(R);
  const selected = clientStageDone(R) ? R.caseId : null;
  const done = list.filter((k) => k.status === 'done').length;
  return html`<nav class="workflow-proposal-list" aria-label="해당 고객의 AI 제안 목록">
    <div class="workflow-list-title"><b>AI PB가 찾은 안건 <strong>${list.length}건</strong></b><p>고객 데이터와 상담 기록을 분석했어요.</p></div>
    <div class="workflow-progress"><span>전체 <b>${list.length}</b></span><span>미평가 <b>${list.length - done}</b></span><span>완료 <b>${done}</b></span></div>
    ${!clientStageDone(R) ? html`<div class="workflow-list-locked">고객 상황 평가가 완료되면 제안서가 펼쳐집니다.</div>` : ''}
    <div class="workflow-items">${list.map((k) => html`<button type="button" class="workflow-item ${selected === k.id ? 'selected' : ''} ${!clientStageDone(R) ? 'locked' : ''}" data-act="client-proposal-pick" data-case-id="${k.id}" aria-pressed="${String(selected === k.id)}" aria-disabled="${String(!clientStageDone(R))}">
      <span class="wk-item-row"><span class="wk-category">${k.categoryLabel || 'AI 감지'}</span><span class="wk-status ${k.status === 'done' ? 'done' : ''}">${statusTextOfCase(k)}</span></span>
      <span class="wk-title">${k.title}</span>
    </button>`)}</div>
  </nav>`;
}

function proposalWorkspace(R) {
  return html`<div class="proposal-workspace" aria-label="제안 목록 및 상세">${proposalList(R)}${clientStageDone(R) ? html`<div id="prop-slot" style="display:contents">${sideProposal(R)}</div>` : ''}</div>`;
}

function clientReviewPanel(R) {
  const x = clientCheckOf(R);
  const n = clientReviewCount(x);
  const editing = !!(x.editing && x.done);
  const done = clientStageDone(R) && !editing;
  const seg = (act, opts, sel) => opts.map(([value, label]) => html`<button type="button" id="${act}-${value}" data-act="${act}" data-v="${value}" aria-pressed="${String(sel === value)}" ${attr(done, 'disabled')}>${label}</button>`);
  return html`<aside id="eval-panel" class="card panel client-review-eval" aria-label="고객 분석 평가서">
    <div class="panel-body" id="panel-body"><div class="sec step1">
      <fieldset class="fs cq"><legend><span class="cq-q">1. 고객의 정보가 실제와 일치하나요?</span><span class="cq-tag req">필수</span></legend>
        <div class="seg cols3" role="group" aria-label="고객 정보 일치 여부">${seg('client-sit', SIT, x.sit)}</div>
        ${areaNoteHelp('정보가 정확하지 않다면 해당 부분을 지정해 주세요.', x.sit && x.sit !== 'ok', done, 'customer', true)}
      </fieldset>
      <fieldset class="fs cq"><legend><span class="cq-q">2. AI가 정리한 내용이 고객을 이해하고 관리하는데 충분한가요?</span><span class="cq-tag req">필수</span></legend>
        <div class="seg cols3" role="group" aria-label="정리 내용 충분성">${seg('client-enough', ENOUGH, x.enough)}</div>
      </fieldset>
      <fieldset class="fs cq"><legend><span class="cq-q">3. 고객의 상황, 관심, 우려 등을 제대로 파악했나요?</span><span class="cq-tag req">필수</span></legend>
        <div class="seg cols3" role="group" aria-label="고객 상황 파악 정확도">${seg('client-grasp', SIT, x.grasp)}</div>
        ${areaNoteHelp('정보가 정확하지 않다면 해당 부분을 지정해 주세요.', x.grasp && x.grasp !== 'ok', done, 'customer', true)}
      </fieldset>
      <fieldset class="fs cq"><legend><span class="cq-q">4. AI가 놓친 이슈나 정보가 있다면 자유롭게 작성해 주세요.</span><span class="cq-tag opt">선택</span></legend>
        <textarea class="textarea" ${attr(done, 'disabled')} id="client-miss" data-client-input="miss" rows="3" aria-label="AI가 놓친 이슈나 정보" placeholder="예: 상담 시 별도로 확인한 자금 사용 계획">${x.miss}</textarea>
      </fieldset>
      <fieldset class="fs cq"><legend><span class="cq-q">5. 추가로 의견 남기고 싶은 부분이 있다면 해당 부분을 지정해주세요.</span><span class="cq-tag opt">선택</span></legend>
        ${areaNoteHelp('정보가 정확하지 않다면 해당 부분을 지정해 주세요.', false, done, 'customer', true)}
      </fieldset>
    </div></div>
    <div class="panel-foot">${editing ? html`<button type="button" class="submit" id="complete-client" data-act="client-review-save" aria-disabled="${String(n !== 3)}">수정 완료 <span class="cnt">(${n}/3)</span></button>` : done ? (x.done ? html`<button type="button" class="submit client-edit-btn" data-act="client-review-edit">평가 수정 <svg class="ic-edit" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M13.6 3.2a1.8 1.8 0 0 1 2.5 0l.7.7a1.8 1.8 0 0 1 0 2.5L7.4 15.8l-3.6.9.9-3.6 8.9-9.9Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 5l3 3" stroke="currentColor" stroke-width="1.6"/></svg></button>` : html`<button type="button" class="submit" disabled>✓ 고객 상황 평가 완료</button>`) : html`<button type="button" class="submit" id="complete-client" data-act="client-review-done" aria-disabled="${String(n !== 3)}">평가 완료 <span class="cnt">(${n}/3)</span></button>`}
      ${editing || done ? html`<p class="foot-note">${editing ? '수정한 내용은 수정 완료를 눌러야 저장됩니다.' : '평가를 마쳤어요. 고칠 내용이 있으면 평가 수정을 눌러 주세요.'}</p>` : ''}</div>
  </aside>`;
}

export function renderReview() {
  const R = S.R;
  const reviewed = clientStageDone(R);
  if (!reviewed) R.workflowMode = 'customer';
  const showClient = R.workflowMode === 'customer' || !reviewed;
  const foldable = !showClient && reviewed && !clientCheckOf(R).editing;
  const folded = foldable && !CLIENT_BOX_OPEN;
  const proposals = sameClientCases(R);
  const completed = proposals.filter((k) => k.status === 'done').length;
  R.step = showClient ? 1 : 2;
  page('board', html`
    <header class="unified-review-head review-flow-page-head">
      <div class="meta">
        <h1>${clientEvalVisible(R) ? 'AI가 분석한 고객 내용을 평가해주세요.' : 'AI PB가 찾은 안건과 제안을 평가해주세요.'}</h1>
      </div>
      <div class="top-actions">${reviewProgressBar(R, reviewed, proposals, completed)}<a class="back-list" href="#/board">${ICON.prev}고객 목록</a></div>
    </header>
    <div class="rv-body review-flow-body">
      <div class="review-side-grid ${showClient ? 'is-customer' : 'is-proposal'} ${folded ? 'client-folded' : ''} ${showClient && !reviewed ? 'client-only' : ''}">
        ${folded ? html`<section class="review-side-group is-primary is-folded" aria-label="고객 분석 평가 (접힘)">
          <button type="button" class="client-fold-open" data-act="client-box-toggle" aria-expanded="false" aria-label="고객 분석 평가 펼치기"><span class="arr" aria-hidden="true">»</span><span class="ck" aria-hidden="true">✓</span><span class="v">고객 분석</span></button>
        </section>` : html`
        <section class="review-side-group is-primary" aria-label="고객 분석 평가">
          <div class="review-side-head">
            <div class="left"><span class="step-num ${reviewed ? 'is-done' : 'is-active'}">${reviewed ? '✓' : '1'}</span><h2>고객 분석</h2><span class="hint-pill ${reviewed ? 'is-done' : ''}">${reviewed ? '평가 완료' : '평가 중'}</span></div>
            <div class="right">
              <button class="note-history-btn" type="button" data-act="note-history" data-kind="customer">의견 내역 <span class="note-count" data-note-count="customer">0</span></button>${foldable ? html`<button type="button" class="client-fold-btn" data-act="client-box-toggle" aria-expanded="true" aria-label="고객 분석 평가 접기">접기 «</button>` : ''}
            </div>
          </div>
          <div class="review-side-inner">
            <div class="review-side-customer" aria-label="고객 통합뷰">${sideCustomer(R)}</div>
            ${clientEvalVisible(R) ? html`<div id="customer-evaluation-side" class="review-side-eval" aria-label="고객 분석 평가서">
              <div class="review-flow-panel-slot" id="${showClient ? 'panel-slot' : 'client-panel-slot'}"><div id="customer-eval-content" style="display:contents">${clientReviewPanel(R)}</div></div>
            </div>` : ''}
          </div>
          ${!clientEvalVisible(R) ? html`<div class="review-side-foot"><button type="button" class="submit client-edit-submit" data-act="client-review-edit">수정하기</button></div>` : ''}
        </section>`}
        ${showClient ? (!reviewed ? '' : html`<aside class="review-side-group review-side-proposal-list" aria-label="해당 고객의 안건 목록">
          <div class="review-side-head"><div class="left"><span class="step-num">2</span><h2>안건 목록</h2></div><div class="right"><span class="hint-pill">${proposals.length}건</span></div></div>
          ${proposalList(R)}
        </aside>`) : html`<section class="review-side-group is-proposal" aria-label="AI PB 평가">
          <div class="review-side-head">
            <div class="left"><span class="step-num is-active">2</span><h2>AI PB</h2><span class="hint-pill ${proposals.length && completed === proposals.length ? 'is-done' : ''}">${proposals.length && completed === proposals.length ? '평가 완료' : '평가 중'}</span></div>
            <div class="right"><button class="note-history-btn" type="button" data-act="note-history" data-kind="proposal">의견 내역 <span class="note-count" data-note-count="proposal">0</span></button></div>
          </div>
          <div class="review-side-inner review-side-proposal">
            ${proposalWorkspace(R)}
            <div class="review-side-eval" aria-label="제안서 평가서">
              <div class="review-flow-panel-slot" id="panel-slot"><div id="proposal-eval-content" style="display:contents">${panelHtml(R)}</div></div>
            </div>
          </div>
        </section>`}
      </div>
    </div>`, showClient ? 'page-fixed review review-flow-page review-side-page review-stage-client' : 'page-fixed review review-flow-page review-side-page review-stage-proposal');
  syncPills();
  R.counts = `${p1(R)}|${p2(R)}`;
  initReviewAnnotations();
}

// ---------- 평가서 패널 ----------
function panelHtml(R) {
  if (!clientStageDone(R)) return clientReviewPanel(R);
  R.panelOpen = true;
  if (R.mode === 'chat') {
    return html`<aside id="eval-panel" class="card panel" aria-label="AI와 제안서 고치기">${chatPanel(R)}</aside>`;
  }
  return html`<aside id="eval-panel" class="card panel ${R.submitted ? 'review-completed' : ''}" aria-label="${R.submitted ? '평가 완료된 제안서 읽기 전용' : 'AI 제안서 평가'}">${evalPanel(R)}</aside>`;
}

const btnId = (group, v, i) => (/^[a-z_]+$/i.test(String(v)) ? `${group}-${v}` : `${group}-${i}`);
function segBtns(group, opts, cur, dis) {
  return opts.map(([v, l], i) => html`<button type="button" id="${btnId(group, v, i)}" data-act="${group}" data-v="${v}" aria-pressed="${String(cur === v)}" ${attr(dis, 'disabled')}>${l}</button>`);
}

function evalPanel(R) {
  const f = R.form;
  const dis = R.submitted;
  const n1 = p1(R);
  const n2 = p2(R);
  const step2 = R.step === 2;
  const opts = proposalOptions(R);
  return html`
    <div class="panel-body" id="panel-body">
      ${R.submitted ? html`<div class="review-completed-note" role="status">
        <span class="finished-icon" aria-hidden="true">✓</span>
        <div class="finished-copy"><strong>이미 평가를 완료한 안건입니다</strong>
          <p>제출 당시의 평가 내용을 확인할 수 있습니다. 모든 입력 항목이 잠겨 있어 수정하거나 다시 제출할 수 없습니다.</p>
          ${finishedDateText(R) ? html`<span class="finished-date">${finishedDateText(R)}</span>` : ''}
        </div>
      </div>` : ''}
      ${R.legacySubmit ? html`<p class="help" style="padding:2px 20px 11px;color:#69798A">${R.historyFeedback ? '이전 평가 기록에서 복원된 응답입니다. 당시 저장되지 않은 항목은 기록 없음으로 남겨두었습니다.' : '이전 평가 기록에서 상세 입력값을 확인할 수 없는 항목이 있습니다. PB 의견 비교에서 남긴 의견을 확인해 주세요.'}</p>` : ''}
      <div class="sec step1 pq">
        <fieldset class="fs cq"><legend><span class="cq-q">1. 이 안건, 의미있는 영업 및 고객관리 기회인가요?</span><span class="cq-tag req">필수</span></legend>
          <div class="seg cols4 pq-seg1" role="group" aria-label="영업·고객관리 기회 여부">${segBtns('pq-meaning', MEANING, f.meaning, dis)}</div></fieldset>
        <fieldset class="fs cq"><legend><span class="cq-q">2. 해당 안건은 실제 고객의 상황이나 행동에 기반하고 있나요?</span><span class="cq-tag req">필수</span></legend>
          <div class="seg cols3" role="group" aria-label="실제 상황 기반 여부">${segBtns('pq-basis', SIT, f.basis, dis)}</div></fieldset>
        <fieldset class="fs cq"><legend><span class="cq-q">3. 제안 리스트 중 가장 적합한 제안은 무엇인가요?</span><span class="cq-tag req">필수</span></legend>
          <div class="pick-ai"><span>AI의 선택</span><b>${aiPickOf(R)}</b></div>
          <div class="pick-me"><span class="pick-me-l">${S.me?.name || ''} PB님의 선택</span>
            <div class="seg pq-pick" style="grid-template-columns:repeat(${Math.max(opts.length, 1)},minmax(0,1fr))" role="group" aria-label="PB님의 선택">${segBtns('pq-pick', opts.map((o) => [o.letter, o.letter]), f.pick, dis)}</div></div>
          <textarea class="textarea" rows="2" id="pick-why" data-in="pickWhy" placeholder="선택 근거를 작성해 주세요" aria-label="선택 근거" ${attr(dis, 'disabled')}>${f.pickWhy || ''}</textarea></fieldset>
        <fieldset class="fs cq"><legend><span class="cq-q">4. AI의 최종 제안이 적절/부적절한 이유는 무엇인가요?</span><span class="cq-tag opt">선택</span></legend>
          <textarea class="textarea" rows="3" id="reason" data-in="reason" placeholder="자유롭게 작성해 주세요" aria-label="AI 최종 제안이 적절 또는 부적절한 이유" ${attr(dis, 'disabled')}>${f.reason}</textarea></fieldset>
        <fieldset class="fs cq"><legend><span class="cq-q">5. AI가 생성한 제안들 외에 더 적합한 제안이 있다면 말씀해주세요.</span><span class="cq-tag opt">선택</span></legend>
          <textarea class="textarea" rows="3" id="better" data-in="better" placeholder="자유롭게 작성해 주세요" aria-label="더 적합한 제안" ${attr(dis, 'disabled')}>${f.better || ''}</textarea></fieldset>
        <fieldset class="fs cq"><legend><span class="cq-q">6. 추가로 의견 남기고 싶은 부분이 있다면 해당 부분을 지정해주세요.</span><span class="cq-tag opt">선택</span></legend>
          ${areaNoteHelp('정보가 정확하지 않다면 해당 부분을 지정해 주세요.', false, false, 'proposal', true)}</fieldset>
      </div>
    </div>
    <div class="panel-foot">
      ${R.submitted
        ? html`<div class="review-finished-foot">
            <button type="button" class="submit review-finished-submit" disabled aria-disabled="true">✓ 평가 완료 · 제출됨</button>
            <button type="button" class="btn sm outline" id="chat-btn" data-act="open-chat" style="width:100%;justify-content:center">${ICON.chat} AI와 제안서 고치기</button>
            <a href="#/compare/${encodeURIComponent(R.caseId)}">PB 의견 비교에서 평가 기록 자세히 보기</a>
          </div>`
        : !step2
          ? html`<button type="button" class="submit" id="next-btn" data-act="next-step" aria-disabled="${String(n1 !== 4)}">다음: AI 제안서 평가 <span class="cnt" id="next-cnt">(${n1}/4)</span> →</button>`
          : html`<button type="button" class="submit" id="submit-btn" data-act="submit" aria-disabled="${String(n2 !== 3)}">평가 제출 <span class="cnt" id="submit-cnt">(${n2}/3)</span></button>`}
      <p class="foot-note">${R.submitted ? '제출이 완료되어 수정이나 재제출은 할 수 없습니다.' : '평가 내용을 확인한 뒤 제출해 주세요.'}</p>
    </div>`;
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

function refreshReviewProgress() {
  const R = S.R;
  const el = document.querySelector('.review-progress');
  if (!R || !el) return;
  const ps = sameClientCases(R);
  el.outerHTML = reviewProgressBar(R, clientStageDone(R), ps, ps.filter((k) => k.status === 'done').length).s;
}
function clientRerender() {
  const x = S.R && clientCheckOf(S.R);
  if (x && x.editing) renderReview();
  else { rerenderPanel(); refreshReviewProgress(); }
}
function rerenderPanel() {
  const R = S.R;
  const slot = document.getElementById('panel-slot');
  if (!R || !slot) return;
  const body = document.getElementById('panel-body') || document.getElementById('chat-log');
  const scroll = body?.scrollTop;
  const fid = document.activeElement?.id;
  const ae = document.activeElement;
  const sel = ae && 'selectionStart' in ae ? [ae.selectionStart, ae.selectionEnd] : null;
  slot.innerHTML = ((R.workflowMode === 'customer' || !clientStageDone(R)) ? clientReviewPanel(R) : panelHtml(R)).s;
  const nb = document.getElementById('panel-body') || document.getElementById('chat-log');
  if (nb && scroll != null && nb.id === body?.id) nb.scrollTop = scroll;
  if (fid) {
    const ne = document.getElementById(fid);
    ne?.focus({ preventScroll: true });
    if (ne && sel) { try { ne.setSelectionRange(sel[0], sel[1]); } catch { /* 선택 불가 요소 */ } }
  }
  refreshStatus();
  syncPills();
  R.counts = `${p1(R)}|${p2(R)}`;
}
function syncPills() {
  const R = S.R;
  if (!R) return;
  const a = document.getElementById('pill-sit');
  const b = document.getElementById('pill-prop');
  const live = !R.submitted && R.mode !== 'chat';
  if (a) { a.classList.toggle('on', live && R.step === 1); a.textContent = live && R.step === 1 ? '고객 상황 · 평가 중' : '고객 상황'; }
  if (b) { b.classList.toggle('on', live && R.step === 2); b.textContent = live && R.step === 2 ? 'AI 제안서 · 평가 중' : 'AI 제안서'; }
}
function rerenderProposal() {
  const slot = document.getElementById('prop-slot');
  if (!slot) return;
  const doc = document.querySelector('.proposal-pane');
  const st = doc?.scrollTop;
  slot.innerHTML = sideProposal(S.R).s;
  if (st != null) document.querySelector('.proposal-pane').scrollTop = st;
  initReviewAnnotations();
}
function refreshStatus() {
  const el = document.getElementById('rv-status');
  if (el) el.outerHTML = statusBadge(S.R).s;
}
function refreshLive() {
  const R = S.R;
  if (!R) return;
  if (R.mode !== 'chat' && R.counts !== `${p1(R)}|${p2(R)}`) { rerenderPanel(); return; }
  const pv = document.getElementById('rule-preview');
  if (pv) pv.textContent = T(ruleText(R.form.rule));
  const add = document.getElementById('add-rule');
  if (add) add.setAttribute('aria-disabled', String(!ruleReady(R.form.rule) || R.submitted));
  const send = document.getElementById('send-btn');
  if (send) send.setAttribute('aria-disabled', String(!R.chatDraft.trim() || R.sending));
  refreshStatus();
}

// ---------- 임시 저장 · 제출 · AI 수정 대화 ----------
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
  if (S.R && autoOpen(S.R)) redraw = true;
  if (redraw) rerenderPanel();
  else refreshLive();
  scheduleSave();
};

async function submitEval() {
  const R = S.R;
  if (R.submitted) return;
  if (!clientStageDone(R) || p2(R) !== 3) {
    toast('필수 항목 3개를 먼저 완료해 주세요.');
    return;
  }
  const f = R.form;
  const ths = thresholdsOf(R);
  const cx = clientCheckOf(R);
  const res = await api(`/api/v3/sessions/${R.d.session.id}/submit`, {
    priority: f.prio, triggerView: f.alert,
    thresholdViews: Object.fromEntries(ths.map((t) => [t.id, { dir: f.th[t.id].dir, value: f.th[t.id].value }])),
    scores: f.scores, comment: f.reason,
    marketRules: f.rules.map((x) => ({ indicator: x.ind, threshold: x.val, direction: x.dir, product: x.prod, action: x.act, reason: x.why })),
    preferredAction: f.action, execution: f.exec, timing: f.timing, activityDelta: f.act, boldnessDelta: f.bold,
    rejected: f.rejected, missing: f.missing, principle: f.principle, form: f,
    proposalCheck: { meaning: f.meaning, basis: f.basis, aiPick: aiPickOf(R), pick: f.pick, pickWhy: f.pickWhy, reason: f.reason, better: f.better },
    situationCheck: { accuracy: cx.sit, enough: cx.enough, grasp: cx.grasp, where: cx.where, type: cx.type, fix: cx.fix, judge: cx.judge, judgeFix: cx.judgeFix, miss: cx.miss },
    annotations: [...activeNotes('customer'), ...activeNotes('proposal')],
  });
  clearTimeout(saveTimer);
  savePending = null;
  R.submitted = true;
  R.status = 'done';
  R.d.responders += 1;
  const k = S.board?.cases.find((x) => x.id === R.caseId);
  if (k) Object.assign(k, { status: 'done', drafting: false });
  R.step = 2;
  renderReview();
  toast(res.autoLearned?.length
    ? `제안 평가를 제출했고 PB 취향 ${res.autoLearned.length}건을 자동 반영했어요.`
    : '제안 평가를 제출했습니다. 다음 제안도 목록에서 선택할 수 있습니다.');
}

const scrollChat = () => {
  const log = document.getElementById('chat-log');
  if (log) log.scrollTop = log.scrollHeight;
};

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
    R.proposal = r.proposal;
    R.rev = r.revision;
    rerenderProposal();
    if (r.autoLearned?.length) toast(`PB 취향 ${r.autoLearned.length}건이 자동 반영되었어요.`);
  } catch (e) {
    R.log.push({ who: 'ai', text: `제안서를 고치지 못했어요: ${e.message}` });
  } finally {
    R.sending = false;
    rerenderPanel();
    scrollChat();
    document.getElementById('chat-draft')?.focus();
  }
}

export function handleClientInput(cinput) {
  if (!cinput || !S.R || (clientStageDone(S.R) && !clientCheckOf(S.R).editing)) return false;
  const x = clientCheckOf(S.R);
  const n = clientReviewCount(x);
  x[cinput.dataset.clientInput] = cinput.value;
  clientCheckSave();
  if (clientReviewCount(x) !== n) {
    if (x.editing) {
      const m = clientReviewCount(x);
      const bt = document.getElementById('complete-client');
      if (bt) {
        bt.setAttribute('aria-disabled', String(m !== 3));
        const c = bt.querySelector('.cnt');
        if (c) c.textContent = `(${m}/3)`;
      }
    } else {
      rerenderPanel();
      refreshReviewProgress();
    }
  }
  return true;
}

// ---------- 터치·드래그·키보드 이벤트 ----------
document.addEventListener('touchstart', (e) => {
  if (!S.R || !(commentMode.customer || commentMode.proposal) || e.touches.length !== 1) return;
  const pane = e.target.closest?.('.customer-pane,.proposal-pane');
  const kind = pane?.matches('.customer-pane') ? 'customer' : pane?.matches('.proposal-pane') ? 'proposal' : null;
  if (!kind || !commentMode[kind]) return;
  noteTouchSelecting = true;
  noteTouchSince = Date.now();
  stopTouchNoteQueue();
}, { passive: true, capture: true });

document.addEventListener('touchend', () => {
  if (!noteTouchSelecting) return;
  noteTouchSelecting = false;
  noteLastTouchEnd = Date.now();
  queueTouchNoteFromSelection(480);
}, { passive: true, capture: true });

document.addEventListener('touchcancel', () => {
  noteTouchSelecting = false;
  stopTouchNoteQueue();
}, { passive: true, capture: true });

document.addEventListener('selectionchange', () => {
  if (!S.R || !(commentMode.customer || commentMode.proposal) || Date.now() - noteTouchSince > 12000 || document.getElementById('note-popover')) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return;
  const rg = sel.getRangeAt(0);
  const region = selectionTargetRegion(rg.startContainer);
  const pane = region?.closest('.customer-pane,.proposal-pane');
  const kind = pane?.matches('.customer-pane') ? 'customer' : pane?.matches('.proposal-pane') ? 'proposal' : null;
  if (!kind || !commentMode[kind]) return;
  queueTouchNoteFromSelection(noteTouchSelecting ? 950 : 650);
});

document.addEventListener('mouseup', (e) => {
  if (Date.now() - noteLastTouchEnd < 1400) return;
  if (e.button !== 0) return;
  if (!commentMode.customer && !commentMode.proposal) return;
  if (e.target.closest?.('button,a,textarea,input,select,[data-annotation-ui]')) return;
  maybeOpenNoteFromSelection(e);
});

document.addEventListener('click', (e) => {
  const mark = e.target.closest?.('mark.annotation-mark');
  if (!mark || window.getSelection()?.toString().trim()) return;
  const note = notesRead().find((n) => n.id === mark.dataset.noteId);
  if (note) drawNoteDrawer(note.kind);
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('mark.annotation-mark') && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    const note = notesRead().find((n) => n.id === e.target.dataset.noteId);
    if (note) drawNoteDrawer(note.kind);
  }
  if (e.key === 'Escape' && areaMode) cancelAreaMode();
  else if (e.key === 'Escape' && document.getElementById('note-popover')) removeNotePopover();
  else if (e.key === 'Escape' && document.getElementById('note-drawer')) closeNoteDrawer();

  const tab = e.target.closest?.('.customer-tab-nav [role="tab"]');
  if (tab && ['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const tabs = [...tab.closest('.customer-tab-nav').querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(tab);
    const target = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    switchClientTab(tabs[target].dataset.clientView, true);
  }
});

document.addEventListener('toggle', (e) => {
  if (e.target?.matches?.('.proposal-pane details[data-merge-details]')) {
    mergeOpenDetails[e.target.dataset.mergeDetails] = e.target.open;
  }
}, true);

// ---------- 액션 · 입력 · 변경 핸들러 등록 ----------
registerActions({
  'family-select'(el) {
    if (!S.R) return;
    const key = reviewClientKey(S.R);
    const people = reviewStory(S.R).family;
    const member = people.find((m) => m.memberKey === el.dataset.familyMember);
    if (!member) return;
    familyMemberSelected[key] = member.memberKey;
    const graph = el.closest('.family-graph');
    graph?.querySelectorAll('.family-person').forEach((btn) => {
      const active = btn.dataset.familyMember === member.memberKey;
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const detail = document.getElementById('family-member-detail');
    if (detail) detail.innerHTML = familyDetailHtml(member).s;
  },
  'client-tab'(el) { switchClientTab(el.dataset.clientView); },
  'src-toggle'(el) {
    const k = el.dataset.v;
    const pop = document.getElementById(`src-pop-${k}`);
    if (!pop) return;
    const open = pop.hidden;
    document.querySelectorAll('.src-pop').forEach((p) => { p.hidden = true; });
    document.querySelectorAll('.src-info').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    if (open) {
      pop.hidden = false;
      pop.parentElement.querySelector('.src-info')?.setAttribute('aria-expanded', 'true');
    }
  },
  'pp-toggle'(el) {
    const R = S.R;
    if (!R) return;
    const id = el.dataset.v;
    mergeSelectedAction[R.caseId] = (mergeSelectedAction[R.caseId] === id ? '' : id);
    rerenderProposal();
  },
  'note-mode'(el) {
    const kind = el.dataset.kind;
    if (!['customer', 'proposal'].includes(kind)) return;
    commentMode[kind] = !commentMode[kind];
    stopTouchNoteQueue();
    noteTouchSelecting = false;
    removeNotePopover();
    document.querySelectorAll(`.note-mode-btn[data-kind="${kind}"]`).forEach((b) => b.setAttribute('aria-pressed', String(commentMode[kind])));
    const pane = document.querySelector(kind === 'customer' ? '.customer-pane' : '.proposal-pane');
    pane?.setAttribute('data-touch-comment-enabled', String(commentMode[kind]));
    const hint = pane?.querySelector('.note-annotation-hint');
    if (hint) hint.hidden = !commentMode[kind];
    if (!commentMode[kind]) window.getSelection()?.removeAllRanges();
  },
  async 'client-proposal-pick'(el) {
    if (!S.R || !clientStageDone(S.R)) { toast('고객 상황 평가를 먼저 완료해 주세요.'); return; }
    const id = el.dataset.caseId;
    if (id && id !== S.R.caseId) { await flushDraft(); go(`#/review/${encodeURIComponent(id)}`); }
  },
  'client-sit'(el) { const x = clientCheckOf(S.R); x.sit = (x.sit === el.dataset.v ? null : el.dataset.v); clientCheckSave(); clientRerender(); },
  'client-enough'(el) { const x = clientCheckOf(S.R); x.enough = (x.enough === el.dataset.v ? null : el.dataset.v); clientCheckSave(); clientRerender(); },
  'client-grasp'(el) { const x = clientCheckOf(S.R); x.grasp = (x.grasp === el.dataset.v ? null : el.dataset.v); clientCheckSave(); clientRerender(); },
  'client-box-toggle'() { CLIENT_BOX_OPEN = !CLIENT_BOX_OPEN; renderReview(); },
  'client-review-edit'() { const x = clientCheckOf(S.R); CLIENT_BOX_OPEN = true; x.done = true; x.editing = true; clientCheckSave(); renderReview(); },
  'client-review-save'() {
    const x = clientCheckOf(S.R);
    if (clientReviewCount(x) !== 3) { toast('필수 항목 3개를 먼저 완료해 주세요.'); return; }
    x.editing = false;
    x.editedAt = new Date().toISOString();
    clientCheckSave();
    toast('고객 상황 평가를 수정했어요.');
    renderReview();
  },
  async 'client-review-done'() {
    const R = S.R;
    const x = clientCheckOf(R);
    if (clientReviewCount(x) !== 3) { toast('필수 항목 3개를 먼저 완료해 주세요.'); return; }
    x.done = true;
    x.doneAt = new Date().toISOString();
    clientCheckSave();
    CLIENT_BOX_OPEN = false;
    R.clientPanelOpen = false;
    commentMode = { customer: false, proposal: false };
    const first = sameClientCases(R)[0];
    toast('고객 상황 평가가 완료되어 첫 번째 제안서를 엽니다.');
    if (first && first.id !== R.caseId) { await flushDraft(); go(`#/review/${encodeURIComponent(first.id)}`); return; }
    R.step = 2;
    R.panelOpen = true;
    R.workflowMode = 'proposal';
    renderReview();
  },
  'note-area-open'(el) { const n = notesRead().find((x) => x.id === el.dataset.noteId); if (n) drawNoteDrawer(n.kind); },
  'note-history'(el) { cancelAreaMode(); removeNotePopover(); drawNoteDrawer(el.dataset.kind); },
  'note-delete'(el) { const id = el.dataset.noteId; notesWrite(notesRead().filter((n) => n.id !== id)); initReviewAnnotations(); if (noteDrawerKind) drawNoteDrawer(noteDrawerKind); toast('의견을 삭제했어요.'); },
  'note-tab'(el) { drawNoteDrawer(el.dataset.kind); },
  'note-close-drawer'() { closeNoteDrawer(); },
  'note-cancel'() { removeNotePopover(); },
  'note-send'() { submitSelectedNote(); },
  'note-jump'(el) { focusAnnotationNote(el.dataset.noteId); },
  'pq-meaning'(el) { if (S.R.submitted) return; S.R.form.meaning = S.R.form.meaning === el.dataset.v ? null : el.dataset.v; formChanged(); },
  'pq-basis'(el) { if (S.R.submitted) return; S.R.form.basis = S.R.form.basis === el.dataset.v ? null : el.dataset.v; formChanged(); },
  'pq-pick'(el) { if (S.R.submitted) return; S.R.form.pick = S.R.form.pick === el.dataset.v ? null : el.dataset.v; formChanged(); },
  prio(el) { if (S.R.submitted) return; S.R.form.prio = S.R.form.prio === el.dataset.v ? null : el.dataset.v; formChanged(); },
  alert(el) { if (S.R.submitted) return; S.R.form.alert = S.R.form.alert === el.dataset.v ? null : el.dataset.v; formChanged(); },
  th(el) {
    if (S.R.submitted) return;
    const v = S.R.form.th[el.dataset.id];
    v.dir = Number(el.dataset.v);
    if (v.dir === 0) v.value = '';
    formChanged();
    if (v.dir !== 0) document.getElementById(`thv-${el.dataset.id}`)?.focus();
  },
  submit: () => submitEval(),
  'open-chat'() {
    if (!S.R.submitted) { toast('평가를 제출하면 AI와 제안서를 고칠 수 있어요'); return; }
    S.R.mode = 'chat';
    rerenderPanel();
    syncPills();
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
});

registerInput((key, el) => {
  const R = S.R;
  if (!R) return false;
  if (key === 'referenceMemo') {
    if (R.submitted) return true;
    R.form.referenceMemo = el.value;
    saveReviewReference(R.caseId, el.value);
    scheduleSave();
    return true;
  }
  if (key === 'chat') {
    R.chatDraft = el.value;
    refreshLive();
    return true;
  }
  if (R.submitted) return false;
  const f = R.form;
  if (['reason', 'missing', 'principle', 'sitFix', 'judgeFix', 'pickWhy', 'better'].includes(key)) { f[key] = el.value; formChanged(false); return true; }
  if (key === 'thv') { f.th[el.dataset.id].value = el.value; formChanged(false); return true; }
  if (key === 'r-val') { f.rule.val = el.value; formChanged(false); return true; }
  if (key === 'r-prod') { f.rule.prod = el.value; formChanged(false); return true; }
  if (key === 'r-why') { f.rule.why = el.value; formChanged(false); return true; }
  return false;
});

registerChange((key, el) => {
  if (key === 'reject' && S.R && !S.R.submitted) {
    const set = new Set(S.R.form.rejected);
    if (el.checked) set.add(el.value);
    else set.delete(el.value);
    S.R.form.rejected = [...set];
    formChanged(false);
    return true;
  }
  return false;
});
