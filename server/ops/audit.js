// 감사로그 기록 및 조회 (SQLite + 파일 기반 DB일 때 JSONL 추가 기록)
import fs from 'node:fs';
import path from 'node:path';
import { now, parse } from '../db.js';

export function createAuditLogger(db, { auditFile = null } = {}) {
  function log({ actor, action, targetType = '', targetId = '', summary = '', detail = null, ip = '' }) {
    const ts = now();
    const actorId = actor?.id ?? null;
    const actorName = actor?.name || 'system';
    const actorRole = actor?.role || (actor?.is_admin ? 'admin' : 'pb');
    const detailJson = detail == null ? '{}' : JSON.stringify(detail);
    db.prepare(`
      INSERT INTO audit_logs (actor_id, actor_name, actor_role, action, target_type, target_id, summary, detail, ip, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(actorId, actorName, actorRole, String(action), String(targetType), String(targetId), String(summary).slice(0, 400), detailJson, String(ip || ''), ts);

    if (auditFile) {
      try {
        fs.mkdirSync(path.dirname(auditFile), { recursive: true });
        fs.appendFileSync(auditFile, JSON.stringify({ ts, actorId, actorName, actorRole, action, targetType, targetId, summary, detail, ip }) + '\n', 'utf8');
      } catch (e) {
        console.warn('[audit] JSONL 기록 실패:', e.message);
      }
    }
  }

  function list({ action = '', actor = '', limit = 100, offset = 0 } = {}) {
    const conds = [];
    const args = [];
    if (action) {
      conds.push('action = ?');
      args.push(action);
    }
    if (actor) {
      conds.push('actor_name LIKE ?');
      args.push(`%${actor}%`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    const off = Math.max(0, Number(offset) || 0);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${where}`).get(...args).n;
    const items = db.prepare(`SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, lim, off).map((r) => ({
      id: r.id,
      actorId: r.actor_id,
      actorName: r.actor_name,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      summary: r.summary,
      detail: parse(r.detail, {}),
      ip: r.ip,
      createdAt: r.created_at,
    }));
    return { total, items };
  }

  return { log, list };
}
