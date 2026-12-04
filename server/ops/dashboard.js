// 운영 대시보드 집계 서비스 (지점별 참여율, 대분류 커버리지·합의도, 이견 Top, 에이전트 실행 현황)
import { allFeedback, summarizeScenario } from '../analysis.js';
import { ACTIONS } from '../engine.js';
import { CATEGORIES } from '../cases.js';
import { computeMetrics } from '../agent/replay.js';
import { recentAgentRuns } from '../agent/memory.js';
import { llmInfo } from '../llm.js';
import * as G from '../guidelines.js';

export function buildOpsDashboard(db, { cases, isArchived }) {
  const activeCases = cases();
  const allFb = allFeedback(db).filter((f) => !isArchived(f.caseId));
  const users = db.prepare(`SELECT id, name, branch, role, active, last_login_at FROM pbs`).all();
  const activeUsers = users.filter((u) => u.active !== 0);

  // 안건별 최신 평가(PB당 1표) 집계
  const byCase = new Map();
  for (const f of allFb) {
    if (!byCase.has(f.caseId)) byCase.set(f.caseId, new Map());
    byCase.get(f.caseId).set(f.pbId, f);
  }

  const consensusRows = db.prepare(`SELECT case_id, status FROM case_consensus`).all();
  const consensusMap = new Map(consensusRows.map((r) => [r.case_id, r.status]));

  let agreedCount = 0;
  let splitCount = 0;
  const splitCases = [];
  for (const k of activeCases) {
    const map = byCase.get(k.id);
    if (!map || !map.size) continue;
    const list = [...map.values()];
    const sum = summarizeScenario(list);
    if (sum.consensus >= 0.8 || consensusMap.get(k.id) === 'resolved') agreedCount += 1;
    if (list.length >= 2 && sum.consensus < 0.8 && consensusMap.get(k.id) !== 'resolved') {
      splitCount += 1;
      splitCases.push({
        id: k.id,
        title: k.title,
        category: k.category,
        categoryLabel: CATEGORIES[k.category] || '',
        pbs: list.length,
        consensus: Math.round(sum.consensus * 100),
        topAction: ACTIONS[sum.topAction] || sum.topAction,
        status: consensusMap.get(k.id) || 'open',
      });
    }
  }
  splitCases.sort((a, b) => a.consensus - b.consensus || b.pbs - a.pbs);

  // 지점별 참여 현황
  const branchMap = new Map();
  for (const u of activeUsers) {
    const b = u.branch || '미지정';
    if (!branchMap.has(b)) branchMap.set(b, { branch: b, totalUsers: 0, activePbIds: new Set(), feedbackCount: 0, scoreSum: 0, scoreN: 0 });
    branchMap.get(b).totalUsers += 1;
  }
  const userBranch = new Map(users.map((u) => [u.id, u.branch || '미지정']));
  for (const f of allFb) {
    const b = userBranch.get(f.pbId) || '미지정';
    if (!branchMap.has(b)) branchMap.set(b, { branch: b, totalUsers: 0, activePbIds: new Set(), feedbackCount: 0, scoreSum: 0, scoreN: 0 });
    const row = branchMap.get(b);
    row.activePbIds.add(f.pbId);
    row.feedbackCount += 1;
    const vals = Object.values(f.scores || {}).filter((v) => typeof v === 'number' && v > 0);
    if (vals.length) {
      row.scoreSum += vals.reduce((a, x) => a + x, 0) / vals.length;
      row.scoreN += 1;
    }
  }
  const branches = [...branchMap.values()].map((r) => ({
    branch: r.branch,
    totalUsers: r.totalUsers,
    participatingUsers: r.activePbIds.size,
    participationRate: r.totalUsers ? Math.round((r.activePbIds.size / r.totalUsers) * 100) : 0,
    feedbackCount: r.feedbackCount,
    avgScore: r.scoreN ? Math.round((r.scoreSum / r.scoreN) * 10) / 10 : null,
  })).sort((a, b) => b.feedbackCount - a.feedbackCount);

  // 대분류별 커버리지 및 합의도
  const categories = Object.entries(CATEGORIES).filter(([c]) => c !== 'Z').map(([cat, label]) => {
    const catCases = activeCases.filter((k) => k.category === cat);
    let responded = 0;
    let resolved = 0;
    let consSum = 0;
    for (const k of catCases) {
      if (consensusMap.get(k.id) === 'resolved') resolved += 1;
      const map = byCase.get(k.id);
      if (map && map.size) {
        responded += 1;
        consSum += summarizeScenario([...map.values()]).consensus;
      }
    }
    return {
      category: cat,
      label,
      total: catCases.length,
      responded,
      resolved,
      avgConsensus: responded ? Math.round((consSum / responded) * 100) : null,
    };
  });

  const pendingCandidates = db.prepare(`SELECT COUNT(*) AS n FROM candidates WHERE status IN ('pending','pending_second_approval')`).get().n;
  const pendingProposals = db.prepare(`SELECT COUNT(*) AS n FROM case_proposals WHERE status='pending'`).get().n;
  const activeCampaigns = db.prepare(`SELECT COUNT(*) AS n FROM campaigns WHERE status='active'`).get().n;
  const discussionCount = db.prepare(`SELECT COUNT(*) AS n FROM discussions`).get().n;
  const revisionTotal = db.prepare(`SELECT COUNT(*) AS n FROM feedback_revisions WHERE kind='amend'`).get().n;
  const companyVer = G.latest(db, 'company');

  return {
    kpi: {
      totalUsers: activeUsers.length,
      participatingPbs: new Set(allFb.map((f) => f.pbId)).size,
      totalCases: activeCases.length,
      respondedCases: byCase.size,
      agreedCases: agreedCount,
      splitCases: splitCount,
      totalFeedback: allFb.length,
      revisionTotal,
      discussionCount,
      pendingCandidates,
      pendingProposals,
      activeCampaigns,
      companyVersion: companyVer?.version || '1.0',
      policyItemCount: companyVer?.items?.length || 0,
    },
    llm: llmInfo(),
    branches,
    categories,
    topSplits: splitCases.slice(0, 10),
    agent: {
      ...computeMetrics(db),
      recentRuns: recentAgentRuns(db, { limit: 10 }),
    },
  };
}
