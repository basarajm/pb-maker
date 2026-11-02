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
const SCORE_KEYS = ['market', 'client', 'fit', 'product', 'risk'];
const tokens = {};
for (const plan of PLANS) {
  for (const [name, comment, preferredAction, s, activityDelta, boldnessDelta, removed, principle] of plan.rows) {
    tokens[name] ||= await login(name, '샘플지점');
    const ses = await call(tokens[name], '/api/sessions', { marketId: plan.market, clientId: plan.client });
    await call(tokens[name], `/api/sessions/${ses.id}/chat`, { text: comment });
    await call(tokens[name], `/api/sessions/${ses.id}/submit`, { scores: Object.fromEntries(SCORE_KEYS.map((k, i) => [k, s[i]])), preferredAction, activityDelta, boldnessDelta, removed, comment, principle });
  }
}
console.log('데모 평가 생성 완료:', db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, '건 (data/demo.db, 관리자 코드: demo)');
server.close();
db.close();
