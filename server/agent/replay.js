// 섀도우 리플레이 검증기(후보 규칙 승인 전 전체 안건 영향도·회귀 시뮬레이션) 및 자기개선 성과 지표 집계.
import { ACTIONS } from '../engine.js';
import { TIMINGS, EXECUTION_MODES } from '../cases.js';
import { allFeedback, summarizeScenario } from '../analysis.js';
import { parse } from '../db.js';
import * as G from '../guidelines.js';

const friendlyAction = (code) => (code === 'no_action' ? '연락 안 함(보류)' : ACTIONS[code] || code);
const friendlyMode = (code) => (code === 'auto' ? 'AI 자동 알림·기록' : EXECUTION_MODES[code] || code);
const MODE_RANK = { judge: 2, confirm: 1, auto: 0 };
const TIME_RANK = { now: 3, week: 2, next: 1, none: 0 };

function diffProposal(before, after) {
  const changes = [];
  if (before.action !== after.action) {
    changes.push(`응대 방식: ${friendlyAction(before.action)} → ${friendlyAction(after.action)}`);
  }
  if (before.timing !== after.timing) {
    changes.push(`연락 시점: ${TIMINGS[before.timing] || before.timing} → ${TIMINGS[after.timing] || after.timing}`);
  }
  if (before.mode !== after.mode) {
    changes.push(`처리 방식: ${friendlyMode(before.mode)} → ${friendlyMode(after.mode)}`);
  }
  if ((before.situation?.fired ?? true) !== (after.situation?.fired ?? true)) {
    changes.push(`알림 여부: ${before.situation?.fired ? '알림 발송' : '안 보냄'} → ${after.situation?.fired ? '알림 발송' : '안 보냄'}`);
  }
  const diffList = (label, a = [], b = [], key = (x) => x.text || x.name) => {
    const sa = new Set(a.map(key));
    const sb = new Set(b.map(key));
    const added = [...sb].filter((x) => !sa.has(x));
    const removed = [...sa].filter((x) => !sb.has(x));
    if (added.length) changes.push(`${label} 추가: ${added.slice(0, 2).join(', ')}${added.length > 2 ? ` 외 ${added.length - 2}건` : ''}`);
    if (removed.length) changes.push(`${label} 제거: ${removed.slice(0, 2).join(', ')}${removed.length > 2 ? ` 외 ${removed.length - 2}건` : ''}`);
  };
  const itemKey = (x) => (x.weightText ? `${x.name} (${x.weightText})` : x.name);
  diffList('상품', before.items, after.items, itemKey);
  // 상품 집합은 같아도 매도·추천 순서가 바뀐 경우(예: X08 유동성 우선)를 포착한다.
  const bItems = (before.items || []).map((x) => x.name);
  const aItems = (after.items || []).map((x) => x.name);
  if (bItems.length >= 2 && bItems.length === aItems.length && bItems.every((n) => aItems.includes(n)) && bItems.join('|') !== aItems.join('|')) {
    changes.push(`상품 우선순위: ${bItems.slice(0, 2).join(' > ')} → ${aItems.slice(0, 2).join(' > ')}`);
  }
  diffList('주의 문구', before.alerts, after.alerts);
  diffList('질문', before.questions, after.questions);
  diffList('할 일', before.todos, after.todos);
  diffList('보류', before.holds, after.holds);
  diffList('포인트', before.points, after.points);
  if (!changes.length && before.headline && after.headline && before.headline !== after.headline) {
    changes.push(`제안 요지: ${before.headline} → ${after.headline}`);
  }
  if (!changes.length && JSON.stringify(before.rationale || []) !== JSON.stringify(after.rationale || [])) {
    const bR = before.rationale || [];
    const aR = after.rationale || [];
    let idx = 0;
    for (let i = 0; i < Math.max(bR.length, aR.length); i++) {
      if (bR[i] !== aR[i]) { idx = i; break; }
    }
    changes.push(`제안 근거: ${bR[idx] || '없음'} → ${aR[idx] || '없음'}`);
  }
  return changes;
}

// 바뀐 제안을 그 안건의 PB 평가(사람별 최신)와 비교해 개선·회귀를 판정한다.
// 보호 성격의 제안 형태. 이 형태에서 다른 형태로 바뀌면 기존 방침 완화로 본다.
export const PROTECTIVE = { alert: 'high', hold: 'high', referral: 'mid', no_action: 'mid' };
const JUDGE_DIMS = [['action', 'preferredAction', friendlyAction, '응대 방식'], ['timing', 'timing', (v) => TIMINGS[v] || v, '연락 시점'], ['mode', 'execution', friendlyMode, '처리 방식']];
export function judgeChange(before, after, list = []) {
  const latest = [...new Map(list.map((f) => [f.pbId, f])).values()];
  if (!latest.length) return { verdict: 'unrated', reason: 'PB 평가 없음', n: 0 };
  let better = 0;
  let worse = 0;
  const notes = [];
  for (const [pk, fk, fmt, label] of JUDGE_DIMS) {
    if (before[pk] === after[pk]) continue;
    const c = {};
    for (const f of latest) if (f[fk]) c[f[fk]] = (c[f[fk]] || 0) + 1;
    const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
    if (!top || top[1] / latest.length < 0.5) continue;
    const pref = `${label} '${fmt(top[0])}' ${top[1]}/${latest.length}명`;
    if (after[pk] === top[0]) {
      better += 1;
      notes.push(`PB 선호와 일치(${pref})`);
    } else if (before[pk] === top[0]) {
      worse += 1;
      notes.push(`PB 선호와 불일치(${pref})`);
    }
  }
  const verdict = better && worse ? 'mixed' : better ? 'improve' : worse ? 'regress' : 'neutral';
  return { verdict, reason: notes.join(' · ') || `PB 평가 ${latest.length}건과 직접 관련 없음`, n: latest.length };
}
// 개선안의 근거가 된 안건(의도한 변경 대상)
export function targetCases(candidate, feedbackList = []) {
  const ev = candidate.evidence || {};
  const ids = new Set(ev.feedbackIds || []);
  const out = new Set(feedbackList.filter((f) => ids.has(f.id)).map((f) => f.caseId));
  if (ev.scenario) out.add(ev.scenario);
  if (candidate.rule?.when?.case) out.add(candidate.rule.when.case);
  return out;
}

export function simulateCandidate({ candidate, cases, draftFor, currentRules, feedbackList = [] }) {
  if (!candidate?.rule) {
    return { simulated: false, note: '문구·메모리 후보(다음 LLM 제안 정제 단계에서 참고)', totalCases: cases.length, affectedCount: 0, affectedCases: [], regressionCount: 0, regressions: [] };
  }
  const fbByCase = new Map();
  for (const f of feedbackList) {
    if (!fbByCase.has(f.caseId)) fbByCase.set(f.caseId, []);
    fbByCase.get(f.caseId).push(f);
  }
  const previewItem = { id: 'CAND-PREVIEW', layer: candidate.layer || 'company', category: candidate.category, text: candidate.text, rule: candidate.rule };
  const nextRules = [...currentRules, previewItem];
  const affectedCases = [];
  const regressions = [];
  const targets = targetCases(candidate, feedbackList);
  const side = { total: 0, improve: 0, regress: 0, mixed: 0, neutral: 0, unrated: 0 };
  const loosened = [];

  for (const k of cases) {
    let before;
    let after;
    try {
      before = draftFor(k, { rules: currentRules });
      after = draftFor(k, { rules: nextRules });
    } catch {
      continue;
    }
    const changes = diffProposal(before, after);
    if (!changes.length) continue;
    if (PROTECTIVE[before.action] && !PROTECTIVE[after.action]) {
      loosened.push({ caseId: k.id, level: PROTECTIVE[before.action], from: friendlyAction(before.action), to: friendlyAction(after.action) });
    } else if (PROTECTIVE[before.action] === 'high' && before.action === after.action) {
      if ((MODE_RANK[after.mode] ?? 1) < (MODE_RANK[before.mode] ?? 1)) {
        loosened.push({ caseId: k.id, level: 'high', what: '처리 방식', from: friendlyMode(before.mode), to: friendlyMode(after.mode) });
      }
      if ((TIME_RANK[after.timing] ?? 1) < (TIME_RANK[before.timing] ?? 1)) {
        loosened.push({ caseId: k.id, level: 'high', what: '연락 시점', from: TIMINGS[before.timing] || before.timing, to: TIMINGS[after.timing] || after.timing });
      }
    }
    const role = targets.has(k.id) ? 'target' : 'side';
    const j = judgeChange(before, after, fbByCase.get(k.id) || []);
    if (role === 'side') {
      side.total += 1;
      side[j.verdict] += 1;
    }
    affectedCases.push({ caseId: k.id, title: k.title, beforeKey: before.action, afterKey: after.action, beforeAction: friendlyAction(before.action), afterAction: friendlyAction(after.action), changes, role, verdict: j.verdict, reason: j.reason });

    // 회귀 경고: 기존에 PB 2명 이상이 70%+ 합의하고 평균 4.0점 이상으로 높이 평가한 기준안의 핵심 형태가 뒤집히는 경우
    const list = fbByCase.get(k.id) || [];
    if (list.length >= 2) {
      const sum = summarizeScenario(list);
      const scoreVals = Object.values(sum.items).map((x) => x.avg).filter((v) => v > 0);
      const avgScore = scoreVals.length ? scoreVals.reduce((a, b) => a + b, 0) / scoreVals.length : 0;
      if (sum.consensus >= 0.7 && avgScore >= 4.0 && sum.topAction === before.action && after.action !== before.action) {
        regressions.push({
          caseId: k.id,
          title: k.title,
          reason: `기존 합의(${Math.round(sum.consensus * 100)}%, 평균 ${avgScore.toFixed(1)}점)였던 '${friendlyAction(before.action)}'이 '${friendlyAction(after.action)}'으로 변경됩니다`,
        });
      }
    }
  }
  let zeroReason = '';
  let untestable = false;
  if (!affectedCases.length) {
    const r = candidate.rule;
    if (r.when?.market && r.when?.client) {
      untestable = true;
      zeroReason = '시장×고객 종합 점검 전용 규칙이라 현재 일반 점검 안건에는 적용 대상이 없으며, 향후 종합 점검 제안 생성 시 반영됩니다.';
    } else if (r.type === 'marketView') {
      const mCnt = cases.filter((k) => k.marketId === r.when?.market).length;
      if (!mCnt) {
        untestable = true;
        zeroReason = '해당 시장 국면 안건이 현재 일반 점검 대상에 없어, 향후 동일 국면 종합 점검부터 적용됩니다.';
      } else {
        zeroReason = `해당 시장 국면 일반 안건 ${mCnt}건에서는 기존 제안과 결과가 같으며, 향후 종합 점검 제안부터 반영됩니다.`;
      }
    } else if (r.type === 'threshold') {
      zeroReason = `현재 점검 안건 ${cases.length}건 중 바뀐 경계 구간에 해당하는 사례가 없으며, 앞으로 변경된 기준 구간 고객부터 적용됩니다.`;
    } else if (r.type === 'marketRule') {
      zeroReason = `실시간 시황 조건이 충족될 때 작동하는 규칙이라 현재 일반 점검 안건 ${cases.length}건에서는 즉시 바뀌지 않습니다.`;
    } else {
      zeroReason = `현재 점검 안건 ${cases.length}건에서는 기존 제안과 결과가 같습니다.`;
    }
  }
  return {
    simulated: true,
    totalCases: cases.length,
    affectedCount: affectedCases.length,
    targetCount: affectedCases.length - side.total,
    zeroReason,
    untestable,
    side,
    loosened: loosened.slice(0, 8),
    affectedCases: affectedCases.sort((a, b) => (a.role === b.role ? 0 : a.role === 'target' ? -1 : 1)).slice(0, 12),
    regressionCount: regressions.length,
    regressions: regressions.slice(0, 8),
  };
}

// 회사정책 버전별 자기개선 성과 지표 및 PB 자동 반영 유지율 집계
export function computeMetrics(db) {
  const fb = allFeedback(db);
  const byVer = new Map();
  for (const f of fb) {
    const v = f.companyVersion || '1.0';
    if (!byVer.has(v)) byVer.set(v, []);
    byVer.get(v).push(f);
  }
  const revCounts = new Map();
  for (const r of db.prepare(`SELECT session_id, meta FROM messages WHERE role='ai'`).all()) {
    if (parse(r.meta, {}).revised) revCounts.set(r.session_id, (revCounts.get(r.session_id) || 0) + 1);
  }

  const versions = [...byVer.entries()].map(([version, list]) => {
    const n = list.length;
    const accepted = list.filter((f) => f.preferredAction === f.baselineAction).length;
    const scores = list.flatMap((f) => Object.values(f.scores || {}).filter((x) => Number.isFinite(x)));
    const avgScore = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : null;
    const revisions = list.reduce((s, f) => s + (revCounts.get(f.sessionId) || 0), 0);
    const rejected = list.reduce((s, f) => s + (f.components?.rejected?.length || 0), 0);
    return {
      version,
      feedbackCount: n,
      acceptanceRate: n ? Math.round((accepted / n) * 100) : 0,
      avgScore,
      avgRevisions: n ? Math.round((revisions / n) * 100) / 100 : 0,
      avgRejected: n ? Math.round((rejected / n) * 100) / 100 : 0,
    };
  });

  // PB 자동 반영 항목 통계
  const pbIds = db.prepare('SELECT id FROM pbs').all().map((r) => r.id);
  let autoTotal = 0;
  let autoActive = 0;
  for (const pbId of pbIds) {
    const hist = G.history(db, 'pb', pbId);
    const curIds = new Set((hist[0]?.items || []).map((i) => i.id));
    const seen = new Set();
    for (const v of hist) {
      for (const item of v.items) {
        if (item.auto && !seen.has(item.id)) {
          seen.add(item.id);
          autoTotal += 1;
          if (curIds.has(item.id)) autoActive += 1;
        }
      }
    }
  }
  const activeMemories = db.prepare('SELECT layer, COUNT(*) AS n FROM agent_memories WHERE active=1 GROUP BY layer').all();
  const memories = { company: 0, pb: 0 };
  for (const r of activeMemories) memories[r.layer] = r.n;

  return {
    versions,
    pbAuto: {
      total: autoTotal,
      active: autoActive,
      reverted: autoTotal - autoActive,
      retentionRate: autoTotal ? Math.round((autoActive / autoTotal) * 100) : null,
    },
    memories,
  };
}
