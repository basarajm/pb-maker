import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { ruleText, term } from '../server/v3.js';

process.env.PB_LLM = 'off';

async function setup() {
  const { server, db } = createApp({ dbFile: ':memory:', adminCode: 'code' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const raw = (token, url, body) => fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const call = async (token, url, body) => {
    const res = await raw(token, url, body);
    const data = await res.json();
    assert.ok(res.ok, `${url}: ${data.error}`);
    return data;
  };
  const login = async (name, adminCode) => (await call(null, '/api/login', { name, adminCode, password: 'pass1234' })).token;
  return { base, call, raw, login, db, close: () => { server.close(); server.closeAllConnections(); db.close(); } };
}

const allAppropriate = (rv) => Object.fromEntries((rv.session.baseline.situation?.thresholds || []).map((t) => [t.id, { dir: 0 }]));
const SUBMIT = { priority: '상', triggerView: 'right', scores: { client: 4, fit: 3, product: 2, risk: 5 }, comment: '근거' };
const board = async (t, token) => Object.fromEntries((await t.call(token, '/api/v3/board')).cases.map((k) => [k.id, k]));

test('V3: 안건을 열기만 해서는 상태가 바뀌지 않고, 임시 저장하면 작성 중이 된다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  assert.equal((await board(t, a))['A01-1'].status, 'todo');
  const rv = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  assert.equal(rv.status, 'todo');
  assert.equal((await board(t, a))['A01-1'].status, 'todo');
  assert.equal((await board(t, a))['A01-1'].drafting, false);
  await t.call(a, '/api/v3/drafts/A01-1', { data: { prio: '상', reason: '' } });
  assert.equal((await board(t, a))['A01-1'].drafting, true);
  const again = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  assert.equal(again.status, 'draft');
  assert.equal(again.draft.prio, '상');
  // 내용을 모두 지우면 작성 중 표시도 사라진다.
  await t.call(a, '/api/v3/drafts/A01-1', { data: { prio: null, reason: '  ' } });
  assert.equal((await board(t, a))['A01-1'].drafting, false);
  t.close();
});

test('V3: 기본 평가 필수 항목을 검사하고, 제출하면 바로 평가 완료가 된다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  const rv = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  const url = `/api/v3/sessions/${rv.session.id}/submit`;
  const th = allAppropriate(rv);
  assert.equal((await t.raw(a, url, { ...SUBMIT, priority: undefined, thresholdViews: th })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, triggerView: undefined, thresholdViews: th })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: {} })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, scores: { client: 4 }, thresholdViews: th })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, comment: ' ', thresholdViews: th })).status, 400);
  // 더 낮게/더 높게를 고르면 제안값이 있어야 한다.
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: { ...th, P01: { dir: -1, value: '' } } })).status, 400);
  await t.call(a, '/api/v3/drafts/A01-1', { data: { prio: '상' } });
  const r = await t.call(a, url, { ...SUBMIT, thresholdViews: { ...th, P01: { dir: -1, value: '1,000' } } });
  assert.equal(r.status, 'done');
  const b = await board(t, a);
  assert.equal(b['A01-1'].status, 'done');
  assert.equal(b['A01-1'].drafting, false);
  assert.equal(b['A01-1'].agree, 100);
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: th })).status, 400);
  const fb = t.db.prepare('SELECT priority, threshold_views, preferred_action, baseline_action, v2 FROM feedback').get();
  assert.equal(fb.priority, '상');
  assert.deepEqual(JSON.parse(fb.threshold_views).P01, { dir: -1, value: 1000 });
  assert.equal(fb.preferred_action, fb.baseline_action);
  assert.deepEqual(JSON.parse(fb.v2).scores, SUBMIT.scores);
  t.close();
});

test('V3: 시황 규칙은 문장을 서버에서 다시 만들어 후보로 저장하고, 빈칸이 있으면 거절한다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  const rv = await t.call(a, '/api/v3/review', { caseId: 'E01-1' });
  assert.equal(rv.showMarketRules, true);
  const url = `/api/v3/sessions/${rv.session.id}/submit`;
  const rule = { indicator: '원/달러 환율', threshold: '3%', direction: '오르면', product: '미국 국채 ETF', action: '보유 고객에게 알림', reason: '환차익 실현 타이밍을 놓치기 쉬움', text: '조작된 문장' };
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: allAppropriate(rv), marketRules: [{ ...rule, product: '' }] })).status, 400);
  await t.call(a, url, { ...SUBMIT, thresholdViews: allAppropriate(rv), marketRules: [rule] });
  const rules = await t.call(a, '/api/v3/market-rules');
  assert.equal(rules.length, 1);
  assert.equal(rules[0].text, '원/달러 환율 3% 이상 오르면 → 미국 국채 ETF · 보유 고객에게 알림');
  assert.equal(rules[0].status, '후보');
  assert.equal(rules[0].agendaId, 'E01-1');
  assert.ok(rules[0].createdAt);
  assert.equal(ruleText({}), '[시황] [움직임] → [상품] · [할 일]');
  t.close();
});

test('V3: 제안서 고치기는 제출 후에만 되고, 수정본 번호가 올라간다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  const rv = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  assert.equal(rv.revision, 1);
  const revise = `/api/v3/sessions/${rv.session.id}/revise`;
  assert.equal((await t.raw(a, revise, { text: '더 보수적으로' })).status, 400);
  await t.call(a, `/api/v3/sessions/${rv.session.id}/submit`, { ...SUBMIT, thresholdViews: allAppropriate(rv) });
  const r = await t.call(a, revise, { text: '지금은 제안을 보류하자' });
  assert.ok(r.reply);
  assert.equal(r.revision, r.revised ? 2 : 1);
  const back = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  assert.equal(back.status, 'done');
  assert.ok(back.reviseLog.length >= 2);
  assert.ok(!JSON.stringify(back).includes('새봄'));
  t.close();
});

test('V3: PB 의견 비교는 평가한 안건만 공개하고 우선순위 표를 집계한다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const b = await t.login('B');
  for (const [tok, prio] of [[a, '상'], [b, '중']]) {
    const rv = await t.call(tok, '/api/v3/review', { caseId: 'A01-1' });
    await t.call(tok, `/api/v3/sessions/${rv.session.id}/submit`, { ...SUBMIT, priority: prio, thresholdViews: allAppropriate(rv), preferredAction: tok === a ? 'question' : 'no_action' });
  }
  const c = await t.login('C');
  const locked = await t.call(c, '/api/v3/compare');
  const row = locked.rows.find((r) => r.id === 'A01-1');
  assert.equal(row.open, false);
  assert.equal(row.agree, null);
  assert.equal(row.pbs, 2);
  assert.equal(locked.summary.split, 1);
  assert.equal((await t.raw(c, '/api/v3/compare/A01-1/extras')).status, 403);
  const open = await t.call(a, '/api/v3/compare');
  assert.equal(open.rows[0].agree, 50);
  const ex = await t.call(a, '/api/v3/compare/A01-1/extras');
  assert.deepEqual(ex.priority, { 상: 1, 중: 1, 하: 0 });
  assert.equal(open.noResponse, open.summary.total - open.summary.withResponses);
  t.close();
});

test('V3: 정적 화면은 /v3/에서 열리고 기존 /v2/·/api/v2/ 호환 및 /v1/ 화면이 유지된다', async () => {
  const t = await setup();
  assert.equal((await fetch(`${t.base}/v3/`)).status, 200);
  assert.equal((await fetch(`${t.base}/v3`, { redirect: 'manual' })).status, 302);
  // 기본 주소와 기존 /v2/는 /v3/로 보내고, 구 화면은 /v1/에 남긴다.
  const root = await fetch(`${t.base}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/v3/');
  const v2 = await fetch(`${t.base}/v2/`, { redirect: 'manual' });
  assert.equal(v2.status, 302);
  assert.equal(v2.headers.get('location'), '/v3/');
  assert.equal((await fetch(`${t.base}/v2`, { redirect: 'manual' })).headers.get('location'), '/v3/');
  assert.equal((await fetch(`${t.base}/v2/v2.css`)).status, 200);
  // /api/v2/* 하위 호환 확인
  const tok = await t.login('호환확인PB');
  const legacyBoard = await t.call(tok, '/api/v2/board');
  assert.ok(Array.isArray(legacyBoard.cases) && legacyBoard.cases.length > 0);
  const v1 = await fetch(`${t.base}/v1/`);
  assert.equal(v1.status, 200);
  assert.ok((await v1.text()).includes('/js/app.js'));
  assert.equal((await fetch(`${t.base}/v1`, { redirect: 'manual' })).headers.get('location'), '/v1/');
  assert.equal((await fetch(`${t.base}/v3/../../server/app.js`)).status, 404);
  assert.equal(term('수습 PB 새봄의 판단'), 'AI PB의 판단');
  t.close();
});

test('V3: 2단계 고객분석·제안리스트 평가(proposalCheck/situationCheck/annotations)가 정상 저장된다', async () => {
  const t = await setup();
  const a = await t.login('시안검증PB');
  const rv = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  const res = await t.call(a, `/api/v3/sessions/${rv.session.id}/submit`, {
    proposalCheck: { meaning: 'very', basis: 'ok', aiPick: 'A', pick: 'A', pickWhy: '예수금 방치 해소가 시급', reason: '적절한 확인 질문입니다', better: '' },
    situationCheck: { accuracy: 'ok', enough: 'ok', grasp: 'ok', miss: '' },
    annotations: [{ id: 'n1', kind: 'customer', quote: '맞벌이 회계사', comment: '최근 육아휴직 예정 확인', mode: 'text', time: Date.now() }],
    form: { meaning: 'very', basis: 'ok', pick: 'A', pickWhy: '예수금 방치 해소가 시급', reason: '적절한 확인 질문입니다' },
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'done');
  assert.equal((await board(t, a))['A01-1'].status, 'done');
  const back = await t.call(a, '/api/v3/review', { caseId: 'A01-1' });
  assert.equal(back.status, 'done');
  assert.equal(back.submittedForm.pick, 'A');
  t.close();
});
