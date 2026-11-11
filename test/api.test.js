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
// 기준집 개편으로 추가된 필수 평가 항목
const BASE = { scores: SCORES, triggerView: 'right', timing: 'week', execution: 'confirm' };

async function evaluate(t, token, m, c, patch = {}) {
  const s = await t.call(token, '/api/sessions', { marketId: m, clientId: c });
  return t.call(token, `/api/sessions/${s.id}/submit`, { ...BASE, preferredAction: 'briefing', activityDelta: -1, boldnessDelta: 0, comment: '근거', ...patch });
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
  const res = await t.call(a, `/api/sessions/${s.id}/submit`, { ...BASE, preferredAction: 'briefing', activityDelta: 1, boldnessDelta: -2, comment: '근거' });
  assert.equal(res.total, 60);
  assert.equal(res.after.activity, 54);
  assert.equal(res.after.boldness, 42);
  assert.equal(res.after.abilities.market, 80);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { ...BASE, preferredAction: 'briefing', comment: '다시' })).status, 400);
  t.close();
});

test('다른 PB의 세션은 볼 수 없고 필수값 없는 제출은 거부된다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const b = await t.login('B');
  const s = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal((await t.raw(b, `/api/sessions/${s.id}`)).status, 403);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { ...BASE, preferredAction: 'briefing', comment: ' ' })).status, 400);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { ...BASE, scores: { ...SCORES, fit: 9 }, preferredAction: 'briefing', comment: 'x' })).status, 400);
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
  const hist = await t.call(admin, '/api/guidelines/history/company');
  assert.equal(hist.versions.length, 2);
  assert.ok(hist.versions[0].changes[0].evidence.summary);

  const neu = await t.login('E');
  const s = await t.call(neu, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal(s.baseline.action, 'briefing');
  assert.equal(s.companyVersion, '1.1');

  // 재분석해도 결정한 후보가 중복으로 올라오지 않는다.
  await t.call(admin, '/api/analysis/run', {});
  const again = await t.call(admin, '/api/candidates');
  assert.equal(again.filter((c) => c.rule?.type === 'actionPreference' && c.rule.when.client === 'c04').length, 1);

  // 복원도 새 버전으로 남는다.
  const rb = await t.call(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.0', reason: '검토 결과 철회' });
  assert.equal(rb.version, '2.0');
  assert.equal(rb.items.length, before.company.items.length);
  t.close();
});

// 관리자 승인까지 마친 회사정책 변경 하나를 준비한다. m1×c04 기준안은 new_product인데 3명이 브리핑을 고른다.
async function approvedChange(t) {
  const admin = await t.login('관리자', 'code');
  const pbs = {};
  for (const n of ['A', 'B', 'C']) {
    pbs[n] = await t.login(n);
    await evaluate(t, pbs[n], 'm1', 'c04', { comment: `${n} 의견: 브리핑이 먼저` });
  }
  await t.call(admin, '/api/analysis/run', {});
  const cand = (await t.call(admin, '/api/candidates')).find((c) => c.layer === 'company' && c.rule?.type === 'actionPreference' && c.rule.when.client === 'c04');
  await t.call(admin, `/api/candidates/${cand.id}/decide`, { decision: 'approve' });
  return { admin, pbs, cand };
}

test('이력에서 변경을 만든 평가까지 추적하고, 안건을 평가하지 않은 PB에게는 답을 숨긴다', async () => {
  const t = await setup();
  const { admin, pbs } = await approvedChange(t);
  const { versions } = await t.call(admin, '/api/guidelines/history/company');
  const v = versions[0];
  assert.equal(v.kind, 'feedback');
  assert.equal(v.current, true);
  const change = v.changes[0];
  assert.equal(change.auto, true);
  assert.equal(change.active, true);
  assert.equal(change.feedbackCount, 3);
  assert.equal(versions.at(-1).kind, 'seed');
  assert.equal(versions.at(-1).restore.removed[0].id, change.id);

  const url = `/api/guidelines/versions/${v.id}/evidence/${change.id}`;
  const seen = await t.call(admin, url);
  assert.equal(seen.total, 3);
  assert.equal(seen.locked, 0);
  assert.deepEqual(seen.feedback.map((f) => f.pbName).sort(), ['A', 'B', 'C']);
  assert.match(seen.feedback[0].comment, /브리핑이 먼저/);
  assert.equal((await t.call(pbs.A, url)).feedback.length, 3);

  const outsider = await t.login('외부');
  const locked = await t.call(outsider, url);
  assert.equal(locked.feedback.length, 0);
  assert.equal(locked.locked, 3);
  const pub = (await t.call(outsider, '/api/guidelines/history/company')).versions[0].changes[0].evidence;
  assert.deepEqual(Object.keys(pub), ['summary']);
  assert.equal((await t.call(outsider, '/api/guidelines')).company.changes, undefined);
  t.close();
});

test('되돌리면 규칙과 후보 상태가 함께 돌아가고, 다시 앞 시점으로 복원할 수 있으며 번호를 재사용하지 않는다', async () => {
  const t = await setup();
  const { admin, pbs, cand } = await approvedChange(t);
  const added = (await t.call(admin, '/api/guidelines/history/company')).versions[0].changes[0].id;

  // 대화 전 평가와 대화를 시작한 평가
  const fresh = await t.login('대화전');
  const idle = await t.call(fresh, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal(idle.baseline.action, 'briefing');
  const busyPb = await t.login('대화중');
  const busy = await t.call(busyPb, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  await t.call(busyPb, `/api/sessions/${busy.id}/chat`, { text: '좋습니다' });

  assert.equal((await t.raw(pbs.A, '/api/guidelines/rollback', { layer: 'company', version: '1.0', reason: 'x' })).status, 403);
  assert.equal((await t.raw(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.0' })).status, 400);
  assert.equal((await t.raw(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.1', reason: 'x' })).status, 400);
  assert.equal((await t.raw(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.0', reason: 'x', expected: '0.9' })).status, 400);

  const rb = await t.call(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.0', reason: '규칙 재검토', expected: '1.1' });
  assert.equal(rb.version, '2.0');
  const status = async () => (await t.call(admin, '/api/candidates')).find((c) => c.id === cand.id).status;
  assert.equal(await status(), 'reverted');

  const hist = await t.call(admin, '/api/guidelines/history/company');
  assert.equal(hist.versions[0].kind, 'rollback');
  assert.equal(hist.versions[0].changes[0].reason, '규칙 재검토');
  assert.deepEqual(hist.versions[0].changes.find((c) => c.op === 'revert').id, added);
  const approval = hist.versions[1].changes[0];
  assert.equal(approval.active, false);
  assert.equal(approval.candidateStatus, 'reverted');

  // 되돌린 규칙은 새 평가와 대화 전 평가에서 사라지고, 대화를 시작한 평가는 그대로 둔다.
  const neu = await t.login('신규');
  assert.equal((await t.call(neu, '/api/sessions', { marketId: 'm1', clientId: 'c04' })).baseline.action, 'new_product');
  const reopened = await t.call(fresh, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal(reopened.id, idle.id);
  assert.equal(reopened.baseline.action, 'new_product');
  assert.equal(reopened.companyVersion, '2.0');
  const kept = await t.call(busyPb, '/api/sessions', { marketId: 'm1', clientId: 'c04' });
  assert.equal(kept.baseline.action, 'briefing');
  assert.equal(kept.companyVersion, '1.1');
  assert.equal(kept.latestCompanyVersion, '2.0');
  assert.equal((await t.call(admin, '/api/guidelines/history/company')).openSessions.talked, 1);

  // 제출된 평가는 지워지지 않고, 분석을 다시 돌려도 되돌린 후보는 자동으로 올라오지 않는다.
  await t.call(admin, '/api/analysis/run', {});
  assert.equal(await status(), 'reverted');
  assert.equal((await t.call(admin, `/api/guidelines/versions/${hist.versions[1].id}/evidence/${added}`)).total, 3);

  // 되돌림을 다시 되돌리면 후보도 승인 상태로 돌아온다.
  const forward = await t.call(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.1', reason: '재검토 완료' });
  assert.equal(forward.version, '3.0');
  assert.ok(forward.items.some((i) => i.id === added));
  assert.equal(await status(), 'approved');

  // 항목을 직접 삭제해도 상태가 맞고, 다시 후보로 올려 승인하면 새 번호를 받는다.
  await t.call(admin, '/api/guidelines/edit', { layer: 'company', op: 'delete', itemId: added });
  assert.equal(await status(), 'reverted');
  await t.call(admin, `/api/candidates/${cand.id}/decide`, { decision: 'reopen' });
  assert.equal(await status(), 'pending');
  const again = await t.call(admin, `/api/candidates/${cand.id}/decide`, { decision: 'approve' });
  const latest = await t.call(admin, '/api/guidelines');
  assert.equal(latest.company.version, again.version);
  assert.notEqual(latest.company.items.at(-1).id, added);
  assert.equal(await status(), 'approved');
  assert.equal((await t.raw(admin, `/api/candidates/${cand.id}/decide`, { decision: 'reopen' })).status, 400);
  t.close();
});

test('PB 취향은 항목이 없던 초기 상태로 되돌릴 수 있고, 다른 PB의 이력은 관리자만 다룬다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const a = await t.login('A');
  const b = await t.login('B');
  const me = await t.call(a, '/api/me');
  await t.call(a, '/api/guidelines/edit', { layer: 'pb', op: 'add', text: '내 기준', category: '화법', note: '직접 추가' });
  assert.equal((await t.raw(b, `/api/guidelines/history/pb/${me.id}`)).status, 403);
  assert.equal((await t.raw(b, '/api/guidelines/rollback', { layer: 'pb', pbId: me.id, version: 'initial', reason: 'x' })).status, 403);

  const h = await t.call(a, `/api/guidelines/history/pb/${me.id}`);
  assert.equal(h.canRollback, true);
  assert.equal(h.versions[0].kind, 'manual');
  assert.equal(h.initial.removed.length, 1);
  assert.deepEqual(h.pbs, []);

  const rb = await t.call(admin, '/api/guidelines/rollback', { layer: 'pb', pbId: me.id, version: 'initial', reason: '본인 요청' });
  assert.equal(rb.items.length, 0);
  assert.equal(rb.author, '관리자');
  const after = await t.call(a, `/api/guidelines/history/pb/${me.id}`);
  assert.equal(after.initial, null);
  assert.equal(after.versions[0].changes[0].id, '초기 상태');
  assert.equal((await t.raw(a, '/api/guidelines/rollback', { layer: 'pb', version: 'initial', reason: 'x' })).status, 400);
  assert.equal((await t.raw(a, '/api/guidelines/rollback', { layer: 'company', version: 'initial', reason: 'x' })).status, 403);
  assert.equal((await t.raw(admin, '/api/guidelines/rollback', { layer: 'company', version: 'initial', reason: 'x' })).status, 400);

  // 새 항목은 지운 번호를 다시 쓰지 않는다.
  const v = await t.call(a, '/api/guidelines/edit', { layer: 'pb', op: 'add', text: '새 기준', category: '화법' });
  assert.equal(v.items[0].id, 'P-02');
  t.close();
});

test('시장 판단 의견은 PB당 한 표로 후보가 되고 승인하면 기준안의 시장 판단과 상품 점수가 바뀐다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const pbs = {};
  for (const n of ['A', 'B', 'C', 'D', 'E']) pbs[n] = await t.login(n);
  const view = { stance: -1, up: [], down: ['semi'], reason: '수급 공백이 길다' };
  const before = await t.call(pbs.E, '/api/sessions', { marketId: 'm1', clientId: 'c07' });
  assert.equal((await t.raw(pbs.E, `/api/sessions/${before.id}/submit`, { ...BASE, preferredAction: 'briefing', comment: '근거', marketView: { stance: -1 } })).status, 400);

  // A 한 사람이 안건을 여러 개 평가해도 한 표다. 두 명이면 후보가 되지 않는다.
  for (const c of ['c02', 'c03', 'c05']) await evaluate(t, pbs.A, 'm1', c, { marketView: view });
  await evaluate(t, pbs.B, 'm1', 'c02', { marketView: view });
  await t.call(admin, '/api/analysis/run', {});
  assert.ok(!(await t.call(admin, '/api/candidates')).some((c) => c.category === '시장 판단'));

  await evaluate(t, pbs.C, 'm1', 'c02', { marketView: view });
  await evaluate(t, pbs.D, 'm1', 'c02');
  await t.call(admin, '/api/analysis/run', {});
  const cands = (await t.call(admin, '/api/candidates')).filter((c) => c.category === '시장 판단');
  const semi = cands.find((c) => c.rule.tilts?.semi === -0.5);
  const stance = cands.find((c) => c.rule.boldness === -10);
  assert.ok(semi && stance);
  assert.equal(semi.layer, 'company');
  assert.deepEqual(semi.rule.when, { market: 'm1' });

  // 일반 PB에게는 다른 사람의 답이 드러나는 현황을 주지 않는다.
  assert.equal((await t.raw(pbs.A, '/api/review')).status, 403);
  const review = await t.call(admin, '/api/review');
  const m1 = review.markets.find((m) => m.id === 'm1');
  assert.equal(m1.pbs, 4);
  assert.equal(m1.score, 4);
  assert.equal(m1.down.find((x) => x.tag === 'semi').n, 5);

  await t.call(admin, `/api/candidates/${semi.id}/decide`, { decision: 'approve' });
  const neu = await t.login('F');
  const s = await t.call(neu, '/api/sessions', { marketId: 'm1', clientId: 'c07' });
  assert.ok(s.baseline.marketRead.points.includes(semi.text));
  const other = await t.call(neu, '/api/sessions', { marketId: 'm2', clientId: 'c07' });
  assert.ok(!other.baseline.marketRead.points.includes(semi.text));
  t.close();
});

test('여러 안건에 걸친 공통 판단은 유형 규칙 후보가 되고 승인하면 같은 유형의 다른 안건에도 적용된다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const pbs = [await t.login('A'), await t.login('B'), await t.login('C')];
  // c04는 유일한 만 65세 이상 고객이다. m1, m3에서 모두 브리핑을 택한다.
  for (const token of pbs) {
    await evaluate(t, token, 'm1', 'c04');
    await evaluate(t, token, 'm3', 'c04');
  }
  await t.call(admin, '/api/analysis/run', {});
  const cand = (await t.call(admin, '/api/candidates')).find((c) => c.rule?.type === 'actionPreference' && c.rule.when.clientType === 'senior');
  assert.ok(cand, '고령 고객 유형 후보');
  assert.equal(cand.rule.when.marketType, undefined);
  await t.call(admin, `/api/candidates/${cand.id}/decide`, { decision: 'approve' });
  const neu = await t.login('N');
  const s = await t.call(neu, '/api/sessions', { marketId: 'm2', clientId: 'c04' });
  assert.equal(s.baseline.action, 'briefing');
  t.close();
});

test('개인 성향은 안건 효과를 뺀 차이로 판단하고, 갈린 안건의 반복 선택은 스타일 후보가 된다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const [a, b, c, d] = [await t.login('A'), await t.login('B'), await t.login('C'), await t.login('D')];
  const scenarios = [['m1', 'c02'], ['m1', 'c05'], ['m3', 'c08']];
  for (const [m, cl] of scenarios) {
    // 모두가 신중하자고 한 안건이어도 A만 한 단계 더 신중하다.
    await evaluate(t, a, m, cl, { activityDelta: -2, preferredAction: 'no_action' });
    await evaluate(t, b, m, cl, { activityDelta: -1, preferredAction: 'briefing' });
    await evaluate(t, c, m, cl, { activityDelta: -1, preferredAction: 'rebalance' });
    await evaluate(t, d, m, cl, { activityDelta: -1, preferredAction: 'recommend' });
  }
  await t.call(admin, '/api/analysis/run', {});
  const all = await t.call(admin, '/api/candidates');
  const bias = all.filter((x) => x.rule?.type === 'traitBias');
  assert.deepEqual(bias.map((x) => [x.pbName, x.rule.activity]), [['A', -10]]);
  assert.ok(all.some((x) => x.pbName === 'B' && x.category === '활동 스타일' && /갈리는/.test(x.text)));
  const review = await t.call(admin, '/api/review');
  assert.equal(review.splits.length, 3);
  t.close();
});

test('승인 전 성장치는 수정안에 반영되지 않는다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const b = await t.login('B');
  for (const c of ['c02', 'c03', 'c05']) await evaluate(t, a, 'm1', c, { activityDelta: 2, boldnessDelta: 2 });
  const talk = async (token) => {
    const s = await t.call(token, '/api/sessions', { marketId: 'm1', clientId: 'c07' });
    return (await t.call(token, `/api/sessions/${s.id}/chat`, { text: '더 보수적으로 가자' })).proposal.traits;
  };
  assert.deepEqual(await talk(a), await talk(b));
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
    await t.call(token, `/api/sessions/${s.id}/submit`, { ...BASE, preferredAction: 'briefing', comment: name });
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

// ---------- 현업 기준집 안건 ----------
async function evaluateCase(t, token, caseId, patch = {}) {
  const s = await t.call(token, '/api/sessions', { caseId });
  const scores = { client: 4, fit: 3, product: 3, risk: 4, ...(s.case.hasMarket ? { market: 4 } : {}) };
  return { s, r: await t.call(token, `/api/sessions/${s.id}/submit`, { ...BASE, scores, preferredAction: s.proposal.action, comment: '근거', ...patch }) };
}

test('기준집 안건은 필요한 정보만 담고, 새 평가 항목을 검증해 저장한다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const board = await t.call(a, '/api/scenarios');
  assert.ok(board.cases.length >= 30);
  assert.ok(board.cells['m1:c02']);
  const s = await t.call(a, '/api/sessions', { caseId: 'A05-1' });
  assert.equal(s.market, null);
  assert.equal(s.client.name, '최○○');
  assert.equal(s.case.hasMarket, false);
  assert.ok(s.proposal.situation.conflicts.some((c) => c.id === 'X03'));
  const list = await t.call(a, '/api/sessions', { caseId: 'E01-1' });
  assert.equal(list.client, null);
  assert.equal(list.targets.length, 5);
  assert.equal(list.proposal.targets.length, 5);

  const scores = { client: 4, fit: 3, product: 3, risk: 4 };
  const body = { ...BASE, scores, preferredAction: 'compare', comment: '근거' };
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { ...body, triggerView: 'x' })).status, 400);
  assert.equal((await t.raw(a, `/api/sessions/${s.id}/submit`, { ...body, execution: undefined })).status, 400);
  await t.call(a, `/api/sessions/${s.id}/submit`, {
    ...body,
    triggerView: 'late',
    thresholdViews: { P09: { dir: 1, value: '14' }, P99: { dir: 1 } },
    conflictChoice: { X03: 'preference_first', X01: 'threshold_first' },
    rejected: ['q:understand', 'item:ELB-PP', 'q:없는것'],
    missing: '보호자 동석 여부',
  });
  // 시장이 있는 안건은 시장 판단 점수가 필요하다.
  const withMarket = await t.call(a, '/api/sessions', { caseId: 'C04-2' });
  assert.equal((await t.raw(a, `/api/sessions/${withMarket.id}/submit`, { ...body, preferredAction: 'question' })).status, 400);

  const admin = await t.login('관리자', 'code');
  const [f] = (await t.call(admin, '/api/export/feedback.json')).filter((x) => x.caseId === 'A05-1');
  assert.equal(f.triggerView, 'late');
  assert.deepEqual(Object.keys(f.thresholdViews), ['P09']);
  assert.equal(f.thresholdViews.P09.value, 14);
  assert.deepEqual(f.conflictChoice, { X03: 'preference_first' });
  assert.deepEqual(f.components.rejected.map((c) => c.id).sort(), ['item:ELB-PP', 'q:understand']);
  assert.ok(f.removed.includes('ELB-PP'));
  assert.equal(f.baselineMeta.detector, 'els_redeem');
  assert.equal(f.scores.market, undefined);
  const csv = await (await t.raw(admin, '/api/export/feedback.csv')).text();
  assert.ok(csv.includes('trigger_view') && csv.includes('A05-1'));
  t.close();
});

test('기준값·충돌·구성 의견이 모이면 후보가 되고, 승인하면 다음 기준안이 바뀐다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  for (const n of ['A', 'B', 'C']) {
    const token = await t.login(n);
    await evaluateCase(t, token, 'A01-2', { triggerView: 'late', thresholdViews: { P01: { dir: -1, value: 500 } } });
    await evaluateCase(t, token, 'A05-1', { conflictChoice: { X03: 'preference_first' }, rejected: ['q:understand'] });
  }
  await t.call(admin, '/api/analysis/run', {});
  const cands = await t.call(admin, '/api/candidates');
  const th = cands.find((c) => c.rule?.type === 'threshold');
  assert.equal(th.category, '기준값');
  assert.deepEqual(th.rule, { type: 'threshold', param: 'P01', value: 500 });
  const cf = cands.find((c) => c.rule?.type === 'conflictPriority');
  assert.deepEqual(cf.rule, { type: 'conflictPriority', conflict: 'X03', option: 'preference_first' });
  const ban = cands.find((c) => c.rule?.type === 'componentBan');
  assert.equal(ban.rule.component, 'q:understand');
  const review = await t.call(admin, '/api/review');
  assert.ok(review.params.some((p) => p.id === 'P01' && p.down === 3));
  assert.ok(review.conflicts.some((c) => c.id === 'X03'));

  for (const c of [th, cf, ban]) await t.call(admin, `/api/candidates/${c.id}/decide`, { decision: 'approve' });
  const e = await t.login('E');
  const a01 = await t.call(e, '/api/sessions', { caseId: 'A01-2' });
  assert.equal(a01.proposal.situation.fired, true);
  assert.notEqual(a01.proposal.action, 'no_action');
  const a05 = await t.call(e, '/api/sessions', { caseId: 'A05-1' });
  assert.equal(a05.proposal.action, 'new_product');
  assert.ok(!a05.proposal.questions.some((q) => q.id === 'q:understand'));

  // 기준값을 되돌리면 다시 발동하지 않는다.
  await t.call(admin, '/api/guidelines/rollback', { layer: 'company', version: '1.0', reason: '현업 재검토' });
  const f = await t.login('F');
  assert.equal((await t.call(f, '/api/sessions', { caseId: 'A01-2' })).proposal.action, 'no_action');
  t.close();
});

test('대다수가 알릴 필요 없다고 하면 No Action 규칙 후보가 되고, 비교 화면에 새 항목 분포가 나온다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const tokens = [];
  for (const n of ['A', 'B', 'C']) {
    tokens.push(await t.login(n));
    await evaluateCase(t, tokens.at(-1), 'L06-1', { triggerView: 'noise', timing: 'none', execution: 'auto', preferredAction: 'no_action' });
  }
  await t.call(admin, '/api/analysis/run', {});
  const cands = await t.call(admin, '/api/candidates');
  const noise = cands.find((c) => c.category === '발동 조건');
  assert.deepEqual(noise.rule, { type: 'actionPreference', when: { case: 'L06-1' }, action: 'no_action' });
  assert.ok(cands.some((c) => c.rule?.type === 'execution' && c.rule.mode === 'auto'));
  const d = await t.call(tokens[0], '/api/compare/L06-1');
  assert.equal(d.summary.trigger.noise, 3);
  assert.equal(d.summary.execution.auto, 3);
  const outsider = await t.login('외부');
  assert.equal((await t.raw(outsider, '/api/compare/L06-1')).status, 403);
  t.close();
});

test('종합 점검 안건도 대화로 새 제안 유형을 지시할 수 있다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const s = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c02' });
  assert.equal(s.caseId, 'm1:c02');
  const r = await t.call(a, `/api/sessions/${s.id}/chat`, { text: '확인 질문부터 먼저 하자' });
  assert.equal(r.proposal.action, 'question');
  assert.ok(r.proposal.items.every((i) => i.side === 'inform'));
  const h = await t.call(a, `/api/sessions/${s.id}/chat`, { text: '지금은 제안을 보류하자' });
  assert.equal(h.proposal.action, 'hold');
  t.close();
});

test('시장×고객 종합 점검은 보관함으로 분리되고, 평가는 유지되며 관리자는 따로 내려받을 수 있다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const a = await t.login('A');
  await evaluate(t, a, 'm1', 'c06', { comment: '보관 근거' });
  await evaluateCase(t, a, 'A05-1');
  const board = await t.call(a, '/api/scenarios');
  assert.ok(Object.values(board.cells).every((c) => !c.featured));
  assert.ok(board.cases.some((k) => k.featured));
  assert.deepEqual(board.archive, { scenarios: 40, feedback: 1, pbs: 1, mine: 1 });
  const overview = await t.call(a, '/api/compare');
  assert.deepEqual(overview.totals, { feedback: 1, pbs: 1, scenarios: 1 });
  assert.deepEqual(overview.archive, { feedback: 1, pbs: 1, scenarios: 1 });
  assert.equal((await t.call(a, '/api/compare/m1:c06')).summary.n, 1);
  assert.equal((await t.raw(a, '/api/export/archive.json')).status, 403);
  const archive = JSON.parse(await (await t.raw(admin, '/api/export/archive.json')).text());
  assert.equal(archive.scenarios.length, 40);
  assert.equal(archive.markets.length, 5);
  assert.equal(archive.feedback.length, 1);
  assert.equal(archive.feedback[0].comment, '보관 근거');
  assert.ok(archive.feedback[0].baseline.action);
  const old = await t.call(a, '/api/sessions', { marketId: 'm1', clientId: 'c06' });
  assert.equal(old.case.archived, true);
  t.close();
});
