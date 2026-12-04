// 평가 완료 안건 토론 스레드 · 공감 · 익명 마스킹 · AI 쟁점 요약 · 최종 합의 확정
import { now, parse } from '../db.js';
import { ACTIONS } from '../engine.js';
import { allFeedback, saveCandidates } from '../analysis.js';
import * as G from '../guidelines.js';
import { simulateCandidate } from '../agent/replay.js';

export const DISCUSSION_TAGS = ['의견', '이견', '질문', '근거', '중재'];

export function buildAnonMap(pbIds) {
  const uniq = [...new Set(pbIds.filter(Boolean))].sort((a, b) => a - b);
  const map = new Map();
  uniq.forEach((id, idx) => map.set(id, `PB #${idx + 1}`));
  return map;
}

export function createDiscussionService(db, { notifications, campaigns, getSetting, isPolicyManager, summarizeDiscussion, caseOf, getCases, draftFor, audit }) {
  function shouldMask(me, caseId) {
    if (isPolicyManager(me)) return false;
    const globalAnon = getSetting('anonymous_compare') === '1';
    return campaigns ? campaigns.isAnonymousCase(caseId, globalAnon) : globalAnon;
  }

  function isAnonymousActive(caseId) {
    const globalAnon = getSetting('anonymous_compare') === '1';
    return campaigns ? campaigns.isAnonymousCase(caseId, globalAnon) : globalAnon;
  }

  function getThread(me, caseId) {
    const rows = db.prepare('SELECT * FROM discussions WHERE case_id=? ORDER BY id ASC').all(caseId);
    const likes = db.prepare(`
      SELECT l.discussion_id, l.pb_id
      FROM discussion_likes l
      JOIN discussions d ON d.id=l.discussion_id
      WHERE d.case_id=?
    `).all(caseId);
    const likeCounts = new Map();
    const myLikes = new Set();
    for (const l of likes) {
      likeCounts.set(l.discussion_id, (likeCounts.get(l.discussion_id) || 0) + 1);
      if (l.pb_id === me.id) myLikes.add(l.discussion_id);
    }

    const masked = shouldMask(me, caseId);
    const anonActive = isAnonymousActive(caseId);
    const fbPbs = db.prepare('SELECT DISTINCT pb_id FROM feedback WHERE case_id=?').all(caseId).map((r) => r.pb_id);
    const anonMap = buildAnonMap([...fbPbs, ...rows.map((r) => r.pb_id)]);
    const displayName = (pbId, realName) => {
      if (!masked) return realName;
      const alias = anonMap.get(pbId) || 'PB';
      return pbId === me.id ? `나 (${alias})` : alias;
    };

    const items = rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      parentId: r.parent_id,
      pbId: masked && r.pb_id !== me.id ? null : r.pb_id,
      authorName: displayName(r.pb_id, r.author_name),
      isMine: r.pb_id === me.id,
      tag: r.tag,
      body: r.body,
      likes: likeCounts.get(r.id) || 0,
      liked: myLikes.has(r.id),
      createdAt: r.created_at,
    }));

    const consensusRow = db.prepare('SELECT * FROM case_consensus WHERE case_id=?').get(caseId);
    const consensus = consensusRow ? {
      caseId: consensusRow.case_id,
      status: consensusRow.status,
      summary: parse(consensusRow.summary_json, null),
      finalAction: consensusRow.final_action,
      finalActionLabel: ACTIONS[consensusRow.final_action] || consensusRow.final_action || '',
      conclusion: consensusRow.conclusion,
      candidateId: consensusRow.candidate_id,
      decidedBy: consensusRow.decided_by,
      decidedAt: consensusRow.decided_at,
      updatedAt: consensusRow.updated_at,
    } : { caseId, status: 'open', summary: null, finalAction: '', finalActionLabel: '', conclusion: '', candidateId: null, decidedBy: null, decidedAt: null };

    return { anonymous: anonActive, masked, tags: DISCUSSION_TAGS, comments: items, consensus };
  }

  function postComment(me, caseId, { parentId = null, tag = '의견', body = '' }) {
    const cleanBody = String(body || '').trim().slice(0, 1500);
    if (!cleanBody) throw new Error('토론 내용을 입력해 주세요');
    const cleanTag = DISCUSSION_TAGS.includes(tag) ? tag : '의견';
    let parentRow = null;
    if (parentId != null && parentId !== '') {
      parentRow = db.prepare('SELECT * FROM discussions WHERE id=? AND case_id=?').get(Number(parentId), caseId);
      if (!parentRow) throw new Error('원글을 찾을 수 없습니다');
    }
    const ts = now();
    const r = db.prepare(`
      INSERT INTO discussions (case_id, parent_id, pb_id, author_name, tag, body, created_at)
      VALUES (?,?,?,?,?,?,?)
    `).run(caseId, parentRow ? parentRow.id : null, me.id, me.name, cleanTag, cleanBody, ts);

    if (parentRow && parentRow.pb_id !== me.id) {
      notifications?.notify({
        pbId: parentRow.pb_id,
        kind: 'discussion_reply',
        title: `${caseId} 토론에 새 답글이 달렸어요`,
        body: cleanBody.slice(0, 120),
        link: `#/compare/${encodeURIComponent(caseId)}`,
      });
    }
    return { id: Number(r.lastInsertRowid), createdAt: ts };
  }

  function toggleLike(me, discussionId) {
    const row = db.prepare('SELECT id, case_id FROM discussions WHERE id=?').get(Number(discussionId));
    if (!row) throw new Error('댓글을 찾을 수 없습니다');
    const exists = db.prepare('SELECT 1 FROM discussion_likes WHERE discussion_id=? AND pb_id=?').get(row.id, me.id);
    if (exists) {
      db.prepare('DELETE FROM discussion_likes WHERE discussion_id=? AND pb_id=?').run(row.id, me.id);
    } else {
      db.prepare('INSERT INTO discussion_likes (discussion_id, pb_id, created_at) VALUES (?,?,?)').run(row.id, me.id, now());
    }
    const likes = db.prepare('SELECT COUNT(*) AS n FROM discussion_likes WHERE discussion_id=?').get(row.id).n;
    return { id: row.id, liked: !exists, likes };
  }

  async function summarize(me, caseId) {
    const k = caseOf(caseId);
    const fb = allFeedback(db, 'WHERE f.case_id=?', k.id);
    const thread = getThread(me, k.id);
    const summary = await summarizeDiscussion({ kase: k, feedbackList: fb, comments: thread.comments });
    const ts = now();
    const cur = db.prepare('SELECT * FROM case_consensus WHERE case_id=?').get(k.id);
    const status = cur?.status === 'resolved' ? 'resolved' : 'discussing';
    db.prepare(`
      INSERT INTO case_consensus (case_id, status, summary_json, final_action, conclusion, candidate_id, decided_by, decided_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(case_id) DO UPDATE SET status=excluded.status, summary_json=excluded.summary_json, updated_at=excluded.updated_at
    `).run(k.id, status, JSON.stringify(summary), cur?.final_action || '', cur?.conclusion || '', cur?.candidate_id || null, cur?.decided_by || null, cur?.decided_at || null, ts);
    return { ok: true, status, summary };
  }

  function resolve(me, caseId, { finalAction = '', conclusion = '', createCandidate = true }, ip = '') {
    const k = caseOf(caseId);
    const cleanConclusion = String(conclusion || '').trim().slice(0, 1000);
    if (!cleanConclusion) throw new Error('최종 합의 결론을 입력해 주세요');
    const action = ACTIONS[finalAction] ? finalAction : '';
    const ts = now();
    let candidateId = null;

    if (createCandidate) {
      const rules = G.effectiveRules(db);
      const fb = allFeedback(db);
      const caseFb = fb.filter((f) => f.caseId === k.id);
      const rule = action ? { type: 'actionPreference', when: { caseId: k.id }, action } : null;
      const cand = {
        layer: 'company',
        pbId: null,
        fingerprint: `consensus:${k.id}:${action || 'note'}`,
        category: action ? '활동 유형' : '공통 원칙',
        source: 'consensus',
        text: action ? `[합의 확정 · ${k.id}] ${ACTIONS[action]} — ${cleanConclusion}` : `[합의 확정 · ${k.id}] ${cleanConclusion}`,
        rule,
        evidence: {
          summary: `토론 합의 확정 (${me.name}, 참여 평가 ${caseFb.length}건)`,
          feedbackIds: caseFb.map((f) => f.id),
          pbs: [...new Set(caseFb.map((f) => f.pbName))],
        },
      };
      cand.impact = simulateCandidate({ candidate: cand, cases: getCases(), draftFor, currentRules: rules, feedbackList: fb });
      saveCandidates(db, [cand]);
      const saved = db.prepare('SELECT id FROM candidates WHERE fingerprint=?').get(cand.fingerprint);
      candidateId = saved?.id || null;
    }

    const cur = db.prepare('SELECT summary_json FROM case_consensus WHERE case_id=?').get(k.id);
    db.prepare(`
      INSERT INTO case_consensus (case_id, status, summary_json, final_action, conclusion, candidate_id, decided_by, decided_at, updated_at)
      VALUES (?,'resolved',?,?,?,?,?,?,?)
      ON CONFLICT(case_id) DO UPDATE SET status='resolved', final_action=excluded.final_action, conclusion=excluded.conclusion, candidate_id=excluded.candidate_id, decided_by=excluded.decided_by, decided_at=excluded.decided_at, updated_at=excluded.updated_at
    `).run(k.id, cur?.summary_json || '{}', action, cleanConclusion, candidateId, me.name, ts, ts);

    // 이 안건에 평가 또는 토론 참여한 PB들에게 합의 확정 알림
    const pbIds = [
      ...db.prepare('SELECT DISTINCT pb_id FROM feedback WHERE case_id=?').all(k.id).map((r) => r.pb_id),
      ...db.prepare('SELECT DISTINCT pb_id FROM discussions WHERE case_id=?').all(k.id).map((r) => r.pb_id),
    ].filter((id) => id !== me.id);
    notifications?.notifyMany(pbIds, {
      kind: 'consensus',
      title: `${k.id} 최종 합의안이 확정되었습니다`,
      body: cleanConclusion.slice(0, 140),
      link: `#/compare/${encodeURIComponent(k.id)}`,
    });
    audit?.log({ actor: me, action: 'consensus.resolve', targetType: 'case', targetId: k.id, summary: `안건 합의 확정: ${k.id} (${action ? ACTIONS[action] : '원칙'})`, detail: { finalAction: action, conclusion: cleanConclusion, candidateId }, ip });
    return { ok: true, status: 'resolved', candidateId, finalAction: action, conclusion: cleanConclusion };
  }

  return { getThread, postComment, toggleLike, summarize, resolve, shouldMask, isAnonymousActive };
}
