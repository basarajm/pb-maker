import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { ruleText, term, preReviewChecks, digestCandidate } from '../server/v2.js';
import { judgeChange } from '../server/agent/replay.js';
import { deriveRejectionCandidates } from '../server/analysis.js';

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
const board = async (t, token) => Object.fromEntries((await t.call(token, '/api/v2/board')).cases.map((k) => [k.id, k]));

test('V2: 안건을 열기만 해서는 상태가 바뀌지 않고, 임시 저장하면 작성 중이 된다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  assert.equal((await board(t, a))['A01-1'].status, 'todo');
  const rv = await t.call(a, '/api/v2/review', { caseId: 'A01-1' });
  assert.equal(rv.status, 'todo');
  assert.equal((await board(t, a))['A01-1'].status, 'todo');
  assert.equal((await board(t, a))['A01-1'].drafting, false);
  await t.call(a, '/api/v2/drafts/A01-1', { data: { prio: '상', reason: '' } });
  assert.equal((await board(t, a))['A01-1'].drafting, true);
  const again = await t.call(a, '/api/v2/review', { caseId: 'A01-1' });
  assert.equal(again.status, 'draft');
  assert.equal(again.draft.prio, '상');
  // 내용을 모두 지우면 작성 중 표시도 사라진다.
  await t.call(a, '/api/v2/drafts/A01-1', { data: { prio: null, reason: '  ' } });
  assert.equal((await board(t, a))['A01-1'].drafting, false);
  t.close();
});

test('V2: 기본 평가 필수 항목을 검사하고, 제출하면 바로 평가 완료가 된다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  const rv = await t.call(a, '/api/v2/review', { caseId: 'A01-1' });
  const url = `/api/v2/sessions/${rv.session.id}/submit`;
  const th = allAppropriate(rv);
  assert.equal((await t.raw(a, url, { ...SUBMIT, priority: undefined, thresholdViews: th })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, triggerView: undefined, thresholdViews: th })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: {} })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, scores: { client: 4 }, thresholdViews: th })).status, 400);
  assert.equal((await t.raw(a, url, { ...SUBMIT, comment: ' ', thresholdViews: th })).status, 400);
  // 더 낮게/더 높게를 고르면 제안값이 있어야 한다.
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: { ...th, P01: { dir: -1, value: '' } } })).status, 400);
  await t.call(a, '/api/v2/drafts/A01-1', { data: { prio: '상' } });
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

test('V2: 시황 규칙은 문장을 서버에서 다시 만들어 후보로 저장하고, 빈칸이 있으면 거절한다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  const rv = await t.call(a, '/api/v2/review', { caseId: 'E01-1' });
  assert.equal(rv.showMarketRules, true);
  const url = `/api/v2/sessions/${rv.session.id}/submit`;
  const rule = { indicator: '원/달러 환율', threshold: '3%', direction: '오르면', product: '미국 국채 ETF', action: '보유 고객에게 알림', reason: '환차익 실현 타이밍을 놓치기 쉬움', text: '조작된 문장' };
  assert.equal((await t.raw(a, url, { ...SUBMIT, thresholdViews: allAppropriate(rv), marketRules: [{ ...rule, product: '' }] })).status, 400);
  await t.call(a, url, { ...SUBMIT, thresholdViews: allAppropriate(rv), marketRules: [rule] });
  const rules = await t.call(a, '/api/v2/market-rules');
  assert.equal(rules.length, 1);
  assert.equal(rules[0].text, '원/달러 환율 3% 이상 오르면 → 미국 국채 ETF · 보유 고객에게 알림');
  assert.equal(rules[0].status, '후보');
  assert.equal(rules[0].agendaId, 'E01-1');
  assert.ok(rules[0].createdAt);
  assert.equal(ruleText({}), '[시황] [움직임] → [상품] · [할 일]');
  t.close();
});

test('V2: 제안서 고치기는 제출 후에만 되고, 수정본 번호가 올라간다', async () => {
  const t = await setup();
  const a = await t.login('이나연');
  const rv = await t.call(a, '/api/v2/review', { caseId: 'A01-1' });
  assert.equal(rv.revision, 1);
  const revise = `/api/v2/sessions/${rv.session.id}/revise`;
  assert.equal((await t.raw(a, revise, { text: '더 보수적으로' })).status, 400);
  await t.call(a, `/api/v2/sessions/${rv.session.id}/submit`, { ...SUBMIT, thresholdViews: allAppropriate(rv) });
  const r = await t.call(a, revise, { text: '지금은 제안을 보류하자' });
  assert.ok(r.reply);
  assert.equal(r.revision, r.revised ? 2 : 1);
  const back = await t.call(a, '/api/v2/review', { caseId: 'A01-1' });
  assert.equal(back.status, 'done');
  assert.ok(back.reviseLog.length >= 2);
  assert.ok(!JSON.stringify(back).includes('새봄'));
  t.close();
});

test('V2: PB 의견 비교는 평가한 안건만 공개하고 우선순위 표를 집계한다', async () => {
  const t = await setup();
  const a = await t.login('A');
  const b = await t.login('B');
  for (const [tok, prio] of [[a, '상'], [b, '중']]) {
    const rv = await t.call(tok, '/api/v2/review', { caseId: 'A01-1' });
    await t.call(tok, `/api/v2/sessions/${rv.session.id}/submit`, { ...SUBMIT, priority: prio, thresholdViews: allAppropriate(rv), preferredAction: tok === a ? 'question' : 'no_action' });
  }
  const c = await t.login('C');
  const locked = await t.call(c, '/api/v2/compare');
  const row = locked.rows.find((r) => r.id === 'A01-1');
  assert.equal(row.open, false);
  assert.equal(row.agree, null);
  assert.equal(row.pbs, 2);
  assert.equal(locked.summary.split, 1);
  assert.equal((await t.raw(c, '/api/v2/compare/A01-1/extras')).status, 403);
  const open = await t.call(a, '/api/v2/compare');
  assert.equal(open.rows[0].agree, 50);
  const ex = await t.call(a, '/api/v2/compare/A01-1/extras');
  assert.deepEqual(ex.priority, { 상: 1, 중: 1, 하: 0 });
  assert.equal(open.noResponse, open.summary.total - open.summary.withResponses);
  t.close();
});

test('V2: 정적 화면은 /v2/에서 열리고 기존 화면도 그대로 남아 있다', async () => {
  const t = await setup();
  assert.equal((await fetch(`${t.base}/v2/`)).status, 200);
  assert.equal((await fetch(`${t.base}/v2`, { redirect: 'manual' })).status, 302);
  // 기본 주소는 V2로 보내고, 기존 화면은 /v1/에 남긴다.
  const root = await fetch(`${t.base}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/v2/');
  const v1 = await fetch(`${t.base}/v1/`);
  assert.equal(v1.status, 200);
  assert.ok((await v1.text()).includes('/js/app.js'));
  assert.equal((await fetch(`${t.base}/v1`, { redirect: 'manual' })).headers.get('location'), '/v1/');
  assert.equal((await fetch(`${t.base}/v2/../../server/app.js`)).status, 404);
  assert.equal(term('수습 PB 새봄의 판단'), 'AI PB의 판단');
  t.close();
});

test('V2 관리자: 제안 개선 관리는 피드백 → 개선안 → 승인 → 반영 흐름을 보여 준다', async () => {
  const t = await setup();
  const pb = await t.login('이나연');
  assert.equal((await t.raw(pb, '/api/v2/admin/pipeline')).status, 403);
  const admin = await t.login('관리자', 'code');
  const empty = await t.call(admin, '/api/v2/admin/pipeline');
  assert.equal(empty.stages.feedback.total, 0);
  assert.equal(empty.lastAnalysisAt, null);
  for (const name of ['A', 'B', 'C']) {
    const tok = await t.login(name);
    const rv = await t.call(tok, '/api/v2/review', { caseId: 'A01-1' });
    await t.call(tok, `/api/v2/sessions/${rv.session.id}/submit`, { ...SUBMIT, thresholdViews: allAppropriate(rv), preferredAction: 'no_action', comment: '정보가 부족하면 제안보다 추가 확인을 먼저 해야 합니다' });
  }
  const before = await t.call(admin, '/api/v2/admin/pipeline');
  assert.equal(before.stages.feedback.total, 3);
  assert.equal(before.stages.feedback.fresh, 3);
  assert.equal(before.feedback[0].accepted, false);
  await t.call(admin, '/api/analysis/run', {});
  const after = await t.call(admin, '/api/v2/admin/pipeline');
  assert.ok(after.lastAnalysisAt);
  assert.equal(after.stages.feedback.fresh, 0);
  const cand = after.candidates.find((c) => c.layer === 'company' && c.status === 'pending' && c.feedbackIds.length);
  assert.ok(cand, '피드백과 연결된 회사정책 개선안이 있어야 한다');
  assert.ok(after.feedback.some((f) => f.candidates.some((c) => c.id === cand.id)));
  assert.equal(after.stages.ai.pending, after.candidates.filter((c) => c.layer === 'company' && c.status === 'pending').length);
  for (const c of after.candidates.filter((x) => x.status === 'pending')) {
    assert.ok(Array.isArray(c.checks));
    assert.equal(c.priority, c.checks.some((x) => x.level === 'high') ? 'high' : c.checks.length ? 'mid' : '');
  }
  assert.equal(after.stages.ai.flagged, after.candidates.filter((c) => c.layer === 'company' && c.status === 'pending' && c.priority).length);
  // 관리자가 안건·피드백을 몰라도 판단할 수 있게: 안건 설명, PB 판단(AI 제안 대비), 바뀌기 전 기준을 함께 준다.
  assert.ok(after.cases['A01-1'].title && after.cases['A01-1'].desc);
  const pt = after.feedback[0].points.find((p) => p.key === 'action');
  assert.ok(pt.ai && pt.pb && !pt.same, '제안 형태의 AI 제안과 PB 선택(서로 다름)이 있어야 한다');
  assert.ok(after.candidates.every((c) => 'before' in c));
  const th = after.candidates.find((c) => c.rule?.type === 'threshold');
  if (th) assert.match(th.before.text, /현재 /);
  // 개선안 요약: 무엇에 대한 개선인지, 의견 분포, 같은 의견/다른 의견
  const act = after.candidates.find((c) => c.rule?.type === 'actionPreference' && c.digest.proposed);
  assert.ok(act, '제안 형태 개선안이 있어야 한다');
  const g = act.digest;
  assert.equal(g.item, '응대 방식');
  assert.match(g.headline, /예수금 .* 응대 방식을 지금의 '.+'에서 '.+'(으)?로 바꾸자는 개선안입니다/);
  assert.match(g.summary, /^(?:PB 3명 중 3명|평가 3건 중 3건)\(100%\)이 개선안과 같은 쪽/);
  assert.equal(g.votes[0].proposed, true);
  assert.equal(g.support.length + g.other.length, 3);
  assert.ok(after.candidates.every((c) => c.digest && c.digest.headline));
  const r = await t.call(admin, `/api/candidates/${cand.id}/decide`, { decision: 'approve', text: `${cand.text} (관리자 수정)` });
  const done = await t.call(admin, '/api/v2/admin/pipeline');
  assert.equal(done.stages.review.approved, 1);
  assert.equal(done.stages.applied.current, r.version);
  assert.deepEqual(done.versions[0].candidates, [cand.id]);
  assert.ok(done.candidates.find((c) => c.id === cand.id).text.endsWith('(관리자 수정)'));
  assert.ok(!JSON.stringify(done).includes('새봄'));
  t.close();
});

test('V2: 개선안을 승인하기 전·후 제안서를 비교하고, 안건 검토에서 피드백으로 바뀐 점을 보여 준다', async () => {
  const t = await setup();
  const admin = await t.login('관리자', 'code');
  const pb = await t.login('이나연');
  const none = await t.call(pb, '/api/v2/review/A01-1/feedback-changes');
  assert.equal(none.items.length, 0);
  assert.equal(none.compare.changed, false);
  for (const name of ['A', 'B', 'C']) {
    const tok = await t.login(name);
    const rv = await t.call(tok, '/api/v2/review', { caseId: 'A01-1' });
    await t.call(tok, `/api/v2/sessions/${rv.session.id}/submit`, { ...SUBMIT, thresholdViews: allAppropriate(rv), preferredAction: 'no_action', comment: '지금은 연락하지 않는 편이 낫다' });
  }
  await t.call(admin, '/api/analysis/run', {});
  const { candidates } = await t.call(admin, '/api/v2/admin/pipeline');
  const ruled = candidates.find((c) => c.layer === 'company' && c.status === 'pending' && c.rule && c.impact?.affectedCount > 0);
  assert.ok(ruled, '제안서를 바꾸는 개선안이 있어야 한다');
  const pv = await t.call(admin, `/api/v2/admin/candidates/${ruled.id}/preview`);
  assert.equal(pv.mode, 'preview');
  assert.equal(pv.hasRule, true);
  assert.ok(pv.cases.length > 0);
  assert.ok(pv.compare.changed);
  assert.ok(pv.compare.lines.length > 0);
  assert.equal(pv.cases[0].role, 'target', '근거 안건이 먼저 나와야 한다');
  assert.equal(pv.summary.target + pv.summary.side, pv.cases.length);
  for (const k of pv.cases) assert.ok(['improve', 'regress', 'mixed', 'neutral', 'unrated'].includes(k.verdict) && k.reason);
  const a01 = pv.cases.find((k) => k.id === 'A01-1');
  assert.ok(['improve', 'mixed'].includes(a01?.verdict) && /PB 선호와 일치\(응대 방식/.test(a01.reason), `PB 3명이 원한 응대 방식으로 바뀌면 일치로 평가: ${a01?.verdict} ${a01?.reason}`);
  const second = pv.cases.at(-1).id;
  assert.equal((await t.call(admin, `/api/v2/admin/candidates/${ruled.id}/preview?case=${encodeURIComponent(second)}`)).caseId, second);
  assert.equal((await t.raw(pb, `/api/v2/admin/candidates/${ruled.id}/preview`)).status, 403);
  const textOnly = candidates.find((c) => c.layer === 'company' && !c.rule);
  if (textOnly) assert.equal((await t.call(admin, `/api/v2/admin/candidates/${textOnly.id}/preview`)).hasRule, false);

  await t.call(admin, `/api/candidates/${ruled.id}/decide`, { decision: 'approve' });
  const after = await t.call(admin, `/api/v2/admin/candidates/${ruled.id}/preview?case=${encodeURIComponent(pv.caseId)}`);
  assert.equal(after.mode, 'applied');
  assert.deepEqual(after.compare.lines, pv.compare.lines);
  const fc = await t.call(pb, `/api/v2/review/${encodeURIComponent(pv.caseId)}/feedback-changes`);
  assert.equal(fc.items.length, 1);
  assert.equal(fc.items[0].candidateId, ruled.id);
  assert.deepEqual(fc.items[0].lines, pv.compare.lines);
  assert.ok(fc.compare.changed);
  t.close();
});

test('V2 사전 점검: 상충 피드백·개선안 간 충돌·현행 기준 변경·보호 방침 완화를 표시한다', () => {
  const fb = (id, pbId, caseId, preferredAction) => ({ id, pbId, caseId, preferredAction, timing: 'now' });
  const feedback = [fb(1, 1, 'X1', 'no_action'), fb(2, 2, 'X1', 'alert'), fb(3, 3, 'X1', 'question'), fb(4, 4, 'X1', 'no_action')];
  const rule = (to) => ({ type: 'actionPreference', when: { case: 'X1' }, to });
  const cands = [
    { id: 1, status: 'pending', rule: rule('no_action'), evidence: { feedbackIds: [1, 4] }, impact: { loosened: [{ caseId: 'X1', level: 'high', from: '알림', to: '연락 안 함' }] } },
    { id: 2, status: 'pending', rule: rule('question'), evidence: { feedbackIds: [3] }, impact: {} },
    { id: 3, status: 'pending', rule: null, evidence: {}, impact: {} },
  ];
  const companyItems = [{ id: 'C-1', text: '현행', rule: rule('alert') }];
  const out = preReviewChecks(cands, { feedback, companyItems });
  const kinds = (id) => (out.get(id) || []).map((x) => x.kind);
  assert.deepEqual(kinds(1).sort(), ['loosen', 'policy', 'rival', 'split'].sort());
  assert.equal(out.get(1).find((x) => x.kind === 'split').level, 'high');
  assert.ok(kinds(2).includes('rival'));
  assert.equal(out.has(3), false);
});

test('V2 다른 안건 영향 평가: PB 다수 선호와 비교해 개선·회귀·혼재·미평가를 판정한다', () => {
  const pbs = (n, preferredAction, timing = 'now') => Array.from({ length: n }, (_, i) => ({ pbId: `${preferredAction}${i}`, preferredAction, timing }));
  assert.equal(judgeChange({ action: 'alert', timing: 'now' }, { action: 'briefing', timing: 'now' }, pbs(3, 'briefing')).verdict, 'improve');
  assert.equal(judgeChange({ action: 'briefing', timing: 'now' }, { action: 'alert', timing: 'now' }, pbs(3, 'briefing')).verdict, 'regress');
  assert.equal(judgeChange({ action: 'alert', timing: 'now' }, { action: 'briefing', timing: 'week' }, pbs(3, 'briefing')).verdict, 'mixed');
  assert.equal(judgeChange({ action: 'alert' }, { action: 'briefing' }, []).verdict, 'unrated');
  assert.equal(judgeChange({ action: 'alert' }, { action: 'briefing' }, pbs(3, 'question')).verdict, 'neutral');
});

test('V2 재설계 요청: 다수 PB가 부적합 평가하고 대안이 갈리면 제안 재검토 개선안을 만든다', () => {
  const f = (id, pbId, preferredAction, comment, s = 2) => ({ id, pbId, pbName: `P${pbId}`, caseId: 'Y1', baselineAction: 'coaching', preferredAction, comment, scores: { client: s, fit: s, product: s, risk: s } });
  const out = deriveRejectionCandidates({ feedback: [f(1, 1, 'question', '별로'), f(2, 2, 'no_action', '글쎄… 굳이?'), f(3, 3, 'coaching', '좋음', 5)] });
  assert.equal(out.length, 1);
  assert.equal(out[0].category, '제안 재검토');
  assert.equal(out[0].rule, null);
  assert.deepEqual(out[0].evidence.feedbackIds, [1, 2]);
  // 대안이 하나로 모이면 재설계가 아니라 일반 개선안 몫이다
  assert.equal(deriveRejectionCandidates({ feedback: [f(1, 1, 'question', '별로'), f(2, 2, 'question', '별로'), f(3, 3, 'question', '별로')] }).length, 0);
  // 한 명만 부정적이면 만들지 않는다
  assert.equal(deriveRejectionCandidates({ feedback: [f(1, 1, 'question', '별로'), f(2, 2, 'coaching', '좋음', 5), f(3, 3, 'coaching', '좋음', 5)] }).length, 0);
});

test('V2 개선안 요약: 음수 기준값 민감도·재설계 대안 분산·PB 개인 이견·공통 의견 맥락을 정확히 설명한다', () => {
  const caseInfo = { K05: { title: '방산주 질문', desc: '설명' }, C04: { title: '손실 점검', desc: '설명' }, M1: { title: '안건1', desc: '설명' } };
  const paramTable = [
    { id: 'P01', label: '예수금 기준금액', value: 1000, unit: '만원', rule: 'A-01', basis: '원문 공통' },
    { id: 'P26', label: '종목 평가손실 기준', value: -20, unit: '%', rule: 'C-04', basis: '임시값' },
  ];

  // 1) 음수 기준값(-20% → -15%)은 더 높게(더 민감하게)이며 제시 수치 분포를 반영한다
  const thFbs = [
    { id: 1, pbId: 1, pbName: 'PB1', caseId: 'C04', thresholdViews: { P26: { dir: 1, value: -15 } }, scores: { fit: 3 }, comment: '빨리 알림' },
    { id: 2, pbId: 2, pbName: 'PB2', caseId: 'C04', thresholdViews: { P26: { dir: 1, value: -10 } }, scores: { fit: 3 }, comment: '더 민감하게' },
    { id: 3, pbId: 3, pbName: 'PB3', caseId: 'C04', thresholdViews: { P26: { dir: 0, value: null } }, scores: { fit: 4 }, comment: '유지' },
  ];
  const thDigest = digestCandidate(
    { id: 10, layer: 'company', category: '기준값', rule: { type: 'threshold', param: 'P26', value: -15 }, feedbackIds: [1, 2, 3], evidence: {} },
    { raw: new Map(thFbs.map((f) => [f.id, f])), caseInfo, paramTable },
  );
  assert.equal(thDigest.proposed, '더 앞당김(손실폭 축소)');
  assert.match(thDigest.agreeNote, /-15%.*-10%|-10%.*-15%/);
  assert.match(thDigest.conflictNote, /현재 기준 유지|차이가 있습니다/);
  assert.equal(thDigest.support[0].detail, '제시값 -15%');

  // 2) 재설계 요청은 전원 부적합이어도 대안이 분산되면 level='split'이며 대안별 분포를 보여 준다
  const redoFbs = [
    { id: 11, pbId: 1, pbName: 'A', caseId: 'K05', baselineAction: 'coaching', preferredAction: 'briefing', scores: { fit: 2 }, comment: '고객 가르치려는 톤이라 부담스럽다' },
    { id: 12, pbId: 2, pbName: 'B', caseId: 'K05', baselineAction: 'coaching', preferredAction: 'question', scores: { fit: 2 }, comment: '비중부터 보고 얘기해야지 과함' },
    { id: 13, pbId: 3, pbName: 'C', caseId: 'K05', baselineAction: 'coaching', preferredAction: 'coaching', scores: { fit: 5 }, comment: '고객 상황 설명이 적절함' },
  ];
  const redoDigest = digestCandidate(
    { id: 11, layer: 'company', category: '제안 재검토', rule: null, feedbackIds: [11, 12], evidence: { scenario: 'K05', pbs: ['A', 'B'] } },
    { raw: new Map(redoFbs.map((f) => [f.id, f])), caseInfo, paramTable },
  );
  assert.equal(redoDigest.level, 'split');
  assert.equal(redoDigest.support.length, 2);
  assert.equal(redoDigest.other.length, 1);
  assert.ok(redoDigest.votes.some((v) => v.label.includes('정보 브리핑')));
  assert.ok(redoDigest.votes.some((v) => v.label.includes('지금 제안 괜찮음')));
  assert.match(redoDigest.reasonBrief.supportWhy, /설교형 톤|자산 대비 비중/);
  assert.equal(redoDigest.ctaLabel, '재설계 대상으로 접수');

  // 3) PB 취향(이견)은 회사 기준이 아닌 개인 취향으로 설명하며 동료 의견과 대조한다
  const disFbs = [
    { id: 21, pbId: 1, pbName: '김PB', caseId: 'M1', baselineAction: 'rebalance', preferredAction: 'rebalance', scores: { fit: 4 }, comment: '분할 매도가 맞음' },
    { id: 22, pbId: 2, pbName: '이PB', caseId: 'M1', baselineAction: 'rebalance', preferredAction: 'rebalance', scores: { fit: 4 }, comment: '분할로 정리 동의' },
    { id: 23, pbId: 3, pbName: '박PB', caseId: 'M1', baselineAction: 'rebalance', preferredAction: 'briefing', scores: { fit: 3 }, comment: '급락 직후라 분할 브리핑 먼저' },
  ];
  const disDigest = digestCandidate(
    { id: 12, layer: 'pb', pbId: 3, pbName: '박PB', fingerprint: 'dissent:3:M1', category: '활동 스타일', rule: null, feedbackIds: [23], evidence: { scenario: 'M1' } },
    { raw: new Map(disFbs.map((f) => [f.id, f])), caseInfo, paramTable },
  );
  assert.match(disDigest.headline, /개인 취향/);
  assert.doesNotMatch(disDigest.headline, /회사 기준/);
  assert.equal(disDigest.level, 'personal');
  assert.equal(disDigest.scopeWide, false);
  assert.equal(disDigest.support.length, 1);
  assert.equal(disDigest.other.length, 2);
  assert.equal(disDigest.reasonBrief.sharedPoint, '분할 매도·분할 이동');
  assert.match(disDigest.conflictNote, /동료 PB/);

  // 4) 공통 의견은 수정·보완 맥락과 현행 동의 맥락을 분리해 설명하며 실제 원칙이 cardTitle에 드러난다
  const themeFbs = [
    { id: 31, pbId: 1, pbName: 'A', caseId: 'M1', baselineAction: 'recommend', preferredAction: 'briefing', scores: { fit: 2 }, comment: '고령 고객 대면 설명 필수' },
    { id: 32, pbId: 2, pbName: 'B', caseId: 'C04', baselineAction: 'recommend', preferredAction: 'recommend', scores: { fit: 5 }, comment: '고령 절차 고지 적절함' },
  ];
  const themeDigest = digestCandidate(
    { id: 13, layer: 'company', fingerprint: 'theme:고령', category: '공통 의견', text: '고령 고객은 이해 여부를 재확인하는 절차를 더 둔다.', rule: null, feedbackIds: [31, 32], evidence: {} },
    { raw: new Map(themeFbs.map((f) => [f.id, f])), caseInfo, paramTable },
  );
  assert.equal(themeDigest.support.length, 1);
  assert.equal(themeDigest.other.length, 1);
  assert.equal(themeDigest.cardTitle, '고령 고객은 이해 여부를 재확인하는 절차를 더 둔다');
  assert.match(themeDigest.conflictNote, /동의하며 언급한 평가/);
});
