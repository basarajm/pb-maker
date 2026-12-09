// 개별 PB 자기개선 에이전트: 평가 제출·제안서 수정 대화에서 재사용 가능한 PB 취향을 추출하고,
// 회사정책 준법 가드레일과 철회 기억(suppressed_lessons)을 검증한 뒤 PB 취향 새 버전으로 자동 반영한다.
import { askJson, llmEnabled, PATCH_OP_SCHEMA } from '../llm.js';
import * as G from '../guidelines.js';
import { MARKET_TYPES, CLIENT_TYPES } from '../engine.js';
import { DETECTORS, CATEGORIES } from '../cases.js';
import { validateRuleForLayer, FORBIDDEN_ASSET_RE } from './patch.js';
import { saveMemory, logAgentRun } from './memory.js';

const PB_LEARN_SYSTEM = `당신은 증권사 PB의 평가와 제안서 수정 이력에서 그 PB 고유의 재사용 가능한 상담·제안 기준을 추출하는 자기개선 에이전트입니다.
규칙:
1. 이번 안건의 일회성 오타·임시 수치 수정은 무시하고, 앞으로 비슷한 안건에서 반복 적용할 만한 명확한 기준만 최대 2건 추출하세요. 추출할 기준이 없으면 lessons를 빈 배열로 돌려주세요.
2. 회사정책(투자성향 미진단 상품 권유 금지, 위험등급 초과 금지, 비적격 사모 금지, 선물·옵션·암호화폐 금지)을 위반하는 기준은 절대 만들지 마세요.
3. 기존 PB 취향(existing_pb_rules)과 중복되거나, PB가 이전에 삭제·되돌린 항목(suppressed_fingerprints)과 같은 기준은 다시 만들지 마세요.
4. 문구에는 업무 용어만 쓰고, 게임·캐릭터 표현(수습 PB, 새봄, 능력치 등)을 쓰지 마세요.`;

const PB_LEARN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lessons'],
  properties: {
    lessons: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['fingerprint', 'category', 'text', 'lesson', 'ruleType', 'activityDelta', 'boldnessDelta', 'productId', 'patchOps', 'scope'],
        properties: {
          fingerprint: { type: 'string' },
          category: { type: 'string', enum: ['제안 구성', '연락 시점', '처리 방식', '선호 상품', '제안 강도', '상담 원칙'] },
          text: { type: 'string' },
          lesson: { type: 'string' },
          ruleType: { type: 'string', enum: ['none', 'traitBias', 'productPrefer', 'traitShift', 'proposalPatch'] },
          activityDelta: { type: 'integer', enum: [-10, 0, 10] },
          boldnessDelta: { type: 'integer', enum: [-10, 0, 10] },
          productId: { type: 'string' },
          patchOps: { type: 'array', items: PATCH_OP_SCHEMA },
          scope: {
            type: 'object',
            additionalProperties: false,
            required: ['detectors', 'categories', 'clientTypes', 'marketTypes', 'general'],
            properties: {
              detectors: { type: 'array', items: { type: 'string' } },
              categories: { type: 'array', items: { type: 'string' } },
              clientTypes: { type: 'array', items: { type: 'string' } },
              marketTypes: { type: 'array', items: { type: 'string' } },
              general: { type: 'boolean' },
            },
          },
        },
      },
    },
  },
};

function normalizeScope(raw = {}) {
  const detectors = (raw.detectors || []).filter((d) => DETECTORS.includes(d));
  const categories = (raw.categories || []).filter((c) => Boolean(CATEGORIES[c]));
  const clientTypes = (raw.clientTypes || []).filter((t) => Boolean(CLIENT_TYPES[t]));
  const marketTypes = (raw.marketTypes || []).filter((t) => Boolean(MARKET_TYPES[t]));
  return { detectors, categories, clientTypes, marketTypes, general: Boolean(raw.general || (!detectors.length && !categories.length && !clientTypes.length && !marketTypes.length)) };
}

function buildWhenFromScope(scope) {
  const when = {};
  if (scope.detectors.length === 1) when.detector = scope.detectors[0];
  if (scope.clientTypes.length === 1) when.clientType = scope.clientTypes[0];
  if (scope.marketTypes.length === 1) when.marketType = scope.marketTypes[0];
  return Object.keys(when).length ? when : null;
}

function buildPbRule(item, scope) {
  const when = buildWhenFromScope(scope);
  if (item.ruleType === 'traitBias') {
    const r = { type: 'traitBias' };
    if (item.activityDelta) r.activity = item.activityDelta;
    if (item.boldnessDelta) r.boldness = item.boldnessDelta;
    return (r.activity || r.boldness) ? r : null;
  }
  if (item.ruleType === 'traitShift') {
    const r = { type: 'traitShift', when };
    if (item.activityDelta) r.activity = item.activityDelta;
    if (item.boldnessDelta) r.boldness = item.boldnessDelta;
    return (r.activity || r.boldness) ? r : null;
  }
  if (item.ruleType === 'productPrefer' && item.productId) {
    return { type: 'productPrefer', when, productId: item.productId };
  }
  if (item.ruleType === 'proposalPatch' && item.patchOps?.length) {
    return { type: 'proposalPatch', when, ops: item.patchOps };
  }
  return null;
}

export async function learnFromPbFeedback({ db, pbId, pbName, kase, market, client, baseline, finalProposal, feedback = null, messages = [], products = [], trigger = 'submit' }) {
  if (!llmEnabled()) return { skipped: true, reason: 'llm_disabled', learned: [], blocked: [] };

  const existingPb = G.latest(db, 'pb', pbId)?.items || [];
  const companyRules = G.latest(db, 'company')?.items || [];
  const suppressed = G.suppressedSet(db, pbId);
  const existingFps = new Set(existingPb.map((i) => i.fingerprint).filter(Boolean));
  const existingTexts = new Set(existingPb.map((i) => i.text.trim()));

  const content = `다음 PB(${pbName})의 ${trigger === 'revise' ? '제안서 수정 대화' : '안건 평가'}를 분석해, 앞으로 이 PB의 제안에 자동 반영할 개인 기준이 있다면 추출하세요.

<case>${JSON.stringify({ id: kase?.id, title: kase?.title, category: kase?.category, detector: kase?.detector, trigger: kase?.trigger })}</case>
<client>${JSON.stringify(client ? { tagline: client.tagline, riskLabel: client.riskLabel, age: client.profile?.age, contactLow: client.contactLow } : null)}</client>
<market>${JSON.stringify(market ? { name: market.name, regime: market.regime } : null)}</market>
<baseline>${JSON.stringify({ action: baseline?.action, timing: baseline?.timing, mode: baseline?.mode, items: (baseline?.items || []).map((i) => i.name), questions: (baseline?.questions || []).map((q) => q.text) })}</baseline>
<final_proposal>${JSON.stringify({ action: finalProposal?.action, timing: finalProposal?.timing, mode: finalProposal?.mode, items: (finalProposal?.items || []).map((i) => i.name), questions: (finalProposal?.questions || []).map((q) => q.text), todos: (finalProposal?.todos || []).map((t) => t.text), holds: (finalProposal?.holds || []).map((h) => h.text) })}</final_proposal>
<feedback>${JSON.stringify(feedback ? { preferredAction: feedback.preferredAction, timing: feedback.timing, execution: feedback.execution, activityDelta: feedback.activityDelta, boldnessDelta: feedback.boldnessDelta, comment: feedback.comment, principle: feedback.principle, missing: feedback.components?.missing || '', rejected: (feedback.components?.rejected || []).map((x) => `${x.kind}:${x.text}`) } : null)}</feedback>
<messages>${JSON.stringify(messages.slice(-10))}</messages>
<company_policy>${JSON.stringify(companyRules.map((r) => ({ id: r.id, text: r.text })))}</company_policy>
<existing_pb_rules>${JSON.stringify(existingPb.map((r) => ({ id: r.id, fingerprint: r.fingerprint, text: r.text })))}</existing_pb_rules>
<suppressed_fingerprints>${JSON.stringify([...suppressed])}</suppressed_fingerprints>
<products>${JSON.stringify(products.map((p) => ({ id: p.id, name: p.name })))}</products>`;

  let res;
  try {
    res = await askJson({ task: 'pb_learn', schema: PB_LEARN_SCHEMA, system: PB_LEARN_SYSTEM, content, maxTokens: 2500 });
  } catch (e) {
    logAgentRun(db, { kind: 'pb_auto', pbId, status: 'error', summary: e.message, payload: { caseId: kase?.id, trigger } });
    return { skipped: false, error: e.message, learned: [], blocked: [] };
  }

  const learned = [];
  const blocked = [];
  const rawLessons = Array.isArray(res?.lessons) ? res.lessons.slice(0, 2) : [];

  for (const item of rawLessons) {
    const text = String(item.text || '').trim().slice(0, 300);
    const lesson = String(item.lesson || text).trim().slice(0, 300);
    if (!text) continue;
    const rawKey = String(item.fingerprint || text).trim().toLowerCase().replace(/[^a-z0-9가-힣:_-]/g, '-').slice(0, 60);
    const fp = rawKey.startsWith(`pb:${pbId}:`) ? rawKey : `pb:${pbId}:${rawKey}`;

    if (suppressed.has(fp) || existingFps.has(fp) || existingTexts.has(text)) continue;
    if (FORBIDDEN_ASSET_RE.test(text) || FORBIDDEN_ASSET_RE.test(lesson)) {
      blocked.push(`G-11 금지 자산 포함으로 차단: ${text}`);
      continue;
    }

    const scope = normalizeScope(item.scope);
    const rawRule = buildPbRule(item, scope);
    const checked = validateRuleForLayer(rawRule, 'pb', products);
    if (!checked.ok) {
      blocked.push(`${text} (${checked.reason})`);
      continue;
    }
    if (checked.blocked?.length) blocked.push(...checked.blocked);

    const feedbackIds = feedback?.id ? [feedback.id] : [];
    const summary = trigger === 'revise'
      ? `'${kase?.title || kase?.id}' 제안서 수정 대화에서 자동 반영`
      : `'${kase?.title || kase?.id}' 안건 평가에서 자동 반영`;

    const ver = G.applyEdit(db, {
      layer: 'pb',
      pbId,
      op: 'add',
      text,
      category: item.category || '상담 원칙',
      rule: checked.rule,
      note: `자동 반영: ${summary}`,
      author: 'AI 에이전트(자동)',
      evidence: { scenario: kase?.id, summary, feedbackIds, auto: true },
      fingerprint: fp,
      auto: true,
    });
    const itemId = ver.changes[0].id;
    saveMemory(db, {
      layer: 'pb',
      pbId,
      itemId,
      fingerprint: fp,
      scope,
      lesson,
      patch: checked.rule,
      example: { caseId: kase?.id, title: kase?.title, trigger },
      feedbackIds,
    });
    existingFps.add(fp);
    existingTexts.add(text);
    learned.push({ id: itemId, text, category: item.category || '상담 원칙', version: ver.version, hasRule: !!checked.rule });
  }

  logAgentRun(db, {
    kind: 'pb_auto',
    pbId,
    status: 'ok',
    summary: learned.length ? `PB 취향 ${learned.length}건 자동 반영` : '자동 반영할 신규 취향 없음',
    payload: { caseId: kase?.id, trigger, learned, blocked },
  });
  return { skipped: false, learned, blocked };
}
