// AI PB 학습·평가·정책 데이터셋 패키지 생성기
// 1) rulebook.json : 승인된 전사 정책·실행 규칙·기준값·시황규칙·최종 합의안·교정 메모리
// 2) sft.jsonl     : 지도 미세조정용 (상황+고객+시장 → 최종 승인/수정 제안서)
// 3) dpo.jsonl     : 선호 학습용 (1차 기준안 rejected vs PB 수정/선호안 chosen)
// 4) golden.jsonl  : 골든 평가 벤치마크셋 (합의 확정 또는 70%+ 일치 안건)
import { now, parse } from '../db.js';
import { allFeedback, summarizeScenario } from '../analysis.js';
import { ACTIONS } from '../engine.js';
import { CATEGORIES } from '../cases.js';
import * as G from '../guidelines.js';

function toJsonl(rows) {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

function summarizeProposalText(p) {
  if (!p) return '';
  const parts = [
    `[제안 형태] ${p.actionLabel || ACTIONS[p.action] || p.action || ''}`,
    p.headline ? `[핵심 제안] ${p.headline}` : '',
    p.rationale?.length ? `[제안 이유]\n- ${p.rationale.join('\n- ')}` : '',
    p.questions?.length ? `[먼저 여쭐 질문]\n- ${p.questions.map((q) => q.text || q).join('\n- ')}` : '',
    p.items?.length ? `[대상 상품]\n- ${p.items.map((i) => `${i.name} (${i.riskLabel || i.risk}등급, ${i.side}): ${i.why || ''}`).join('\n- ')}` : '',
    p.todos?.length ? `[할 일]\n- ${p.todos.map((t) => `${t.when ? `[${t.when}] ` : ''}${t.text || t}`).join('\n- ')}` : '',
    p.holds?.length ? `[보류·제외]\n- ${p.holds.map((h) => h.text || h).join('\n- ')}` : '',
    p.risks?.length ? `[리스크 고지]\n- ${p.risks.join('\n- ')}` : '',
    p.script ? `[고객 대화 예시]\n${p.script}` : '',
  ].filter(Boolean);
  return parts.join('\n\n');
}

function buildUserPrompt(kase, session) {
  const s = parse(session?.baseline, {});
  const parts = [
    `[안건] ${kase?.id || ''} ${kase?.title || ''}`,
    kase?.trigger ? `[감지 계기] ${kase.trigger}` : '',
    kase?.situation?.length ? `[고객 상황]\n- ${kase.situation.join('\n- ')}` : '',
    s?.situation?.thresholds?.length ? `[적용 기준값] ${s.situation.thresholds.map((t) => `${t.id} ${t.label}=${t.value}${t.unit || ''}`).join(', ')}` : '',
  ].filter(Boolean);
  return parts.join('\n');
}

export function buildRulebookExport(db, { effectiveParams, cases }) {
  const company = G.latest(db, 'company');
  const rules = G.effectiveRules(db);
  const marketRules = db.prepare(`SELECT * FROM market_rules WHERE status='승인' ORDER BY id`).all().map((r) => ({
    id: r.id, indicator: r.indicator, threshold: r.threshold, direction: r.direction,
    product: r.product, action: r.action, reason: r.reason, text: r.text, createdAt: r.created_at,
  }));
  const memories = db.prepare(`SELECT id, item_id, scope, lesson, patch, created_at FROM agent_memories WHERE layer='company' AND active=1 ORDER BY id`).all().map((m) => ({
    id: m.id, itemId: m.item_id, scope: parse(m.scope, {}), lesson: m.lesson, patch: parse(m.patch, null), createdAt: m.created_at,
  }));
  const consensus = db.prepare(`SELECT * FROM case_consensus WHERE status='resolved' ORDER BY decided_at DESC`).all().map((c) => ({
    caseId: c.case_id, finalAction: c.final_action, finalActionLabel: ACTIONS[c.final_action] || '',
    conclusion: c.conclusion, decidedBy: c.decided_by, decidedAt: c.decided_at,
  }));

  return {
    format: 'pb-maker-rulebook-v3',
    exportedAt: now(),
    companyVersion: company?.version || '1.0',
    policyItems: company?.items || [],
    thresholds: effectiveParams(rules),
    approvedMarketRules: marketRules,
    companyMemories: memories,
    resolvedConsensus: consensus,
    activeCaseCount: cases().length,
  };
}

export function buildSftJsonl(db, { caseOf }) {
  const sessions = new Map(db.prepare('SELECT id, case_id, baseline, current, company_version FROM sessions').all().map((s) => [s.id, s]));
  const feedback = allFeedback(db);
  const rows = [];
  for (const f of feedback) {
    const s = sessions.get(f.sessionId);
    if (!s) continue;
    let kase = null;
    try { kase = caseOf(f.caseId); } catch { /* archived */ }
    const finalProp = parse(s.current);
    const scores = Object.values(f.scores || {}).filter((v) => typeof v === 'number');
    const avgScore = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : null;
    const revised = s.baseline !== s.current;
    rows.push({
      id: `sft-fb-${f.id}`,
      case_id: f.caseId,
      company_version: f.companyVersion,
      messages: [
        { role: 'system', content: '당신은 증권사 AI PB입니다. 회사 제안 기준과 준법 원칙을 지켜 고객 상황에 맞는 영업 제안서를 작성합니다.' },
        { role: 'user', content: buildUserPrompt(kase, s) },
        { role: 'assistant', content: summarizeProposalText(finalProp) },
      ],
      metadata: {
        feedback_id: f.id,
        preferred_action: f.preferredAction,
        final_action: f.finalAction,
        avg_score: avgScore,
        revised_by_pb: revised,
        pb_comment: f.comment,
        pb_principle: f.principle || '',
      },
    });
  }
  return toJsonl(rows);
}

export function buildDpoJsonl(db, { caseOf }) {
  const sessions = new Map(db.prepare('SELECT id, case_id, baseline, current, company_version FROM sessions').all().map((s) => [s.id, s]));
  const feedback = allFeedback(db);
  const rows = [];
  for (const f of feedback) {
    const s = sessions.get(f.sessionId);
    if (!s) continue;
    const baseline = parse(s.baseline);
    const finalProp = parse(s.current);
    const revised = s.baseline !== s.current;
    const actionChanged = f.preferredAction && f.preferredAction !== f.baselineAction;
    if (!revised && !actionChanged) continue;
    let kase = null;
    try { kase = caseOf(f.caseId); } catch { /* archived */ }
    const chosenText = revised
      ? summarizeProposalText(finalProp)
      : `${summarizeProposalText({ ...finalProp, action: f.preferredAction, actionLabel: ACTIONS[f.preferredAction] || f.preferredAction })}\n\n[PB 교정 근거]\n${f.comment}`;
    rows.push({
      id: `dpo-fb-${f.id}`,
      case_id: f.caseId,
      company_version: f.companyVersion,
      prompt: buildUserPrompt(kase, s),
      chosen: chosenText,
      rejected: summarizeProposalText(baseline),
      metadata: {
        feedback_id: f.id,
        pair_type: revised ? 'pb_revised_proposal' : 'pb_preferred_action_override',
        baseline_action: f.baselineAction,
        preferred_action: f.preferredAction,
        final_action: f.finalAction,
        pb_comment: f.comment,
      },
    });
  }
  return toJsonl(rows);
}

export function buildGoldenJsonl(db, { cases, isArchived }) {
  const activeCases = cases();
  const fb = allFeedback(db).filter((f) => !isArchived(f.caseId));
  const byCase = new Map();
  for (const f of fb) {
    if (!byCase.has(f.caseId)) byCase.set(f.caseId, new Map());
    byCase.get(f.caseId).set(f.pbId, f);
  }
  const consensusMap = new Map(db.prepare(`SELECT * FROM case_consensus WHERE status='resolved'`).all().map((c) => [c.case_id, c]));

  const rows = [];
  for (const k of activeCases) {
    const list = byCase.has(k.id) ? [...byCase.get(k.id).values()] : [];
    const cons = consensusMap.get(k.id);
    const sum = list.length ? summarizeScenario(list) : null;
    const isGolden = !!cons || (list.length >= 2 && sum && sum.consensus >= 0.7);
    if (!isGolden) continue;
    const expectedAction = cons?.final_action || sum?.topAction || '';
    rows.push({
      case_id: k.id,
      title: k.title,
      category: k.category,
      category_label: CATEGORIES[k.category] || '',
      trigger: k.trigger,
      situation: k.situation || [],
      source: cons ? 'resolved_consensus' : 'high_agreement',
      expected_action: expectedAction,
      expected_action_label: ACTIONS[expectedAction] || expectedAction,
      consensus_rate: sum ? Math.round(sum.consensus * 100) / 100 : null,
      responder_count: list.length,
      consensus_conclusion: cons?.conclusion || '',
      rationale_samples: list.map((f) => f.comment).filter(Boolean).slice(0, 5),
    });
  }
  return toJsonl(rows);
}
