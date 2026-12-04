// V3 화면(업무 도구형 UI)을 위한 API. 기존 API·데이터 및 /api/v2/* 호환을 유지하면서 V3 기능을 제공한다.
// - 안건 상태: 미평가 / 평가 완료 두 가지. 안건을 열기만 해서는 바뀌지 않고, 평가를 제출해야 평가 완료가 된다.
// - 작성 중: PB별·안건별 임시 저장(drafts)이 있으면 미평가 목록에 '작성 중'으로 표시한다.
// - 평가서 새 항목: 우선순위 투표(상/중/하), 영역별 별점 4개, 시황별 상품 체크 규칙.
import { now, parse } from './db.js';
import { allFeedback, summarizeScenario } from './analysis.js';
import { ACTIONS } from './engine.js';
import { CATEGORIES, NATURES, EXECUTION_MODES, TIMINGS, TRIGGER_VIEWS } from './cases.js';
import * as G from './guidelines.js';

export const PRIORITIES = ['상', '중', '하'];
export const RULE_INDICATORS = ['코스피', '미국 증시', '기준금리', '원/달러 환율', '유가', '금 시세'];
export const RULE_DIRECTIONS = ['오르면', '내리면', '급변하면'];
export const RULE_ACTIONS = ['보유 고객에게 알림', '비중 점검 제안', '신규 매수 검토', '매도·축소 검토'];
export const V3_SCORE_ITEMS = [
  { id: 'client', label: '고객 판단' },
  { id: 'fit', label: '제안 적합성' },
  { id: 'product', label: '상품 선정' },
  { id: 'risk', label: '리스크·고지' },
];
export const V2_SCORE_ITEMS = V3_SCORE_ITEMS;
// 시황 규칙 섹션을 어느 안건에 보일지는 아직 정하지 않았다. 'market'으로 바꾸면 시장 정보가 있는 안건에만 보인다.
export const MARKET_RULES_SCOPE = () => (process.env.PB_MARKET_RULES_SCOPE === 'market' ? 'market' : 'all');

// 목록·요약 띠에 쓰는 짧은 고객 소개. 시나리오 편집으로 새 고객을 만들면 tagline을 그대로 쓴다.
const CLIENT_LABELS = {
  c01: { short: '예금 만기 앞둔 첫 방문 고객', role: '첫 방문 고객' },
  c02: { short: 'IT 부장, 8개월 뒤 주택 잔금', role: 'IT 부장' },
  c03: { short: '은퇴 교사', role: '은퇴 교사' },
  c04: { short: '고령 고객', role: '은퇴 자영업자' },
  c05: { short: '자영업자', role: '자영업자' },
  c06: { short: '맞벌이 회계사', role: '회계사' },
  c07: { short: '기업 대표', role: '기업 대표' },
  c08: { short: '사회초년생 투자자', role: '게임 개발자' },
};

// 규칙 문장은 AI PB가 공통으로 쓰는 프롬프트 규칙 그대로다. 화면 미리보기와 같은 형식으로 서버에서 다시 만든다.
export const ruleText = ({ indicator, threshold, direction, product, action }) =>
  `${indicator || '[시황]'} ${threshold ? `${threshold} 이상 ` : ''}${direction || '[움직임]'} → ${product || '[상품]'} · ${action || '[할 일]'}`;

// 게임 컨셉 용어를 업무 용어로 바꾼다. 기존 데이터(후보 문구, 대화)에 남아 있는 표현도 V3 화면에서는 보이지 않게 한다.
export const term = (v) => {
  if (typeof v === 'string') return v.replace(/수습 ?PB ?새봄/g, 'AI PB').replace(/수습 ?PB/g, 'AI PB').replace(/새봄/g, 'AI PB');
  if (Array.isArray(v)) return v.map(term);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, term(x)]));
  return v;
};

export function migrateV3(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS drafts (
      pb_id INTEGER NOT NULL REFERENCES pbs(id),
      case_id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (pb_id, case_id)
    );
    CREATE TABLE IF NOT EXISTS market_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      indicator TEXT NOT NULL,
      threshold TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL,
      product TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '후보',
      author_id INTEGER NOT NULL REFERENCES pbs(id),
      agenda_id TEXT NOT NULL,
      feedback_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_market_rules_case ON market_rules(agenda_id);
  `);
  const addCol = (table, col, def) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCol('feedback', 'priority', `TEXT NOT NULL DEFAULT ''`);
  addCol('feedback', 'v2', `TEXT NOT NULL DEFAULT '{}'`);
}

const isFilled = (v) => {
  if (v == null || v === false) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (typeof v === 'number') return true;
  if (Array.isArray(v)) return v.some(isFilled);
  if (typeof v === 'object') return Object.values(v).some(isFilled);
  return !!v;
};

export function registerV3(ctx) {
  const { route, db, HttpError, caseOf, caseScene, sessionView, getSession, normalize, draftFor, openSessionRow, chatTurn, products: productsSrc, markets, clients, caseData: caseDataSrc, canSeeAnswers, isArchived, readJson, learnFromPbFeedback, retrieveMemories, polishProposal, llmEnabled, isPolicyManager = (m) => !!m?.is_admin, getSetting = () => undefined, notifications, campaigns, discussions } = ctx;
  const products = () => (typeof productsSrc === 'function' ? productsSrc() : productsSrc);
  const caseData = () => (typeof caseDataSrc === 'function' ? caseDataSrc() : caseDataSrc);
  migrateV3(db);
  const STRIP = (() => {
    try {
      return readJson('case_strip.json');
    } catch {
      return {};
    }
  })();

  const shortOf = (c) => CLIENT_LABELS[c.id]?.short || c.tagline || '';
  const roleOf = (c) => CLIENT_LABELS[c.id]?.role || c.profile?.job || '';
  const isDone = (pbId, caseId) => !!db.prepare('SELECT 1 FROM feedback WHERE pb_id=? AND case_id=?').get(pbId, caseId);
  const draftOf = (pbId, caseId) => parse(db.prepare('SELECT data FROM drafts WHERE pb_id=? AND case_id=?').get(pbId, caseId)?.data, null);
  const responderCount = (caseId) => db.prepare('SELECT COUNT(DISTINCT pb_id) AS n FROM feedback WHERE case_id=?').get(caseId).n;
  const latestPerPb = (list) => [...new Map(list.map((f) => [f.pbId, f])).values()];

  // 우선순위 투표 집계. 같은 PB가 다시 평가했으면 마지막 표만 센다.
  const priorityVotes = (caseId) => {
    const rows = db.prepare(`SELECT priority, COUNT(*) AS n FROM feedback WHERE case_id=? AND priority!='' AND id IN (SELECT MAX(id) FROM feedback WHERE case_id=? AND priority!='' GROUP BY pb_id) GROUP BY priority`).all(caseId, caseId);
    const out = { 상: 0, 중: 0, 하: 0 };
    for (const r of rows) out[r.priority] = r.n;
    return out;
  };

  const ruleRow = (r) => ({
    id: r.id, indicator: r.indicator, threshold: r.threshold, direction: r.direction, product: r.product, action: r.action, reason: r.reason,
    text: r.text, status: r.status, authorId: r.author_id, authorName: r.author_name, agendaId: r.agenda_id, createdAt: r.created_at,
  });

  const caseClientLabel = (k, cs, ms) => {
    if (k.clientId) {
      const c = cs.find((x) => x.id === k.clientId);
      return c ? `${c.name} · ${shortOf(c)}` : '';
    }
    if (k.targets?.length) return `대상 고객 ${k.targets.length}명`;
    return k.marketId ? ms.find((m) => m.id === k.marketId)?.name || '' : '';
  };

  // ---------- 화면 1: 평가할 안건 ----------
  route('GET', '/api/v3/board', ({ me }) => {
    const cs = clients();
    const ms = markets();
    const latestVer = G.latest(db, 'company').version;
    const myDoneRows = db.prepare('SELECT case_id, company_version, revision_count FROM feedback WHERE pb_id=? ORDER BY id').all(me.id);
    const doneMap = new Map();
    for (const r of myDoneRows) doneMap.set(r.case_id, { version: r.company_version, revisions: r.revision_count || 0 });
    const drafts = new Set(db.prepare('SELECT case_id FROM drafts WHERE pb_id=?').all(me.id).map((r) => r.case_id));
    const groups = {};
    for (const f of allFeedback(db)) (groups[f.caseId] ||= []).push(f);
    const pbCount = (id) => new Set((groups[id] || []).map((f) => f.pbId)).size;
    const activeCampaigns = campaigns ? campaigns.list(me, false) : [];
    const campByCase = new Map();
    for (const cm of activeCampaigns) {
      for (const cid of cm.caseIds) {
        if (!campByCase.has(cid)) campByCase.set(cid, []);
        campByCase.get(cid).push(cm.id);
      }
    }
    const cases = caseData().map((k) => {
      const mine = doneMap.get(k.id);
      const isMine = !!mine;
      const sum = isMine && groups[k.id] ? summarizeScenario(groups[k.id]) : null;
      return {
        id: k.id, title: k.title, desc: k.trigger, category: k.category, categoryLabel: CATEGORIES[k.category], nature: k.nature, natureLabel: NATURES[k.nature],
        ruleIds: k.ruleIds, client: caseClientLabel(k, cs, ms), priority: !!k.featured, drafting: !isMine && drafts.has(k.id),
        status: isMine ? 'done' : 'todo', responders: pbCount(k.id), agree: sum ? Math.round(sum.consensus * 100) : null,
        policyChanged: isMine && mine.version !== latestVer,
        evaluatedVersion: mine?.version || null,
        currentVersion: latestVer,
        revisionCount: mine?.revisions || 0,
        campaignIds: campByCase.get(k.id) || [],
      };
    });
    const archived = db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE case_id LIKE '%:%'`).get().n;
    const unread = notifications ? notifications.listFor(me.id, 1).unreadCount : 0;
    return term({
      me: { name: me.name, role: me.role || 'pb', isAdmin: !!me.is_admin, isPolicy: isPolicyManager(me) },
      categories: Object.fromEntries(Object.entries(CATEGORIES).filter(([c]) => c !== 'Z')),
      cases,
      campaigns: activeCampaigns,
      unreadNotifications: unread,
      companyVersion: latestVer,
      archive: { scenarios: ms.length * cs.length, feedback: archived },
    });
  });

  // ---------- 화면 2: 안건 검토 ----------
  const strip = (k, view) => {
    const c = view.client;
    const facts = [...(STRIP[k.id] || [])];
    if (c && facts.length < 3) {
      const ev = (c.events || []).find((e) => e.type !== 'past');
      if (ev) facts.push(['이벤트', `${ev.when} ${ev.title}`]);
    }
    if (c) {
      const age = c.profile?.age ? `${c.profile.age}세` : c.profile?.ageHint || '';
      return { name: `${c.name} 고객`, desc: [[age, roleOf(c)].filter(Boolean).join(' '), c.riskLabel].filter(Boolean).join(' · '), facts };
    }
    return { name: view.targets?.length ? `대상 고객 ${view.targets.length}명` : '시장 안건', desc: view.market ? view.market.name : '', facts };
  };

  const reviewView = (me, row) => {
    const view = sessionView(row);
    const k = caseOf(row.case_id);
    const fbRow = db.prepare('SELECT * FROM feedback WHERE session_id=?').get(row.id);
    const submitted = row.status === 'submitted';
    const draft = submitted ? null : draftOf(me.id, view.caseId);
    const msgs = db.prepare('SELECT role, text, meta, created_at FROM messages WHERE session_id=? ORDER BY id').all(row.id);
    const revisions = msgs.filter((m) => m.role === 'ai' && parse(m.meta, {}).revised).length;
    const reviseLog = submitted ? msgs.filter((m) => m.role !== 'system' && m.created_at >= row.submitted_at).map((m) => ({ who: m.role === 'pb' ? 'me' : 'ai', text: m.text })) : [];
    const v2 = parse(fbRow?.v2, {});
    const pbVer = G.latest(db, 'pb', me.id);
    const latestCompanyVersion = G.latest(db, 'company').version;
    const revisionsHistory = fbRow
      ? db.prepare('SELECT rev_no, kind, company_version, preferred_action, comment, reason, created_at FROM feedback_revisions WHERE feedback_id=? ORDER BY rev_no DESC').all(fbRow.id).map((r) => ({
          revNo: r.rev_no, kind: r.kind, companyVersion: r.company_version, preferredAction: r.preferred_action,
          preferredActionLabel: ACTIONS[r.preferred_action] || r.preferred_action, comment: r.comment, reason: r.reason, createdAt: r.created_at,
        }))
      : [];
    const pastEvaluations = db.prepare(`SELECT id, company_version, preferred_action, revision_count, created_at FROM feedback WHERE pb_id=? AND case_id=? ORDER BY id DESC`).all(me.id, view.caseId);
    return term({
      session: { id: view.id, status: view.status, caseId: view.caseId, case: view.case, market: view.market, client: view.client, targets: view.targets, baseline: view.baseline, proposal: view.proposal, companyVersion: view.companyVersion, latestCompanyVersion },
      status: submitted ? 'done' : isFilled(draft) ? 'draft' : 'todo',
      draft,
      submittedForm: submitted ? v2.form || null : null,
      feedbackId: fbRow?.id || null,
      revisionCount: fbRow?.revision_count || 0,
      revisionsHistory,
      canReevaluate: submitted && view.companyVersion !== latestCompanyVersion,
      pastEvaluationCount: pastEvaluations.length,
      strip: strip(k, view),
      responders: responderCount(view.caseId),
      revision: revisions + 1,
      reviseLog,
      showMarketRules: (getSetting('market_rules_scope') || MARKET_RULES_SCOPE()) === 'all' || !!k.marketId,
      pbProfile: { version: pbVer?.version || null, count: pbVer?.items?.length || 0 },
    });
  };

  route('POST', '/api/v3/review', async ({ me, body }) => {
    const caseId = String(body.caseId || '');
    const reevaluate = !!body.reevaluate;
    // 이미 제출한 안건은 제출한 세션을 연다. 단, 정책 버전이 변경되어 재평가를 명시 요청한 경우 새 기준안으로 새 세션을 연다.
    const row = await openSessionRow(me, caseId, reevaluate);
    return reviewView(me, row);
  });

  // 내 PB 취향 적용 미리보기: 1차 기준안과 세션 스냅샷을 바꾸지 않고, 개인 기준·교정 기억이 반영된 참고 제안서를 생성한다.
  route('POST', '/api/v3/review/preview', async ({ me, body }) => {
    const k = caseOf(String(body.caseId || ''));
    const { market: m, client: c } = caseScene(k);
    const pbVer = G.latest(db, 'pb', me.id);
    const rules = G.effectiveRules(db, me.id);
    const bias = G.traitBias(rules);
    const memories = retrieveMemories(db, { layer: 'both', pbId: me.id, kase: k, market: m, client: c, limit: 5 });
    const draft = draftFor(k, { rules, traits: { activity: 50 + bias.activity, boldness: 50 + bias.boldness } });
    const proposal = await polishProposal(draft, { market: m, client: c, rules, memories });
    const appliedPbRules = (proposal.citations || []).filter((x) => x.layer === 'pb');
    const appliedMemories = memories.filter((x) => x.layer === 'pb').map((x) => x.lesson);
    return term({
      proposal: normalize(proposal, k),
      pbVersion: pbVer?.version || null,
      pbItemCount: pbVer?.items?.length || 0,
      appliedPbRules,
      appliedMemories,
    });
  });

  route('POST', '/api/v3/drafts/:caseId', ({ me, params, body }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (isDone(me.id, k.id)) return { drafting: false, done: true };
    const data = body.data;
    if (!isFilled(data)) {
      db.prepare('DELETE FROM drafts WHERE pb_id=? AND case_id=?').run(me.id, k.id);
      return { drafting: false };
    }
    const json = JSON.stringify(data);
    if (json.length > 60000) throw new HttpError(413, '임시 저장 내용이 너무 깁니다');
    db.prepare('INSERT OR REPLACE INTO drafts (pb_id, case_id, data, updated_at) VALUES (?,?,?,?)').run(me.id, k.id, json, now());
    return { drafting: true };
  });

  const readRules = (raw) => {
    const list = Array.isArray(raw) ? raw.slice(0, 20) : [];
    return list.map((r) => {
      const rule = {
        indicator: String(r?.indicator || ''), threshold: String(r?.threshold || '').trim().slice(0, 20), direction: String(r?.direction || ''),
        product: String(r?.product || '').trim().slice(0, 100), action: String(r?.action || ''), reason: String(r?.reason || '').trim().slice(0, 300),
      };
      if (!RULE_INDICATORS.includes(rule.indicator) || !RULE_DIRECTIONS.includes(rule.direction) || !RULE_ACTIONS.includes(rule.action) || !rule.product) {
        throw new HttpError(400, '시황 규칙의 시황·움직임·상품·할 일을 모두 채워 주세요');
      }
      return { ...rule, text: ruleText(rule) };
    });
  };

  route('POST', '/api/v3/sessions/:id/submit', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 제출할 수 있습니다');
    const k = caseOf(s.case_id);
    const baseline = normalize(parse(s.baseline), k);
    const final = normalize(parse(s.current), k);
    const pc = body.proposalCheck && typeof body.proposalCheck === 'object' ? body.proposalCheck : null;
    const sc = body.situationCheck && typeof body.situationCheck === 'object' ? body.situationCheck : null;
    const MEANING_SET = new Set(['very', 'some', 'little', 'none']);
    const BASIS_SET = new Set(['ok', 'some', 'many']);

    let priority;
    let triggerView;
    const thresholdViews = {};
    const scores = {};
    let comment;

    if (pc) {
      if (!MEANING_SET.has(pc.meaning)) throw new HttpError(400, '의미있는 영업·고객관리 기회인지 선택해 주세요');
      if (!BASIS_SET.has(pc.basis)) throw new HttpError(400, '실제 고객 상황·행동 기반 여부를 선택해 주세요');
      if (!String(pc.pick || '').trim()) throw new HttpError(400, '가장 적합한 제안을 선택해 주세요');
      priority = PRIORITIES.includes(body.priority) ? body.priority : ({ very: '상', some: '중', little: '하', none: '하' }[pc.meaning] || '중');
      triggerView = TRIGGER_VIEWS[body.triggerView] ? body.triggerView : (pc.meaning === 'none' ? 'noise' : 'right');
      for (const t of baseline.situation?.thresholds || []) {
        const v = body.thresholdViews?.[t.id];
        if (!v || v.dir == null) { thresholdViews[t.id] = { dir: 0, value: null }; continue; }
        const dir = Math.sign(Number(v.dir) || 0);
        const value = dir ? Number(String(v.value ?? '').replace(/[,\s]/g, '')) : null;
        thresholdViews[t.id] = { dir, value: Number.isFinite(value) ? value : null };
      }
      const sitScore = sc?.accuracy === 'ok' ? 5 : sc?.accuracy === 'some' ? 3 : sc?.accuracy === 'many' ? 2 : 4;
      const fitScore = { very: 5, some: 4, little: 2, none: 1 }[pc.meaning] || 3;
      const prodScore = pc.aiPick && pc.pick === pc.aiPick ? 5 : 3;
      const riskScore = pc.basis === 'ok' ? 4 : pc.basis === 'some' ? 3 : 2;
      const fallbackScores = { client: sitScore, fit: fitScore, product: prodScore, risk: riskScore };
      for (const item of V3_SCORE_ITEMS) {
        const v = Number(body.scores?.[item.id]);
        scores[item.id] = Number.isInteger(v) && v >= 1 && v <= 5 ? v : fallbackScores[item.id];
      }
      const rawComment = String(body.comment || pc.reason || pc.pickWhy || pc.better || '').trim();
      comment = (rawComment || `제안 ${pc.pick} 선택`).slice(0, 2000);
    } else {
      if (!PRIORITIES.includes(body.priority)) throw new HttpError(400, '이 안건을 얼마나 우선해서 다뤄야 할지 골라 주세요');
      if (!TRIGGER_VIEWS[body.triggerView]) throw new HttpError(400, '알림 시점이 적절했는지 골라 주세요');
      priority = body.priority;
      triggerView = body.triggerView;
      for (const t of baseline.situation?.thresholds || []) {
        const v = body.thresholdViews?.[t.id];
        if (!v || v.dir == null) throw new HttpError(400, `${t.id} ${t.label} 수치가 적절한지 골라 주세요`);
        const dir = Math.sign(Number(v.dir) || 0);
        let value = null;
        if (dir) {
          value = Number(String(v.value ?? '').replace(/[,\s]/g, ''));
          if (String(v.value ?? '').trim() === '' || !Number.isFinite(value)) throw new HttpError(400, `${t.label} 제안값을 숫자로 적어 주세요`);
        }
        thresholdViews[t.id] = { dir, value };
      }
      for (const item of V3_SCORE_ITEMS) {
        const v = Number(body.scores?.[item.id]);
        if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 별점을 선택해 주세요`);
        scores[item.id] = v;
      }
      comment = String(body.comment || '').trim().slice(0, 2000);
      if (!comment) throw new HttpError(400, '어떤 근거로 평가하셨는지 적어 주세요');
    }
    const rules = readRules(body.marketRules);
    // 3번(내가 제안한다면)은 선택 항목이다. 고르지 않으면 AI PB의 선택에 동의한 것으로 기록하고, 고른 적이 있는지 따로 남긴다.
    const proposalAnswered = { action: !!ACTIONS[body.preferredAction], execution: !!EXECUTION_MODES[body.execution], timing: !!TIMINGS[body.timing] };
    const preferredAction = ACTIONS[body.preferredAction] ? body.preferredAction : (pc?.meaning === 'none' ? 'no_action' : baseline.action);
    const execution = EXECUTION_MODES[body.execution] ? body.execution : baseline.mode || 'confirm';
    const timing = TIMINGS[body.timing] ? body.timing : baseline.timing || 'week';
    const ad = Math.max(-2, Math.min(2, Math.trunc(Number(body.activityDelta) || 0)));
    const bd = Math.max(-2, Math.min(2, Math.trunc(Number(body.boldnessDelta) || 0)));
    const known = new Map([...baseline.components, ...final.components].map((x) => [x.id, x]));
    const rejectedIds = [...new Set(Array.isArray(body.rejected) ? body.rejected : [])].filter((id) => known.has(id));
    const componentsView = { rejected: rejectedIds.map((id) => known.get(id)), missing: String(body.missing || '').trim().slice(0, 500) };
    const removed = rejectedIds.filter((id) => id.startsWith('item:')).map((id) => id.slice(5));
    const form = body.form && typeof body.form === 'object' && JSON.stringify(body.form).length < 60000 ? body.form : null;
    const annotations = Array.isArray(body.annotations) ? body.annotations.slice(0, 50) : undefined;
    const v2 = { version: 3, priority, scores, proposalAnswered, form, ...(pc ? { proposalCheck: pc } : {}), ...(sc ? { situationCheck: sc } : {}), ...(annotations?.length ? { annotations } : {}) };
    const baselineMeta = { mode: baseline.mode, timing: baseline.timing, detector: k.detector || null };
    const ts = now();
    const initialSnap = { priority, triggerView, preferredAction, execution, timing, scores, comment, thresholdViews, ...(pc ? { proposalCheck: pc } : {}) };
    db.exec('BEGIN');
    try {
      const r = db.prepare(`INSERT INTO feedback (session_id, pb_id, market_id, client_id, case_id, company_version, baseline_action, final_action, preferred_action, scores, activity_delta, boldness_delta, removed, added, comment, principle, market_view, trigger_view, threshold_views, components, conflict_choice, execution, timing, baseline_meta, priority, v2, initial_action, initial_snapshot, revision_count, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`).run(s.id, s.pb_id, s.market_id, s.client_id, k.id, s.company_version, baseline.action, final.action, preferredAction, JSON.stringify(scores), ad, bd, JSON.stringify(removed), '[]', comment,
        String(body.principle || '').trim().slice(0, 500), JSON.stringify({ stance: 0, up: [], down: [], reason: '' }), triggerView, JSON.stringify(thresholdViews), JSON.stringify(componentsView), '{}', execution, timing, JSON.stringify(baselineMeta), priority, JSON.stringify(v2), preferredAction, JSON.stringify(initialSnap), ts);
      const fbId = Number(r.lastInsertRowid);
      db.prepare(`INSERT INTO feedback_revisions (feedback_id, pb_id, case_id, rev_no, kind, company_version, preferred_action, scores, comment, reason, payload, created_at)
        VALUES (?,?,?,1,'initial',?,?,?,?,?,?,?)`).run(fbId, me.id, k.id, s.company_version, preferredAction, JSON.stringify(scores), comment, '최초 블라인드 제출', JSON.stringify(initialSnap), ts);
      const insertRule = db.prepare('INSERT INTO market_rules (indicator, threshold, direction, product, action, reason, text, status, author_id, agenda_id, feedback_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const rule of rules) insertRule.run(rule.indicator, rule.threshold, rule.direction, rule.product, rule.action, rule.reason, rule.text, '후보', me.id, k.id, fbId, ts);
      db.prepare(`UPDATE sessions SET status='submitted', submitted_at=? WHERE id=?`).run(ts, s.id);
      db.prepare('DELETE FROM drafts WHERE pb_id=? AND case_id=?').run(me.id, k.id);
      db.exec('COMMIT');
      let autoLearned = [];
      if (llmEnabled()) {
        const { market: m, client: c } = caseScene(k);
        const fbSaved = allFeedback(db, 'WHERE f.id=?', fbId)[0];
        const msgs = db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(s.id);
        const learned = await learnFromPbFeedback({
          db, pbId: me.id, pbName: me.name, kase: k, market: m, client: c,
          baseline, finalProposal: final, feedback: fbSaved, messages: msgs, products: products(), trigger: 'submit',
        });
        autoLearned = learned.learned || [];
      }
      return term({ ok: true, status: 'done', feedbackId: fbId, rules: rules.length, autoLearned });
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  // 이력 보존형 평가 수정(개정): 최초 블라인드 원본(initial_action/initial_snapshot)은 보존하고 개정 이력을 누적한다.
  route('POST', '/api/v3/sessions/:id/amend', ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 수정할 수 있습니다');
    if (s.status !== 'submitted') throw new HttpError(400, '먼저 평가를 제출해 주세요');
    const fb = db.prepare('SELECT * FROM feedback WHERE session_id=?').get(s.id);
    if (!fb) throw new HttpError(404, '제출된 평가 기록을 찾을 수 없습니다');
    const amendReason = String(body.amendReason || '').trim().slice(0, 300);
    if (!amendReason) throw new HttpError(400, '평가를 수정하는 사유를 입력해 주세요');

    const k = caseOf(s.case_id);
    const baseline = normalize(parse(s.baseline), k);
    const final = normalize(parse(s.current), k);
    if (!PRIORITIES.includes(body.priority)) throw new HttpError(400, '안건 우선순위를 골라 주세요');
    if (!TRIGGER_VIEWS[body.triggerView]) throw new HttpError(400, '알림 시점이 적절했는지 골라 주세요');
    const thresholdViews = {};
    for (const t of baseline.situation?.thresholds || []) {
      const v = body.thresholdViews?.[t.id];
      if (!v || v.dir == null) throw new HttpError(400, `${t.id} ${t.label} 수치가 적절한지 골라 주세요`);
      const dir = Math.sign(Number(v.dir) || 0);
      let value = null;
      if (dir) {
        value = Number(String(v.value ?? '').replace(/[,\s]/g, ''));
        if (String(v.value ?? '').trim() === '' || !Number.isFinite(value)) throw new HttpError(400, `${t.label} 제안값을 숫자로 적어 주세요`);
      }
      thresholdViews[t.id] = { dir, value };
    }
    const scores = {};
    for (const item of V3_SCORE_ITEMS) {
      const v = Number(body.scores?.[item.id]);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 별점을 선택해 주세요`);
      scores[item.id] = v;
    }
    const comment = String(body.comment || '').trim().slice(0, 2000);
    if (!comment) throw new HttpError(400, '평가 근거를 적어 주세요');
    const preferredAction = ACTIONS[body.preferredAction] ? body.preferredAction : baseline.action;
    const execution = EXECUTION_MODES[body.execution] ? body.execution : baseline.mode || 'confirm';
    const timing = TIMINGS[body.timing] ? body.timing : baseline.timing || 'week';
    const ad = Math.max(-2, Math.min(2, Math.trunc(Number(body.activityDelta) || 0)));
    const bd = Math.max(-2, Math.min(2, Math.trunc(Number(body.boldnessDelta) || 0)));
    const known = new Map([...baseline.components, ...final.components].map((x) => [x.id, x]));
    const rejectedIds = [...new Set(Array.isArray(body.rejected) ? body.rejected : [])].filter((id) => known.has(id));
    const componentsView = { rejected: rejectedIds.map((id) => known.get(id)), missing: String(body.missing || '').trim().slice(0, 500) };
    const removed = rejectedIds.filter((id) => id.startsWith('item:')).map((id) => id.slice(5));
    const form = body.form && typeof body.form === 'object' && JSON.stringify(body.form).length < 60000 ? body.form : null;
    const proposalAnswered = { action: !!ACTIONS[body.preferredAction], execution: !!EXECUTION_MODES[body.execution], timing: !!TIMINGS[body.timing] };
    const v2 = { version: 2, priority: body.priority, scores, proposalAnswered, form };
    const snap = { priority: body.priority, triggerView: body.triggerView, preferredAction, execution, timing, scores, comment, thresholdViews };
    const ts = now();

    db.exec('BEGIN');
    try {
      // 기존 데이터에 최초 원본이 비어있다면 백필
      const nextRevCount = (fb.revision_count || 0) + 1;
      const initialAction = fb.initial_action || fb.preferred_action;
      const initialSnapshot = fb.initial_snapshot && fb.initial_snapshot !== '{}' ? fb.initial_snapshot : JSON.stringify({ preferredAction: fb.preferred_action, scores: parse(fb.scores, {}), comment: fb.comment, priority: fb.priority });
      if (!db.prepare('SELECT 1 FROM feedback_revisions WHERE feedback_id=? AND rev_no=1').get(fb.id)) {
        db.prepare(`INSERT INTO feedback_revisions (feedback_id, pb_id, case_id, rev_no, kind, company_version, preferred_action, scores, comment, reason, payload, created_at)
          VALUES (?,?,?,1,'initial',?,?,?,?,?,?,?)`).run(fb.id, fb.pb_id, fb.case_id, fb.company_version, initialAction, fb.scores, fb.comment, '최초 블라인드 제출', initialSnapshot, fb.created_at);
      }
      db.prepare(`INSERT INTO feedback_revisions (feedback_id, pb_id, case_id, rev_no, kind, company_version, preferred_action, scores, comment, reason, payload, created_at)
        VALUES (?,?,?,?,'amend',?,?,?,?,?,?,?)`).run(fb.id, me.id, k.id, nextRevCount + 1, fb.company_version, preferredAction, JSON.stringify(scores), comment, amendReason, JSON.stringify(snap), ts);
      db.prepare(`UPDATE feedback SET preferred_action=?, scores=?, activity_delta=?, boldness_delta=?, removed=?, comment=?, principle=?, trigger_view=?, threshold_views=?, components=?, execution=?, timing=?, priority=?, v2=?, initial_action=?, initial_snapshot=?, revision_count=?, updated_at=? WHERE id=?`)
        .run(preferredAction, JSON.stringify(scores), ad, bd, JSON.stringify(removed), comment, String(body.principle || '').trim().slice(0, 500), body.triggerView, JSON.stringify(thresholdViews), JSON.stringify(componentsView), execution, timing, body.priority, JSON.stringify(v2), initialAction, initialSnapshot, nextRevCount, ts, fb.id);
      db.exec('COMMIT');
      return term({ ok: true, feedbackId: fb.id, revisionCount: nextRevCount, initialAction, latestAction: preferredAction });
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  const computeDiff = (before, after) => {
    const out = [];
    if (before.action !== after.action) out.push({ field: '제안 형태', before: ACTIONS[before.action] || before.action, after: ACTIONS[after.action] || after.action });
    if (before.timing !== after.timing) out.push({ field: '연락 시점', before: TIMINGS[before.timing] || before.timing, after: TIMINGS[after.timing] || after.timing });
    if (before.mode !== after.mode) out.push({ field: '처리 방식', before: EXECUTION_MODES[before.mode] || before.mode, after: EXECUTION_MODES[after.mode] || after.mode });
    const listDiff = (label, a = [], b = [], key = (x) => x.text || x.name) => {
      const sa = new Set(a.map(key));
      const sb = new Set(b.map(key));
      for (const x of sb) if (!sa.has(x)) out.push({ field: `${label} 추가`, before: '', after: x });
      for (const x of sa) if (!sb.has(x)) out.push({ field: `${label} 제거`, before: x, after: '' });
    };
    listDiff('상품', before.items, after.items, (x) => x.name);
    listDiff('질문', before.questions, after.questions);
    listDiff('할 일', before.todos, after.todos);
    listDiff('보류', before.holds, after.holds);
    listDiff('포인트', before.points, after.points);
    return out;
  };

  // 평가를 제출한 뒤에만 AI와 대화하며 제안서를 고친다. 고친 제안은 세션의 최종안(정답 데이터)으로 남는다.
  route('POST', '/api/v3/sessions/:id/revise', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 고칠 수 있습니다');
    if (s.status !== 'submitted') throw new HttpError(400, '평가를 제출한 뒤 제안서를 고칠 수 있어요');
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, '내용을 입력해 주세요');
    const k = caseOf(s.case_id);
    const before = normalize(parse(s.current), k);
    const r = await chatTurn(s, text);
    const after = normalize(r.proposal, k);
    const diff = computeDiff(before, after);
    db.prepare('UPDATE feedback SET final_action=? WHERE session_id=?').run(after.action, s.id);
    const revisions = db.prepare(`SELECT meta FROM messages WHERE session_id=? AND role='ai'`).all(s.id).filter((m) => parse(m.meta, {}).revised).length;
    return term({ reply: r.reply, revised: r.revised, proposal: after, diff, revision: revisions + 1, autoLearned: r.autoLearned || [], blocked: r.blocked || [] });
  });

  // ---------- 화면 3: PB 의견 비교 ----------
  route('GET', '/api/v3/compare', ({ me }) => {
    const fb = allFeedback(db).filter((f) => !isArchived(f.caseId));
    const groups = {};
    for (const f of fb) (groups[f.caseId] ||= []).push(f);
    const activeCases = caseData();
    const rows = activeCases.filter((k) => groups[k.id]).map((k) => {
      const list = latestPerPb(groups[k.id]);
      const sum = summarizeScenario(list);
      const open = canSeeAnswers(me, k.id);
      return {
        id: k.id, title: k.title, category: k.category, categoryLabel: CATEGORIES[k.category], pbs: list.length, open,
        agree: open ? Math.round(sum.consensus * 100) : null, major: open ? ACTIONS[sum.topAction] || sum.topAction : null,
        split: list.length >= 2 && sum.consensus < 0.8,
      };
    });
    rows.sort((a, b) => Number(b.open) - Number(a.open) || b.pbs - a.pbs);
    return term({
      summary: { withResponses: rows.length, total: activeCases.length, feedback: fb.length, pbs: new Set(fb.map((f) => f.pbId)).size, split: rows.filter((r) => r.split).length },
      rows: rows.map(({ split, ...r }) => r),
      noResponse: activeCases.length - rows.length,
    });
  });

  route('GET', '/api/v3/compare/:id/extras', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 다른 PB의 의견을 볼 수 있습니다');
    const masked = discussions?.shouldMask ? discussions.shouldMask(me, k.id) : false;
    const rules = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id WHERE r.agenda_id=? ORDER BY r.id`).all(k.id).map((r) => {
      const rr = ruleRow(r);
      if (masked && r.author_id !== me.id) rr.authorName = '익명 PB';
      return rr;
    });
    const v2 = db.prepare(`SELECT f.id, f.priority, f.v2, f.initial_action, f.revision_count FROM feedback f WHERE f.case_id=?`).all(k.id).map((r) => ({ id: r.id, priority: r.priority, initialAction: r.initial_action || null, revisionCount: r.revision_count || 0, ...parse(r.v2, {}), form: undefined }));
    return term({ priority: priorityVotes(k.id), rules, feedback: v2 });
  });

  // 안건별 우선순위 집계. 이 집계로 안건 순서를 정하는 화면은 다음 단계에서 만든다.
  route('GET', '/api/v3/priority', ({ me }) => {
    if (!isPolicyManager(me)) throw new HttpError(403, '정책관리자 이상만 볼 수 있습니다');
    return caseData().map((k) => ({ id: k.id, title: k.title, votes: priorityVotes(k.id) })).filter((x) => x.votes.상 + x.votes.중 + x.votes.하 > 0);
  });

  route('GET', '/api/v3/priority/:id', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 볼 수 있습니다');
    return { id: k.id, votes: priorityVotes(k.id) };
  });

  // 시황별 상품 체크 규칙. 정책관리자 이상은 전체를, PB는 자기가 만든 규칙을 본다.
  route('GET', '/api/v3/market-rules', ({ me }) => {
    const canAll = isPolicyManager(me);
    const rows = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id ${canAll ? '' : 'WHERE r.author_id=?'} ORDER BY r.id DESC`).all(...(canAll ? [] : [me.id]));
    return rows.map(ruleRow);
  });

  return { caseScene };
}

export { registerV3 as registerV2, migrateV3 as migrateV2 };
