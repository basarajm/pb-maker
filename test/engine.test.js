import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { portraitLook, portraitImg } from '../public/js/portrait.js';
import { buildProposal, interpretFeedback, mergeOverrides, parseAmount, allowedProducts, analyzeClient, composeReply } from '../server/engine.js';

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
