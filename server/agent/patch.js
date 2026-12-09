// 구조화 제안서 패치 엔진 및 결정론적 준법 가드레일 검증기.
// LLM 에이전트나 PB 자동 반영 규칙이 제안서를 수정할 때, 회사정책의 하드 금지·한도 규칙을 절대 우회할 수 없도록 보장한다.
import { ACTIONS, ruleOf, ruleMatches, toItem, blockedReason } from '../engine.js';

export const VALID_TIMINGS = new Set(['now', 'week', 'next', 'none']);
export const VALID_MODES = new Set(['auto', 'confirm', 'judge']);
export const PB_ALLOWED_RULE_TYPES = new Set(['traitBias', 'productPrefer', 'traitShift', 'proposalPatch']);

// G-11 취급 금지 자산 키워드 (보류·경고 문구 외 제안 요소에 포함 불가)
export const FORBIDDEN_ASSET_RE = /선물|옵션|암호화폐|가상자산|비트코인|이더리움|코인\s*(투자|매수|추천)|레버리지\s*선물/i;

const cleanText = (v, max = 220) => String(v || '').trim().slice(0, max);
const slug = (s) => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || Math.random().toString(36).slice(2, 8);

function isBannedByCompany(product, { rules = [], scenario = {} }) {
  return rules.some((r) => (r.layer || 'company') === 'company'
    && r.rule?.type === 'productBan'
    && ruleMatches(r.rule.when, scenario)
    && (r.rule.productId === product.id || (product.tags || []).includes(r.rule.tag)));
}

export function validatePatchOp(op, ctx = {}) {
  if (!op || typeof op !== 'object' || !op.op) return { ok: false, reason: '잘못된 패치 형식입니다' };
  const { client, rules = [], products = [], scenario = {}, layer = 'company', kase = null } = ctx;
  const text = cleanText(op.text);
  const needsSafeText = ['addQuestion', 'addTodo', 'addPoint', 'addRecord'].includes(op.op);
  if (needsSafeText && !text) return { ok: false, reason: `${op.op}: 내용이 비어 있습니다` };
  if (needsSafeText && FORBIDDEN_ASSET_RE.test(text)) {
    return { ok: false, reason: 'G-11: 선물·옵션·암호화폐 관련 제안은 포함할 수 없습니다' };
  }

  switch (op.op) {
    case 'addQuestion':
      return { ok: true, op: { op: 'addQuestion', id: `q:p-${slug(op.id || text)}`, text } };
    case 'addTodo': {
      const when = cleanText(op.when || '상담 전', 40);
      return { ok: true, op: { op: 'addTodo', id: `todo:p-${slug(op.id || text)}`, when, text } };
    }
    case 'addHold':
      if (!text) return { ok: false, reason: 'addHold: 내용이 비어 있습니다' };
      return { ok: true, op: { op: 'addHold', id: `hold:p-${slug(op.id || text)}`, text } };
    case 'addPoint':
      return { ok: true, op: { op: 'addPoint', id: `pt:p-${slug(op.id || text)}`, text } };
    case 'addRecord':
      return { ok: true, op: { op: 'addRecord', id: `rec:p-${slug(op.id || text)}`, text } };
    case 'removeComponent': {
      const target = cleanText(op.componentId || op.id, 80);
      if (!target) return { ok: false, reason: 'removeComponent: 대상 ID가 없습니다' };
      if (layer === 'pb' && target.startsWith('alert:')) {
        return { ok: false, reason: '내부통제 경고 항목은 개인 취향으로 제거할 수 없습니다' };
      }
      return { ok: true, op: { op: 'removeComponent', componentId: target } };
    }
    case 'setTiming': {
      const timing = String(op.timing || '');
      if (!VALID_TIMINGS.has(timing)) return { ok: false, reason: `알 수 없는 연락 시점: ${timing}` };
      return { ok: true, op: { op: 'setTiming', timing } };
    }
    case 'setMode': {
      const mode = String(op.mode || '');
      if (!VALID_MODES.has(mode)) return { ok: false, reason: `알 수 없는 처리 방식: ${mode}` };
      return { ok: true, op: { op: 'setMode', mode } };
    }
    case 'setAction': {
      const action = String(op.action || '');
      if (!ACTIONS[action]) return { ok: false, reason: `알 수 없는 제안 형태: ${action}` };
      if (client && !client.riskGrade && ['recommend', 'new_product', 'rebalance'].includes(action) && ruleOf(rules, 'requireProfile')) {
        return { ok: false, reason: 'G-01: 투자성향 진단 전에는 상품 권유·매매 형태로 바꿀 수 없습니다' };
      }
      if (layer === 'pb' && kase?.facts?.kind === 'fraud' && action !== 'alert') {
        return { ok: false, reason: 'L-10: 금융사기 의심 안건은 개인 취향으로 내부통제 점검을 해제할 수 없습니다' };
      }
      return { ok: true, op: { op: 'setAction', action } };
    }
    case 'addProduct': {
      const pid = String(op.productId || '');
      const p = products.find((x) => x.id === pid);
      if (!p) return { ok: false, reason: `알 수 없는 상품 코드: ${pid}` };
      if (client) {
        const why = blockedReason(p, { client, rules });
        if (why) return { ok: false, reason: why };
      }
      if (isBannedByCompany(p, { rules, scenario })) {
        return { ok: false, reason: `회사정책에 의해 제외된 상품(${p.name})은 추가할 수 없습니다` };
      }
      return { ok: true, op: { op: 'addProduct', productId: pid, why: cleanText(op.why || '제안 기준 반영으로 추가', 140) } };
    }
    case 'removeProduct': {
      const pid = String(op.productId || '');
      if (!pid) return { ok: false, reason: 'removeProduct: 상품 코드가 없습니다' };
      return { ok: true, op: { op: 'removeProduct', productId: pid } };
    }
    default:
      return { ok: false, reason: `지원하지 않는 패치 연산: ${op.op}` };
  }
}

// PB 자동 반영 저장 전 규칙 수준 검증 (안건 독립적 정적 검사)
export function validateRuleForLayer(rule, layer = 'pb', products = []) {
  if (!rule) return { ok: true, rule: null };
  if (typeof rule !== 'object' || !rule.type) return { ok: false, reason: '규칙 형식이 올바르지 않습니다' };
  if (layer === 'pb' && !PB_ALLOWED_RULE_TYPES.has(rule.type)) {
    return { ok: false, reason: `PB 취향에는 '${rule.type}' 규칙을 적용할 수 없습니다` };
  }
  if (rule.type === 'proposalPatch') {
    const rawOps = Array.isArray(rule.ops) ? rule.ops : [];
    const safeOps = [];
    const blocked = [];
    for (const op of rawOps.slice(0, 6)) {
      const check = validatePatchOp(op, { products, layer });
      if (check.ok) safeOps.push(check.op);
      else blocked.push(check.reason);
    }
    if (!safeOps.length) return { ok: false, reason: blocked[0] || '유효한 패치 연산이 없습니다' };
    return { ok: true, rule: { type: 'proposalPatch', when: rule.when || null, ops: safeOps }, blocked };
  }
  if (rule.type === 'productPrefer') {
    if (rule.productId && products.length && !products.some((p) => p.id === rule.productId)) {
      return { ok: false, reason: `존재하지 않는 상품(${rule.productId})입니다` };
    }
  }
  return { ok: true, rule };
}

// 제안서 초안 객체(r)에 구조화 패치 목록을 적용한다.
export function applyProposalPatches(r, ops = [], ctx = {}) {
  const applied = [];
  const blocked = [];
  let actionOverride = null;
  const { products = [] } = ctx;

  for (const raw of ops) {
    const res = validatePatchOp(raw, ctx);
    if (!res.ok) {
      blocked.push(res.reason);
      continue;
    }
    const op = res.op;
    switch (op.op) {
      case 'addQuestion':
        if (!r.questions.some((x) => x.text === op.text || x.id === op.id)) {
          r.questions.push({ id: op.id, text: op.text });
          applied.push(op);
        }
        break;
      case 'addTodo':
        if (!r.todos.some((x) => x.text === op.text || x.id === op.id)) {
          r.todos.push({ id: op.id, when: op.when, text: op.text });
          applied.push(op);
        }
        break;
      case 'addHold':
        if (!r.holds.some((x) => x.text === op.text || x.id === op.id)) {
          r.holds.push({ id: op.id, text: op.text });
          applied.push(op);
        }
        break;
      case 'addPoint':
        if (!r.points.some((x) => x.text === op.text || x.id === op.id)) {
          r.points.push({ id: op.id, text: op.text });
          applied.push(op);
        }
        break;
      case 'addRecord':
        if (!r.records.some((x) => x.text === op.text || x.id === op.id)) {
          r.records.push({ id: op.id, text: op.text });
          applied.push(op);
        }
        break;
      case 'removeComponent': {
        const id = op.componentId;
        let hit = false;
        for (const key of ['questions', 'todos', 'records', 'holds', 'points', 'alerts', 'targets']) {
          const before = r[key].length;
          r[key] = r[key].filter((x) => x.id !== id);
          if (r[key].length !== before) hit = true;
        }
        if (id.startsWith('item:')) {
          const pid = id.slice(5);
          const before = r.items.length;
          r.items = r.items.filter((x) => x.productId !== pid);
          if (r.items.length !== before) hit = true;
        }
        if (id === 'table' && r.table) { r.table = null; hit = true; }
        if (r.referral && r.referral.id === id) { r.referral = null; hit = true; }
        if (hit) applied.push(op);
        break;
      }
      case 'setTiming':
        r.timing = op.timing;
        applied.push(op);
        break;
      case 'setMode':
        r.mode = op.mode;
        applied.push(op);
        break;
      case 'setAction':
        actionOverride = op.action;
        applied.push(op);
        break;
      case 'addProduct': {
        const p = products.find((x) => x.id === op.productId);
        if (p && !r.items.some((x) => x.productId === p.id)) {
          const side = ['rebalance', 'recommend'].includes(r.type) ? 'buy' : 'inform';
          r.items.push(toItem(p, side, '상담 후 결정', op.why));
          applied.push(op);
        }
        break;
      }
      case 'removeProduct': {
        const before = r.items.length;
        r.items = r.items.filter((x) => x.productId !== op.productId);
        if (r.items.length !== before) applied.push(op);
        break;
      }
      default:
    }
  }
  return { applied, blocked, actionOverride };
}

// V2 시황별 상품 체크 규칙(marketRule)이 현재 안건의 시장·상황에 해당하는지 판정한다.
export function matchesMarketRule(rule, { market = null, kase = null } = {}) {
  if (!rule || rule.type !== 'marketRule') return false;
  if (!market && !kase) return false;
  const ind = String(rule.indicator || '');
  const dir = String(rule.direction || '');
  const regime = market?.regime || {};
  const hay = [market?.name, market?.summary, ...(market?.sections || []).flatMap((s) => (s.rows || []).map((x) => `${x.label} ${x.value} ${x.change} ${x.note || ''}`)), kase?.title, kase?.trigger].filter(Boolean).join(' ');

  if (ind === '코스피' || ind === '미국 증시') {
    if (kase?.detector === 'market_drop' && (dir === '내리면' || dir === '급변하면')) return true;
    if (!market) return false;
    if (dir === '급변하면') return regime.vol === 'high' || regime.vol === 'extreme';
    if (dir === '내리면') return (regime.risk ?? 0) < 0;
    if (dir === '오르면') return (regime.risk ?? 0) > 0;
    return false;
  }
  if (ind === '기준금리') {
    if (kase?.detector === 'rate_change') return true;
    if (!market) return false;
    if (dir === '오르면') return regime.rates === 'up';
    if (dir === '내리면') return regime.rates === 'down';
    if (dir === '급변하면') return regime.rates === 'up' || regime.rates === 'down';
    return false;
  }
  if (ind === '원/달러 환율') {
    if (kase?.detector === 'fx') return true;
    if (!market) return false;
    if (dir === '오르면') return regime.fx === 'weak_krw';
    if (dir === '내리면') return regime.fx === 'strong_krw';
    if (dir === '급변하면') return !!regime.fx && regime.fx !== 'flat';
    return false;
  }
  if (ind === '유가') return /유가|브렌트|WTI|원유/i.test(hay);
  if (ind === '금 시세') return /금\s*\(|금현물|금\s*시세|골드/i.test(hay);
  return false;
}

export function applyMarketRules(r, rules = [], { market = null, kase = null, cite = () => {} } = {}) {
  const matched = rules.filter((item) => item.rule?.type === 'marketRule' && matchesMarketRule(item.rule, { market, kase }));
  for (const item of matched) {
    const mr = item.rule;
    const ptText = `[시황 규칙] ${item.text}${mr.reason ? ` (${mr.reason})` : ''}`;
    if (!r.points.some((x) => x.text === ptText)) {
      r.points.push({ id: `pt:mr-${slug(item.id)}`, text: ptText });
    }
    const todoText = `${mr.product}: ${mr.action}`;
    if (!r.todos.some((x) => x.text === todoText)) {
      r.todos.push({ id: `todo:mr-${slug(item.id)}`, when: '시황 점검 시', text: todoText });
    }
    cite(item);
  }
  return matched.length;
}
