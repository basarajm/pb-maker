// 회사정책 반성·합성 에이전트:
// 1) V3 시황별 상품 체크 규칙(market_rules)을 공용 회사정책 후보로 통합
// 2) LLM 연결 시 비정형 피드백(comment, missing, 수정 대화 diff, marketView.reason)에서 실행 가능한 회사정책 후보를 합성
import { askJson, llmEnabled, PATCH_OP_SCHEMA } from '../llm.js';
import { ACTIONS, MARKET_TYPES, CLIENT_TYPES } from '../engine.js';
import { DETECTORS, CATEGORIES, TIMINGS, EXECUTION_MODES } from '../cases.js';
import { validateRuleForLayer, FORBIDDEN_ASSET_RE } from './patch.js';
import { logAgentRun } from './memory.js';

const REFLECT_SYSTEM = `당신은 증권사 PB들의 평가 의견, 누락 지적(missing), 제안서 수정 대화 이력, 시황 규칙을 종합해 공용 회사정책 후보를 합성하는 분석 에이전트입니다.
규칙:
1. 기존 통계 후보와 겹치지 않으면서 여러 PB 의견이나 반복되는 실무 맥락을 관통하는 가치 있는 공용 기준만 최대 5건 도출하세요.
2. 가능하면 문구로만 남기지 말고, 제안 엔진이 바로 실행할 수 있는 구조화 패치(proposalPatch: 질문·할 일·보류·포인트 추가 등)나 시황 규칙(marketRule)으로 표현하세요.
3. 회사정책 핵심 준법 원칙(G-01~G-11: 미진단 권유 금지, 위험등급 초과 금지, 선물·옵션·암호화폐 금지 등)에 위배되는 후보는 절대 만들지 마세요.
4. 업무 도구형 문체를 사용하고, 게임·캐릭터 용어(수습 PB, 새봄, 능력치 등)는 쓰지 마세요.`;

const REFLECT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['fingerprint', 'category', 'text', 'summary', 'lesson', 'feedbackIds', 'ruleType', 'caseId', 'detector', 'clientType', 'marketType', 'action', 'timing', 'mode', 'patchOps'],
        properties: {
          fingerprint: { type: 'string' },
          category: { type: 'string', enum: ['제안 구성', '공통 원칙', '발동 조건', '연락 시점', '처리 방식', '시황 규칙'] },
          text: { type: 'string' },
          summary: { type: 'string' },
          lesson: { type: 'string' },
          feedbackIds: { type: 'array', items: { type: 'integer' } },
          ruleType: { type: 'string', enum: ['none', 'proposalPatch', 'actionPreference', 'timing', 'execution'] },
          caseId: { type: 'string' },
          detector: { type: 'string' },
          clientType: { type: 'string' },
          marketType: { type: 'string' },
          action: { type: 'string' },
          timing: { type: 'string' },
          mode: { type: 'string' },
          patchOps: { type: 'array', items: PATCH_OP_SCHEMA },
        },
      },
    },
  },
};

// V3 market_rules(상태 '후보')를 그룹화해 실행 가능한 회사정책 후보로 변환한다.
export function deriveMarketRuleCandidates(db) {
  let rows = [];
  try {
    rows = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id WHERE r.status='후보' ORDER BY r.id`).all();
  } catch {
    return [];
  }
  if (!rows.length) return [];
  const groups = new Map();
  for (const r of rows) {
    const key = [r.indicator, r.threshold.trim(), r.direction, r.product.trim().toLowerCase(), r.action].join('|');
    if (!groups.has(key)) groups.set(key, { sample: r, rows: [] });
    groups.get(key).rows.push(r);
  }
  const out = [];
  for (const [key, g] of groups) {
    const s = g.sample;
    if (FORBIDDEN_ASSET_RE.test(`${s.product} ${s.text} ${s.reason}`)) continue;
    const pbs = [...new Set(g.rows.map((x) => x.author_name))];
    const feedbackIds = [...new Set(g.rows.map((x) => x.feedback_id).filter(Boolean))];
    const reasons = [...new Set(g.rows.map((x) => x.reason).filter(Boolean))];
    out.push({
      layer: 'company',
      fingerprint: `market-rule:${key.slice(0, 120)}`,
      category: '시황 규칙',
      source: 'market_rule',
      text: s.text,
      rule: {
        type: 'marketRule',
        indicator: s.indicator,
        threshold: s.threshold,
        direction: s.direction,
        product: s.product,
        action: s.action,
        reason: reasons[0] || '',
        marketRuleIds: g.rows.map((x) => x.id),
      },
      evidence: {
        pbs,
        n: g.rows.length,
        feedbackIds,
        marketRuleIds: g.rows.map((x) => x.id),
        summary: `PB ${pbs.length}명이 등록한 시황별 상품 체크 규칙${reasons.length ? ` · 이유: ${reasons[0].slice(0, 60)}` : ''}`,
        memoryDraft: {
          scope: { general: true },
          lesson: `${s.text}${reasons[0] ? ` (${reasons[0]})` : ''}`,
        },
      },
    });
  }
  return out;
}

function buildWhen(c, caseIds) {
  const when = {};
  if (c.caseId && caseIds.has(c.caseId)) when.case = c.caseId;
  if (c.detector && DETECTORS.includes(c.detector)) when.detector = c.detector;
  if (c.clientType && CLIENT_TYPES[c.clientType]) when.clientType = c.clientType;
  if (c.marketType && MARKET_TYPES[c.marketType]) when.marketType = c.marketType;
  return Object.keys(when).length ? when : null;
}

function buildCompanyRule(c, caseIds, products) {
  const when = buildWhen(c, caseIds);
  if (c.ruleType === 'proposalPatch' && c.patchOps?.length) {
    return validateRuleForLayer({ type: 'proposalPatch', when, ops: c.patchOps }, 'company', products);
  }
  if (c.ruleType === 'actionPreference' && when && ACTIONS[c.action]) {
    return { ok: true, rule: { type: 'actionPreference', when, action: c.action } };
  }
  if (c.ruleType === 'timing' && when && TIMINGS[c.timing]) {
    return { ok: true, rule: { type: 'timing', when, timing: c.timing } };
  }
  if (c.ruleType === 'execution' && when && EXECUTION_MODES[c.mode]) {
    return { ok: true, rule: { type: 'execution', when, mode: c.mode } };
  }
  return { ok: true, rule: null };
}

export async function reflectCompanyFeedback({ db, feedback = [], products = [], cases = [], currentRules = [], statCandidates = [] }) {
  const marketRuleCands = deriveMarketRuleCandidates(db);
  if (!llmEnabled()) {
    return { candidates: marketRuleCands, llmRan: false, marketRulesFound: marketRuleCands.length, llmFound: 0 };
  }

  const validFbIds = new Set(feedback.map((f) => f.id));
  const caseIds = new Set(cases.map((k) => k.id));
  const pbNameById = new Map(feedback.map((f) => [f.id, f.pbName]));

  // 비정형 피드백 + 누락 요소 + 수정 대화 로그 수집
  const revMsgs = db.prepare(`SELECT session_id, text FROM messages WHERE role='pb' ORDER BY id DESC LIMIT 60`).all();
  const msgBySession = new Map();
  for (const m of revMsgs) {
    if (!msgBySession.has(m.session_id)) msgBySession.set(m.session_id, []);
    msgBySession.get(m.session_id).push(m.text);
  }

  const digest = feedback.slice(-50).map((f) => ({
    id: f.id,
    pb: f.pbName,
    caseId: f.caseId,
    baselineAction: f.baselineAction,
    finalAction: f.finalAction,
    preferredAction: f.preferredAction,
    comment: f.comment,
    principle: f.principle,
    missing: f.components?.missing || '',
    rejected: (f.components?.rejected || []).map((x) => `${x.kind}:${x.text}`),
    marketReason: f.marketView?.reason || '',
    reviseChats: msgBySession.get(f.sessionId) || [],
  }));

  if (!digest.length && !marketRuleCands.length) {
    return { candidates: marketRuleCands, llmRan: false, marketRulesFound: marketRuleCands.length, llmFound: 0 };
  }

  const content = `다음 PB 평가 기록, 누락 요소(missing), 제안서 수정 대화(reviseChats), 시황 규칙을 종합해 공용 회사정책 후보를 합성하세요.
이미 통계 후보(existing_stat_candidates)에 있는 내용이나 기존 회사정책(current_company_policy)에 이미 있는 항목은 중복 생성하지 마세요.
유효한 detector 목록: ${DETECTORS.join(', ')}
유효한 clientType 목록: ${Object.keys(CLIENT_TYPES).join(', ')}
유효한 marketType 목록: ${Object.keys(MARKET_TYPES).join(', ')}

<current_company_policy>${JSON.stringify(currentRules.filter((r) => (r.layer || 'company') === 'company').map((r) => ({ id: r.id, text: r.text })))}</current_company_policy>
<existing_stat_candidates>${JSON.stringify(statCandidates.map((c) => ({ fingerprint: c.fingerprint, category: c.category, text: c.text })))}</existing_stat_candidates>
<market_rule_candidates>${JSON.stringify(marketRuleCands.map((c) => ({ text: c.text, summary: c.evidence.summary })))}</market_rule_candidates>
<feedback_digest>${JSON.stringify(digest)}</feedback_digest>
<products>${JSON.stringify(products.map((p) => ({ id: p.id, name: p.name })))}</products>`;

  let res;
  try {
    res = await askJson({ task: 'company_reflect', schema: REFLECT_SCHEMA, system: REFLECT_SYSTEM, content, maxTokens: 3500 });
  } catch (e) {
    logAgentRun(db, { kind: 'company_reflect', status: 'error', summary: e.message, payload: {} });
    return { candidates: marketRuleCands, llmRan: false, error: e.message, marketRulesFound: marketRuleCands.length, llmFound: 0 };
  }

  const llmCands = [];
  const seenFp = new Set([...statCandidates.map((c) => c.fingerprint), ...marketRuleCands.map((c) => c.fingerprint)]);
  for (const item of (Array.isArray(res?.candidates) ? res.candidates : []).slice(0, 5)) {
    const text = String(item.text || '').trim().slice(0, 320);
    if (!text || FORBIDDEN_ASSET_RE.test(text)) continue;
    const rawFp = String(item.fingerprint || text).trim().toLowerCase().replace(/[^a-z0-9가-힣:_-]/g, '-').slice(0, 70);
    const fp = rawFp.startsWith('reflect:') ? rawFp : `reflect:${rawFp}`;
    if (seenFp.has(fp)) continue;

    const checked = buildCompanyRule(item, caseIds, products);
    if (!checked.ok) continue;

    const fids = [...new Set((item.feedbackIds || []).filter((id) => validFbIds.has(id)))];
    const pbs = [...new Set(fids.map((id) => pbNameById.get(id)).filter(Boolean))];
    const scope = {
      caseIds: item.caseId && caseIds.has(item.caseId) ? [item.caseId] : [],
      detectors: item.detector && DETECTORS.includes(item.detector) ? [item.detector] : [],
      categories: [],
      clientTypes: item.clientType && CLIENT_TYPES[item.clientType] ? [item.clientType] : [],
      marketTypes: item.marketType && MARKET_TYPES[item.marketType] ? [item.marketType] : [],
      general: !(item.caseId || item.detector || item.clientType || item.marketType),
    };
    seenFp.add(fp);
    llmCands.push({
      layer: 'company',
      fingerprint: fp,
      category: item.category || '공통 원칙',
      source: 'llm_reflect',
      text,
      rule: checked.rule,
      evidence: {
        pbs,
        n: fids.length,
        feedbackIds: fids,
        summary: String(item.summary || '비정형 피드백·수정 대화 종합 분석').slice(0, 200),
        memoryDraft: { scope, lesson: String(item.lesson || text).slice(0, 300) },
      },
    });
  }

  logAgentRun(db, {
    kind: 'company_reflect',
    status: 'ok',
    summary: `시황 규칙 ${marketRuleCands.length}건, AI 반성 후보 ${llmCands.length}건 도출`,
    payload: { marketRulesFound: marketRuleCands.length, llmFound: llmCands.length },
  });
  return { candidates: [...marketRuleCands, ...llmCands], llmRan: true, marketRulesFound: marketRuleCands.length, llmFound: llmCands.length };
}
