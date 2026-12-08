// V2 화면(업무 도구형 UI)을 위한 API. 기존 API·데이터는 그대로 두고, V2에 필요한 것만 더한다.
// - 안건 상태: 미평가 / 평가 완료 두 가지. 안건을 열기만 해서는 바뀌지 않고, 평가를 제출해야 평가 완료가 된다.
// - 작성 중: PB별·안건별 임시 저장(drafts)이 있으면 미평가 목록에 '작성 중'으로 표시한다.
// - 평가서 새 항목: 우선순위 투표(상/중/하), 영역별 별점 4개, 시황별 상품 체크 규칙.
import { now, parse } from './db.js';
import { allFeedback, summarizeScenario, listCandidates } from './analysis.js';
import { computeMetrics, judgeChange, targetCases } from './agent/replay.js';
import { recentAgentRuns } from './agent/memory.js';
import { ACTIONS } from './engine.js';
import { CATEGORIES, NATURES, EXECUTION_MODES, TIMINGS, TRIGGER_VIEWS, CONFLICTS } from './cases.js';
import * as G from './guidelines.js';

export const PRIORITIES = ['상', '중', '하'];
export const RULE_INDICATORS = ['코스피', '미국 증시', '기준금리', '원/달러 환율', '유가', '금 시세'];
export const RULE_DIRECTIONS = ['오르면', '내리면', '급변하면'];
export const RULE_ACTIONS = ['보유 고객에게 알림', '비중 점검 제안', '신규 매수 검토', '매도·축소 검토'];
export const V2_SCORE_ITEMS = [
  { id: 'client', label: '고객 판단' },
  { id: 'fit', label: '제안 적합성' },
  { id: 'product', label: '상품 선정' },
  { id: 'risk', label: '리스크·고지' },
];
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

// 게임 컨셉 용어를 업무 용어로 바꾼다. 기존 데이터(후보 문구, 대화)에 남아 있는 표현도 V2 화면에서는 보이지 않게 한다.
export const term = (v) => {
  if (typeof v === 'string') return v.replace(/수습 ?PB ?새봄/g, 'AI PB').replace(/수습 ?PB/g, 'AI PB').replace(/새봄/g, 'AI PB');
  if (Array.isArray(v)) return v.map(term);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, term(x)]));
  return v;
};

export function migrateV2(db) {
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

// 제안서 두 개를 항목별로 비교한다. 화면에서 '바뀌기 전 → 바뀐 뒤'를 나란히 보여 주는 데 쓴다.
const CMP_FIELDS = [
  ['action', '제안 형태', (v) => ACTIONS[v] || v],
  ['timing', '연락 시점', (v) => TIMINGS[v] || v],
  ['mode', '처리 방식', (v) => EXECUTION_MODES[v] || v],
];
const CMP_LISTS = [
  ['alerts', '주의할 점', (x) => x.text],
  ['questions', '고객에게 먼저 여쭐 것', (x) => x.text],
  ['items', '추천 상품', (x) => (x.weightText ? `${x.name} (${x.weightText})` : x.name)],
  ['todos', '할 일', (x) => x.text],
  ['holds', '보류할 것', (x) => x.text],
  ['points', '상담 포인트', (x) => x.text],
];
export function compareProposals(a, b) {
  const fields = CMP_FIELDS.map(([key, label, f]) => ({ key, label, from: f(a[key]), to: f(b[key]), changed: a[key] !== b[key] }));
  const firedA = a.situation?.fired !== false;
  const firedB = b.situation?.fired !== false;
  if (firedA !== firedB) fields.unshift({ key: 'fired', label: '알림 발동', from: firedA ? '알림' : '알리지 않음', to: firedB ? '알림' : '알리지 않음', changed: true });
  const lists = CMP_LISTS.map(([key, label, f]) => {
    const A = (a[key] || []).map(f).filter(Boolean);
    const B = (b[key] || []).map(f).filter(Boolean);
    const sa = new Set(A);
    const sb = new Set(B);
    const rows = [...B.map((t) => ({ text: t, st: sa.has(t) ? 'same' : 'added' })), ...A.filter((t) => !sb.has(t)).map((t) => ({ text: t, st: 'removed' }))];
    return { key, label, rows, changed: rows.some((r) => r.st !== 'same') };
  }).filter((l) => l.rows.length);
  const lines = [
    ...fields.filter((x) => x.changed).map((x) => `${x.label}: ${x.from} → ${x.to}`),
    ...lists.flatMap((l) => l.rows.filter((r) => r.st !== 'same').map((r) => `${l.label} ${r.st === 'added' ? '추가' : '빠짐'}: ${r.text}`)),
  ];
  return { fields, lists, lines, changed: lines.length > 0 };
}

// 사전 점검: 상충 피드백, 다른 개선안·현행 기준과의 충돌, 보호 방침 완화, 다른 안건 영향.
const ruleKey = (r) => {
  const tgt = r.param || r.conflict || r.productId || r.tag || r.component || '';
  const dims = ['traitShift', 'marketView', 'traitBias'].includes(r.type) ? Object.keys(r).filter((k) => !['type', 'when'].includes(k)).sort().join(',') : '';
  return `${r.type}|${JSON.stringify(r.when || {})}|${tgt}|${dims}`;
};
const ruleVal = (r) => JSON.stringify(r);
// 다른 안건 변경 결과를 PB 평가와 비교한 판정의 풀이
const SIDE_DESC = [['improve', 'PB 평가에 더 맞게 바뀜'], ['regress', 'PB 평가와 반대로 바뀜(회귀 위험)'], ['mixed', '맞는 부분과 어긋나는 부분이 섞임'], ['neutral', 'PB 평가로 좋고 나쁨을 가리기 어려움'], ['unrated', 'PB 평가가 없어 좋고 나쁨을 판단할 근거 없음']];
export function preReviewChecks(cands, { feedback, companyItems }) {
  const byCase = new Map();
  for (const f of feedback) {
    if (!byCase.has(f.caseId)) byCase.set(f.caseId, new Map());
    byCase.get(f.caseId).set(f.pbId, f);
  }
  const pendingByKey = new Map();
  for (const c of cands) if (c.status === 'pending' && c.rule) {
    const k = ruleKey(c.rule);
    if (!pendingByKey.has(k)) pendingByKey.set(k, []);
    pendingByKey.get(k).push(c);
  }
  const itemByKey = new Map(companyItems.filter((i) => i.rule).map((i) => [ruleKey(i.rule), i]));
  const closedByKey = new Map();
  for (const c of cands) if (c.rule && ['rejected', 'reverted'].includes(c.status)) closedByKey.set(ruleKey(c.rule), c);
  const out = new Map();
  for (const c of cands) {
    if (c.status !== 'pending') continue;
    const list = [];
    const splits = [];
    // 1) 근거 안건 안에서 PB 의견이 갈림(다수 의견이 70% 미만). 여러 안건에 걸친 문구 개선안은 제외한다.
    const tcs = targetCases(c, feedback);
    for (const caseId of tcs.size <= 3 ? tcs : []) {
      const latest = [...(byCase.get(caseId)?.values() || [])];
      if (latest.length < 2) continue;
      for (const [fk, L, dim] of [['preferredAction', ACTIONS, '제안 형태'], ['timing', TIMINGS, '연락 시점']]) {
        const cnt = {};
        for (const f of latest) if (f[fk]) cnt[f[fk]] = (cnt[f[fk]] || 0) + 1;
        const ent = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
        if (ent.length < 2) continue;
        const share = ent[0][1] / latest.length;
        if (share >= 0.7) continue;
        splits.push({ kind: 'split', level: share <= 0.5 ? 'high' : 'mid', share, label: 'PB 의견 갈림', text: `이 개선안의 근거인 ${caseId} 안건에서 PB ${latest.length}명이 고른 ${dim}${dim.endsWith('점') ? '이' : '가'} 서로 다릅니다(${ent.map(([a, n]) => `'${L[a] || a}' ${n}명`).join(', ')}). 가장 많은 의견도 ${Math.round(share * 100)}%에 그쳐, 이 안건에 대한 PB 판단이 아직 하나로 모이지 않았습니다. 승인 전에 개선안이 PB 다수 의견과 맞는지 확인하십시오.` });
      }
    }
    splits.sort((a, b) => a.share - b.share);
    for (const x of splits.slice(0, 2)) list.push({ kind: x.kind, level: x.level, label: x.label, text: x.text + (splits.length > 2 && x === splits[1] ? ` 이 밖에도 의견이 갈린 근거 안건이 ${splits.length - 2}개 더 있습니다.` : '') });
    if (c.rule) {
      const key = ruleKey(c.rule);
      // 2) 같은 대상에 다른 값을 둔 대기 개선안
      const rivals = (pendingByKey.get(key) || []).filter((x) => x.id !== c.id && ruleVal(x.rule) !== ruleVal(c.rule));
      if (rivals.length) list.push({ kind: 'rival', level: 'high', label: '개선안 간 충돌', text: `검토 대기 중인 개선안 #${rivals.map((x) => x.id).join(', #')}이(가) 같은 기준 항목을 다른 값으로 바꾸려 합니다. 둘 다 승인하면 나중 것이 앞의 것을 덮어씁니다.` });
      // 3) 현행 기준 변경
      const cur = itemByKey.get(key);
      if (cur && ruleVal(cur.rule) !== ruleVal(c.rule)) list.push({ kind: 'policy', level: 'mid', label: '현행 기준 변경', text: `승인하면 현재 회사 기준 ${cur.id}("${cur.text}")이(가) 이 개선안의 내용으로 바뀝니다.` });
      // 4) 이전에 반려·되돌린 방침
      const closed = closedByKey.get(key);
      if (closed) list.push({ kind: 'history', level: 'mid', label: closed.status === 'rejected' ? '반려 이력' : '되돌림 이력', text: `같은 기준 항목에 대한 이전 개선안 #${closed.id}("${closed.text}")을(를) ${closed.status === 'rejected' ? '반려' : '반영 후 되돌림'}했습니다.` });
    }
    const imp = c.impact || {};
    // 5) 보호 성격의 제안 형태 완화
    const strict = (imp.loosened || []).filter((x) => x.level !== 'mid');
    const soft = (imp.loosened || []).filter((x) => x.level === 'mid');
    if (strict.length) list.push({ kind: 'loosen', level: 'high', label: '보호 방침 완화', text: `고객 보호를 위해 두었던 제안 형태(알림·보류)가 느슨해집니다: ${strict.slice(0, 3).map((x) => `${x.caseId} '${x.from}' → '${x.to}'`).join(', ')}.` });
    if (soft.length) list.push({ kind: 'loosen', level: 'mid', label: '연락 방침 변경', text: `연락을 자제하거나 전문가에게 넘기도록 두었던 제안 형태가 바뀝니다: ${soft.slice(0, 3).map((x) => `${x.caseId} '${x.from}' → '${x.to}'`).join(', ')}.` });
    // 6) 기존 합의 뒤집힘·다른 안건 영향
    if (imp.regressionCount) list.push({ kind: 'regress', level: 'high', label: '기존 합의 변경', text: `PB 다수(70% 이상)가 합의하고 높게 평가(평균 4점 이상)한 기존 제안 ${imp.regressionCount}건의 제안 형태가 바뀝니다.` });
    if (imp.side?.total) list.push({ kind: 'side', level: imp.side.regress ? 'high' : 'mid', label: '다른 안건 영향', text: `근거 안건이 아닌 다른 안건 ${imp.side.total}건의 제안서도 함께 바뀝니다. ${SIDE_DESC.filter(([k]) => imp.side[k]).map(([k, l]) => `${l} ${imp.side[k]}건`).join(', ')}.` });
    if (list.length) out.set(c.id, list);
  }
  return out;
}

export function registerV2(ctx) {
  const { route, db, HttpError, caseOf, caseScene, sessionView, getSession, normalize, draftFor, openSessionRow, chatTurn, products, markets, clients, caseData, paramTable = [], canSeeAnswers, isArchived, readJson, learnFromPbFeedback, retrieveMemories, polishProposal, llmEnabled } = ctx;
  migrateV2(db);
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
  route('GET', '/api/v2/board', ({ me }) => {
    const cs = clients();
    const ms = markets();
    const done = new Set(db.prepare('SELECT DISTINCT case_id FROM feedback WHERE pb_id=?').all(me.id).map((r) => r.case_id));
    const drafts = new Set(db.prepare('SELECT case_id FROM drafts WHERE pb_id=?').all(me.id).map((r) => r.case_id));
    const groups = {};
    for (const f of allFeedback(db)) (groups[f.caseId] ||= []).push(f);
    const pbCount = (id) => new Set((groups[id] || []).map((f) => f.pbId)).size;
    const cases = caseData.map((k) => {
      const isMine = done.has(k.id);
      const sum = isMine && groups[k.id] ? summarizeScenario(groups[k.id]) : null;
      return {
        id: k.id, title: k.title, desc: k.trigger, category: k.category, categoryLabel: CATEGORIES[k.category], nature: k.nature, natureLabel: NATURES[k.nature],
        ruleIds: k.ruleIds, client: caseClientLabel(k, cs, ms), priority: !!k.featured, drafting: !isMine && drafts.has(k.id),
        status: isMine ? 'done' : 'todo', responders: pbCount(k.id), agree: sum ? Math.round(sum.consensus * 100) : null,
      };
    });
    const archived = db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE case_id LIKE '%:%'`).get().n;
    return term({ me: { name: me.name, isAdmin: !!me.is_admin }, categories: Object.fromEntries(Object.entries(CATEGORIES).filter(([c]) => c !== 'Z')), cases, archive: { scenarios: ms.length * cs.length, feedback: archived } });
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
    return term({
      session: { id: view.id, status: view.status, caseId: view.caseId, case: view.case, market: view.market, client: view.client, targets: view.targets, baseline: view.baseline, proposal: view.proposal, companyVersion: view.companyVersion },
      status: submitted || isDone(me.id, view.caseId) ? 'done' : isFilled(draft) ? 'draft' : 'todo',
      draft,
      submittedForm: submitted ? v2.form || null : null,
      strip: strip(k, view),
      responders: responderCount(view.caseId),
      revision: revisions + 1,
      reviseLog,
      showMarketRules: MARKET_RULES_SCOPE() === 'all' || !!k.marketId,
      pbProfile: { version: pbVer?.version || null, count: pbVer?.items?.length || 0 },
    });
  };

  route('POST', '/api/v2/review', async ({ me, body }) => {
    const caseId = String(body.caseId || '');
    // 이미 제출한 안건은 제출한 세션을 연다. 안건을 열어도 평가 상태는 바뀌지 않는다.
    const row = await openSessionRow(me, caseId, false);
    return reviewView(me, row);
  });

  // 내 PB 취향 적용 미리보기: 1차 기준안과 세션 스냅샷을 바꾸지 않고, 개인 기준·교정 기억이 반영된 참고 제안서를 생성한다.
  route('POST', '/api/v2/review/preview', async ({ me, body }) => {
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

  route('POST', '/api/v2/drafts/:caseId', ({ me, params, body }) => {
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
        throw new HttpError(400, '시황 규칙의 시황·움직임·상품·할 일을 모두 입력하십시오');
      }
      return { ...rule, text: ruleText(rule) };
    });
  };

  route('POST', '/api/v2/sessions/:id/submit', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 제출할 수 있습니다');
    const k = caseOf(s.case_id);
    const baseline = normalize(parse(s.baseline), k);
    const final = normalize(parse(s.current), k);
    if (!PRIORITIES.includes(body.priority)) throw new HttpError(400, '안건 우선순위를 선택하십시오');
    if (!TRIGGER_VIEWS[body.triggerView]) throw new HttpError(400, '알림 시점 평가를 선택하십시오');
    const thresholdViews = {};
    for (const t of baseline.situation?.thresholds || []) {
      const v = body.thresholdViews?.[t.id];
      if (!v || v.dir == null) throw new HttpError(400, `${t.id} ${t.label} 수치 평가를 선택하십시오`);
      const dir = Math.sign(Number(v.dir) || 0);
      let value = null;
      if (dir) {
        value = Number(String(v.value ?? '').replace(/[,\s]/g, ''));
        if (String(v.value ?? '').trim() === '' || !Number.isFinite(value)) throw new HttpError(400, `${t.label} 제안값을 숫자로 입력하십시오`);
      }
      thresholdViews[t.id] = { dir, value };
    }
    const scores = {};
    for (const item of V2_SCORE_ITEMS) {
      const v = Number(body.scores?.[item.id]);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 별점을 선택하십시오`);
      scores[item.id] = v;
    }
    const comment = String(body.comment || '').trim().slice(0, 2000);
    if (!comment) throw new HttpError(400, '평가 근거를 입력하십시오');
    const rules = readRules(body.marketRules);
    // 3번(내가 제안한다면)은 선택 항목이다. 고르지 않으면 AI PB의 선택에 동의한 것으로 기록하고, 고른 적이 있는지 따로 남긴다.
    const proposalAnswered = { action: !!ACTIONS[body.preferredAction], execution: !!EXECUTION_MODES[body.execution], timing: !!TIMINGS[body.timing] };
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
    const v2 = { version: 2, priority: body.priority, scores, proposalAnswered, form };
    const baselineMeta = { mode: baseline.mode, timing: baseline.timing, detector: k.detector || null };
    const ts = now();
    db.exec('BEGIN');
    try {
      const r = db.prepare(`INSERT INTO feedback (session_id, pb_id, market_id, client_id, case_id, company_version, baseline_action, final_action, preferred_action, scores, activity_delta, boldness_delta, removed, added, comment, principle, market_view, trigger_view, threshold_views, components, conflict_choice, execution, timing, baseline_meta, priority, v2, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(s.id, s.pb_id, s.market_id, s.client_id, k.id, s.company_version, baseline.action, final.action, preferredAction, JSON.stringify(scores), ad, bd, JSON.stringify(removed), '[]', comment,
        String(body.principle || '').trim().slice(0, 500), JSON.stringify({ stance: 0, up: [], down: [], reason: '' }), body.triggerView, JSON.stringify(thresholdViews), JSON.stringify(componentsView), '{}', execution, timing, JSON.stringify(baselineMeta), body.priority, JSON.stringify(v2), ts);
      const insertRule = db.prepare('INSERT INTO market_rules (indicator, threshold, direction, product, action, reason, text, status, author_id, agenda_id, feedback_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const rule of rules) insertRule.run(rule.indicator, rule.threshold, rule.direction, rule.product, rule.action, rule.reason, rule.text, '후보', me.id, k.id, r.lastInsertRowid, ts);
      db.prepare(`UPDATE sessions SET status='submitted', submitted_at=? WHERE id=?`).run(ts, s.id);
      db.prepare('DELETE FROM drafts WHERE pb_id=? AND case_id=?').run(me.id, k.id);
      db.exec('COMMIT');
      let autoLearned = [];
      if (llmEnabled()) {
        const { market: m, client: c } = caseScene(k);
        const fbSaved = allFeedback(db, 'WHERE f.id=?', Number(r.lastInsertRowid))[0];
        const msgs = db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(s.id);
        const learned = await learnFromPbFeedback({
          db, pbId: me.id, pbName: me.name, kase: k, market: m, client: c,
          baseline, finalProposal: final, feedback: fbSaved, messages: msgs, products, trigger: 'submit',
        });
        autoLearned = learned.learned || [];
      }
      return term({ ok: true, status: 'done', feedbackId: Number(r.lastInsertRowid), rules: rules.length, autoLearned });
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  // 평가를 제출한 뒤에만 AI와 대화하며 제안서를 고친다. 고친 제안은 세션의 최종안(정답 데이터)으로 남는다.
  route('POST', '/api/v2/sessions/:id/revise', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 고칠 수 있습니다');
    if (s.status !== 'submitted') throw new HttpError(400, '평가 제출 후 제안서 수정 가능');
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, '내용을 입력하십시오');
    const r = await chatTurn(s, text);
    db.prepare('UPDATE feedback SET final_action=? WHERE session_id=?').run(r.proposal.action, s.id);
    const revisions = db.prepare(`SELECT meta FROM messages WHERE session_id=? AND role='ai'`).all(s.id).filter((m) => parse(m.meta, {}).revised).length;
    return term({ reply: r.reply, revised: r.revised, proposal: normalize(r.proposal, caseOf(s.case_id)), revision: revisions + 1, autoLearned: r.autoLearned || [], blocked: r.blocked || [] });
  });

  // ---------- 화면 3: PB 의견 비교 ----------
  route('GET', '/api/v2/compare', ({ me }) => {
    const fb = allFeedback(db).filter((f) => !isArchived(f.caseId));
    const groups = {};
    for (const f of fb) (groups[f.caseId] ||= []).push(f);
    const rows = caseData.filter((k) => groups[k.id]).map((k) => {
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
      summary: { withResponses: rows.length, total: caseData.length, feedback: fb.length, pbs: new Set(fb.map((f) => f.pbId)).size, split: rows.filter((r) => r.split).length },
      rows: rows.map(({ split, ...r }) => r),
      noResponse: caseData.length - rows.length,
    });
  });

  route('GET', '/api/v2/compare/:id/extras', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 다른 PB의 의견을 볼 수 있습니다');
    const rules = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id WHERE r.agenda_id=? ORDER BY r.id`).all(k.id).map(ruleRow);
    const v2 = db.prepare(`SELECT f.id, f.priority, f.v2 FROM feedback f WHERE f.case_id=?`).all(k.id).map((r) => ({ id: r.id, priority: r.priority, ...parse(r.v2, {}), form: undefined }));
    return term({ priority: priorityVotes(k.id), rules, feedback: v2 });
  });

  // 안건별 우선순위 집계. 이 집계로 안건 순서를 정하는 화면은 다음 단계에서 만든다.
  route('GET', '/api/v2/priority', ({ me }) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 볼 수 있습니다');
    return caseData.map((k) => ({ id: k.id, title: k.title, votes: priorityVotes(k.id) })).filter((x) => x.votes.상 + x.votes.중 + x.votes.하 > 0);
  });

  route('GET', '/api/v2/priority/:id', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 볼 수 있습니다');
    return { id: k.id, votes: priorityVotes(k.id) };
  });

  // 시황별 상품 체크 규칙. 관리자는 전체를, PB는 자기가 만든 규칙을 본다. 공용 규칙 승인은 다음 단계.
  route('GET', '/api/v2/market-rules', ({ me }) => {
    const rows = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id ${me.is_admin ? '' : 'WHERE r.author_id=?'} ORDER BY r.id DESC`).all(...(me.is_admin ? [] : [me.id]));
    return rows.map(ruleRow);
  });

  // 관리자 · 제안 개선 관리: 피드백 수집 → AI 개선안 → 관리자 검토 → 제안 반영의 흐름을 한 번에 본다.
  route('GET', '/api/v2/admin/pipeline', ({ me }) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 볼 수 있습니다');
    const titleOf = (id) => {
      try {
        return caseOf(id).title;
      } catch {
        return id;
      }
    };
    const fb = allFeedback(db);
    const cands = listCandidates(db);
    const runs = recentAgentRuns(db, { kind: 'company_reflect', limit: 10 });
    const lastAnalysisAt = [runs[0]?.createdAt, ...cands.map((c) => c.createdAt)].filter(Boolean).sort().at(-1) || null;

    // 후보가 어떤 피드백에서 나왔는지 잇는다. 근거에 피드백 id가 없으면 같은 안건의 피드백으로 잇는다.
    const linkIds = (c) => {
      const ids = new Set(c.evidence?.feedbackIds || []);
      if (!ids.size && c.evidence?.scenario) for (const f of fb) if (f.caseId === c.evidence.scenario) ids.add(f.id);
      return [...ids];
    };
    const usedBy = new Map();
    const candRows = cands.map((c) => {
      const ids = linkIds(c);
      for (const id of ids) {
        if (!usedBy.has(id)) usedBy.set(id, []);
        usedBy.get(id).push({ id: c.id, status: c.status });
      }
      return { ...c, feedbackIds: ids };
    });

    const avgScore = (s) => {
      const v = Object.values(s || {}).filter((x) => Number.isFinite(x));
      return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
    };
    // PB가 평가서에서 고른 값을 AI 제안과 나란히 보여 주기 위한 항목별 정리
    const lab = (m, k) => (k ? m[k] || k : '');
    const prodName = (id) => products.find((x) => x.id === id)?.name || id;
    const pointsOf = (f) => {
      const bm = f.baselineMeta || {};
      const pts = [{ key: 'action', label: '제안 형태', ai: lab(ACTIONS, f.baselineAction), pb: lab(ACTIONS, f.preferredAction) }];
      if (f.execution) pts.push({ key: 'execution', label: '처리 방식', ai: lab(EXECUTION_MODES, bm.mode), pb: lab(EXECUTION_MODES, f.execution) });
      if (f.timing) pts.push({ key: 'timing', label: '연락 시점', ai: lab(TIMINGS, bm.timing), pb: lab(TIMINGS, f.timing) });
      if (f.triggerView) pts.push({ key: 'trigger', label: '알림 시점 판단', ai: '', pb: lab(TRIGGER_VIEWS, f.triggerView) });
      for (const [pid, v] of Object.entries(f.thresholdViews || {})) {
        const t = paramTable.find((x) => x.id === pid);
        const dir = v.dir > 0 ? '더 높게(덜 민감하게)' : v.dir < 0 ? '더 낮게(더 민감하게)' : '지금대로';
        pts.push({ key: `threshold:${pid}`, label: t ? (t.label.endsWith('기준') ? t.label : `${t.label} 기준`) : pid, ai: t ? `${t.value}${t.unit}` : '', pb: `${dir}${v.value != null ? `, ${v.value}${t?.unit || ''} 제시` : ''}` });
      }
      for (const [cid, opt] of Object.entries(f.conflictChoice || {})) {
        const x = CONFLICTS[cid];
        pts.push({ key: `conflict:${cid}`, label: x?.title || cid, ai: x ? x.options[x.default] : '', pb: x?.options[opt] || opt });
      }
      if (f.boldnessDelta) pts.push({ key: 'boldness', label: '투자 과감성', ai: '', pb: f.boldnessDelta < 0 ? 'AI 제안보다 낮춰야 함' : 'AI 제안보다 높여야 함' });
      if (f.activityDelta) pts.push({ key: 'activity', label: '연락·관리 강도', ai: '', pb: f.activityDelta < 0 ? 'AI 제안보다 줄여야 함' : 'AI 제안보다 늘려야 함' });
      if (f.removed?.length) pts.push({ key: 'removed', label: '빼야 할 상품', ai: '', pb: f.removed.map(prodName).join(', ') });
      const mv = f.marketView || {};
      if (mv.stance) pts.push({ key: 'market', label: '시장 판단', ai: '', pb: mv.stance < 0 ? 'AI PB보다 불리하게 봄' : 'AI PB보다 유리하게 봄' });
      return pts.map((x) => ({ ...x, same: !!x.ai && x.ai === x.pb }));
    };
    const caseInfo = {};
    const feedback = fb.slice().reverse().map((f) => {
      if (!caseInfo[f.caseId]) {
        let k = null;
        try { k = caseOf(f.caseId); } catch { /* 지워진 안건 */ }
        caseInfo[f.caseId] = { title: k?.title || f.caseId, desc: k?.trigger || '' };
      }
      return {
      id: f.id, caseId: f.caseId, title: titleOf(f.caseId), pbName: f.pbName, createdAt: f.createdAt, companyVersion: f.companyVersion, points: pointsOf(f),
      accepted: f.preferredAction === f.baselineAction, preferred: ACTIONS[f.preferredAction] || f.preferredAction, baseline: ACTIONS[f.baselineAction] || f.baselineAction,
      score: avgScore(f.scores), comment: f.comment, candidates: usedBy.get(f.id) || [],
      isNew: !lastAnalysisAt || f.createdAt > lastAnalysisAt,
      };
    });

    const metrics = computeMetrics(db);
    const byVer = new Map(metrics.versions.map((v) => [v.version, v]));
    const hist = G.history(db, 'company');
    const versions = hist.map((v) => ({
      version: v.version, note: v.note, author: v.author, createdAt: v.createdAt, itemCount: v.items.length,
      changes: v.changes.map((ch) => ({ op: ch.op, id: ch.id, text: ch.text || ch.before || '' })),
      candidates: candRows.filter((c) => c.appliedVersion === v.version && c.layer === 'company').map((c) => c.id),
      metrics: byVer.get(v.version) || null,
    }));

    const chk = preReviewChecks(candRows, { feedback: fb, companyItems: hist[0]?.items || [] });
    // 개선안이 바꾸게 될 현재 기준 항목(같은 대상의 규칙). 없으면 새 항목으로 추가된다.
    const itemsOf = new Map();
    const layerItems = (c) => {
      const k = c.layer === 'company' ? 'company' : `pb:${c.pbId}`;
      if (!itemsOf.has(k)) itemsOf.set(k, c.layer === 'company' ? hist[0]?.items || [] : G.history(db, 'pb', c.pbId)[0]?.items || []);
      return itemsOf.get(k);
    };
    for (const c of candRows) {
      const cur = c.rule ? layerItems(c).find((i) => i.rule && ruleKey(i.rule) === ruleKey(c.rule)) : null;
      c.before = cur ? { id: cur.id, text: cur.text } : null;
      // 기준값·충돌 해소는 항목이 없어도 지금 쓰는 기본값이 있다.
      if (!cur && c.rule?.type === 'threshold') {
        const t = paramTable.find((x) => x.id === c.rule.param);
        if (t) c.before = { id: t.rule, text: `${t.label.endsWith('기준') ? t.label : `${t.label} 기준`}: 현재 ${t.value}${t.unit}` };
      }
      if (!cur && c.rule?.type === 'conflictPriority') {
        const x = CONFLICTS[c.rule.conflict];
        if (x) c.before = { id: c.rule.conflict, text: `${x.title}: ${x.options[x.default]}` };
      }
      c.checks = chk.get(c.id) || [];
      c.priority = c.checks.some((x) => x.level === 'high') ? 'high' : c.checks.length ? 'mid' : '';
    }
    const count = (st, layer) => candRows.filter((c) => c.status === st && (!layer || c.layer === layer)).length;
    const company = candRows.filter((c) => c.layer === 'company');
    return term({
      llm: llmEnabled(),
      lastAnalysisAt,
      stages: {
        feedback: { total: fb.length, fresh: feedback.filter((f) => f.isNew).length, pbs: new Set(fb.map((f) => f.pbId)).size, cases: new Set(fb.map((f) => f.caseId)).size },
        ai: { pending: count('pending', 'company'), pbPending: count('pending', 'pb'), total: company.length, flagged: company.filter((c) => c.status === 'pending' && c.priority).length, high: company.filter((c) => c.status === 'pending' && c.priority === 'high').length },
        review: { approved: count('approved', 'company'), rejected: count('rejected', 'company'), reverted: count('reverted', 'company') },
        applied: { current: hist[0]?.version || null, versions: hist.length, acceptance: metrics.versions.map((v) => ({ version: v.version, rate: v.acceptanceRate, n: v.feedbackCount })) },
      },
      feedback,
      cases: caseInfo,
      candidates: candRows,
      versions,
      runs,
      memories: metrics.memories,
    });
  });

  // 피드백으로 승인된 회사정책 항목(규칙)과, 그 항목이 이 안건의 제안을 어떻게 바꿨는지
  const feedbackItems = () => {
    const cur = G.latest(db, 'company')?.items || [];
    const approved = new Map(db.prepare(`SELECT id, item_id, evidence, applied_version, decided_by, decided_at FROM candidates WHERE status='approved' AND layer='company' AND item_id IS NOT NULL`).all().map((r) => [r.item_id, r]));
    return { cur, fb: cur.filter((i) => approved.has(i.id)).map((i) => ({ item: i, cand: approved.get(i.id) })) };
  };
  const caseFeedbackChanges = (k) => {
    const { cur, fb } = feedbackItems();
    const ruled = fb.filter((x) => x.item.rule);
    const after = draftFor(k, { rules: cur });
    const fbIds = new Set(ruled.map((x) => x.item.id));
    const before = draftFor(k, { rules: cur.filter((i) => !fbIds.has(i.id)) });
    const items = [];
    for (const { item, cand } of ruled) {
      const cmp = compareProposals(draftFor(k, { rules: cur.filter((i) => i.id !== item.id) }), after);
      if (!cmp.changed) continue;
      const ev = parse(cand.evidence, {});
      items.push({ itemId: item.id, text: item.text, category: item.category, version: cand.applied_version, candidateId: cand.id, decidedAt: cand.decided_at, evidence: ev.summary || '', quotes: (ev.quotes || []).slice(0, 2), feedbackCount: (ev.feedbackIds || []).length, lines: cmp.lines });
    }
    return { version: G.latest(db, 'company')?.version || null, totalFeedbackItems: fb.length, items, compare: compareProposals(before, after) };
  };

  route('GET', '/api/v2/review/:caseId/feedback-changes', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    const s = db.prepare('SELECT company_version FROM sessions WHERE pb_id=? AND case_id=? ORDER BY id DESC LIMIT 1').get(me.id, k.id);
    return term({ ...caseFeedbackChanges(k), sessionVersion: s?.company_version || null });
  });

  // 관리자: 개선안을 승인하면(승인했으면) 제안서가 어떻게 바뀌는지 안건별로 비교한다.
  route('GET', '/api/v2/admin/candidates/:id/preview', ({ me, params, query }) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 볼 수 있습니다');
    const row = db.prepare('SELECT * FROM candidates WHERE id=?').get(Number(params[0]));
    if (!row) throw new HttpError(404, '개선안을 찾을 수 없습니다');
    const rule = parse(row.rule);
    const cur = row.layer === 'company' ? G.latest(db, 'company')?.items || [] : G.effectiveRules(db, row.pb_id);
    const applied = row.status === 'approved' && row.item_id && cur.some((i) => i.id === row.item_id);
    const mode = applied ? 'applied' : 'preview';
    if (!rule) return term({ mode, hasRule: false, cases: [], caseId: null, compare: null });
    const withRule = applied ? cur : [...cur, { id: 'CAND-PREVIEW', layer: row.layer, category: row.category, text: row.text, rule }];
    const without = applied ? cur.filter((i) => i.id !== row.item_id) : cur;
    const fbAll = allFeedback(db);
    const fbBy = new Map();
    for (const f of fbAll) {
      if (!fbBy.has(f.caseId)) fbBy.set(f.caseId, []);
      fbBy.get(f.caseId).push(f);
    }
    const targets = targetCases({ evidence: parse(row.evidence, {}), rule }, fbAll);
    const cases = [];
    const cmpOf = new Map();
    for (const k of caseData) {
      let cmp;
      let b;
      let a;
      try {
        b = draftFor(k, { rules: without });
        a = draftFor(k, { rules: withRule });
        cmp = compareProposals(b, a);
      } catch {
        continue;
      }
      if (!cmp.changed) continue;
      cmpOf.set(k.id, cmp);
      const j = judgeChange(b, a, fbBy.get(k.id) || []);
      cases.push({ id: k.id, title: k.title, lines: cmp.lines.slice(0, 3), changeCount: cmp.lines.length, role: targets.has(k.id) ? 'target' : 'side', verdict: j.verdict, reason: j.reason, pbs: j.n });
    }
    cases.sort((x, y) => (x.role === y.role ? 0 : x.role === 'target' ? -1 : 1));
    const summary = { target: cases.filter((x) => x.role === 'target').length, side: cases.filter((x) => x.role === 'side').length };
    for (const v of ['improve', 'regress', 'mixed', 'neutral', 'unrated']) summary[v] = cases.filter((x) => x.role === 'side' && x.verdict === v).length;
    const want = String(query?.get('case') || '');
    const caseId = cmpOf.has(want) ? want : cases[0]?.id || null;
    return term({ mode, hasRule: true, totalCases: caseData.length, cases, summary, caseId, compare: caseId ? cmpOf.get(caseId) : null });
  });

  return { caseScene };
}
