// 평가 캠페인(라운드·대상 배정·마감 관리) 서비스
import { now, parse } from '../db.js';

export function createCampaignService(db, { notifications, allCases }) {
  function targetsMatch(camp, pb) {
    if (camp.target_type === 'all') return true;
    const vals = parse(camp.target_values, []);
    if (camp.target_type === 'branch') return vals.includes(pb.branch || '');
    if (camp.target_type === 'pbs') return vals.map(Number).includes(pb.id);
    return false;
  }

  function targetPbIds(camp) {
    const allPbs = db.prepare(`SELECT id, branch FROM pbs WHERE active=1`).all();
    return allPbs.filter((p) => targetsMatch(camp, p)).map((p) => p.id);
  }

  function formatCampaign(row, me, isManager) {
    const caseIds = parse(row.case_ids, []);
    const targetValues = parse(row.target_values, []);
    const myDone = caseIds.length
      ? db.prepare(`SELECT COUNT(DISTINCT case_id) AS n FROM feedback WHERE pb_id=? AND case_id IN (${caseIds.map(() => '?').join(',')})`).get(me.id, ...caseIds).n
      : 0;
    const dueMs = row.due_date ? Date.parse(`${row.due_date}T23:59:59+09:00`) : null;
    const daysLeft = dueMs && Number.isFinite(dueMs) ? Math.ceil((dueMs - Date.now()) / 864e5) : null;
    const out = {
      id: row.id,
      title: row.title,
      description: row.description,
      caseIds,
      totalCases: caseIds.length,
      myDone,
      myProgress: caseIds.length ? Math.round((myDone / caseIds.length) * 100) : 0,
      targetType: row.target_type,
      targetValues,
      dueDate: row.due_date || '',
      daysLeft,
      status: row.status,
      anonymousMode: !!row.anonymous_mode,
      assignedToMe: targetsMatch(row, me),
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
    if (isManager) {
      const pbs = targetPbIds(row);
      const totalPairs = pbs.length * caseIds.length;
      const donePairs = (pbs.length && caseIds.length)
        ? db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT pb_id, case_id FROM feedback WHERE pb_id IN (${pbs.map(() => '?').join(',')}) AND case_id IN (${caseIds.map(() => '?').join(',')}))`).get(...pbs, ...caseIds).n
        : 0;
      out.targetPbCount = pbs.length;
      out.teamDonePairs = donePairs;
      out.teamTotalPairs = totalPairs;
      out.teamProgress = totalPairs ? Math.round((donePairs / totalPairs) * 100) : 0;
    }
    return out;
  }

  function list(me, isManager = false) {
    const rows = db.prepare(`SELECT * FROM campaigns ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END, id DESC`).all();
    const formatted = rows.map((r) => formatCampaign(r, me, isManager));
    return isManager ? formatted : formatted.filter((c) => c.status === 'active' && c.assignedToMe);
  }

  function create({ title, description = '', caseIds = [], targetType = 'all', targetValues = [], dueDate = '', anonymousMode = false }, actor) {
    const cleanTitle = String(title || '').trim().slice(0, 100);
    if (!cleanTitle) throw new Error('캠페인 제목을 입력해 주세요');
    const validIds = new Set(allCases().map((c) => c.id));
    const cleanCases = [...new Set((Array.isArray(caseIds) ? caseIds : []).filter((id) => validIds.has(id)))];
    if (!cleanCases.length) throw new Error('캠페인에 포함할 안건을 1건 이상 선택해 주세요');
    const tType = ['all', 'branch', 'pbs'].includes(targetType) ? targetType : 'all';
    const tVals = Array.isArray(targetValues) ? targetValues : [];
    const due = /^\d{4}-\d{2}-\d{2}$/.test(String(dueDate || '').trim()) ? String(dueDate).trim() : '';
    const r = db.prepare(`
      INSERT INTO campaigns (title, description, case_ids, target_type, target_values, due_date, status, anonymous_mode, created_by, created_at)
      VALUES (?,?,?,?,?,?,'active',?,?,?)
    `).run(cleanTitle, String(description || '').trim().slice(0, 400), JSON.stringify(cleanCases), tType, JSON.stringify(tVals), due, anonymousMode ? 1 : 0, actor.name, now());
    const row = db.prepare('SELECT * FROM campaigns WHERE id=?').get(r.lastInsertRowid);
    const pbIds = targetPbIds(row);
    notifications?.notifyMany(pbIds, {
      kind: 'campaign',
      title: `새 평가 캠페인 배정: ${cleanTitle}`,
      body: `안건 ${cleanCases.length}건${due ? ` · 마감 ${due}` : ''}`,
      link: '#/board',
    });
    return { id: Number(r.lastInsertRowid), notified: pbIds.length };
  }

  function setStatus(id, status) {
    const st = status === 'closed' ? 'closed' : 'active';
    const row = db.prepare('SELECT id FROM campaigns WHERE id=?').get(Number(id));
    if (!row) throw new Error('캠페인을 찾을 수 없습니다');
    db.prepare('UPDATE campaigns SET status=? WHERE id=?').run(st, row.id);
    return { id: row.id, status: st };
  }

  function isAnonymousCase(caseId, globalAnonymous = false) {
    if (globalAnonymous) return true;
    const rows = db.prepare(`SELECT case_ids FROM campaigns WHERE status='active' AND anonymous_mode=1`).all();
    return rows.some((r) => parse(r.case_ids, []).includes(caseId));
  }

  return { list, create, setStatus, isAnonymousCase };
}
