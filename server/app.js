import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, now, newToken, parse, hashPassword, verifyPassword, sameCode } from './db.js';
import * as G from './guidelines.js';
import { ACTIONS, SCORE_ITEMS, TYPE_LABELS, RISK_LABELS, buildProposal, interpretFeedback, mergeOverrides, composeReply, expressionFor, changed, enrichHoldings, blockedAdds, analyzeClient } from './engine.js';
import { allFeedback, summarizeScenario, deriveCandidates, saveCandidates, listCandidates, THRESHOLDS } from './analysis.js';
import { llmEnabled, polishProposal, interpretWithLlm } from './llm.js';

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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const FEATURED = [
  ['m1', 'c01'], ['m1', 'c02'], ['m1', 'c03'], ['m1', 'c04'], ['m1', 'c05'], ['m1', 'c06'], ['m1', 'c07'], ['m1', 'c08'],
  ['m2', 'c02'], ['m2', 'c08'], ['m3', 'c03'], ['m3', 'c07'], ['m4', 'c04'], ['m4', 'c05'], ['m5', 'c06'], ['m5', 'c07'],
];

export function createApp({ dbFile = process.env.PB_DB || path.join(ROOT, 'data', 'pbmaker.db'), adminCode = process.env.ADMIN_CODE || 'pbmaker-admin', accessCode = process.env.ACCESS_CODE || '', thresholds = THRESHOLDS } = {}) {
  const db = openDb(dbFile);
  G.seedCompany(db, readJson('guidelines.seed.json'));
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
  function baselineFor(marketId, clientId, version) {
    const key = `${marketId}:${clientId}:${version}`;
    if (!baselineJobs.has(key)) baselineJobs.set(key, makeBaseline(marketId, clientId, version).finally(() => baselineJobs.delete(key)));
    return baselineJobs.get(key);
  }

  async function makeBaseline(marketId, clientId, version) {
    const row = db.prepare('SELECT data FROM baselines WHERE market_id=? AND client_id=? AND company_version=?').get(marketId, clientId, version);
    if (row) return parse(row.data);
    const m = market(marketId);
    const c = client(clientId);
    const rules = G.effectiveRules(db);
    const draft = buildProposal({ market: m, client: c, products, rules });
    const data = await polishProposal(draft, { market: m, client: c, rules });
    db.prepare('INSERT OR REPLACE INTO baselines (market_id, client_id, company_version, data) VALUES (?,?,?,?)').run(marketId, clientId, version, JSON.stringify(data));
    return data;
  }

  const clientView = (c, m) => {
    const rules = G.effectiveRules(db);
    const a = analyzeClient(c, m, products, rules);
    return { ...c, holdings: enrichHoldings(c, m, products), flags: a.reasons };
  };

  const sessionView = (s) => {
    const m = market(s.market_id);
    const c = client(s.client_id);
    const messages = db.prepare('SELECT role, text, meta, created_at FROM messages WHERE session_id=? ORDER BY id').all(s.id).map((r) => ({ role: r.role, text: r.text, meta: parse(r.meta, {}), createdAt: r.created_at }));
    return {
      id: s.id, status: s.status, companyVersion: s.company_version, pbVersion: s.pb_version,
      market: m, client: clientView(c, m), baseline: parse(s.baseline), proposal: parse(s.current), overrides: parse(s.overrides, {}), liveScores: parse(s.live_scores, {}), messages,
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
    llm: llmEnabled(), accessRequired: !!accessCode, actions: ACTIONS, scoreItems: SCORE_ITEMS, typeLabels: TYPE_LABELS, riskLabels: RISK_LABELS, thresholds,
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
    const counts = db.prepare('SELECT market_id, client_id, COUNT(DISTINCT pb_id) AS n FROM feedback GROUP BY market_id, client_id').all();
    const mine = db.prepare('SELECT market_id, client_id, status, id FROM sessions WHERE pb_id=? ORDER BY id').all(me.id);
    const cells = {};
    for (const m of ms) for (const c of cs) cells[`${m.id}:${c.id}`] = { featured: FEATURED.some(([a, b]) => a === m.id && b === c.id), responders: 0, mine: null };
    for (const r of counts) if (cells[`${r.market_id}:${r.client_id}`]) cells[`${r.market_id}:${r.client_id}`].responders = r.n;
    for (const r of mine) if (cells[`${r.market_id}:${r.client_id}`]) cells[`${r.market_id}:${r.client_id}`].mine = { status: r.status, id: r.id };
    return {
      markets: ms.map((m) => ({ id: m.id, name: m.name, label: m.label, basis: m.basis, summary: m.summary, asOf: m.asOf })),
      clients: cs.map((c) => ({ id: c.id, name: c.name, familiarityLabel: c.familiarityLabel, tagline: c.tagline, age: c.profile?.age ?? c.profile?.ageHint ?? null })),
      cells,
    };
  });

  route('POST', '/api/sessions', async ({ me, body }) => {
    const m = market(body.marketId);
    const c = client(body.clientId);
    const open = db.prepare(`SELECT * FROM sessions WHERE pb_id=? AND market_id=? AND client_id=? ORDER BY id DESC LIMIT 1`).get(me.id, m.id, c.id);
    if (open && (open.status === 'open' || !body.restart)) return sessionView(open);
    const version = G.latest(db, 'company').version;
    const pbVersion = G.latest(db, 'pb', me.id)?.version || null;
    const baseline = await baselineFor(m.id, c.id, version);
    const r = db.prepare(`INSERT INTO sessions (pb_id, market_id, client_id, company_version, pb_version, baseline, current, created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(me.id, m.id, c.id, version, pbVersion, JSON.stringify(baseline), JSON.stringify(baseline), now());
    addMessage(r.lastInsertRowid, 'system', `시나리오 시작 · 회사정책 v${version}`);
    return sessionView(db.prepare('SELECT * FROM sessions WHERE id=?').get(r.lastInsertRowid));
  });

  route('GET', '/api/sessions/:id', ({ me, params }) => sessionView(getSession(Number(params[0]), me)));

  route('POST', '/api/sessions/:id/chat', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, '내용을 입력해 주세요');
    addMessage(s.id, 'pb', text);
    const m = market(s.market_id);
    const c = client(s.client_id);
    const rules = G.effectiveRules(db, s.pb_id);
    const before = parse(s.current);
    const history = db.prepare('SELECT role, text FROM messages WHERE session_id=? ORDER BY id').all(s.id);

    const llm = await interpretWithLlm({ text, proposal: before, market: m, client: c, rules, products, history });
    const interp = llm?.interp || interpretFeedback(text, products);
    const overrides = mergeOverrides(parse(s.overrides, {}), interp);
    const pb = db.prepare('SELECT * FROM pbs WHERE id=?').get(s.pb_id);
    const bias = G.traitBias(rules);
    let after = before;
    if (changed(interp)) {
      const draft = buildProposal({ market: m, client: c, products, rules, traits: { activity: pb.activity + bias.activity, boldness: pb.boldness + bias.boldness }, overrides });
      after = await polishProposal(draft, { market: m, client: c, rules });
    }
    const live = parse(s.live_scores, {});
    for (const [k, v] of Object.entries(interp.scoreDeltas)) live[k] = Math.max(0, Math.min(100, (live[k] ?? 60) + v));
    const blocked = blockedAdds(interp, { client: c, rules, products });
    const reply = llm?.reply || composeReply(interp, before, after, products, { blocked });
    const expression = llm?.expression || expressionFor(interp);
    addMessage(s.id, 'ai', reply, { expression, revised: changed(interp), interp });
    db.prepare('UPDATE sessions SET current=?, overrides=?, live_scores=? WHERE id=?').run(JSON.stringify(after), JSON.stringify(overrides), JSON.stringify(live), s.id);
    return { reply, expression, revised: changed(interp), proposal: after, liveScores: live, overrides, interp };
  });

  route('POST', '/api/sessions/:id/submit', ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 세션만 제출할 수 있습니다');
    const scores = {};
    for (const item of SCORE_ITEMS) {
      const v = Number(body.scores?.[item.id]);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 점수를 선택해 주세요`);
      scores[item.id] = v;
    }
    if (!ACTIONS[body.preferredAction]) throw new HttpError(400, '바람직한 활동 유형을 선택해 주세요');
    const comment = String(body.comment || '').trim().slice(0, 2000);
    if (!comment) throw new HttpError(400, '판단 근거를 한 줄 이상 적어 주세요');
    const ad = Math.max(-2, Math.min(2, Math.trunc(Number(body.activityDelta) || 0)));
    const bd = Math.max(-2, Math.min(2, Math.trunc(Number(body.boldnessDelta) || 0)));
    const overrides = parse(s.overrides, {});
    const ids = new Set(products.map((p) => p.id));
    const removed = [...new Set([...(overrides.removed || []), ...(body.removed || [])])].filter((id) => ids.has(id));
    const added = [...new Set([...(overrides.added || []), ...(body.added || [])])].filter((id) => ids.has(id) && !removed.includes(id));
    const baseline = parse(s.baseline);
    const final = parse(s.current);
    const ts = now();
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT INTO feedback (session_id, pb_id, market_id, client_id, company_version, baseline_action, final_action, preferred_action, scores, activity_delta, boldness_delta, removed, added, comment, principle, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(s.id, s.pb_id, s.market_id, s.client_id, s.company_version, baseline.action, final.action, body.preferredAction, JSON.stringify(scores), ad, bd, JSON.stringify(removed), JSON.stringify(added), comment, String(body.principle || '').trim().slice(0, 500), ts);
      db.prepare(`UPDATE sessions SET status='submitted', submitted_at=? WHERE id=?`).run(ts, s.id);
      const pb = db.prepare('SELECT * FROM pbs WHERE id=?').get(s.pb_id);
      const before = pbPublic({ ...pb, is_admin: me.is_admin });
      const stats = parse(pb.stats, {});
      for (const item of SCORE_ITEMS) {
        const cur = stats[item.id] || { sum: 0, n: 0 };
        stats[item.id] = { sum: cur.sum + scores[item.id] * 20, n: cur.n + 1 };
      }
      const activity = Math.max(0, Math.min(100, pb.activity + ad * 4));
      const boldness = Math.max(0, Math.min(100, pb.boldness + bd * 4));
      db.prepare('UPDATE pbs SET stats=?, activity=?, boldness=? WHERE id=?').run(JSON.stringify(stats), activity, boldness, pb.id);
      db.exec('COMMIT');
      const after = pbPublic({ ...db.prepare('SELECT * FROM pbs WHERE id=?').get(pb.id), is_admin: me.is_admin });
      const total = Object.values(scores).reduce((a, b) => a + b, 0) * 4;
      return { total, scores: Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, v * 20])), before, after };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  // 다른 PB의 답을 본 뒤 평가하면 수집 자료가 오염되므로, 내가 평가한 안건만 공개한다.
  const canSeeAnswers = (me, marketId, clientId) => me.is_admin || !!db.prepare('SELECT 1 FROM feedback WHERE pb_id=? AND market_id=? AND client_id=?').get(me.id, marketId, clientId);

  route('GET', '/api/compare', ({ me }) => {
    const fb = allFeedback(db);
    const groups = {};
    for (const f of fb) (groups[`${f.marketId}:${f.clientId}`] ||= []).push(f);
    const cells = {};
    for (const [k, list] of Object.entries(groups)) {
      const s = summarizeScenario(list);
      const [mid, cid] = k.split(':');
      cells[k] = canSeeAnswers(me, mid, cid) ? { n: s.n, consensus: s.consensus, topAction: s.topAction, fit: s.items.fit.avg } : { n: s.n, locked: true };
    }
    const pbCount = new Set(fb.map((f) => f.pbId)).size;
    return { markets: markets().map((m) => ({ id: m.id, name: m.name, label: m.label })), clients: clients().map((c) => ({ id: c.id, name: c.name, tagline: c.tagline })), cells, totals: { feedback: fb.length, pbs: pbCount, scenarios: Object.keys(groups).length } };
  });

  route('GET', '/api/compare/:scenario', ({ me, params }) => {
    const [mid, cid] = decodeURIComponent(params[0]).split(':');
    const m = market(mid);
    const c = client(cid);
    if (!canSeeAnswers(me, mid, cid)) throw new HttpError(403, '이 안건을 먼저 평가하면 다른 PB의 의견을 볼 수 있습니다');
    const list = allFeedback(db, 'WHERE f.market_id=? AND f.client_id=?', mid, cid);
    const conv = list.map((f) => ({ id: f.id, messages: db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(f.sessionId) }));
    const nameOf = (id) => products.find((p) => p.id === id)?.name || id;
    const summary = summarizeScenario(list);
    const named = (o) => Object.entries(o).map(([id, n]) => ({ id, name: nameOf(id), n })).sort((a, b) => b.n - a.n);
    return {
      market: { id: m.id, name: m.name, label: m.label }, client: { id: c.id, name: c.name, tagline: c.tagline },
      summary: { ...summary, removed: named(summary.removed), added: named(summary.added) },
      baselineAction: list[0]?.baselineAction ? ACTIONS[list[0].baselineAction] : null,
      feedback: list.map((f) => ({ ...f, removed: f.removed.map(nameOf), added: f.added.map(nameOf), messages: conv.find((x) => x.id === f.id).messages })),
    };
  });

  route('GET', '/api/guidelines', ({ me }) => ({
    company: G.latest(db, 'company'), companyHistory: G.history(db, 'company'),
    pb: G.latest(db, 'pb', me.id), pbHistory: G.history(db, 'pb', me.id),
  }));

  route('POST', '/api/guidelines/edit', ({ me, body }) => {
    const layer = body.layer === 'company' ? 'company' : 'pb';
    if (layer === 'company') requireAdmin(me);
    const text = String(body.text || '').trim();
    if (body.op !== 'delete' && !text) throw new HttpError(400, '내용을 입력해 주세요');
    try {
      return G.applyEdit(db, { layer, pbId: layer === 'pb' ? me.id : null, op: body.op, itemId: body.itemId, text, category: body.category, note: body.note, author: me.name });
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  });

  route('POST', '/api/guidelines/rollback', ({ me, body }) => {
    const layer = body.layer === 'company' ? 'company' : 'pb';
    if (layer === 'company') requireAdmin(me);
    try {
      return G.rollback(db, { layer, pbId: layer === 'pb' ? me.id : null, version: String(body.version), author: me.name });
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  });

  route('POST', '/api/analysis/run', ({ me }) => {
    requireAdmin(me);
    const cands = deriveCandidates({ feedback: allFeedback(db), markets: markets(), clients: clients(), products, thresholds });
    return { found: cands.length, added: saveCandidates(db, cands) };
  });

  route('GET', '/api/candidates', ({ me }) => {
    const all = listCandidates(db);
    return me.is_admin ? all : all.filter((c) => c.pbId === me.id);
  });

  route('POST', '/api/candidates/:id/decide', ({ me, params, body }) => {
    const row = db.prepare('SELECT * FROM candidates WHERE id=?').get(Number(params[0]));
    if (!row) throw new HttpError(404, '후보를 찾을 수 없습니다');
    if (row.status !== 'pending') throw new HttpError(400, '이미 결정된 후보입니다');
    if (row.layer === 'company') requireAdmin(me);
    else if (row.pb_id !== me.id && !me.is_admin) throw new HttpError(403, '본인의 취향 후보만 결정할 수 있습니다');
    if (body.decision === 'reject') {
      db.prepare(`UPDATE candidates SET status='rejected', decided_by=?, decided_at=? WHERE id=?`).run(me.name, now(), row.id);
      return { status: 'rejected' };
    }
    if (body.decision !== 'approve') throw new HttpError(400, '결정 값이 올바르지 않습니다');
    const text = String(body.text || row.text).trim();
    const v = G.applyEdit(db, {
      layer: row.layer, pbId: row.pb_id, op: 'add', text, category: row.category, rule: parse(row.rule),
      note: `피드백 반영: ${row.category}`, author: me.name, evidence: parse(row.evidence),
    });
    db.prepare(`UPDATE candidates SET status='approved', text=?, decided_by=?, decided_at=?, applied_version=? WHERE id=?`).run(text, me.name, now(), v.version, row.id);
    return { status: 'approved', version: v.version };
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

  route('GET', '/api/export/feedback.csv', ({ me }) => {
    requireAdmin(me);
    const cols = ['feedback_id', 'created_at', 'pb', 'market_id', 'market', 'client_id', 'client', 'company_version', 'baseline_action', 'final_action', 'preferred_action', ...SCORE_ITEMS.map((s) => `score_${s.id}`), 'activity_delta', 'boldness_delta', 'removed', 'added', 'comment', 'principle'];
    const ms = markets();
    const cs = clients();
    const esc = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = allFeedback(db).map((f) => [f.id, f.createdAt, f.pbName, f.marketId, ms.find((m) => m.id === f.marketId)?.name, f.clientId, cs.find((c) => c.id === f.clientId)?.tagline, f.companyVersion, f.baselineAction, f.finalAction, f.preferredAction, ...SCORE_ITEMS.map((s) => f.scores[s.id]), f.activityDelta, f.boldnessDelta, f.removed.join('|'), f.added.join('|'), f.comment, f.principle].map(esc).join(','));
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
    db.prepare(kind === 'market' ? 'DELETE FROM baselines WHERE market_id=?' : 'DELETE FROM baselines WHERE client_id=?').run(d.id);
    return { ok: true };
  });

  const publicDir = path.join(ROOT, 'public');
  const serveStatic = (urlPath, res) => {
    const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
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
