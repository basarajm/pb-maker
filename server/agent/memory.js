// 버전 귀속 에피소드 메모리(교정 사례 기억) 및 에이전트 실행 감사 로그 관리.
import { now, parse } from '../db.js';
import { marketTypes, clientTypes } from '../engine.js';

export function saveMemory(db, { layer, pbId = null, itemId = null, fingerprint, scope = {}, lesson, patch = null, example = {}, feedbackIds = [] }) {
  if (!fingerprint || !lesson) return null;
  const existing = db.prepare('SELECT id FROM agent_memories WHERE fingerprint=?').get(fingerprint);
  if (existing) {
    db.prepare(`UPDATE agent_memories SET item_id=COALESCE(?, item_id), scope=?, lesson=?, patch=?, example=?, source_feedback_ids=?, active=1 WHERE id=?`)
      .run(itemId, JSON.stringify(scope), lesson, patch ? JSON.stringify(patch) : null, JSON.stringify(example), JSON.stringify(feedbackIds), existing.id);
    return existing.id;
  }
  const r = db.prepare(`INSERT INTO agent_memories (layer, pb_id, item_id, fingerprint, scope, lesson, patch, example, source_feedback_ids, active, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(layer, pbId, itemId, fingerprint, JSON.stringify(scope), lesson, patch ? JSON.stringify(patch) : null, JSON.stringify(example), JSON.stringify(feedbackIds), 1, now());
  return Number(r.lastInsertRowid);
}

const mapMemory = (r) => ({
  id: r.id, layer: r.layer, pbId: r.pb_id, itemId: r.item_id, fingerprint: r.fingerprint,
  scope: parse(r.scope, {}), lesson: r.lesson, patch: parse(r.patch, null),
  example: parse(r.example, {}), feedbackIds: parse(r.source_feedback_ids, []),
  active: !!r.active, createdAt: r.created_at,
});

function scoreMemory(m, ctx) {
  const s = m.scope || {};
  let score = 0;
  const hasFilters = Boolean(s.caseIds?.length || s.detectors?.length || s.categories?.length || s.clientTypes?.length || s.marketTypes?.length);
  if (ctx.caseId && s.caseIds?.includes(ctx.caseId)) score += 6;
  if (ctx.detector && s.detectors?.includes(ctx.detector)) score += 4;
  if (ctx.category && s.categories?.includes(ctx.category)) score += 2;
  if (ctx.clientTypes?.length && s.clientTypes?.length) {
    for (const ct of ctx.clientTypes) if (s.clientTypes.includes(ct)) score += 2;
  }
  if (ctx.marketTypes?.length && s.marketTypes?.length) {
    for (const mt of ctx.marketTypes) if (s.marketTypes.includes(mt)) score += 2;
  }
  if (!hasFilters || s.general) score += 1;
  if (score > 0 && m.layer === 'pb') score += 1;
  return score;
}

// layer='company'는 1차 기준안 생성 전용(비교 가능성 보장). layer='both'는 PB 개인화·수정 대화 전용.
export function retrieveMemories(db, { layer = 'company', pbId = null, kase = null, market = null, client = null, limit = 5 } = {}) {
  const rows = layer === 'both' && pbId
    ? db.prepare(`SELECT * FROM agent_memories WHERE active=1 AND (layer='company' OR (layer='pb' AND pb_id=?)) ORDER BY id DESC`).all(pbId)
    : db.prepare(`SELECT * FROM agent_memories WHERE active=1 AND layer='company' ORDER BY id DESC`).all();
  const ctx = {
    caseId: kase?.id || null,
    detector: kase?.detector || null,
    category: kase?.category || null,
    clientTypes: client ? clientTypes(client) : [],
    marketTypes: market ? marketTypes(market) : [],
  };
  return rows
    .map(mapMemory)
    .map((m) => ({ m, score: scoreMemory(m, ctx) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.m.id - a.m.id)
    .slice(0, limit)
    .map((x) => x.m);
}

export function listMemories(db, { layer, pbId, activeOnly = true } = {}) {
  const conds = [];
  const args = [];
  if (activeOnly) conds.push('active=1');
  if (layer) { conds.push('layer=?'); args.push(layer); }
  if (pbId != null) { conds.push('pb_id=?'); args.push(pbId); }
  return db.prepare(`SELECT * FROM agent_memories ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY id DESC`).all(...args).map(mapMemory);
}

export function logAgentRun(db, { kind, pbId = null, sessionId = null, status = 'ok', summary = '', payload = {} }) {
  const r = db.prepare(`INSERT INTO agent_runs (kind, pb_id, session_id, status, summary, payload, created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(kind, pbId, sessionId, status, String(summary).slice(0, 400), JSON.stringify(payload), now());
  return Number(r.lastInsertRowid);
}

export function recentAgentRuns(db, { kind, pbId, limit = 20 } = {}) {
  const conds = [];
  const args = [];
  if (kind) { conds.push('kind=?'); args.push(kind); }
  if (pbId != null) { conds.push('pb_id=?'); args.push(pbId); }
  args.push(limit);
  return db.prepare(`SELECT * FROM agent_runs ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...args).map((r) => ({
    id: r.id, kind: r.kind, pbId: r.pb_id, sessionId: r.session_id, status: r.status, summary: r.summary, payload: parse(r.payload, {}), createdAt: r.created_at,
  }));
}
