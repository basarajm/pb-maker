import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { createLiteLlmProvider } from '../server/llm/providers/litellm.js';
import { registerProvider, listProviders, configureLlm, llmInfo, setLlmRunner, summarizeDiscussion } from '../server/llm.js';

async function start(opts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbmaker-v2-test-'));
  const dbFile = opts.fileDb ? path.join(tmpDir, 'pbmaker.db') : ':memory:';
  const backupDir = path.join(tmpDir, 'backups');
  const { server, db } = createApp({ dbFile, dataDir: tmpDir, backupDir, adminCode: 'admin1234', policyCode: 'policy1234', ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (token, p, body, method) => {
    const m = method || (body !== undefined ? 'POST' : 'GET');
    const res = await fetch(`${base}${p}`, {
      method: m,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, data };
  };
  const login = async (name, extra = {}) => {
    const r = await req(null, '/api/login', { name, password: 'pass1234', ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const close = () => {
    server.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { base, db, req, login, close, backupDir };
}

test('Phase 1: LiteLLM 프로바이더 어댑터가 OpenAI 호환 API와 JSON 1회 자동 복구를 수행한다', async () => {
  let calls = 0;
  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      calls += 1;
      const body = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (body.messages.some((m) => m.content === 'ping')) {
        return res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
      }
      if (calls === 1) {
        return res.end(JSON.stringify({ choices: [{ message: { content: 'not valid json {' } }] }));
      }
      return res.end(JSON.stringify({ choices: [{ message: { content: '```json\n{"answer":"repaired"}\n```' } }] }));
    });
  });
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  try {
    const port = mockServer.address().port;
    const prov = createLiteLlmProvider({ baseUrl: `http://127.0.0.1:${port}`, apiKey: 'internal-key', model: 'qwen-72b' });
    const result = await prov.askJson({ system: 'sys', content: 'hi', schema: { type: 'object', properties: { answer: { type: 'string' } } } });
    assert.equal(result.answer, 'repaired');
    assert.equal(calls, 2);

    const ping = await prov.ping();
    assert.equal(ping.ok, true);
    assert.equal(ping.provider, 'litellm');

    registerProvider('custom-test', () => ({ name: 'custom-test', label: '커스텀', model: 'm1', baseUrl: null, enabled: false, askJson: async () => ({}), ping: async () => ({ ok: true }) }));
    assert.ok(listProviders().includes('custom-test'));
    configureLlm({ provider: '', baseUrl: '', model: '' });
    assert.ok(llmInfo().availableProviders.includes('litellm'));
  } finally {
    mockServer.close();
  }
});

test('Phase 1: 3단계 RBAC(PB/정책관리자/시스템관리자), 사전등록(invite) 모드, 사번 로그인, 감사로그가 동작한다', async () => {
  const t = await start();
  try {
    const admin = await t.login('시스템관리자', { adminCode: 'admin1234' });
    assert.equal(admin.me.role, 'admin');
    assert.equal(admin.me.isAdmin, true);
    assert.equal(admin.me.isPolicy, true);

    // 시스템관리자가 정책관리자와 일반 PB를 사번과 함께 사전 등록
    const c1 = await t.req(admin.token, '/api/admin/users', { name: '김정책', loginId: 'E1001', branch: '본사', role: 'policy', password: 'pw1111' });
    assert.equal(c1.status, 200);
    const c2 = await t.req(admin.token, '/api/admin/users', { name: '이현장', loginId: 'E2001', branch: '강남', role: 'pb', password: 'pw2222' });
    assert.equal(c2.status, 200);

    // 초대(사전등록) 모드 활성화
    const st = await t.req(admin.token, '/api/admin/settings', { registration_mode: 'invite' });
    assert.equal(st.status, 200);
    assert.equal(st.data.settings.registration_mode, 'invite');

    // 미등록 계정은 차단
    const blocked = await t.req(null, '/api/login', { name: '미등록자', password: 'pw3333' });
    assert.equal(blocked.status, 403);

    // 사번으로 정책관리자 로그인
    const pol = await t.req(null, '/api/login', { loginId: 'E1001', password: 'pw1111' });
    assert.equal(pol.status, 200);
    assert.equal(pol.data.me.role, 'policy');
    assert.equal(pol.data.me.isPolicy, true);
    assert.equal(pol.data.me.isAdmin, false);

    // 정책관리자는 분석·자산 조회 가능, 시스템관리자 전용(사용자 목록·설정·감사로그)은 403
    assert.equal((await t.req(pol.data.token, '/api/assets')).status, 200);
    assert.equal((await t.req(pol.data.token, '/api/admin/users')).status, 403);
    assert.equal((await t.req(pol.data.token, '/api/admin/settings')).status, 403);
    assert.equal((await t.req(pol.data.token, '/api/admin/audit')).status, 403);

    // 일반 PB는 정책 API도 403
    const pb = await t.req(null, '/api/login', { loginId: 'E2001', password: 'pw2222' });
    assert.equal(pb.status, 200);
    assert.equal((await t.req(pb.data.token, '/api/assets')).status, 403);

    // 계정 비활성화 시 기존 토큰 즉시 차단
    await t.req(admin.token, `/api/admin/users/${pb.data.me.id}/update`, { active: false });
    assert.equal((await t.req(pb.data.token, '/api/me')).status, 401);

    // 감사로그 확인
    const logs = await t.req(admin.token, '/api/admin/audit');
    assert.equal(logs.status, 200);
    assert.ok(logs.data.items.some((x) => x.action === 'user.create'));
    assert.ok(logs.data.items.some((x) => x.action === 'settings.update'));
  } finally {
    t.close();
  }
});

test('Phase 1: 2인 승인 토글 및 리플레이 회귀 경고 시 사유 강제가 동작한다', async () => {
  const t = await start();
  try {
    const admin = await t.login('김관리', { adminCode: 'admin1234' });
    const pol2 = await t.login('박준법', { policyCode: 'policy1234' });
    assert.equal(pol2.me.role, 'policy');

    // 2인 승인 활성화
    await t.req(admin.token, '/api/admin/settings', { two_person_approval: '1' });

    // 테스트용 회사정책 후보(회귀 경고 1건 포함) 직접 삽입
    const ins = t.db.prepare(`
      INSERT INTO candidates (layer, pb_id, fingerprint, category, text, rule, evidence, impact, source, status, created_at)
      VALUES ('company', NULL, 'test:reg:1', '공통 원칙', '고위험 안내 시 추가 확인 문구', NULL, '{"summary":"테스트"}', '{"simulated":true,"regressionCount":1,"regressions":[{"caseId":"A01-1","title":"t","reason":"r"}]}', 'stat', 'pending', datetime('now'))
    `).run();
    const candId = Number(ins.lastInsertRowid);

    // 회귀 경고가 있는데 사유 없이 승인하면 400
    const noReason = await t.req(admin.token, `/api/candidates/${candId}/decide`, { decision: 'approve' });
    assert.equal(noReason.status, 400);

    // 사유와 함께 1차 승인 → pending_second_approval
    const step1 = await t.req(admin.token, `/api/candidates/${candId}/decide`, { decision: 'approve', reason: '준법 기준 강화 우선' });
    assert.equal(step1.status, 200);
    assert.equal(step1.data.status, 'pending_second_approval');

    // 같은 사람이 2차 승인 시도 → 403 차단
    const selfApprove = await t.req(admin.token, `/api/candidates/${candId}/decide`, { decision: 'approve', reason: '재승인' });
    assert.equal(selfApprove.status, 403);

    // 다른 정책관리자(박준법)가 2차 승인 → 최종 approved
    const step2 = await t.req(pol2.token, `/api/candidates/${candId}/decide`, { decision: 'approve' });
    assert.equal(step2.status, 200);
    assert.equal(step2.data.status, 'approved');
    assert.ok(step2.data.version);
  } finally {
    t.close();
  }
});

test('Phase 1: 파일 기반 SQLite+JSON 스냅샷 백업 생성·목록·다운로드·복구가 동작한다', async () => {
  const t = await start({ fileDb: true });
  try {
    const admin = await t.login('백업관리자', { adminCode: 'admin1234' });
    await t.req(admin.token, '/api/admin/settings', { anonymous_compare: '1' });

    const created = await t.req(admin.token, '/api/admin/backups', { reason: 'release' });
    assert.equal(created.status, 200);
    assert.ok(created.data.jsonFile.endsWith('.json'));
    assert.ok(created.data.dbFile && created.data.dbFile.endsWith('.db'));

    const list = await t.req(admin.token, '/api/admin/backups');
    assert.equal(list.status, 200);
    assert.ok(list.data.backups.length >= 2);

    const dl = await t.req(admin.token, `/api/admin/backups/${encodeURIComponent(created.data.jsonFile)}/download`);
    assert.equal(dl.status, 200);
    assert.equal(dl.data.format, 'pb-maker-snapshot-v3');

    // 경로 이탈 방어
    const bad = await t.req(admin.token, '/api/admin/backups/..%2Fpbmaker.db/download');
    assert.equal(bad.status, 404);

    // 설정 변경 후 JSON 스냅샷으로 복구
    await t.req(admin.token, '/api/admin/settings', { anonymous_compare: '0' });
    const restored = await t.req(admin.token, `/api/admin/backups/${encodeURIComponent(created.data.jsonFile)}/restore`, {});
    assert.equal(restored.status, 200);
    const after = await t.req(admin.token, '/api/admin/settings');
    assert.equal(after.data.settings.anonymous_compare, '1');
  } finally {
    t.close();
  }
});

test('Phase 2: 전체 마스터 DB CRUD(안건·상품·기준값), 금지자산 차단, PB 현장 사례 제보·게시 워크플로', async () => {
  const t = await start();
  try {
    const pol = await t.login('정정책', { policyCode: 'policy1234' });
    const pb = await t.login('최현장', { branch: '강남센터' });

    // 1. 금지 자산(암호화폐) 상품 등록 차단
    const badProd = await t.req(pol.token, '/api/master/product', {
      data: { id: 'p_btc', name: '비트코인 ETF', type: 'etf', risk: 1, desc: '암호화폐' },
    });
    assert.equal(badProd.status, 400);

    // 2. 정상 상품 & 기준값 등록
    const okProd = await t.req(pol.token, '/api/master/product', {
      data: { id: 'p_short_bond', name: '단기 국공채 ETF', type: 'etf', risk: 4, desc: '단기 유동성 운용' },
    });
    assert.equal(okProd.status, 200);
    const okTh = await t.req(pol.token, '/api/master/threshold', {
      data: { id: 'P88', label: '해외주식 양도차익 기준', value: 250, unit: '만원', basis: '현업 추가' },
    });
    assert.equal(okTh.status, 200);

    // 3. PB가 현장 사례 제보 → 정책관리자 알림 수신 → 정식 게시 → 실제 안건 검토 가능
    const prop = await t.req(pb.token, '/api/v3/case-proposals', {
      title: '연말 해외주식 양도세 손익통산 문의',
      category: 'G',
      trigger: '올해 미국주식 실현이익 4,500만원에 손실 종목 보유 중',
      situation: ['실현이익 4,500만원', '손실 종목 평가손 -1,200만원'],
      clientSummary: '50대 직장인, 세무 민감',
      suggestedAction: 'briefing',
    });
    assert.equal(prop.status, 200);

    const polNotifs = await t.req(pol.token, '/api/v3/notifications');
    assert.ok(polNotifs.data.unreadCount >= 1);

    const pub = await t.req(pol.token, `/api/v3/case-proposals/${prop.data.id}/review`, { decision: 'publish' });
    assert.equal(pub.status, 200);
    assert.equal(pub.data.status, 'published');
    const newCaseId = pub.data.caseId;

    // 게시된 자유형(custom) 안건을 바로 열고 제안서 생성 확인
    const rv = await t.req(pb.token, '/api/v3/review', { caseId: newCaseId });
    assert.equal(rv.status, 200);
    assert.equal(rv.data.session.proposal.action, 'briefing');

    // 제보 PB에게 게시 완료 알림 도달
    const pbNotifs = await t.req(pb.token, '/api/v3/notifications');
    assert.ok(pbNotifs.data.items.some((n) => n.title.includes(newCaseId)));

    // 안건 보관(archive) 후 보드에서 숨겨지고 복원 시 다시 노출
    await t.req(pol.token, `/api/master/case/${encodeURIComponent(newCaseId)}/archive`, { restore: false });
    const b1 = await t.req(pb.token, '/api/v3/board');
    assert.equal(b1.data.cases.some((c) => c.id === newCaseId), false);
    await t.req(pol.token, `/api/master/case/${encodeURIComponent(newCaseId)}/archive`, { restore: true });
    const b2 = await t.req(pb.token, '/api/v3/board');
    assert.equal(b2.data.cases.some((c) => c.id === newCaseId), true);
  } finally {
    t.close();
  }
});

test('Phase 2: 이력 보존형 평가 수정(개정) · 정책 변경 재평가 · 평가 캠페인 배정/알림이 동작한다', async () => {
  const t = await start();
  try {
    const pol = await t.login('정책매니저', { policyCode: 'policy1234' });
    const pb = await t.login('강남PB', { branch: '강남센터' });

    // 캠페인 생성 (강남센터 대상)
    const camp = await t.req(pol.token, '/api/v3/campaigns', {
      title: '12월 유휴자금 집중 평가',
      description: 'A01-1, A02-1 우선 검토',
      caseIds: ['A01-1', 'A02-1'],
      targetType: 'branch',
      targetValues: ['강남센터'],
      dueDate: '2026-12-31',
      anonymousMode: true,
    });
    assert.equal(camp.status, 200);
    assert.ok(camp.data.notified >= 1);

    // 보드에 배정된 캠페인과 알림 확인
    const board1 = await t.req(pb.token, '/api/v3/board');
    assert.equal(board1.data.campaigns.length, 1);
    assert.ok(board1.data.unreadNotifications >= 1);
    const a01 = board1.data.cases.find((c) => c.id === 'A01-1');
    assert.ok(a01.campaignIds.includes(camp.data.id));

    // A01-1 최초 블라인드 평가 제출
    const rv1 = await t.req(pb.token, '/api/v3/review', { caseId: 'A01-1' });
    const ths = rv1.data.session.baseline.situation.thresholds;
    const thViews = Object.fromEntries(ths.map((x) => [x.id, { dir: 0, value: '' }]));
    const sub = await t.req(pb.token, `/api/v3/sessions/${rv1.data.session.id}/submit`, {
      priority: '상', triggerView: 'right', thresholdViews: thViews,
      scores: { client: 4, fit: 4, product: 4, risk: 4 },
      comment: '최초 독립 평가 의견', preferredAction: 'question',
      form: { prio: '상', alert: 'right', scores: { client: 4, fit: 4, product: 4, risk: 4 }, reason: '최초 독립 평가 의견' },
    });
    assert.equal(sub.status, 200);

    // 이력 보존형 개정(amend): 최초 블라인드 원본(question) 유지, 최종(recommend) + 이력 2건
    const amend = await t.req(pb.token, `/api/v3/sessions/${rv1.data.session.id}/amend`, {
      amendReason: '토론 후 상품 제안 병행이 낫다고 판단',
      priority: '상', triggerView: 'right', thresholdViews: thViews,
      scores: { client: 5, fit: 5, product: 4, risk: 4 },
      comment: '개정된 평가 의견', preferredAction: 'recommend',
    });
    assert.equal(amend.status, 200);
    assert.equal(amend.data.initialAction, 'question');
    assert.equal(amend.data.latestAction, 'recommend');
    assert.equal(amend.data.revisionCount, 1);

    const rvAfterAmend = await t.req(pb.token, '/api/v3/review', { caseId: 'A01-1' });
    assert.equal(rvAfterAmend.data.revisionsHistory.length, 2);

    // 회사정책 버전 업그레이드 → 보드에 policyChanged 표시 → reevaluate=true 로 새 세션 오픈
    await t.req(pol.token, '/api/guidelines/edit', { layer: 'company', op: 'add', category: '공통 원칙', text: '예수금 안내 시 고객 유동성 일정을 먼저 확인한다.' });
    const board2 = await t.req(pb.token, '/api/v3/board');
    assert.equal(board2.data.cases.find((c) => c.id === 'A01-1').policyChanged, true);

    const rvReeval = await t.req(pb.token, '/api/v3/review', { caseId: 'A01-1', reevaluate: true });
    assert.equal(rvReeval.status, 200);
    assert.equal(rvReeval.data.session.status, 'open');
    assert.notEqual(rvReeval.data.session.id, rv1.data.session.id);

    // 캠페인 종료
    const closed = await t.req(pol.token, `/api/v3/campaigns/${camp.data.id}/status`, { status: 'closed' });
    assert.equal(closed.data.status, 'closed');
  } finally {
    t.close();
  }
});

test('Phase 3: 평가 완료 안건 토론 스레드 · 익명 모드 · 공감 · 쟁점 요약 · 최종 합의 확정(후보 직결) · 수정 Diff가 동작한다', async () => {
  const t = await start();
  try {
    const admin = await t.login('김관리', { adminCode: 'admin1234' });
    const pb1 = await t.login('박하나');
    const pb2 = await t.login('이둘');

    // 익명 비교·토론 모드 켜기
    await t.req(admin.token, '/api/admin/settings', { anonymous_compare: '1' });

    // 미평가 PB는 토론 열람·작성 차단 (403)
    assert.equal((await t.req(pb1.token, '/api/v3/discussions/A01-1')).status, 403);
    assert.equal((await t.req(pb1.token, '/api/v3/discussions/A01-1', { body: '미평가 글' })).status, 403);

    // pb1, pb2 모두 A01-1 평가 제출
    const submitCase = async (user, action, comment) => {
      const rv = await t.req(user.token, '/api/v3/review', { caseId: 'A01-1' });
      const ths = rv.data.session.baseline.situation.thresholds;
      const thViews = Object.fromEntries(ths.map((x) => [x.id, { dir: 0, value: '' }]));
      const sub = await t.req(user.token, `/api/v3/sessions/${rv.data.session.id}/submit`, {
        priority: '상', triggerView: 'right', thresholdViews: thViews,
        scores: { client: 4, fit: 4, product: 4, risk: 4 },
        comment, preferredAction: action,
      });
      assert.equal(sub.status, 200);
      return rv.data.session.id;
    };
    const s1 = await submitCase(pb1, 'question', '확인 질문이 먼저입니다');
    await submitCase(pb2, 'recommend', '단기채 상품 제안이 낫습니다');

    // AI와 제안서 고치기 시 구조화 diff 반환 확인
    const rev = await t.req(pb1.token, `/api/v3/sessions/${s1}/revise`, { text: '지금은 보류하자' });
    assert.equal(rev.status, 200);
    assert.ok(Array.isArray(rev.data.diff) && rev.data.diff.length >= 1);

    // pb1 토론 댓글 작성 + pb2 답글 + 공감 → pb1에게 답글 알림
    const c1 = await t.req(pb1.token, '/api/v3/discussions/A01-1', { tag: '근거', body: '육아휴직 일정 확인이 우선입니다' });
    assert.equal(c1.status, 200);
    const rep = await t.req(pb2.token, '/api/v3/discussions/A01-1', { parentId: c1.data.id, tag: '이견', body: '일부 금액은 MMF 안내도 병행할 수 있어요' });
    assert.equal(rep.status, 200);
    const liked = await t.req(pb2.token, `/api/v3/discussions/like/${c1.data.id}`, {});
    assert.equal(liked.data.likes, 1);

    // 익명 모드 검증: pb1이 볼 때 pb2 이름은 PB #N 으로 마스킹, 관리자는 실명 확인
    const pb1View = await t.req(pb1.token, '/api/v3/discussions/A01-1');
    assert.equal(pb1View.data.masked, true);
    assert.ok(!pb1View.data.comments.some((x) => x.authorName.includes('이둘')));
    const cmpPb1 = await t.req(pb1.token, '/api/compare/A01-1');
    assert.equal(cmpPb1.data.masked, true);
    assert.ok(!cmpPb1.data.feedback.some((x) => x.pbName === '이둘'));

    const adminView = await t.req(admin.token, '/api/v3/discussions/A01-1');
    assert.equal(adminView.data.masked, false);
    assert.ok(adminView.data.comments.some((x) => x.authorName === '이둘'));

    // 정책관리자 쟁점 요약 + 최종 합의 확정 → 제안 기준 후보 생성 + 참여 PB 알림
    const sum = await t.req(admin.token, '/api/v3/discussions/A01-1/summarize', {});
    assert.equal(sum.status, 200);
    assert.ok(sum.data.summary.summary);

    const resolved = await t.req(admin.token, '/api/v3/discussions/A01-1/resolve', {
      finalAction: 'question',
      conclusion: '육아휴직 일정 확인 질문을 선행하고 단기 유동성 상품은 참고로만 안내한다',
      createCandidate: true,
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.data.status, 'resolved');
    assert.ok(resolved.data.candidateId);

    const cands = await t.req(admin.token, '/api/candidates');
    assert.ok(cands.data.some((c) => c.id === resolved.data.candidateId && c.source === 'consensus'));

    const pb1Notifs = await t.req(pb1.token, '/api/v3/notifications');
    assert.ok(pb1Notifs.data.items.some((n) => n.kind === 'discussion_reply'));
    assert.ok(pb1Notifs.data.items.some((n) => n.kind === 'consensus'));
  } finally {
    t.close();
  }
});

test('Phase 4: 운영 대시보드 및 AI 학습·정책 데이터셋 패키지(룰북·SFT·DPO·골든셋) 내보내기가 동작한다', async () => {
  const t = await start();
  try {
    const admin = await t.login('운영총괄', { adminCode: 'admin1234', branch: '본사' });
    const pb1 = await t.login('강남1', { branch: '강남센터' });
    const pb2 = await t.login('서초1', { branch: '서초센터' });

    const submit = async (u, caseId, action, comment) => {
      const rv = await t.req(u.token, '/api/v3/review', { caseId });
      const ths = rv.data.session.baseline.situation.thresholds;
      const thViews = Object.fromEntries(ths.map((x) => [x.id, { dir: 0, value: '' }]));
      const sub = await t.req(u.token, `/api/v3/sessions/${rv.data.session.id}/submit`, {
        priority: '상', triggerView: 'right', thresholdViews: thViews,
        scores: { client: 5, fit: 4, product: 4, risk: 5 },
        comment, preferredAction: action,
      });
      assert.equal(sub.status, 200);
      return rv.data.session.id;
    };

    const s1 = await submit(pb1, 'A01-1', 'recommend', '단기 유동성 상품 제안');
    await submit(pb2, 'A01-1', 'recommend', '동일하게 단기 운용 제안');
    await t.req(pb1.token, `/api/v3/sessions/${s1}/revise`, { text: '지금은 보류하자' });

    await t.req(admin.token, '/api/v3/discussions/A01-1/resolve', {
      finalAction: 'recommend',
      conclusion: '단기 MMF/RP 운용 제안을 우선한다',
      createCandidate: false,
    });

    // 운영 대시보드 확인
    const dash = await t.req(admin.token, '/api/ops/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpi.totalFeedback, 2);
    assert.ok(dash.data.branches.some((b) => b.branch === '강남센터' && b.feedbackCount === 1));
    assert.ok(dash.data.categories.length === 12);

    // 1) 정책 룰북 JSON
    const rb = await t.req(admin.token, '/api/export/rulebook.json');
    assert.equal(rb.status, 200);
    assert.equal(rb.data.format, 'pb-maker-rulebook-v3');
    assert.ok(rb.data.policyItems.length >= 10);
    assert.ok(rb.data.resolvedConsensus.some((c) => c.caseId === 'A01-1'));

    // 2) SFT JSONL
    const parseJsonl = (d) => (typeof d === 'string' ? d.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [d]);
    const sft = await t.req(admin.token, '/api/export/sft.jsonl');
    assert.equal(sft.status, 200);
    const sftLines = parseJsonl(sft.data);
    assert.equal(sftLines.length, 2);
    assert.equal(sftLines[0].messages.length, 3);

    // 3) DPO JSONL (수정 또는 선호 변경이 있는 쌍)
    const dpo = await t.req(admin.token, '/api/export/dpo.jsonl');
    assert.equal(dpo.status, 200);
    const dpoLines = parseJsonl(dpo.data);
    assert.ok(dpoLines.length >= 1);
    assert.ok(dpoLines[0].chosen && dpoLines[0].rejected);

    // 4) 골든 평가셋 JSONL
    const golden = await t.req(admin.token, '/api/export/golden.jsonl');
    assert.equal(golden.status, 200);
    const goldenLines = parseJsonl(golden.data);
    assert.ok(goldenLines.some((g) => g.case_id === 'A01-1' && g.expected_action === 'recommend'));
  } finally {
    t.close();
  }
});

test('QA 회귀 방지: summarizeDiscussion LLM 실패 시 무한 재귀 없이 규칙 요약 폴백 & 2MB 초과 본문 HTTP 413 응답', async () => {
  setLlmRunner(async () => { throw new Error('simulated failure'); });
  try {
    const out = await summarizeDiscussion({
      kase: { id: 'A01-1', title: '테스트', trigger: '계기' },
      feedbackList: [{ preferredAction: 'question', comment: '질문 우선' }],
      comments: [{ tag: '의견', body: '동의합니다', likes: 1 }],
    });
    assert.equal(out.source, 'rule');
    assert.ok(out.summary.includes('1명'));
  } finally {
    setLlmRunner(null);
  }

  const t = await start();
  try {
    const admin = await t.login('크기테스트', { adminCode: 'admin1234' });
    const huge = 'a'.repeat(2_100_000);
    const res = await fetch(`${t.base}/api/admin/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ llm_model: huge }),
    });
    assert.equal(res.status, 413);
  } finally {
    t.close();
  }
});



