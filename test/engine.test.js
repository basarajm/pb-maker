import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { portraitLook, portraitImg } from '../public/js/portrait.js';
import { buildProposal, interpretFeedback, mergeOverrides, parseAmount, allowedProducts, analyzeClient, composeReply } from '../server/engine.js';
import { buildCaseProposal, caseClients, CATEGORIES } from '../server/cases.js';

const load = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
const products = load('products.json');
const markets = load('markets.json');
const clients = load('clients.json');
const rules = load('guidelines.seed.json');
const M = (id) => markets.find((m) => m.id === id);
const C = (id) => clients.find((c) => c.id === id);
const propose = (m, c, extra = {}) => buildProposal({ market: M(m), client: C(c), products, rules, ...extra });

test('금액 문구를 만원 단위로 읽는다', () => {
  assert.equal(parseAmount('5억 원'), 50000);
  assert.equal(parseAmount('약 3천만 원'), 3000);
  assert.equal(parseAmount('1,200만 원'), 1200);
  assert.equal(parseAmount('1.5억 원'), 15000);
});

test('진단 전 고객에게는 어떤 시장에서도 상품을 권유하지 않는다', () => {
  for (const m of markets) {
    const p = buildProposal({ market: m, client: C('c01'), products, rules, overrides: { forceAction: 'recommend' } });
    assert.equal(p.action, 'briefing');
    assert.equal(p.items.length, 0);
    assert.ok(p.notes.includes('blocked_by_profile'));
  }
});

test('모든 조합에서 고객 위험등급을 넘는 매수·안내 상품이 없고 사모는 적격 고객만 받는다', () => {
  for (const m of markets) for (const c of clients) {
    for (const traits of [{ activity: 90, boldness: 95 }, { activity: 50, boldness: 50 }, { activity: 10, boldness: 5 }]) {
      const p = buildProposal({ market: m, client: c, products, rules, traits });
      for (const i of p.items.filter((x) => x.side !== 'reduce')) {
        if (c.riskGrade) assert.ok(i.risk >= c.riskGrade, `${m.id}/${c.id}: ${i.name}`);
        if (i.type === 'private') assert.ok(c.qualified, `${c.id}: 사모 ${i.name}`);
      }
    }
  }
});

test('상품 유니버스에 선물·옵션·암호화폐가 없다', () => {
  assert.ok(products.every((p) => ['stock', 'etf', 'fund', 'private', 'bond', 'els'].includes(p.type)));
  assert.ok(!products.some((p) => /선물|옵션|비트코인|암호/.test(p.name)));
});

test('8개월 뒤 주택 잔금 고객은 시장이 강세여도 자금 확보 리밸런싱을 우선한다', () => {
  for (const m of markets) {
    const p = propose(m.id, 'c02');
    assert.equal(p.action, 'rebalance', m.id);
    const buy = p.items.find((i) => i.side === 'buy');
    assert.ok(buy.risk >= 5, `${m.id}: 첫 매수 ${buy.name}`);
    assert.ok(p.items.some((i) => i.side === 'reduce' && i.productId === '000660'));
  }
});

test('고령 고객 ELS 안내에는 녹취·숙려와 대안, 한도가 따라온다', () => {
  const p = propose('m1', 'c04');
  assert.equal(p.action, 'new_product');
  const els = p.items.find((i) => i.productId.startsWith('ELS'));
  assert.match(els.weightText, /1\.9억/);
  assert.ok(p.items.some((i) => !i.productId.startsWith('ELS')), '대안 없음');
  assert.ok(p.risks.some((r) => /녹취/.test(r)));
  assert.ok(p.citations.some((c) => c.id === 'G-04'));
  assert.match(p.nextStep, /재진단/);
});

test('신용 경색 시나리오에서는 ELS 재가입을 먼저 안내하지 않는다', () => {
  const p = propose('m4', 'c04');
  assert.notEqual(p.action, 'new_product');
  assert.ok(!p.items.some((i) => i.productId.startsWith('ELS')));
});

test('뚜렷한 필요가 없는 적립 고객은 No Action, 적극성을 크게 올려도 거래를 만들지 않는다', () => {
  assert.equal(propose('m1', 'c06').action, 'no_action');
  const hot = propose('m1', 'c06', { traits: { activity: 100, boldness: 50 } });
  assert.notEqual(hot.action, 'recommend');
});

test('보유 평가손익은 시장 시나리오에 따라 달라진다', () => {
  const a = analyzeClient(C('c02'), M('m1'), products, rules).holdings[0].currentReturn;
  const b = analyzeClient(C('c02'), M('m4'), products, rules).holdings[0].currentReturn;
  assert.equal(a, 186);
  assert.ok(b < a);
});

test('과감성이 높으면 축소 폭이 작아진다', () => {
  const size = (t) => {
    const p = propose('m1', 'c05', { traits: { activity: 50, boldness: t } });
    return Number(p.items.find((i) => i.side === 'reduce').weightText.match(/→ (\d+)%/)[1]);
  };
  assert.ok(size(90) > size(10));
});

test('회사정책 규칙 승인은 제안에 바로 반영된다', () => {
  const extra = [...rules, { id: 'G-90', text: '테스트', rule: { type: 'actionPreference', when: { market: 'm1', client: 'c03' }, action: 'briefing' } }];
  assert.equal(buildProposal({ market: M('m1'), client: C('c03'), products, rules: extra }).action, 'briefing');
  assert.equal(buildProposal({ market: M('m2'), client: C('c03'), products, rules: extra }).action, 'no_action');
  const ban = [...rules, { id: 'G-91', text: '테스트', rule: { type: 'productBan', when: { client: 'c04' }, productId: 'ELS-K200' } }];
  assert.ok(!buildProposal({ market: M('m1'), client: C('c04'), products, rules: ban }).items.some((i) => i.productId === 'ELS-K200'));
});

test('피드백 문장을 수정 지시로 해석한다', () => {
  const a = interpretFeedback('너무 적극적이다. 더 보수적으로 가자. ELS는 빼고 브리핑만 하자.', products);
  assert.equal(a.activityDelta, -10);
  assert.equal(a.boldnessDelta, -10);
  assert.equal(a.forceAction, 'briefing');
  assert.ok(a.removed.includes('ELS-K200'));
  const b = interpretFeedback('시장 판단은 좋다. 고객 상황을 놓쳤다.', products);
  assert.equal(b.scoreDeltas.market, 10);
  assert.equal(b.scoreDeltas.client, -10);
  assert.equal(interpretFeedback('No Action이 맞다', products).forceAction, 'no_action');
});

test('제안 내용이 그대로면 수정했다고 답하지 않는다', () => {
  const interp = interpretFeedback('더 보수적으로 가자', products);
  const p = propose('m1', 'c02');
  assert.match(composeReply(interp, p, p, products), /달라지지 않았습니다/);
  assert.doesNotMatch(composeReply(interp, p, p, products), /수정한 제안서/);
  const changedItems = { ...p, items: p.items.slice(1) };
  assert.match(composeReply(interp, p, changedItems, products), /수정한 제안서/);
});

test('빼기 지시 후 다시 넣으면 제외가 풀린다', () => {
  const one = mergeOverrides({}, interpretFeedback('삼성전자는 빼자', products));
  assert.ok(one.removed.includes('005930'));
  const two = mergeOverrides(one, interpretFeedback('삼성전자를 넣자', products));
  assert.ok(!two.removed.includes('005930'));
  assert.ok(two.added.includes('005930'));
});

test('허용 목록은 PB가 지시해도 등급 초과 상품을 통과시키지 않는다', () => {
  const ctx = { client: C('c03'), products, rules, overrides: { added: ['000660'] }, scenario: { market: M('m1'), client: C('c03') } };
  assert.ok(!allowedProducts(ctx).some((p) => p.id === '000660'));
});

test('초상 복장은 시니어, 보수, 과감, 적극, 기본 순으로 정해진다', () => {
  assert.equal(portraitLook({}), 'base');
  assert.equal(portraitLook({ activity: 65 }), 'active');
  assert.equal(portraitLook({ activity: 90, boldness: 65 }), 'bold');
  assert.equal(portraitLook({ activity: 90, boldness: 35 }), 'calm');
  assert.equal(portraitLook({ boldness: 20, level: '시니어' }), 'senior');
});

test('복장과 표정의 모든 조합에 이미지 파일이 있다', () => {
  for (const look of ['base', 'active', 'bold', 'calm', 'senior']) for (const mood of ['normal', 'smile', 'thinking', 'worried']) {
    assert.ok(fs.existsSync(new URL(`../public/img/saebom/${look}_${mood}.webp`, import.meta.url)), `${look}_${mood}`);
  }
  assert.match(portraitImg('없는표정', {}), /base_normal\.webp/);
});

// ---------- 현업 기준집 안건 ----------

const cases = load('cases.json');
const params = load('thresholds.json');
const company = rules.map((r) => ({ ...r, layer: 'company' }));
const caseProposal = (id, extra = {}) => {
  const kase = cases.find((k) => k.id === id);
  const { client, targets } = caseClients(kase, clients);
  return buildCaseProposal({ kase, market: kase.marketId ? M(kase.marketId) : null, client, targets, products, rules: company, thresholds: params, ...extra });
};

test('모든 기준집 안건이 제안서를 만들고, 12개 대분류를 모두 다룬다', () => {
  for (const k of cases) {
    const p = caseProposal(k.id);
    assert.ok(p.actionLabel && p.headline && p.script, k.id);
    assert.ok(p.components.every((c) => c.id && c.kind && c.text), k.id);
    assert.equal(new Set(p.components.map((c) => c.id)).size, p.components.length, `${k.id} 구성 요소 id 중복`);
  }
  const used = new Set(cases.map((k) => k.category));
  for (const c of Object.keys(CATEGORIES).filter((x) => x !== 'Z')) assert.ok(used.has(c), `${c} 대분류 안건 없음`);
  assert.ok(new Set(cases.map((k) => caseProposal(k.id).action)).size >= 9);
});

test('같은 규칙이라도 고객 상황에 따라 제안 형태가 달라진다', () => {
  // A-05: 낙인 손실 경험 고령 고객은 대안 비교, 경험 없는 고객은 한도 내 ELS 안내
  assert.equal(caseProposal('A05-1').action, 'compare');
  assert.equal(caseProposal('A05-2').action, 'new_product');
  // C-03: 단기 목적은 차익실현, 장기 목적은 기준 점검 코칭
  assert.equal(caseProposal('C03-1').action, 'rebalance');
  assert.equal(caseProposal('C03-2').action, 'coaching');
  // A-02: 자금 일정이 있으면 운용 제안을 보류(X02), 자금 필요 매도면 재투자 의향만 할 일로
  assert.equal(caseProposal('A02-1').action, 'hold');
  assert.equal(caseProposal('A02-2').action, 'schedule');
});

test('기준값에 못 미치면 알리지 않고, 승인된 기준값으로 바꾸면 발동한다', () => {
  const before = caseProposal('A01-2');
  assert.equal(before.action, 'no_action');
  assert.equal(before.situation.fired, false);
  assert.ok(before.situation.thresholds.some((t) => t.id === 'P01' && t.value === 1000));
  const lowered = [...company, { id: 'G-90', layer: 'company', text: '예수금 기준 500만원', rule: { type: 'threshold', param: 'P01', value: 500 } }];
  const after = caseProposal('A01-2', { rules: lowered });
  assert.equal(after.situation.fired, true);
  assert.notEqual(after.action, 'no_action');
  assert.ok(after.citations.some((c) => c.id === 'G-90'));
});

test('충돌 해소 원칙과 구성 제외 규칙이 제안에 반영된다', () => {
  const pref = [...company, { id: 'G-91', layer: 'company', text: 'X03', rule: { type: 'conflictPriority', conflict: 'X03', option: 'preference_first' } }];
  const p = caseProposal('A05-1', { rules: pref });
  assert.equal(p.action, 'new_product');
  assert.equal(p.situation.conflicts[0].option, 'preference_first');
  const ban = [...company, { id: 'G-92', layer: 'company', text: '질문 제외', rule: { type: 'componentBan', when: { case: 'A05-1' }, component: 'q:understand' } }];
  assert.ok(caseProposal('A05-1').questions.some((q) => q.id === 'q:understand'));
  assert.ok(!caseProposal('A05-1', { rules: ban }).questions.some((q) => q.id === 'q:understand'));
});

test('급락 안건은 고객별로 대응을 나누고, 최근 위험 회피 발언을 사전 요청보다 앞세운다', () => {
  const p = caseProposal('E01-1');
  const byId = Object.fromEntries(p.targets.map((t) => [t.clientId, t]));
  assert.equal(byId.c02.type, 'rebalance');
  assert.equal(byId.c06.type, 'no_action');
  assert.equal(byId.c08.type, 'question');
  const q = caseProposal('E01-1', { overrides: { conflict: { X06: 'request_first' } } });
  assert.equal(q.targets.find((t) => t.clientId === 'c08').type, 'recommend');
});
