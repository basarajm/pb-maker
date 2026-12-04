import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { setLlmRunner } from '../server/llm.js';
import { buildCaseProposal, caseClients } from '../server/cases.js';
import { validatePatchOp, validateRuleForLayer } from '../server/agent/patch.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const products = readJson('products.json');
const clients = readJson('clients.json');
const markets = readJson('markets.json');
const cases = readJson('cases.json');
const thresholds = readJson('thresholds.json');
const seedRules = readJson('guidelines.seed.json');

async function setup() {
  const { server, db } = createApp({ dbFile: ':memory:', adminCode: 'admin-pass' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (token, url, body) => {
    const res = await fetch(base + url, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.ok(res.ok, `${url}: ${data.error}`);
    return data;
  };
  const login = async (name, adminCode) => (await call(null, '/api/login', { name, adminCode, password: 'pass1234' })).token;
  return {
    call, login, db,
    close: () => {
      setLlmRunner(null);
      server.close();
      server.closeAllConnections();
      db.close();
    },
  };
}

const thAll = (rv) => Object.fromEntries((rv.session.baseline.situation?.thresholds || []).map((t) => [t.id, { dir: 0 }]));
const BASE_SUBMIT = { priority: '상', triggerView: 'right', scores: { client: 4, fit: 4, product: 3, risk: 4 }, comment: '배우자 동의와 세금 영향을 먼저 확인해야 합니다' };

test('가드레일: 구조화 패치와 시황 규칙은 적용되고, 준법 위반 연산은 결정론적으로 차단된다', () => {
  const k = cases.find((x) => x.id === 'E01-1');
  const m = markets.find((x) => x.id === k.marketId);
  const { client, targets } = caseClients(k, clients);

  const patchRule = {
    id: 'P-99', layer: 'pb', text: '급락 시 가족 의사 확인 질문 추가',
    rule: {
      type: 'proposalPatch',
      when: { detector: 'market_drop' },
      ops: [
        { op: 'addQuestion', text: '배우자나 가족과 자산 계획을 상의하셨는지' },
        { op: 'addTodo', when: '상담 후 1일', text: '급락 요약 문자 발송' },
        { op: 'addPoint', text: '비트코인 선물 투자로 헤지 제안' }, // G-11 차단 대상
      ],
    },
  };
  const marketRule = {
    id: 'G-99', layer: 'company', text: '코스피 3% 이상 내리면 → 미국 국채 ETF · 보유 고객에게 알림',
    rule: { type: 'marketRule', indicator: '코스피', threshold: '3%', direction: '내리면', product: '미국 국채 ETF', action: '보유 고객에게 알림', reason: '방어 자산 점검' },
  };
  const p = buildCaseProposal({ kase: k, market: m, client, targets, products, rules: [...seedRules, patchRule, marketRule], thresholds });
  assert.ok(p.questions.some((q) => q.text.includes('배우자나 가족')));
  assert.ok(p.todos.some((t) => t.text.includes('급락 요약 문자')));
  assert.ok(p.points.some((pt) => pt.text.includes('[시황 규칙]')));
  assert.ok(!p.points.some((pt) => pt.text.includes('비트코인')));
  assert.ok(p.blockedPatches?.some((b) => b.includes('G-11')));

  // G-01 미진단 고객 상품 권유 차단
  const unprofiled = clients.find((c) => !c.riskGrade);
  const g01 = validatePatchOp({ op: 'setAction', action: 'recommend' }, { client: unprofiled, rules: seedRules, products, layer: 'pb' });
  assert.equal(g01.ok, false);
  assert.match(g01.reason, /G-01/);

  // G-03 위험등급 초과 차단 & G-08 비적격 사모 차단
  const conservative = clients.find((c) => c.riskGrade >= 4 && !c.qualified);
  const riskyStock = products.find((x) => x.risk === 1);
  const privFund = products.find((x) => x.type === 'private');
  assert.equal(validatePatchOp({ op: 'addProduct', productId: riskyStock.id }, { client: conservative, rules: seedRules, products, layer: 'pb' }).ok, false);
  assert.equal(validatePatchOp({ op: 'addProduct', productId: privFund.id }, { client: conservative, rules: seedRules, products, layer: 'pb' }).ok, false);

  // L-10 사기 의심 안건에서 PB가 alert 해제 불가
  const fraudCase = cases.find((x) => x.id === 'L10-1');
  assert.equal(validatePatchOp({ op: 'setAction', action: 'no_action' }, { kase: fraudCase, rules: seedRules, products, layer: 'pb' }).ok, false);

  // PB 레이어에 회사 전용 규칙(threshold 등) 차단
  assert.equal(validateRuleForLayer({ type: 'threshold', param: 'P01', value: 100 }, 'pb', products).ok, false);
});

test('개별 PB 자동 반영: 평가·수정 대화로 자동 학습되고, 미리보기 토글에 반영되며, 삭제 시 재학습이 억제된다', async () => {
  const t = await setup();
  let learnCalls = 0;
  setLlmRunner(async ({ task }) => {
    if (task === 'polish') {
      return { headline: '', rationale: [], script: '', itemWhy: [], appliedLessons: ['배우자 동의 확인 적용'], complianceOk: true };
    }
    if (task === 'interpret') {
      return {
        reply: '질문에 배우자 동의 여부를 추가하고 연락 시점을 오늘 바로로 바꿨습니다.',
        activityDelta: 0, boldnessDelta: 0, forceAction: null, removed: [], added: [],
        patches: [
          { op: 'addQuestion', text: '배우자 동의 여부를 먼저 확인했는지', when: '', componentId: '', timing: '', mode: '', action: '', productId: '' },
          { op: 'setTiming', text: '', when: '', componentId: '', timing: 'now', mode: '', action: '', productId: '' },
        ],
        scoreDeltas: { market: 0, client: 0, fit: 0, product: 0, risk: 0 },
        expression: 'smile',
      };
    }
    if (task === 'pb_learn') {
      learnCalls += 1;
      return {
        lessons: [{
          fingerprint: 'spouse-consent-question',
          category: '제안 구성',
          text: '유휴 자금 안건에서는 배우자·가족 자금 계획 동의 여부를 질문에 포함한다.',
          lesson: '유휴 자금 제안 시 배우자 동의 여부를 반드시 확인 질문에 넣는다.',
          ruleType: 'proposalPatch',
          activityDelta: 0,
          boldnessDelta: 0,
          productId: '',
          patchOps: [{ op: 'addQuestion', text: '배우자·가족과 자금 사용 계획이 합의됐는지', when: '', componentId: '', timing: '', mode: '', action: '', productId: '' }],
          scope: { detectors: ['idle_cash'], categories: ['A'], clientTypes: [], marketTypes: [], general: false },
        }],
      };
    }
    throw new Error(`unexpected task: ${task}`);
  });

  const tok = await t.login('김민수');
  const rv = await t.call(tok, '/api/v3/review', { caseId: 'A01-1' });
  const baseQuestions = rv.session.baseline.questions.map((q) => q.text);
  assert.equal(rv.pbProfile.count, 0);

  // 1) 평가 제출 → 개별 PB 취향 자동 반영
  const sub = await t.call(tok, `/api/v3/sessions/${rv.session.id}/submit`, {
    ...BASE_SUBMIT,
    thresholdViews: thAll(rv),
    missing: '배우자 동의 여부 질문',
  });
  assert.equal(sub.autoLearned.length, 1);
  assert.equal(sub.autoLearned[0].version, '1.0');

  const g1 = await t.call(tok, '/api/guidelines');
  assert.equal(g1.pb.items.length, 1);
  assert.equal(g1.pb.items[0].auto, true);

  // 2) 다른 유휴 자금 안건(A02-1)에서 내 취향 미리보기 토글 API 호출: 기준안은 불변, 미리보기에만 PB 패치 반영
  const rv2 = await t.call(tok, '/api/v3/review', { caseId: 'A02-1' });
  assert.equal(rv2.pbProfile.count, 1);
  assert.ok(!rv2.session.baseline.questions.some((q) => q.text.includes('배우자·가족')));
  const preview = await t.call(tok, '/api/v3/review/preview', { caseId: 'A02-1' });
  assert.equal(preview.pbItemCount, 1);
  assert.ok(preview.proposal.questions.some((q) => q.text.includes('배우자·가족')));
  assert.equal(preview.appliedPbRules.length, 1);
  assert.equal(preview.appliedMemories.length, 1);

  // 3) 제안서 고치기(revise)에서 구조화 패치(addQuestion + setTiming) 동작 확인
  const rev = await t.call(tok, `/api/v3/sessions/${rv.session.id}/revise`, { text: '배우자 동의 질문 넣고 오늘 바로 연락으로 바꿔줘' });
  assert.equal(rev.revised, true);
  assert.ok(rev.proposal.questions.some((q) => q.text.includes('배우자 동의 여부를 먼저 확인했는지')));
  assert.equal(rev.proposal.timing, 'now');
  // 이미 같은 fingerprint가 있으므로 중복 추가되지 않음
  assert.equal(rev.autoLearned.length, 0);

  // 기준안은 여전히 오염되지 않았음을 확인
  const afterRv = await t.call(tok, '/api/v3/review', { caseId: 'A01-1' });
  assert.deepEqual(afterRv.session.baseline.questions.map((q) => q.text), baseQuestions);

  // 4) PB가 자동 반영 항목 삭제 → suppressed_lessons에 기록되고 재학습 억제됨
  const itemId = g1.pb.items[0].id;
  await t.call(tok, '/api/guidelines/edit', { layer: 'pb', op: 'delete', itemId, note: '직접 삭제' });
  const hist = await t.call(tok, `/api/guidelines/history/pb/${(await t.call(tok, '/api/me')).id}`);
  assert.equal(hist.versions.some((v) => v.kind === 'auto'), true);

  // 같은 취향을 반환하는 mock으로 새 평가 제출해도 다시 추가되지 않아야 함
  const sub2 = await t.call(tok, `/api/v3/sessions/${rv2.session.id}/submit`, { ...BASE_SUBMIT, thresholdViews: thAll(rv2) });
  assert.equal(sub2.autoLearned.length, 0);
  assert.ok(learnCalls >= 2);
  const g2 = await t.call(tok, '/api/guidelines');
  assert.equal(g2.pb.items.length, 0);
  t.close();
});

test('회사정책 반성 에이전트 + V2 시황 규칙 통합 + 섀도우 리플레이 + 성과 지표', async () => {
  const t = await setup();
  setLlmRunner(async ({ task }) => {
    if (task === 'polish') return { headline: '', rationale: [], script: '', itemWhy: [], appliedLessons: [], complianceOk: true };
    if (task === 'pb_learn') return { lessons: [] };
    if (task === 'company_reflect') {
      return {
        candidates: [{
          fingerprint: 'idle-cash-tax-check',
          category: '제안 구성',
          text: '유휴 자금 안건에서는 세후 수익·과세 구분 안내 질문을 기본 포함한다.',
          summary: '여러 PB가 평가 근거와 빠진 요소에서 세후 관점 확인을 반복 요청함',
          lesson: '유휴 자금 운용 제안 전 금융소득종합과세 및 절세계좌 한도를 확인한다.',
          feedbackIds: [1],
          ruleType: 'proposalPatch',
          caseId: '',
          detector: 'idle_cash',
          clientType: '',
          marketType: '',
          action: '',
          timing: '',
          mode: '',
          patchOps: [{ op: 'addQuestion', text: '절세계좌 한도 및 금융소득 과세 여부 확인', when: '', componentId: '', timing: '', mode: '', action: '', productId: '' }],
        }],
      };
    }
    throw new Error(`unexpected task: ${task}`);
  });

  const pb = await t.login('박서준');
  const admin = await t.login('관리자', 'admin-pass');

  const rv = await t.call(pb, '/api/v3/review', { caseId: 'E01-1' });
  await t.call(pb, `/api/v3/sessions/${rv.session.id}/submit`, {
    ...BASE_SUBMIT,
    thresholdViews: thAll(rv),
    missing: '세후 과세 여부 확인 질문',
    marketRules: [{ indicator: '코스피', threshold: '3%', direction: '내리면', product: '미국 국채 ETF', action: '보유 고객에게 알림', reason: '급락 시 안전자산 점검' }],
  });

  // 관리자 분석 실행: 시황 규칙 + AI 반성 + 섀도우 리플레이 영향도 계산
  const run = await t.call(admin, '/api/analysis/run', {});
  assert.equal(run.llmRan, true);
  assert.equal(run.marketRulesFound, 1);
  assert.equal(run.llmFound, 1);
  assert.ok(run.added >= 2);

  const cands = await t.call(admin, '/api/candidates');
  const mrCand = cands.find((c) => c.source === 'market_rule');
  const llmCand = cands.find((c) => c.source === 'llm_reflect');
  assert.ok(mrCand);
  assert.ok(llmCand);
  assert.equal(mrCand.impact.simulated, true);
  assert.ok(mrCand.impact.affectedCount >= 1);
  assert.equal(llmCand.impact.simulated, true);
  assert.ok(llmCand.impact.affectedCount >= 1);

  // 후보 승인 → 회사정책 새 버전 승격 + 시황 규칙 상태 '승인' + 교정 기억 저장 + 새 기준안 즉시 반영
  const dec1 = await t.call(admin, `/api/candidates/${llmCand.id}/decide`, { decision: 'approve' });
  assert.equal(dec1.status, 'approved');
  const dec2 = await t.call(admin, `/api/candidates/${mrCand.id}/decide`, { decision: 'approve' });
  assert.equal(dec2.status, 'approved');

  const mRules = await t.call(admin, '/api/v3/market-rules');
  assert.equal(mRules[0].status, '승인');

  const fresh = await t.call(admin, '/api/v3/review', { caseId: 'A01-1' });
  assert.ok(fresh.session.baseline.questions.some((q) => q.text.includes('절세계좌 한도')));

  const freshMarket = await t.call(admin, '/api/v3/review', { caseId: 'E01-1' });
  assert.ok(freshMarket.session.baseline.points.some((pt) => pt.text.includes('[시황 규칙]')));

  // 자기개선 성과 지표 API 검증
  const metrics = await t.call(admin, '/api/agent/metrics');
  assert.equal(metrics.llm, true);
  assert.ok(metrics.memories.company >= 2);
  assert.equal(metrics.versions.length, 1);
  assert.equal(metrics.versions[0].feedbackCount, 1);
  t.close();
});
