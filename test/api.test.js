import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

process.env.PB_LLM = 'off';

async function setup(options = {}) {
  const { server, db } = createApp({ dbFile: ':memory:', adminCode: 'code', ...options });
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
  return { call, raw, login, close: () => { server.close(); server.closeAllConnections(); db.close(); } };
}

const SCORES = { market: 4, client: 4, fit: 2, product: 2, risk: 3 };

async function evaluate(t, token, m, c, patch = {}) {
  const s = await t.call(token, '/api/sessions', { marketId: m, clientId: c });
  return t.call(token, `/api/sessions/${s.id}/submit`, { scores: SCORES, preferredAction: 'briefing', activityDelta: -1, boldnessDelta: 0, comment: '근거', ...patch });
}

test('인증 없이는 API를 쓸 수 없고 관리자 코드는 검증된다', async () => {
  const t = await setup();
  assert.equal((await t.raw(null, '/api/scenarios')).status, 401);
  assert.equal((await t.raw(null, '/api/login', { name: 'x', adminCode: 'wrong', password: 'pass1234' })).status, 403);
  t.close();
});

test('동일 안건의 1차 기준안은 PB 성향과 관계없이 같다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const b = await t.login('B');
  for (const c of ['c02', 'c03', 'c05']) await evaluate(t, a, 'm1', c, { activityDelta: 2, boldnessDelta: 2 });
  const s1 = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c07' });
  const s2 = await t.call(b, '/api/sessions', { marketId: 'm1', clientId: 'c07' });
  assert.deepEqual(s1.baseline, s2.baseline);
  t.close();
});

test('대화로 제안이 수정되고 제출 후 성장치가 반영되며 재제출은 막힌다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const s = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  const r = await t.call(a, `/api/sessions/${s.id}/chat`, { text: 'ELS는 빼고 브리핑만 하자. 고객 상황을 놓쳤다.' });
  assert.equal(r.proposal.action, 'briefing');
  assert.ok(!r.proposal.items.some((i) => i.productId.startsWith('ELS')));
  assert.equal(r.liveScores.client, 50);
  const res = await t.call(a, `/api/sessions/${s.id}/submit`, { scores: SCORES, preferredAction: 'briefing', activityDelta: 1, boldnessDelta: -2, comment: '근거' });
  assert.equal(res.total, 60);
  assert.equal(res.after.activity, 54);
  assert.equal(res.after.boldness, 42);
  assert.equal(res.after.abilities.market, 80);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { scores: SCORES, preferredAction: 'briefing', comment: '다시' })).status, 400);
  t.close();
});

test('다른 PB의 세션은 볼 수 없고 필수값 없는 제출은 거부된다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const b = await t.login('B');
  const s = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal((await t.raw(b, `/api/sessions/${s.id}`)).status, 403);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { scores: SCORES, preferredAction: 'briefing', comment: ' ' })).status, 400);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { scores: { ...SCORES, fit: 9 }, preferredAction: 'briefing', comment: 'x' })).status, 400);
  t.close();
});

test('공통 피드백은 회사정책 후보, 이견은 PB 취향 후보가 되고 승인하면 버전이 오르며 제안이 바뀐다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const pbs = {};
  for (const n of ['A', 'B', 'C', 'D']) pbs[n] = await t.login(n);
  // m1×c04 기준안은 new_product. 3명은 브리핑, D는 기준안 유지.
  for (const n of ['A', 'B', 'C']) await evaluate(t, pbs[n], 'm1', 'c04', { removed: ['ELS-K200'] });
  await evaluate(t, pbs.D, 'm1', 'c04', { preferredAction: 'new_product', activityDelta: 0 });

  assert.equal((await t.raw(pbs.A, '/api/analysis/run', {})).status, 403);
  const run = await t.call(admin, '/api/analysis/run', {});
  assert.ok(run.added > 0);
  const cands = await t.call(admin, '/api/candidates');
  const action = cands.find((c) => c.layer === 'company' && c.rule?.type === 'actionPreference');
  assert.equal(action.rule.action, 'briefing');
  assert.equal(action.rule.when.client, 'c04');
  const dissent = cands.find((c) => c.layer === 'pb' && /다수 의견/.test(c.text));
  assert.equal(dissent.pbName, 'D');

  assert.equal((await t.raw(pbs.A, `/api/candidates/${action.id}/decide`, { decision: 'approve' })).status, 403);
  assert.equal((await t.raw(pbs.A, `/api/candidates/${dissent.id}/decide`, { decision: 'approve' })).status, 403);

  const before = await t.call(admin, '/api/guidelines');
  assert.equal(before.company.version, '1.0');
  const ok = await t.call(admin, `/api/candidates/${action.id}/decide`, { decision: 'approve' });
  assert.equal(ok.version, '1.1');
  const after = await t.call(admin, '/api/guidelines');
  assert.equal(after.company.items.length, before.company.items.length + 1);
  assert.equal(after.companyHistory.length, 2);
  assert.ok(after.companyHistory[0].changes[0].evidence.summary);

  const neu = await t.login('E');
  const s = await t.call(neu, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal(s.baseline.action, 'briefing');
  assert.equal(s.companyVersion, '1.1');

  // 재분석해도 결정한 후보가 중복으로 올라오지 않는다.
  await t.call(admin, '/api/analysis/run', {});
  const again = await t.call(admin, '/api/candidates');
  assert.equal(again.filter((c) => c.rule?.type === 'actionPreference' && c.rule.when.client === 'c04').length, 1);

  // 복원도 새 버전으로 남는다.
  const rb = await t.call(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.0' });
  assert.equal(rb.version, '2.0');
  assert.equal(rb.items.length, before.company.items.length);
  t.close();
});

test('PB 취향과 대화 지시는 회사정책 한도를 넘을 수 없다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const v = await t.call(a, '/api/guidelines/edit', { layer: 'pb', op: 'add', text: '나만의 기준', category: '화법' });
  assert.equal(v.version, '1.0');
  assert.equal(v.items[0].id, 'P-01');
  assert.equal((await t.raw(a, '/api/guidelines/edit', { layer: 'company', op: 'add', text: '회사 규정 추가' })).status, 403);
  const s = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c03' });
  const r = await t.call(a, `/api/sessions/${s.id}/chat`, { text: 'SK하이닉스를 추가하자' });
  assert.ok(!r.proposal.items.some((i) => i.productId === '000660'));
  assert.match(r.reply, /G-03/);
  t.close();
});

test('내보내기는 관리자 전용이며 CSV 수식 주입을 막는다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const a = await t.login('A');
  await evaluate(t, a, 'm1', 'c06', { comment: '=HYPERLINK("x")' });
  assert.equal((await t.raw(a, '/api/export/feedback.csv')).status, 403);
  const csv = await (await t.raw(admin, '/api/export/feedback.csv')).text();
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  const json = await t.call(admin, '/api/export/feedback.json');
  assert.equal(json.length, 1);
  assert.ok(json[0].baseline.action);
  t.close();
});

test('정적 파일 경로 이탈을 막는다', async () => {
  const t = await setup();
  const res = await t.raw(null, '/..%2f..%2fdata%2fproducts.json');
  assert.equal(res.status, 404);
  t.close();
});

test('입장 코드와 본인 비밀번호 없이는 입장할 수 없고 틀린 시도는 제한된다', async () => {
  const t = await setup({ accessCode: 'invite-code' });
  const enter = (body) => t.raw(null, '/api/login', { name: '김PB', password: 'pass1234', accessCode: 'invite-code', ...body });
  assert.equal((await enter({ accessCode: 'wrong' })).status, 403);
  assert.equal((await enter({ password: '12' })).status, 400);
  assert.equal((await enter({})).status, 200);
  assert.equal((await enter({ name: '김PB  ' })).status, 200);
  assert.equal((await enter({ password: 'other-pass' })).status, 403);
  for (let i = 0; i < 9; i++) await enter({ password: 'other-pass' });
  assert.equal((await enter({ password: 'other-pass' })).status, 429);
  t.close();
});

test('관리자가 초기화하면 기존 토큰이 끊기고 새 비밀번호를 정할 수 있으며 기록은 유지된다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const a = await t.login('A');
  await evaluate(t, a, 'm1', 'c06');
  assert.equal((await t.raw(a, '/api/admin/reset-password', { name: 'A' })).status, 403);
  await t.call(admin, '/api/admin/reset-password', { name: 'A' });
  assert.equal((await t.raw(a, '/api/me')).status, 401);
  const { token, me } = await t.call(null, '/api/login', { name: 'A', password: 'new-pass' });
  assert.ok(token);
  assert.equal(me.done, 1);
  assert.equal((await t.raw(null, '/api/login', { name: 'A', password: 'pass1234' })).status, 403);
  t.close();
});

test('다른 PB의 답은 내가 그 안건을 평가한 뒤에만 볼 수 있다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const a = await t.login('A');
  const b = await t.login('B');
  await evaluate(t, a, 'm1', 'c06', { comment: '비공개 근거' });
  const overview = await t.call(b, '/api/compare');
  assert.deepEqual(overview.cells['m1:c06'], { n: 1, locked: true });
  const locked = await t.raw(b, '/api/compare/m1:c06');
  assert.equal(locked.status, 403);
  assert.ok(!(await locked.text()).includes('비공개 근거'));
  assert.equal((await t.raw(admin, '/api/compare/m1:c06')).status, 200);
  await evaluate(t, b, 'm1', 'c06');
  assert.equal((await t.call(b, '/api/compare/m1:c06')).summary.n, 2);
  t.close();
});

test('30명이 동시에 같은 안건을 평가해도 기록이 빠지지 않고 기준안이 같다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const names = Array.from({ length: 30 }, (_, i) => `PB${i}`);
  const baselines = await Promise.all(names.map(async (name) => {
    const token = await t.login(name);
    const s = await t.call(token, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
    await t.call(token, `/api/sessions/${s.id}/chat`, { text: '더 보수적으로 가자' });
    await t.call(token, `/api/sessions/${s.id}/submit`, { scores: SCORES, preferredAction: 'briefing', comment: name });
    return JSON.stringify(s.baseline);
  }));
  assert.equal(new Set(baselines).size, 1);
  const list = await t.call(admin, '/api/export/feedback.json');
  assert.deepEqual(list.map((f) => f.comment).sort(), [...names].sort());
  t.close();
});

test('깨진 주소에도 서버가 죽지 않고 보안 헤더를 보낸다', async () => {
  const t = await setup();
  assert.equal((await t.raw(null, '/%E0%A4%A')).status, 400);
  const img = await t.raw(null, '/img/saebom/base_normal.webp');
  assert.equal(img.headers.get('content-type'), 'image/webp');
  const res = await t.raw(null, '/healthz');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal((await t.raw(null, '/api/meta')).status, 200);
  t.close();
});
