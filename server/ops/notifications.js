// 인앱 알림함 서비스 (캠페인 배정, 현장 사례 제보 결과, 정책 변경 재평가, 토론 답글 등)
import { now } from '../db.js';

export function createNotificationService(db) {
  function notify({ pbId, kind, title, body = '', link = '#/board' }) {
    if (!pbId) return;
    db.prepare(`
      INSERT INTO notifications (pb_id, kind, title, body, link, created_at)
      VALUES (?,?,?,?,?,?)
    `).run(pbId, String(kind), String(title).slice(0, 120), String(body).slice(0, 400), String(link), now());
  }

  function notifyMany(pbIds, payload) {
    const uniq = [...new Set(pbIds.filter(Boolean))];
    for (const pbId of uniq) notify({ pbId, ...payload });
    return uniq.length;
  }

  function notifyPolicyManagers(payload) {
    const rows = db.prepare(`SELECT id FROM pbs WHERE role IN ('policy','admin') AND active=1`).all();
    return notifyMany(rows.map((r) => r.id), payload);
  }

  function listFor(pbId, limit = 30) {
    const items = db.prepare(`SELECT * FROM notifications WHERE pb_id=? ORDER BY id DESC LIMIT ?`).all(pbId, Math.max(1, Math.min(100, limit))).map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      link: r.link,
      read: !!r.read_at,
      readAt: r.read_at,
      createdAt: r.created_at,
    }));
    const unreadCount = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE pb_id=? AND read_at IS NULL`).get(pbId).n;
    return { unreadCount, items };
  }

  function markRead(pbId, { id, all = false } = {}) {
    const ts = now();
    if (all) {
      db.prepare(`UPDATE notifications SET read_at=? WHERE pb_id=? AND read_at IS NULL`).run(ts, pbId);
    } else if (id) {
      db.prepare(`UPDATE notifications SET read_at=? WHERE id=? AND pb_id=? AND read_at IS NULL`).run(ts, Number(id), pbId);
    }
    return { ok: true, unreadCount: db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE pb_id=? AND read_at IS NULL`).get(pbId).n };
  }

  return { notify, notifyMany, notifyPolicyManagers, listFor, markRead };
}
