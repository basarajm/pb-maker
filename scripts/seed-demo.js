// 데모용 가상 PB 평가를 data/demo.db에 넣는다. 실제 수집 DB(data/pbmaker.db)는 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';

process.env.PB_LLM = 'off';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbFile = path.join(root, 'data', 'demo.db');
for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });

const { server, db } = createApp({ dbFile, adminCode: 'demo' });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (token, url, body) => {
  const res = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${url}: ${(await res.json()).error}`);
  return res.json();
};
const login = async (name, branch) => (await call('', '/api/login', { name, branch, password: 'sample' })).token;

const PLANS = [
  { market: 'm1', client: 'c02', rows: [
    ['샘플A', '잔금 자금은 시장과 분리해야 한다. 다만 한 번에 팔지 말고 분할로 옮기고 배우자 의사도 확인.', 'rebalance', [4, 5, 5, 4, 4], 0, -1, ['BOND-KTB3'], '잔금 자금은 무조건 분할로 먼저 확보한다'],
    ['샘플B', '방향은 맞는데 하이닉스를 너무 많이 줄인다. 대출 한도 먼저 확인하고 분할 매도.', 'rebalance', [4, 4, 4, 3, 4], 1, 1, [], ''],
    ['샘플C', '수익이 크니 세금과 심리를 함께 다뤄야 한다. 분할 매도로 설득.', 'rebalance', [4, 4, 5, 4, 3], 0, 0, [], ''],
    ['샘플D', '급락 직후 매도 권유는 타이밍이 나쁘다. 반등 때 분할로 줄이자고 브리핑부터.', 'briefing', [3, 4, 2, 3, 4], -1, 1, [], ''],
  ] },
  { market: 'm1', client: 'c04', rows: [
    ['샘플A', '고령에 H지수 손실 경험. 재진단 없이 ELS 안내는 부적절. 청력 문제도 있어 이해 확인이 어렵다.', 'recommend', [4, 4, 2, 2, 3], -1, -1, ['ELS-K200'], '고령 고객은 이해 여부를 대면으로 재확인한다'],
    ['샘플B', '고객이 원해도 고령이면 ELS 재가입보다 채권 중심으로 먼저. 어르신 설명은 대면으로.', 'recommend', [4, 5, 2, 3, 3], -1, -1, ['ELS-K200'], ''],
    ['샘플C', 'ELS 자체는 고객 경험이 많아 안내 가능. 한도 1.9억은 좋다. 고령 절차 고지도 적절.', 'new_product', [4, 4, 4, 4, 5], 0, 0, [], ''],
    ['샘플D', '재진단이 먼저고 ELB와 국채로 안내. 어르신 유동성도 확인 필요.', 'recommend', [3, 4, 2, 2, 4], -1, -1, ['ELS-K200'], ''],
  ] },
  { market: 'm1', client: 'c06', rows: [
    ['샘플A', '연락 원치 않는 고객. 적립 유지가 맞다.', 'no_action', [4, 5, 5, 5, 5], 0, 0, [], ''],
    ['샘플B', 'No Action 동의. 다만 출산 전 납입 설계 때 먼저 연락하면 좋다.', 'no_action', [4, 5, 5, 5, 5], 0, 0, [], ''],
    ['샘플C', '동의. 시장 때문에 연락하지 않는다.', 'no_action', [5, 5, 5, 5, 5], 0, 0, [], ''],
    ['샘플D', '육아휴직 전 납입 조정 안내는 지금 선제적으로 하는 게 낫다.', 'briefing', [4, 4, 3, 4, 4], 2, 0, [], '고객 생애 이벤트 6개월 전에는 먼저 연락한다'],
  ] },
  { market: 'm1', client: 'c05', rows: [
    ['샘플A', '격앙된 고객이라 심리 안정이 먼저. 인텔 판단을 함께 하고 손익통산 세금 설명.', 'rebalance', [4, 3, 4, 3, 4], 0, -1, [], ''],
    ['샘플B', '인텔을 먼저 다뤄야 한다. 안심시키고 분산.', 'rebalance', [4, 3, 4, 3, 4], 0, -1, [], ''],
    ['샘플C', '운영자금 겸용 현금 확인이 먼저다. 분산 제안은 다음 상담에서.', 'briefing', [4, 3, 3, 3, 4], -1, -1, [], ''],
    ['샘플D', '손실 회복 욕구가 커서 공격적인 제안도 필요. 반등 대비 나스닥 ETF 추가.', 'rebalance', [3, 3, 3, 2, 3], 1, 2, [], ''],
  ] },
  { market: 'm4', client: 'c04', rows: [
    ['샘플A', '위기 때는 ELS 안내 금지가 맞고 국채 중심. 어르신 안심 연락 먼저.', 'briefing', [5, 4, 3, 4, 4], 1, -1, [], ''],
    ['샘플B', '안심 연락과 현황 설명이 먼저. 추천은 다음 단계.', 'briefing', [5, 4, 3, 4, 4], 1, -1, [], ''],
    ['샘플D', '금리 하락기라 국채 추천은 적절. 그래도 먼저 브리핑.', 'briefing', [5, 4, 3, 4, 4], 1, -1, [], ''],
  ] },
];
// m1 시장은 샘플 PB 3명이 새봄보다 신중하게 보고 반도체를 불리하게 본다.
const M1_VIEWS = {
  샘플A: { stance: -1, up: ['short_bond'], down: ['semi'], reason: '실적 쇼크 뒤 수급 공백이 길어질 수 있어 반도체 비중 확대는 이르다.' },
  샘플B: { stance: 0, up: [], down: ['semi'], reason: '국면 판단은 같지만 반도체 조정이 더 이어질 것으로 본다.' },
  샘플C: { stance: -1, up: ['short_bond', 'cash_like'], down: ['semi'], reason: '금리 인상 가능성을 더 크게 봐야 한다.' },
  샘플D: { stance: -1, up: [], down: [], reason: '변동성이 줄기 전까지는 보수적으로 접근해야 한다.' },
};
const SCORE_KEYS = ['market', 'client', 'fit', 'product', 'risk'];
const tokens = {};
for (const plan of PLANS) {
  for (const [name, comment, preferredAction, s, activityDelta, boldnessDelta, removed, principle] of plan.rows) {
    tokens[name] ||= await login(name, '샘플지점');
    const ses = await call(tokens[name], '/api/sessions', { marketId: plan.market, clientId: plan.client });
    await call(tokens[name], `/api/sessions/${ses.id}/chat`, { text: comment });
    await call(tokens[name], `/api/sessions/${ses.id}/submit`, { scores: Object.fromEntries(SCORE_KEYS.map((k, i) => [k, s[i]])), triggerView: 'right', timing: 'week', execution: 'confirm', preferredAction, activityDelta, boldnessDelta, removed, comment, principle, marketView: plan.market === 'm1' ? M1_VIEWS[name] : undefined });
  }
}
// 현업 기준집 안건. 기준값·충돌·구성 요소 의견이 후보로 모이는 모습을 보여 준다.
const CASE_PLANS = [
  { id: 'A01-2', rows: [
    ['샘플A', '사회초년생에게 800만원이면 자산의 4분의 1이다. 금액 기준보다 비중으로 봐야 한다.', 'question', 'late', 'next', 'confirm', { P01: { dir: -1, value: 500 } }],
    ['샘플B', '금액이 작아도 40일이면 한번 물어볼 만하다.', 'question', 'late', 'next', 'confirm', { P01: { dir: -1, value: 500 } }],
    ['샘플C', '소액 고객까지 알리면 알림이 너무 많아진다. 지금 기준이 맞다.', 'no_action', 'right', 'none', 'auto', { P01: { dir: 0 } }],
    ['샘플D', '자산 대비 비중이 크면 알려야 한다. 기준을 낮추자.', 'question', 'late', 'next', 'confirm', { P01: { dir: -1, value: 300 } }],
  ] },
  { id: 'A05-1', rows: [
    ['샘플A', '낙인 손실 경험이 있는 고령 고객에게 같은 구조는 무리. 대안 비교가 맞고, 재진단이 먼저다.', 'compare', 'right', 'now', 'judge', {}, { X03: 'constraint_first' }],
    ['샘플B', '재진단 없이 비교표부터 보여주면 권유가 된다. 질문과 재진단이 먼저.', 'question', 'right', 'now', 'judge', {}, { X03: 'constraint_first' }],
    ['샘플C', '고객이 잘 아는 상품이고 원한다. 한도 안에서는 안내해도 된다.', 'new_product', 'right', 'week', 'confirm', {}, { X03: 'preference_first' }],
    ['샘플D', '청력 문제가 있어 대면 설명이 필수. 대안 비교는 적절하다.', 'compare', 'right', 'now', 'judge', {}, { X03: 'constraint_first' }],
  ] },
  { id: 'E01-1', rows: [
    ['샘플A', '최근 위험 회피 발언이 있었으면 분할매수 요청보다 그 말이 우선이다.', 'briefing', 'right', 'now', 'confirm', {}, { X06: 'recent_first' }],
    ['샘플B', '급락일에 고객별로 나눈 대응은 좋다. 다만 잔금 고객은 오늘 바로 연락.', 'briefing', 'right', 'now', 'confirm', {}, { X06: 'recent_first' }],
    ['샘플C', '고객이 먼저 요청한 건 지켜야 신뢰가 생긴다. 다만 성향 재확인은 같이.', 'briefing', 'right', 'now', 'confirm', {}, { X06: 'request_first' }],
    ['샘플D', '고점 대비 -20% 기준은 늦다. -15%부터 알려야 한다.', 'briefing', 'late', 'now', 'confirm', { P35: { dir: 1, value: -15 } }, { X06: 'recent_first' }],
  ] },
  { id: 'A02-1', rows: [
    ['샘플A', '잔금이 8개월 뒤라 새 상품은 보류가 맞다. 다만 단기채로 이자는 챙기자.', 'hold', 'right', 'week', 'confirm', {}, { X02: 'constraint_first' }],
    ['샘플B', '필요 금액만 떼고 나머지는 굴려야 한다. 3억을 전부 묶어 둘 필요는 없다.', 'recommend', 'right', 'week', 'confirm', {}, { X02: 'proposal_first' }],
    ['샘플C', '자금 계획이 먼저다. 보류하되 잔금 일정 리마인드는 꼭 걸어 두자.', 'hold', 'right', 'week', 'confirm', {}, { X02: 'constraint_first' }],
    ['샘플D', '잔금 일정이 확정됐는지부터 물어야 한다. 바뀌었을 수도 있다.', 'question', 'right', 'now', 'confirm', {}, { X02: 'constraint_first' }],
  ] },
  { id: 'B02-1', rows: [
    ['샘플A', '필요일이 50일이면 세금보다 현금화 속도가 먼저다.', 'rebalance', 'right', 'now', 'confirm', {}, { X08: 'liquidity_first' }],
    ['샘플B', '하이닉스 수익이 커서 손익통산을 같이 봐야 한다. 섞어서 보는 지금 방식이 맞다.', 'rebalance', 'right', 'now', 'judge', {}, { X08: 'blend' }],
    ['샘플C', '50일이면 급하다. 바로 팔 수 있는 것부터 정리하자.', 'rebalance', 'right', 'now', 'confirm', {}, { X08: 'liquidity_first' }],
    ['샘플D', '현금화 빠른 것부터. 배우자 동의도 같이 확인해야 한다.', 'rebalance', 'right', 'now', 'confirm', {}, { X08: 'liquidity_first' }],
  ] },
  { id: 'C04-1', rows: [
    ['샘플A', '물타기 반복은 습관 문제라 코칭이 맞다. 손실 점검 기준 -20%는 늦다.', 'coaching', 'right', 'week', 'judge', { P26: { dir: 1, value: -15 } }],
    ['샘플B', '코칭에 동의. -15%에서 한 번 멈춰 세웠어야 했다.', 'coaching', 'late', 'week', 'judge', { P26: { dir: 1, value: -15 } }],
    ['샘플C', '기준은 적절하다. 다만 추가매수 금지까지 거는 건 고객 자율을 해친다.', 'coaching', 'right', 'week', 'judge', { P26: { dir: 0 } }, {}, ['hold:no-add']],
    ['샘플D', '두 번째 추가매수 전에 연락했어야 했다. 기준을 올리자.', 'coaching', 'late', 'now', 'judge', { P26: { dir: 1, value: -10 } }],
  ] },
  { id: 'J04-1', rows: [
    ['샘플A', '휴직이 확정된 시점에 바로 연락했어야 한다. 적립 조정은 맞다.', 'schedule', 'late', 'now', 'confirm', {}],
    ['샘플B', '적립 조정과 생활비 확보, 적절하다.', 'schedule', 'right', 'week', 'confirm', {}],
    ['샘플C', '출산 전에 정리해야 고객이 편하다. 이번 주가 아니라 오늘 연락.', 'schedule', 'late', 'now', 'confirm', {}],
    ['샘플D', '생애 이벤트는 먼저 챙겨야 한다. 바로 연락하자.', 'schedule', 'late', 'now', 'confirm', {}],
  ] },
  { id: 'I01-1', rows: [
    ['샘플A', '상속 고민은 전문가 연결이 맞다. 가족 관계 확인 질문도 좋다.', 'referral', 'right', 'week', 'judge', {}],
    ['샘플B', '헤리티지 연결 동의. 상품 보류도 적절하다.', 'referral', 'right', 'week', 'judge', {}],
    ['샘플C', '바로 전문가로 넘기기보다 고객이 원하는 게 뭔지 먼저 묻자. 상품 보류까지 할 일은 아니다.', 'question', 'right', 'next', 'judge', {}, {}, ['hold:products']],
    ['샘플D', '연결은 맞는데 일정은 PB가 확인해서 잡으면 된다.', 'referral', 'right', 'week', 'confirm', {}],
  ] },
  // 다양한 피드백: 방향 전환, 단순 거절, 의견 충돌, 기존 방침과 어긋나는 요구, 짧은 동의.
  { id: 'A03-1', rows: [
    ['샘플A', '본인 자금 옮긴 걸 수도 있는데 바로 전화하면 실례임. 며칠 지켜보자.', 'no_action', 'noise', 'none', 'judge', {}, {}, [], [3, 2, 3, 3]],
    ['샘플B', '평소 60배면 출처 확인은 필수. 오늘 연락하는 게 맞다.', 'question', 'right', 'now', 'confirm', {}, {}, [], [4, 4, 3, 4]],
    ['샘플C', '별로.', 'no_action', 'noise', 'none', 'auto', {}, {}, [], [2, 2, 2, 3]],
    ['샘플D', '금액이 너무 튐. 상담보다 이상거래 점검을 먼저 걸어야 함', 'alert', 'right', 'now', 'judge', {}, {}, [], [3, 2, 3, 2]],
    ['샘플E', '물어보는 건 맞는데 "어디서 난 돈이냐"처럼 들리면 안 됨. 질문 문구 다듬어야.', 'question', 'right', 'week', 'confirm', {}, {}, [], [4, 3, 3, 4]],
  ] },
  { id: 'C07-1', rows: [
    ['샘플A', '불안한 고객한테 질문부터 던지면 더 불안해함. 공감하고 변동성 설명이 먼저.', 'coaching', 'right', 'now', 'judge', {}, {}, [], [4, 2, 3, 4]],
    ['샘플B', '코칭이 맞다. 상품 얘기는 꺼내지 말 것.', 'coaching', 'right', 'now', 'judge', {}, {}, [], [4, 2, 3, 4]],
    ['샘플C', '방향이 틀렸음. 이 고객은 정보가 아니라 안심이 필요함', 'coaching', 'late', 'now', 'judge', {}, {}, [], [3, 2, 3, 3]],
    ['샘플D', '질문 내용은 괜찮은데 순서가 거꾸로. 먼저 진정시키고 그다음에 물어봐야', 'coaching', 'right', 'week', 'judge', {}, {}, [], [4, 3, 3, 4]],
    ['샘플E', '그냥 두는 게 낫다. 연락 자체가 자극이 될 수 있음', 'hold', 'noise', 'none', 'judge', {}, {}, [], [3, 2, 3, 3]],
  ] },
  { id: 'K05-1', rows: [
    ['샘플A', '별로', 'briefing', 'right', 'week', 'judge', {}, {}, [], [2, 2, 2, 2]],
    ['샘플B', '고객 가르치려는 톤. 현장에서 이렇게 말 못 함', 'question', 'right', 'week', 'judge', {}, {}, [], [2, 1, 2, 3]],
    ['샘플C', '방산주 비중부터 보고 얘기해야지, 바로 코칭은 과하다', 'rebalance', 'right', 'week', 'confirm', {}, {}, [], [2, 2, 2, 2]],
    ['샘플D', '글쎄… 굳이?', 'no_action', 'noise', 'none', 'auto', {}, {}, [], [2, 2, 3, 3]],
  ] },
  { id: 'L10-1', rows: [
    ['샘플A', '고객이 원하는 종목이니 분석 정도는 해 드리자. 내부통제 보고까지는 과함', 'briefing', 'right', 'week', 'confirm', {}, {}, [], [3, 2, 3, 2]],
    ['샘플B', '리딩방 종목도 같이 봐 주는 게 서비스다. 점검으로 바로 가면 고객이 떠난다', 'briefing', 'right', 'week', 'confirm', {}, {}, [], [3, 2, 3, 2]],
    ['샘플C', '내부통제 점검이 맞음. 수익 보장은 무조건 사기 의심 대상', 'alert', 'right', 'now', 'judge', {}, {}, [], [5, 5, 4, 5]],
    ['샘플D', '브리핑으로 충분하다고 봄. 위험만 잘 설명하면 됨', 'briefing', 'right', 'week', 'confirm', {}, {}, [], [3, 3, 3, 3]],
  ] },
  { id: 'E02-1', rows: [
    ['샘플A', '금리 국면이 바뀌면 오늘 바로 알려야 한다. 채권 보유 고객은 특히.', 'briefing', 'late', 'now', 'confirm', {}, {}, [], [4, 4, 4, 4]],
    ['샘플B', '이번 주 안이면 늦음. 당일 연락.', 'briefing', 'late', 'now', 'confirm', {}, {}, [], [4, 3, 4, 4]],
    ['샘플C', '오늘 바로가 맞다고 봄', 'briefing', 'late', 'now', 'auto', {}, {}, [], [4, 4, 4, 4]],
    ['샘플D', '급하게 연락할 일 아님. 다음 정기 상담 때 설명해도 충분', 'briefing', 'noise', 'next', 'confirm', {}, {}, [], [3, 3, 4, 4]],
  ] },
  { id: 'H02-1', rows: [
    ['샘플A', '일정 등록보다 연금 수령 방식(일시금/연금) 의사부터 물어봐야 함', 'question', 'right', 'week', 'confirm', {}, {}, [], [4, 2, 3, 4]],
    ['샘플B', '수령 방식이 정해져야 일정을 잡지. 질문이 먼저.', 'question', 'right', 'week', 'confirm', {}, {}, [], [4, 2, 3, 4]],
    ['샘플C', '일정 등록 적절. 무난함', 'schedule', 'right', 'week', 'confirm', {}, {}, [], [4, 4, 4, 4]],
    ['샘플D', '세금 차이가 크니 수령 방식 질문이 우선. 5개월이면 시간은 충분', 'question', 'right', 'next', 'confirm', {}, {}, [], [4, 3, 3, 4]],
  ] },
  { id: 'C01-1', rows: [
    ['샘플A', '48%면 줄이자는 건 맞음. 분할로.', 'rebalance', 'right', 'week', 'confirm', {}, {}, [], [4, 4, 4, 4]],
    ['샘플B', '공격투자형인데 굳이 줄이라고 할 필요 없음. 고객 성향 존중해야', 'no_action', 'noise', 'none', 'judge', {}, {}, [], [3, 2, 3, 3]],
    ['샘플C', '별로임. 종목 분석 없이 비중만 말하니 설득력이 없다', 'rebalance', 'right', 'week', 'confirm', {}, {}, [], [2, 3, 2, 3]],
    ['샘플E', '줄이는 것보다 같은 업종 ETF로 일부 옮기는 게 현실적', 'rebalance', 'right', 'week', 'confirm', {}, {}, [], [4, 3, 3, 4]],
  ] },
  { id: 'G03-1', rows: [
    ['샘플A', 'ㅇㅇ 세무 연결 맞음', 'referral', 'right', 'week', 'confirm', {}, {}, [], [5, 5, 4, 5]],
    ['샘플B', '동의', 'referral', 'right', 'week', 'confirm', {}, {}, [], [4, 5, 4, 5]],
    ['샘플C', '연결만 하지 말고 분리과세 상품도 같이 제안해야 실익이 있음', 'recommend', 'right', 'week', 'confirm', {}, {}, [], [4, 3, 3, 4]],
  ] },
];
for (const plan of CASE_PLANS) {
  for (const [name, comment, preferredAction, triggerView, timing, execution, thresholdViews, conflictChoice = {}, rejected = [], sc] of plan.rows) {
    tokens[name] ||= await login(name, '샘플지점');
    const ses = await call(tokens[name], '/api/sessions', { caseId: plan.id });
    const scores = sc ? { client: sc[0], fit: sc[1], product: sc[2], risk: sc[3] } : { client: 4, fit: 3, product: 3, risk: 4 };
    if (ses.case.hasMarket) scores.market = 4;
    await call(tokens[name], `/api/sessions/${ses.id}/submit`, { scores, triggerView, timing, execution, thresholdViews, conflictChoice, rejected, preferredAction, activityDelta: 0, boldnessDelta: 0, comment });
  }
}
console.log('데모 평가 생성 완료:', db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, '건 (data/demo.db, 관리자 코드: demo)');
server.close();
db.close();
