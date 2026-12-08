import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, inTx, now, newToken, parse, hashPassword, verifyPassword, sameCode } from './db.js';
import * as G from './guidelines.js';
import { ACTIONS, ACTION_GROUPS, ACTION_HINTS, SCORE_ITEMS, TYPE_LABELS, RISK_LABELS, ASSET_VIEWS, buildProposal, interpretFeedback, mergeOverrides, composeReply, expressionFor, changed, enrichHoldings, blockedAdds, analyzeClient } from './engine.js';
import { allFeedback, summarizeScenario, deriveCandidates, deriveRejectionCandidates, saveCandidates, listCandidates, reviewSummary, THRESHOLDS } from './analysis.js';
import { llmEnabled, polishProposal, interpretWithLlm } from './llm.js';
import { buildCaseProposal, caseClients, components as proposalComponents, retype, CATEGORIES, NATURES, CONFLICTS, EXECUTION_MODES, TIMINGS, TRIGGER_VIEWS } from './cases.js';
import { registerV2 } from './v2.js';
import { retrieveMemories, saveMemory, recentAgentRuns } from './agent/memory.js';
import { learnFromPbFeedback } from './agent/pb_learner.js';
import { reflectCompanyFeedback } from './agent/reflector.js';
import { simulateCandidate, computeMetrics } from './agent/replay.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const TOKEN_DAYS = 30;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_LIMIT = { name: 10, ip: 30 };
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.otf': 'font/otf', '.ttf': 'font/ttf', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 시장×고객 종합 점검 40개는 기준집 안건 이전에 쓰던 시나리오다. 보관함으로 옮겨 두고, 수집한 평가와 기존 세션은 그대로 둔다.
const isArchived = (caseId) => String(caseId || '').includes(':');

export function createApp({ dbFile = process.env.PB_DB || path.join(ROOT, 'data', 'pbmaker.db'), adminCode = process.env.ADMIN_CODE || 'pbmaker-admin', accessCode = process.env.ACCESS_CODE || '', thresholds = THRESHOLDS } = {}) {
  const db = openDb(dbFile);
  G.seedCompany(db, readJson('guidelines.seed.json'));
  G.linkCandidates(db);
  const products = readJson('products.json');
  const seedMarkets = readJson('markets.json');
  const seedClients = readJson('clients.json');

  const assets = (kind, seed) => {
    const rows = db.prepare('SELECT id, data FROM scenario_assets WHERE kind=?').all(kind);
    const custom = new Map(rows.map((r) => [r.id, parse(r.data)]));
    return [...seed.map((s) => custom.get(s.id) || s), ...[...custom.values()].filter((c) => !seed.some((s) => s.id === c.id))];
  };
  const markets = () => assets('market', seedMarkets);
  const clients = () => assets('client', seedClients);
  const market = (id) => markets().find((m) => m.id === id) || (() => { throw new HttpError(404, '시장 시나리오를 찾을 수 없습니다'); })();
  const client = (id) => clients().find((c) => c.id === id) || (() => { throw new HttpError(404, '고객 시나리오를 찾을 수 없습니다'); })();
  const caseData = readJson('cases.json');
  const paramTable = readJson('thresholds.json');
  const NEUTRAL = { id: null, name: '', tilts: {}, moves: {}, regime: {} };
  const LEGACY_TYPES = new Set(['recommend', 'rebalance', 'new_product', 'briefing', 'no_action']);

  // 안건 id: 기준집 안건은 'A01-1', 시장×고객 종합 점검은 'm1:c02'
  const caseOf = (id) => {
    const key = String(id || '');
    if (key.includes(':')) {
      const [mid, cid] = key.split(':');
      const m = market(mid);
      const c = client(cid);
      return { id: `${m.id}:${c.id}`, legacy: true, category: 'Z', nature: 'combined', ruleIds: [], title: `${m.name} × ${c.name}`, trigger: `${c.tagline}. 시장 국면과 고객 상황을 함께 보는 종합 점검`, marketId: m.id, clientId: c.id, featured: false, archived: true };
    }
    const k = caseData.find((x) => x.id === key);
    if (!k) throw new HttpError(404, '안건을 찾을 수 없습니다');
    return k;
  };
  const caseTitle = (id) => {
    try {
      return caseOf(id).title;
    } catch {
      return id;
    }
  };
  const caseInfo = (id) => {
    const k = caseOf(id);
    return { id: k.id, legacy: !!k.legacy, title: k.title, marketId: k.marketId, clientId: k.clientId, ruleIds: k.ruleIds, detector: k.detector };
  };
  const caseMeta = (k) => ({
    id: k.id, legacy: !!k.legacy, archived: !!k.archived, category: k.category, categoryLabel: CATEGORIES[k.category], nature: k.nature, natureLabel: NATURES[k.nature],
    ruleIds: k.ruleIds, title: k.title, trigger: k.trigger, situation: k.situation || [], featured: !!k.featured,
    hasMarket: !!k.marketId, hasClient: !!k.clientId, isList: !!k.targets?.length,
  });
  const caseScene = (k) => {
    if (k.legacy) return { market: market(k.marketId), client: client(k.clientId), targets: [] };
    const { client: c, targets } = caseClients(k, clients());
    return { market: k.marketId ? market(k.marketId) : null, client: c, targets };
  };
  // 시장×고객 종합 점검 제안서에는 기준집 안건의 구성 요소가 없으므로 빈 값으로 채운다.
  const normalize = (p, k) => {
    const out = { questions: [], table: null, extraTable: null, todos: [], records: [], referral: null, holds: [], points: [], alerts: [], targets: [], timing: p.action === 'no_action' ? 'none' : 'week', mode: 'confirm', executor: '', ...p };
    if (!out.situation) out.situation = { category: 'Z', categoryLabel: CATEGORIES.Z, nature: k.nature, natureLabel: NATURES[k.nature], ruleIds: [], title: k.title, trigger: k.trigger, facts: [], fired: true, thresholds: [], conflicts: [] };
    out.components = proposalComponents(out);
    return out;
  };
  const draftFor = (k, { rules, traits, overrides = {} } = {}) => {
    const { market: m, client: c, targets } = caseScene(k);
    if (!k.legacy) return normalize(buildCaseProposal({ kase: k, market: m, client: c, targets, products, rules, thresholds: paramTable, traits, overrides }), k);
    // 종합 점검 엔진은 기존 다섯 유형만 만든다. 새 유형 지시는 구성만 맞춰 바꾼다.
    const forced = overrides.forceAction && !LEGACY_TYPES.has(overrides.forceAction) ? overrides.forceAction : null;
    const p = buildProposal({ market: m, client: c, products, rules, traits, overrides: forced ? { ...overrides, forceAction: null } : overrides });
    return normalize(forced ? retype(p, forced, c) : p, k);
  };
  const effectiveParams = (rules) => paramTable.map((p) => {
    const r = rules.filter((x) => x.rule?.type === 'threshold' && x.rule.param === p.id).at(-1);
    return { ...p, current: r ? r.rule.value : p.value };
  });
  const effectiveConflict = (rules, id) => rules.filter((x) => x.rule?.type === 'conflictPriority' && x.rule.conflict === id).at(-1)?.rule.option || CONFLICTS[id].default;

  const auth = (req) => {
    const tok = (req.headers.authorization || '').replace('Bearer ', '');
    const row = tok && db.prepare('SELECT t.is_admin, p.* FROM tokens t JOIN pbs p ON p.id=t.pb_id WHERE t.token=? AND t.created_at>?').get(tok, new Date(Date.now() - TOKEN_DAYS * 864e5).toISOString());
    if (!row) throw new HttpError(401, '먼저 입장해 주세요');
    return row;
  };
  const requireAdmin = (me) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 할 수 있습니다. 관리자 코드로 다시 입장해 주세요.');
  };

  const pbPublic = (p) => {
    const stats = parse(p.stats, {});
    const abilities = {};
    for (const s of SCORE_ITEMS) abilities[s.id] = stats[s.id]?.n ? Math.round(stats[s.id].sum / stats[s.id].n) : 0;
    const done = db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE pb_id=?').get(p.id).n;
    return { id: p.id, name: p.name, branch: p.branch, isAdmin: !!p.is_admin, activity: Math.round(p.activity), boldness: Math.round(p.boldness), abilities, done, level: done >= 12 ? '시니어' : done >= 5 ? '주니어' : '수습' };
  };

  // 같은 안건을 여러 PB가 동시에 처음 열어도 기준안은 하나만 만든다.
  const baselineJobs = new Map();
  function baselineFor(caseId, version) {
    const key = `${caseId}:${version}`;
    if (!baselineJobs.has(key)) baselineJobs.set(key, makeBaseline(caseId, version).finally(() => baselineJobs.delete(key)));
    return baselineJobs.get(key);
  }

  async function makeBaseline(caseId, version) {
    const row = db.prepare('SELECT data FROM case_baselines WHERE case_id=? AND company_version=?').get(caseId, version);
    if (row) return parse(row.data);
    const k = caseOf(caseId);
    const { market: m, client: c } = caseScene(k);
    const rules = G.effectiveRules(db);
    const memories = retrieveMemories(db, { layer: 'company', kase: k, market: m, client: c, limit: 4 });
    const data = await polishProposal(draftFor(k, { rules }), { market: m, client: c, rules, memories });
    db.prepare('INSERT OR REPLACE INTO case_baselines (case_id, company_version, data) VALUES (?,?,?)').run(caseId, version, JSON.stringify(data));
    return data;
  }

  const clientView = (c, m) => {
    const rules = G.effectiveRules(db);
    const mk = m || NEUTRAL;
    const a = analyzeClient(c, mk, products, rules);
    return { ...c, holdings: enrichHoldings(c, mk, products), flags: a.reasons, signals: c.flags || {} };
  };

  const sessionView = (s) => {
    const k = caseOf(s.case_id);
    const { market: m, client: c, targets } = caseScene(k);
    const messages = db.prepare('SELECT role, text, meta, created_at FROM messages WHERE session_id=? ORDER BY id').all(s.id).map((r) => ({ role: r.role, text: r.text, meta: parse(r.meta, {}), createdAt: r.created_at }));
    return {
      id: s.id, status: s.status, caseId: k.id, case: caseMeta(k), companyVersion: s.company_version, pbVersion: s.pb_version, latestCompanyVersion: G.latest(db, 'company').version,
      market: m, client: c ? clientView(c, m) : null, targets: targets.map((t) => clientView(t, m)), baseline: normalize(parse(s.baseline), k), proposal: normalize(parse(s.current), k), overrides: parse(s.overrides, {}), liveScores: parse(s.live_scores, {}), messages,
      feedback: allFeedback(db, 'WHERE f.session_id=?', s.id)[0] || null,
    };
  };

  const getSession = (id, me) => {
    const s = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
    if (!s) throw new HttpError(404, '세션을 찾을 수 없습니다');
    if (s.pb_id !== me.id && !me.is_admin) throw new HttpError(403, '다른 PB의 세션입니다');
    return s;
  };

  const addMessage = (sessionId, role, text, meta = {}) => db.prepare('INSERT INTO messages (session_id, role, text, meta, created_at) VALUES (?,?,?,?,?)').run(sessionId, role, text, JSON.stringify(meta), now());

  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:[a-zA-Z]+/g, '([^/]+)')}$`), fn });

  route('GET', '/api/meta', () => ({
    llm: llmEnabled(), accessRequired: !!accessCode, actions: ACTIONS, actionGroups: ACTION_GROUPS, actionHints: ACTION_HINTS, scoreItems: SCORE_ITEMS,
    categories: CATEGORIES, natures: NATURES, executionModes: EXECUTION_MODES, timings: TIMINGS, triggerViews: TRIGGER_VIEWS,
    conflicts: Object.fromEntries(Object.entries(CONFLICTS).map(([id, c]) => [id, { title: c.title, options: c.options }])), typeLabels: TYPE_LABELS, riskLabels: RISK_LABELS, assetViews: ASSET_VIEWS, thresholds,
    companyVersion: G.latest(db, 'company').version,
  }));

  const loginFails = new Map();
  const tooMany = (key, limit) => {
    const r = loginFails.get(key);
    return !!r && r.until > Date.now() && r.n >= limit;
  };
  const noteFail = (key) => {
    if (loginFails.size > 10000) loginFails.clear();
    const r = loginFails.get(key);
    loginFails.set(key, r && r.until > Date.now() ? { ...r, n: r.n + 1 } : { n: 1, until: Date.now() + LOGIN_WINDOW_MS });
  };

  route('POST', '/api/login', ({ body, ip }) => {
    const name = String(body.name || '').normalize('NFC').trim().slice(0, 30);
    const ipKey = `ip:${ip}`;
    const nameKey = `name:${name}`;
    if (tooMany(ipKey, LOGIN_LIMIT.ip) || tooMany(nameKey, LOGIN_LIMIT.name)) throw new HttpError(429, '입장 시도가 너무 많습니다. 10분 뒤에 다시 시도해 주세요.');
    const reject = (message) => {
      noteFail(ipKey);
      return new HttpError(403, message);
    };
    if (accessCode && !sameCode(body.accessCode ?? '', accessCode)) throw reject('입장 코드가 맞지 않습니다');
    if (!name) throw new HttpError(400, '이름을 입력해 주세요');
    const password = String(body.password || '');
    if (password.length < 4 || password.length > 100) throw new HttpError(400, '비밀번호는 4자 이상으로 입력해 주세요');
    const isAdmin = !!body.adminCode;
    if (isAdmin && !sameCode(body.adminCode, adminCode)) throw reject('관리자 코드가 맞지 않습니다');
    let p = db.prepare('SELECT * FROM pbs WHERE name=?').get(name);
    if (p?.pin_hash && !verifyPassword(password, p.pin_hash)) {
      noteFail(nameKey);
      throw reject('이미 등록된 이름이고 비밀번호가 다릅니다. 동명이인이면 이름 뒤에 지점을 붙여 주세요.');
    }
    if (!p) db.prepare('INSERT INTO pbs (name, branch, created_at) VALUES (?,?,?)').run(name, String(body.branch || '').slice(0, 30), now());
    if (!p?.pin_hash) db.prepare('UPDATE pbs SET pin_hash=? WHERE name=?').run(hashPassword(password), name);
    p = db.prepare('SELECT * FROM pbs WHERE name=?').get(name);
    loginFails.delete(nameKey);
    const token = newToken();
    db.prepare('INSERT INTO tokens (token, pb_id, is_admin, created_at) VALUES (?,?,?,?)').run(token, p.id, isAdmin ? 1 : 0, now());
    return { token, me: pbPublic({ ...p, is_admin: isAdmin }) };
  });

  route('POST', '/api/admin/reset-password', ({ me, body }) => {
    requireAdmin(me);
    const p = db.prepare('SELECT id FROM pbs WHERE name=?').get(String(body.name || '').normalize('NFC').trim());
    if (!p) throw new HttpError(404, '그 이름의 PB가 없습니다');
    db.prepare('UPDATE pbs SET pin_hash=NULL WHERE id=?').run(p.id);
    db.prepare('DELETE FROM tokens WHERE pb_id=?').run(p.id);
    return { ok: true };
  });

  route('GET', '/api/me', ({ me }) => pbPublic(me));

  route('GET', '/api/scenarios', ({ me }) => {
    const ms = markets();
    const cs = clients();
    const responders = new Map(db.prepare('SELECT case_id, COUNT(DISTINCT pb_id) AS n FROM feedback GROUP BY case_id').all().map((r) => [r.case_id, r.n]));
    const mine = new Map();
    for (const r of db.prepare('SELECT case_id, status, id FROM sessions WHERE pb_id=? ORDER BY id').all(me.id)) mine.set(r.case_id, { status: r.status, id: r.id });
    const cells = {};
    for (const m of ms) for (const c of cs) {
      const id = `${m.id}:${c.id}`;
      cells[id] = { featured: false, responders: responders.get(id) || 0, mine: mine.get(id) || null };
    }
    const archivedFb = db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT pb_id) AS pbs FROM feedback WHERE case_id LIKE '%:%'`).get();
    const nameOf = (id) => cs.find((c) => c.id === id);
    return {
      categories: CATEGORIES,
      natures: NATURES,
      cases: caseData.map((k) => ({
        id: k.id, category: k.category, nature: k.nature, ruleIds: k.ruleIds, title: k.title, trigger: k.trigger, featured: !!k.featured,
        client: k.clientId ? { name: nameOf(k.clientId)?.name, tagline: nameOf(k.clientId)?.tagline } : null,
        market: k.marketId ? ms.find((m) => m.id === k.marketId)?.name : null,
        targets: (k.targets || []).length, responders: responders.get(k.id) || 0, mine: mine.get(k.id) || null,
      })),
      markets: ms.map((m) => ({ id: m.id, name: m.name, label: m.label, basis: m.basis, summary: m.summary, asOf: m.asOf })),
      clients: cs.map((c) => ({ id: c.id, name: c.name, familiarityLabel: c.familiarityLabel, tagline: c.tagline, age: c.profile?.age ?? c.profile?.ageHint ?? null })),
      cells,
      archive: { scenarios: Object.keys(cells).length, feedback: archivedFb.n, pbs: archivedFb.pbs, mine: [...mine.keys()].filter(isArchived).length },
    };
  });

  // 안건을 열 때 쓰는 세션 행을 돌려준다. 세션 행은 기준안·대화를 담는 그릇일 뿐이고, V2 안건 상태(미평가/평가 완료)는 제출 여부로만 정한다.
  async function openSessionRow(me, caseId, restart = false) {
    const k = caseOf(caseId);
    const open = db.prepare(`SELECT * FROM sessions WHERE pb_id=? AND case_id=? ORDER BY id DESC LIMIT 1`).get(me.id, k.id);
    const version = G.latest(db, 'company').version;
    const pbVersion = G.latest(db, 'pb', me.id)?.version || null;
    if (open && (open.status === 'open' || !restart)) {
      // 대화 전이면 잃을 내용이 없으므로 현재 정책의 기준안으로 바꾼다. 되돌린 규칙이 계속 보이지 않게 하기 위해서다.
      const talked = db.prepare(`SELECT 1 FROM messages WHERE session_id=? AND role='pb' LIMIT 1`).get(open.id);
      if (open.status === 'open' && open.company_version !== version && !talked) {
        const fresh = JSON.stringify(await baselineFor(k.id, version));
        db.prepare(`UPDATE sessions SET company_version=?, pb_version=?, baseline=?, current=? WHERE id=? AND status='open'`).run(version, pbVersion, fresh, fresh, open.id);
        addMessage(open.id, 'system', `기준안 갱신 · 회사정책 v${version}`);
        return db.prepare('SELECT * FROM sessions WHERE id=?').get(open.id);
      }
      return open;
    }
    const baseline = await baselineFor(k.id, version);
    const r = db.prepare(`INSERT INTO sessions (pb_id, market_id, client_id, case_id, company_version, pb_version, baseline, current, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(me.id, k.marketId || '', k.clientId || '', k.id, version, pbVersion, JSON.stringify(baseline), JSON.stringify(baseline), now());
    addMessage(r.lastInsertRowid, 'system', `안건 시작 · 회사정책 v${version}`);
    return db.prepare('SELECT * FROM sessions WHERE id=?').get(r.lastInsertRowid);
  }

  route('POST', '/api/sessions', async ({ me, body }) => sessionView(await openSessionRow(me, body.caseId || `${body.marketId}:${body.clientId}`, !!body.restart)));

  route('GET', '/api/sessions/:id', ({ me, params }) => sessionView(getSession(Number(params[0]), me)));

  route('POST', '/api/sessions/:id/chat', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, '내용을 입력해 주세요');
    return chatTurn(s, text);
  });

  // PB 발언 한 번을 해석해 제안서를 고친다. V1 상담실 대화와 V2 'AI와 제안서 고치기'가 함께 쓴다.
  async function chatTurn(s, text) {
    addMessage(s.id, 'pb', text);
    const k = caseOf(s.case_id);
    const { market: m, client: c } = caseScene(k);
    const rules = G.effectiveRules(db, s.pb_id);
    const memories = retrieveMemories(db, { layer: 'both', pbId: s.pb_id, kase: k, market: m, client: c, limit: 5 });
    const before = parse(s.current);
    const history = db.prepare('SELECT role, text FROM messages WHERE session_id=? ORDER BY id').all(s.id);

    const llm = await interpretWithLlm({ text, proposal: before, market: m, client: c, rules, products, history, memories });
    const interp = llm?.interp || interpretFeedback(text, products);
    const overrides = mergeOverrides(parse(s.overrides, {}), interp);
    const bias = G.traitBias(rules);
    let after = before;
    if (changed(interp)) {
      // 평가 제출로 변하는 성장치는 캐릭터 표시용이다. 제안에는 PB 취향으로 반영된 규칙만 쓴다.
      const draft = draftFor(k, { rules, traits: { activity: 50 + bias.activity, boldness: 50 + bias.boldness }, overrides });
      after = await polishProposal(draft, { market: m, client: c, rules, memories });
    }
    const live = parse(s.live_scores, {});
    for (const [k2, v] of Object.entries(interp.scoreDeltas || {})) live[k2] = Math.max(0, Math.min(100, (live[k2] ?? 60) + v));
    const blocked = [...(c ? blockedAdds(interp, { client: c, rules, products }) : []), ...(after.blockedPatches || [])].filter(Boolean);
    const reply = llm?.reply || composeReply(interp, before, after, products, { blocked });
    const expression = llm?.expression || expressionFor(interp);
    addMessage(s.id, 'ai', reply, { expression, revised: changed(interp), interp });
    db.prepare('UPDATE sessions SET current=?, overrides=?, live_scores=? WHERE id=?').run(JSON.stringify(after), JSON.stringify(overrides), JSON.stringify(live), s.id);

    let autoLearned = [];
    if (changed(interp) && llmEnabled()) {
      const pbRow = db.prepare('SELECT name FROM pbs WHERE id=?').get(s.pb_id);
      const msgs = db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(s.id);
      const fbRow = allFeedback(db, 'WHERE f.session_id=?', s.id)[0] || null;
      const learned = await learnFromPbFeedback({
        db, pbId: s.pb_id, pbName: pbRow?.name || 'PB', kase: k, market: m, client: c,
        baseline: parse(s.baseline), finalProposal: after, feedback: fbRow, messages: msgs, products, trigger: 'revise',
      });
      autoLearned = learned.learned || [];
    }
    return { reply, expression, revised: changed(interp), proposal: after, liveScores: live, overrides, interp, blocked, autoLearned };
  }

  const readMarketView = (raw = {}) => {
    const stance = Math.max(-1, Math.min(1, Math.trunc(Number(raw.stance) || 0)));
    const pick = (list) => [...new Set(Array.isArray(list) ? list : [])].filter((tag) => ASSET_VIEWS[tag]);
    const rawUp = pick(raw.up);
    const rawDown = pick(raw.down);
    const up = rawUp.filter((tag) => !rawDown.includes(tag));
    const down = rawDown.filter((tag) => !rawUp.includes(tag));
    const reason = String(raw.reason || '').trim().slice(0, 500);
    if ((stance || up.length || down.length) && !reason) throw new HttpError(400, '시장 판단이 다른 이유를 적어 주세요');
    return { stance, up, down, reason };
  };

  route('POST', '/api/sessions/:id/submit', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 세션만 제출할 수 있습니다');
    const k = caseOf(s.case_id);
    const scores = {};
    for (const item of SCORE_ITEMS) {
      // 시장 시나리오가 없는 안건은 시장 판단 점수를 받지 않는다.
      if (item.id === 'market' && !k.marketId) continue;
      const v = Number(body.scores?.[item.id]);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 점수를 선택해 주세요`);
      scores[item.id] = v;
    }
    if (!TRIGGER_VIEWS[body.triggerView]) throw new HttpError(400, '새봄이 이 상황을 알린 시점이 적절했는지 골라 주세요');
    if (!TIMINGS[body.timing]) throw new HttpError(400, '연락 시점을 골라 주세요');
    if (!EXECUTION_MODES[body.execution]) throw new HttpError(400, '처리 방식을 골라 주세요');
    if (!ACTIONS[body.preferredAction]) throw new HttpError(400, '바람직한 활동 유형을 선택해 주세요');
    const comment = String(body.comment || '').trim().slice(0, 2000);
    if (!comment) throw new HttpError(400, '판단 근거를 한 줄 이상 적어 주세요');
    const ad = Math.max(-2, Math.min(2, Math.trunc(Number(body.activityDelta) || 0)));
    const bd = Math.max(-2, Math.min(2, Math.trunc(Number(body.boldnessDelta) || 0)));
    const marketView = k.marketId ? readMarketView(body.marketView) : { stance: 0, up: [], down: [], reason: '' };
    const overrides = parse(s.overrides, {});
    const baseline = normalize(parse(s.baseline), k);
    const final = normalize(parse(s.current), k);
    // 구성 요소 평가: 제안서에 실제로 있던 요소만 받는다.
    const known = new Map([...baseline.components, ...final.components].map((x) => [x.id, x]));
    const rejectedIds = [...new Set(Array.isArray(body.rejected) ? body.rejected : [])].filter((id) => known.has(id));
    const componentsView = { rejected: rejectedIds.map((id) => known.get(id)), missing: String(body.missing || '').trim().slice(0, 500) };
    const ids = new Set(products.map((p) => p.id));
    const rejectedItems = rejectedIds.filter((id) => id.startsWith('item:')).map((id) => id.slice(5));
    const removed = [...new Set([...(overrides.removed || []), ...(body.removed || []), ...rejectedItems])].filter((id) => ids.has(id));
    const added = [...new Set([...(overrides.added || []), ...(body.added || [])])].filter((id) => ids.has(id) && !removed.includes(id));
    const thresholdViews = {};
    for (const t of baseline.situation?.thresholds || []) {
      const v = body.thresholdViews?.[t.id];
      if (!v) continue;
      const dir = Math.sign(Number(v.dir) || 0);
      const value = v.value === '' || v.value == null ? null : Number(v.value);
      if (value != null && !Number.isFinite(value)) throw new HttpError(400, `${t.label} 제안값은 숫자로 적어 주세요`);
      thresholdViews[t.id] = { dir, value: dir ? value : null };
    }
    const conflictChoice = {};
    for (const c of baseline.situation?.conflicts || []) {
      const opt = body.conflictChoice?.[c.id];
      if (opt && CONFLICTS[c.id]?.options[opt]) conflictChoice[c.id] = opt;
    }
    const baselineMeta = { mode: baseline.mode, timing: baseline.timing, detector: k.detector || null };
    const ts = now();
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT INTO feedback (session_id, pb_id, market_id, client_id, case_id, company_version, baseline_action, final_action, preferred_action, scores, activity_delta, boldness_delta, removed, added, comment, principle, market_view, trigger_view, threshold_views, components, conflict_choice, execution, timing, baseline_meta, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(s.id, s.pb_id, s.market_id, s.client_id, k.id, s.company_version, baseline.action, final.action, body.preferredAction, JSON.stringify(scores), ad, bd, JSON.stringify(removed), JSON.stringify(added), comment, String(body.principle || '').trim().slice(0, 500), JSON.stringify(marketView),
        body.triggerView, JSON.stringify(thresholdViews), JSON.stringify(componentsView), JSON.stringify(conflictChoice), body.execution, body.timing, JSON.stringify(baselineMeta), ts);
      db.prepare(`UPDATE sessions SET status='submitted', submitted_at=? WHERE id=?`).run(ts, s.id);
      const pb = db.prepare('SELECT * FROM pbs WHERE id=?').get(s.pb_id);
      const before = pbPublic({ ...pb, is_admin: me.is_admin });
      const stats = parse(pb.stats, {});
      for (const item of SCORE_ITEMS) {
        if (scores[item.id] == null) continue;
        const cur = stats[item.id] || { sum: 0, n: 0 };
        stats[item.id] = { sum: cur.sum + scores[item.id] * 20, n: cur.n + 1 };
      }
      const activity = Math.max(0, Math.min(100, pb.activity + ad * 4));
      const boldness = Math.max(0, Math.min(100, pb.boldness + bd * 4));
      db.prepare('UPDATE pbs SET stats=?, activity=?, boldness=? WHERE id=?').run(JSON.stringify(stats), activity, boldness, pb.id);
      db.exec('COMMIT');
      const after = pbPublic({ ...db.prepare('SELECT * FROM pbs WHERE id=?').get(pb.id), is_admin: me.is_admin });
      const vals = Object.values(scores);
      const total = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 20);
      let autoLearned = [];
      if (llmEnabled()) {
        const { market: m, client: c } = caseScene(k);
        const fbSaved = allFeedback(db, 'WHERE f.session_id=?', s.id)[0];
        const msgs = db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(s.id);
        const learned = await learnFromPbFeedback({
          db, pbId: s.pb_id, pbName: me.name, kase: k, market: m, client: c,
          baseline, finalProposal: final, feedback: fbSaved, messages: msgs, products, trigger: 'submit',
        });
        autoLearned = learned.learned || [];
      }
      return { total, scores: Object.fromEntries(Object.entries(scores).map(([k2, v]) => [k2, v * 20])), before, after, autoLearned };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  // 다른 PB의 답을 본 뒤 평가하면 수집 자료가 오염되므로, 내가 평가한 안건만 공개한다.
  const canSeeAnswers = (me, caseId) => me.is_admin || !!db.prepare('SELECT 1 FROM feedback WHERE pb_id=? AND case_id=?').get(me.id, caseId);

  route('GET', '/api/compare', ({ me }) => {
    const fb = allFeedback(db);
    const groups = {};
    for (const f of fb) (groups[f.caseId] ||= []).push(f);
    const cells = {};
    for (const [id, list] of Object.entries(groups)) {
      const sum = summarizeScenario(list);
      cells[id] = canSeeAnswers(me, id) ? { n: sum.n, consensus: sum.consensus, topAction: sum.topAction, fit: sum.items.fit.avg } : { n: sum.n, locked: true };
    }
    const current = fb.filter((f) => !isArchived(f.caseId));
    const archived = fb.filter((f) => isArchived(f.caseId));
    const count = (list) => ({ feedback: list.length, pbs: new Set(list.map((f) => f.pbId)).size, scenarios: new Set(list.map((f) => f.caseId)).size });
    return {
      categories: CATEGORIES,
      cases: caseData.map((k) => ({ id: k.id, category: k.category, title: k.title, nature: k.nature })),
      markets: markets().map((m) => ({ id: m.id, name: m.name, label: m.label })), clients: clients().map((c) => ({ id: c.id, name: c.name, tagline: c.tagline })),
      cells, totals: count(current), archive: count(archived),
    };
  });

  route('GET', '/api/compare/:scenario', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 다른 PB의 의견을 볼 수 있습니다');
    const list = allFeedback(db, 'WHERE f.case_id=?', k.id);
    const conv = list.map((f) => ({ id: f.id, messages: db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(f.sessionId) }));
    const nameOf = (id) => products.find((p) => p.id === id)?.name || id;
    const summary = summarizeScenario(list);
    const named = (o) => Object.entries(o).map(([id, n]) => ({ id, name: nameOf(id), n })).sort((a, b) => b.n - a.n);
    const m = k.marketId ? market(k.marketId) : null;
    const c = k.clientId ? client(k.clientId) : null;
    return {
      case: caseMeta(k),
      market: m && { id: m.id, name: m.name, label: m.label }, client: c && { id: c.id, name: c.name, tagline: c.tagline },
      params: paramTable.filter((p) => summary.params[p.id]).map((p) => ({ ...p, votes: summary.params[p.id] })),
      summary: { ...summary, removed: named(summary.removed), added: named(summary.added) },
      baselineAction: list[0]?.baselineAction ? ACTIONS[list[0].baselineAction] : null,
      feedback: list.map((f) => ({ ...f, removed: f.removed.map(nameOf), added: f.added.map(nameOf), messages: conv.find((x) => x.id === f.id).messages })),
    };
  });

  route('GET', '/api/guidelines', ({ me }) => {
    const brief = (v) => v && { version: v.version, items: v.items };
    return { company: brief(G.latest(db, 'company')), pb: brief(G.latest(db, 'pb', me.id)) };
  });

  route('POST', '/api/guidelines/edit', ({ me, body }) => {
    const layer = body.layer === 'company' ? 'company' : 'pb';
    if (layer === 'company') requireAdmin(me);
    const text = String(body.text || '').trim();
    if (body.op !== 'delete' && !text) throw new HttpError(400, '내용을 입력해 주세요');
    try {
      return inTx(db, () => G.applyEdit(db, { layer, pbId: layer === 'pb' ? me.id : null, op: body.op, itemId: body.itemId, text, category: body.category, note: body.note, author: me.name }));
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  });

  // 다른 PB의 판단이 수집 전에 드러나지 않도록, 관리자가 아니면 회사정책 근거에서 이름과 원문을 뺀다.
  const historyView = (me, layer, pbId) => {
    const canRollback = !!me.is_admin || (layer === 'pb' && pbId === me.id);
    const versions = G.timeline(db, layer, pbId).map((v) => ({
      ...v,
      changes: v.changes.map((c) => (c.evidence && layer === 'company' && !me.is_admin ? { ...c, evidence: { summary: c.evidence.summary } } : c)),
    }));
    const open = db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE status='open'`).get().n;
    const talked = db.prepare(`SELECT COUNT(*) AS n FROM sessions s WHERE s.status='open' AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id=s.id AND m.role='pb')`).get().n;
    return {
      layer, pbId, canRollback, versions,
      initial: layer === 'pb' ? G.initialRestore(db, pbId) : null,
      openSessions: me.is_admin && layer === 'company' ? { open, talked } : null,
      pbs: me.is_admin ? db.prepare('SELECT id, name FROM pbs ORDER BY name').all() : [],
    };
  };

  route('GET', '/api/guidelines/history/company', ({ me }) => historyView(me, 'company', null));

  route('GET', '/api/guidelines/history/pb/:id', ({ me, params }) => {
    const pbId = Number(params[0]);
    if (pbId !== me.id) requireAdmin(me);
    if (!db.prepare('SELECT 1 FROM pbs WHERE id=?').get(pbId)) throw new HttpError(404, 'PB를 찾을 수 없습니다');
    return historyView(me, 'pb', pbId);
  });

  route('GET', '/api/guidelines/versions/:id/evidence/:item', ({ me, params }) => {
    const v = G.versionById(db, Number(params[0]));
    if (!v) throw new HttpError(404, '버전을 찾을 수 없습니다');
    if (v.layer === 'pb' && v.pbId !== me.id) requireAdmin(me);
    const change = v.changes.find((c) => c.id === decodeURIComponent(params[1]) && c.evidence);
    if (!change) throw new HttpError(404, '이 변경에는 연결된 평가가 없습니다');
    const ids = change.evidence.feedbackIds || [];
    const all = ids.length ? allFeedback(db, `WHERE f.id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
    const visible = v.layer === 'pb' ? all : all.filter((f) => canSeeAnswers(me, f.caseId));
    const nameOf = (id) => products.find((p) => p.id === id)?.name || id;
    const ms = markets();
    const cs = clients();
    return {
      total: all.length,
      locked: all.length - visible.length,
      feedback: visible.map((f) => ({
        id: f.id, pbName: f.pbName, createdAt: f.createdAt, companyVersion: f.companyVersion, scenario: f.caseId, title: caseTitle(f.caseId),
        market: ms.find((m) => m.id === f.marketId)?.name || f.marketId, client: cs.find((c) => c.id === f.clientId)?.tagline || f.clientId,
        baselineAction: ACTIONS[f.baselineAction], preferredAction: ACTIONS[f.preferredAction],
        activityDelta: f.activityDelta, boldnessDelta: f.boldnessDelta, removed: f.removed.map(nameOf), added: f.added.map(nameOf),
        comment: f.comment, principle: f.principle, marketView: f.marketView,
      })),
    };
  });

  route('POST', '/api/guidelines/rollback', ({ me, body }) => {
    const layer = body.layer === 'company' ? 'company' : 'pb';
    const pbId = layer === 'pb' ? Number(body.pbId ?? me.id) : null;
    if (layer === 'company' || pbId !== me.id) requireAdmin(me);
    const reason = String(body.reason || '').trim().slice(0, 200);
    if (!reason) throw new HttpError(400, '되돌리는 이유를 적어 주세요');
    try {
      return inTx(db, () => G.rollback(db, { layer, pbId, version: String(body.version), author: me.name, reason, expected: body.expected }));
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  });

  route('POST', '/api/analysis/run', async ({ me }) => {
    requireAdmin(me);
    const rules = G.effectiveRules(db);
    const fb = allFeedback(db);
    const statCands = [
      ...deriveCandidates({ feedback: fb, markets: markets(), clients: clients(), products, thresholds, caseInfo, params: effectiveParams(rules), conflictNow: (id) => effectiveConflict(rules, id) }),
      ...deriveRejectionCandidates({ feedback: fb, caseTitle }),
    ].map((c) => ({ ...c, source: 'stat' }));
    const reflected = await reflectCompanyFeedback({ db, feedback: fb, products, cases: caseData, currentRules: rules, statCandidates: statCands });
    const allCands = [...statCands, ...reflected.candidates];
    for (const c of allCands) {
      if (c.layer === 'company') {
        c.impact = simulateCandidate({ candidate: c, cases: caseData, draftFor, currentRules: rules, feedbackList: fb });
      }
    }
    return {
      found: allCands.length,
      added: saveCandidates(db, allCands),
      statFound: statCands.length,
      marketRulesFound: reflected.marketRulesFound,
      llmFound: reflected.llmFound,
      llmRan: reflected.llmRan,
    };
  });

  route('GET', '/api/agent/metrics', ({ me }) => {
    requireAdmin(me);
    return { llm: llmEnabled(), ...computeMetrics(db), recentRuns: recentAgentRuns(db, { limit: 12 }) };
  });

  route('GET', '/api/review', ({ me }) => {
    requireAdmin(me);
    return reviewSummary({ feedback: allFeedback(db), markets: markets(), clients: clients(), thresholds, caseTitle, params: effectiveParams(G.effectiveRules(db)) });
  });

  route('GET', '/api/candidates', ({ me }) => {
    const all = listCandidates(db);
    return me.is_admin ? all : all.filter((c) => c.pbId === me.id);
  });

  route('POST', '/api/candidates/:id/decide', ({ me, params, body }) => {
    const row = db.prepare('SELECT * FROM candidates WHERE id=?').get(Number(params[0]));
    if (!row) throw new HttpError(404, '후보를 찾을 수 없습니다');
    if (row.layer === 'company') requireAdmin(me);
    else if (row.pb_id !== me.id && !me.is_admin) throw new HttpError(403, '본인의 취향 후보만 결정할 수 있습니다');
    // 되돌린 후보는 분석을 다시 돌려도 올라오지 않으므로 필요하면 직접 다시 올린다.
    if (body.decision === 'reopen') {
      if (row.status !== 'reverted') throw new HttpError(400, '되돌린 후보만 다시 올릴 수 있습니다');
      db.prepare(`UPDATE candidates SET status='pending' WHERE id=?`).run(row.id);
      return { status: 'pending' };
    }
    if (row.status !== 'pending') throw new HttpError(400, '이미 결정된 후보입니다');
    if (body.decision === 'reject') {
      const ev = parse(row.evidence, {});
      db.prepare(`UPDATE candidates SET status='rejected', decided_by=?, decided_at=? WHERE id=?`).run(me.name, now(), row.id);
      if (ev.marketRuleIds?.length) {
        const upd = db.prepare(`UPDATE market_rules SET status='반려' WHERE id=?`);
        for (const mid of ev.marketRuleIds) upd.run(mid);
      }
      return { status: 'rejected' };
    }
    if (body.decision !== 'approve') throw new HttpError(400, '결정 값이 올바르지 않습니다');
    const text = String(body.text || row.text).trim();
    return inTx(db, () => {
      const rule = parse(row.rule);
      const evidence = parse(row.evidence, {});
      const v = G.applyEdit(db, {
        layer: row.layer, pbId: row.pb_id, op: 'add', text, category: row.category, rule,
        note: `피드백 반영: ${row.category}`, author: me.name, evidence, fingerprint: row.fingerprint,
      });
      const itemId = v.changes[0].id;
      db.prepare(`UPDATE candidates SET status='approved', text=?, decided_by=?, decided_at=?, applied_version=?, item_id=? WHERE id=?`).run(text, me.name, now(), v.version, itemId, row.id);
      if (evidence.memoryDraft?.lesson) {
        saveMemory(db, {
          layer: row.layer, pbId: row.pb_id, itemId, fingerprint: row.fingerprint,
          scope: evidence.memoryDraft.scope || { general: true }, lesson: evidence.memoryDraft.lesson,
          patch: rule, feedbackIds: evidence.feedbackIds || [],
        });
      }
      if (evidence.marketRuleIds?.length) {
        const upd = db.prepare(`UPDATE market_rules SET status='승인' WHERE id=?`);
        for (const mid of evidence.marketRuleIds) upd.run(mid);
      }
      return { status: 'approved', version: v.version };
    });
  });

  route('GET', '/api/export/feedback.json', ({ me }) => {
    requireAdmin(me);
    const sessions = new Map(db.prepare('SELECT id, baseline, current FROM sessions').all().map((s) => [s.id, s]));
    return allFeedback(db).map((f) => ({
      ...f,
      baseline: parse(sessions.get(f.sessionId)?.baseline),
      finalProposal: parse(sessions.get(f.sessionId)?.current),
      conversation: db.prepare(`SELECT role, text, created_at FROM messages WHERE session_id=? ORDER BY id`).all(f.sessionId),
    }));
  });

  route('GET', '/api/export/archive.json', ({ me }) => {
    requireAdmin(me);
    const ms = markets();
    const cs = clients();
    const sessions = new Map(db.prepare('SELECT id, baseline, current FROM sessions').all().map((x) => [x.id, x]));
    const feedback = allFeedback(db).filter((f) => isArchived(f.caseId));
    const body = {
      title: '시장×고객 종합 점검 (보관)',
      note: '기준집 안건 도입 전에 쓰던 시나리오 40개(시장 5종 × 고객 8명)와 그 시나리오에서 수집한 평가입니다.',
      exportedAt: now(),
      markets: ms,
      clients: cs,
      scenarios: ms.flatMap((m) => cs.map((c) => ({ id: `${m.id}:${c.id}`, title: `${m.name} × ${c.name}`, marketId: m.id, clientId: c.id, feedback: feedback.filter((f) => f.caseId === `${m.id}:${c.id}`).length }))),
      feedback: feedback.map((f) => ({
        ...f,
        baseline: parse(sessions.get(f.sessionId)?.baseline),
        finalProposal: parse(sessions.get(f.sessionId)?.current),
        conversation: db.prepare(`SELECT role, text, created_at FROM messages WHERE session_id=? ORDER BY id`).all(f.sessionId),
      })),
    };
    return { __raw: JSON.stringify(body, null, 2), type: 'application/json; charset=utf-8', filename: 'pb-archive-market-client.json' };
  });

  route('GET', '/api/export/feedback.csv', ({ me }) => {
    requireAdmin(me);
    const cols = ['feedback_id', 'created_at', 'pb', 'case_id', 'case_title', 'market_id', 'market', 'client_id', 'client', 'company_version', 'baseline_action', 'final_action', 'preferred_action', ...SCORE_ITEMS.map((s) => `score_${s.id}`), 'activity_delta', 'boldness_delta', 'removed', 'added', 'comment', 'principle', 'market_stance', 'market_up', 'market_down', 'market_reason', 'trigger_view', 'timing', 'execution', 'conflict_choice', 'threshold_views', 'rejected_components', 'missing_components'];
    const ms = markets();
    const cs = clients();
    const esc = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = allFeedback(db).map((f) => [f.id, f.createdAt, f.pbName, f.caseId, caseTitle(f.caseId), f.marketId, ms.find((m) => m.id === f.marketId)?.name, f.clientId, cs.find((c) => c.id === f.clientId)?.tagline, f.companyVersion, f.baselineAction, f.finalAction, f.preferredAction, ...SCORE_ITEMS.map((s) => f.scores[s.id]), f.activityDelta, f.boldnessDelta, f.removed.join('|'), f.added.join('|'), f.comment, f.principle, f.marketView.stance, (f.marketView.up || []).join('|'), (f.marketView.down || []).join('|'), f.marketView.reason, f.triggerView, f.timing, f.execution,
      Object.entries(f.conflictChoice).map(([id, o]) => `${id}:${o}`).join('|'), Object.entries(f.thresholdViews).map(([id, v]) => `${id}:${v.dir}${v.value != null ? `=${v.value}` : ''}`).join('|'),
      (f.components.rejected || []).map((c) => c.id).join('|'), f.components.missing || ''].map(esc).join(','));
    return { __raw: `﻿${cols.join(',')}\n${rows.join('\n')}\n`, type: 'text/csv; charset=utf-8', filename: 'pb-feedback.csv' };
  });

  route('GET', '/api/assets', ({ me }) => {
    requireAdmin(me);
    return { markets: markets(), clients: clients(), products };
  });

  route('POST', '/api/assets', ({ me, body }) => {
    requireAdmin(me);
    const kind = body.kind === 'client' ? 'client' : body.kind === 'market' ? 'market' : null;
    if (!kind) throw new HttpError(400, 'kind는 market 또는 client여야 합니다');
    const d = body.data;
    if (!d || typeof d !== 'object' || !/^[a-zA-Z0-9_-]{1,20}$/.test(d.id || '')) throw new HttpError(400, 'id는 영문·숫자 20자 이내여야 합니다');
    const req = kind === 'market' ? ['name', 'summary', 'regime', 'sections', 'aiView', 'tilts'] : ['name', 'tagline', 'familiarityLabel', 'profile', 'holdings', 'events'];
    const miss = req.filter((k) => d[k] == null);
    if (miss.length) throw new HttpError(400, `필수 항목이 없습니다: ${miss.join(', ')}`);
    db.prepare(`INSERT OR REPLACE INTO scenario_assets (kind, id, data, updated_by, updated_at) VALUES (?,?,?,?,?)`).run(kind, d.id, JSON.stringify(d), me.name, now());
    // 시나리오가 바뀌면 그 시장·고객을 쓰는 안건의 기준안을 모두 다시 만든다.
    db.exec('DELETE FROM case_baselines');
    return { ok: true };
  });

  registerV2({
    route, db, HttpError, caseOf, caseMeta, caseScene, clientView, sessionView, getSession, normalize, draftFor, addMessage, openSessionRow, chatTurn,
    products, markets, clients, caseData, paramTable, canSeeAnswers, isArchived, readJson,
    learnFromPbFeedback, retrieveMemories, polishProposal, llmEnabled,
  });

  const publicDir = path.join(ROOT, 'public');
  const serveStatic = (urlPath, res) => {
    // 기본 주소는 V2 화면이다. 기존 화면(V1)은 /v1/에서 그대로 쓸 수 있다.
    const redirect = { '/': '/v2/', '/v2': '/v2/', '/v1': '/v1/' }[urlPath];
    if (redirect) {
      res.writeHead(302, { location: redirect });
      return res.end();
    }
    // 폴더 주소(/v2/)는 그 폴더의 index.html을 연다. V1의 자원은 절대 경로(/css, /js)라 /v1/에서도 그대로 읽힌다.
    const rel = urlPath === '/v1/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '').replace(/(^|\/)$/, '$1index.html');
    const full = path.resolve(publicDir, rel);
    if (!full.startsWith(publicDir + path.sep) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream', 'cache-control': full.endsWith('.webp') ? 'public, max-age=86400' : 'no-cache' });
    fs.createReadStream(full).on('error', () => res.destroy()).pipe(res);
  };

  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2_000_000) {
        reject(new HttpError(413, '요청이 너무 큽니다'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'JSON 형식이 올바르지 않습니다'));
      }
    });
    req.on('error', reject);
  });

  const OPEN = new Set(['/api/meta', '/api/login']);
  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const send = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(payload));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/healthz') return send(200, { ok: true });
      if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);
      for (const r of routes) {
        const m = req.method === r.method && url.pathname.match(r.re);
        if (!m) continue;
        const ctx = { params: m.slice(1), query: url.searchParams, ip: String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress };
        ctx.body = req.method === 'POST' ? await readBody(req) : {};
        if (!OPEN.has(url.pathname)) ctx.me = auth(req);
        const out = await r.fn(ctx);
        if (out?.__raw != null) {
          res.writeHead(200, { 'content-type': out.type, 'content-disposition': `attachment; filename="${out.filename}"` });
          return res.end(out.__raw);
        }
        return send(200, out);
      }
      send(404, { error: '없는 경로입니다' });
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      if (e instanceof URIError || e.code === 'ERR_INVALID_URL') return send(400, { error: '잘못된 주소입니다' });
      console.error(e);
      send(500, { error: '서버 오류가 발생했습니다' });
    }
  });
  return { server, db };
}
