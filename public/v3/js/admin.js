// 데이터 관리 및 시스템 운영 허브 (정책관리자: 내보내기·시나리오 / 시스템관리자: 계정·권한·운영설정·LLM·백업·감사로그)
import { html, attr, S, modalRoot, api, toast, guard, fmtTime, fmtBytes, page, registerActions, registerChange } from './core.js';

const ADMIN_TABS = [
  ['assets', '데이터·시나리오', false],
  ['dashboard', '운영 대시보드', false],
  ['cases', '안건·마스터', false],
  ['campaigns', '캠페인', false],
  ['users', '계정·권한', true],
  ['settings', '운영 설정·LLM', true],
  ['backups', '백업·복구', true],
  ['audit', '감사로그', true],
];

export async function viewData(tab) {
  if (tab) S.adminTab = tab;
  if (!S.me.isPolicy && !S.me.isAdmin) {
    page('data', html`<header class="page-head"><h1>데이터 관리</h1><p>관리자 전용 메뉴입니다.</p></header>
      <div class="wrap"><section class="card panel-pad"><p style="margin:0">데이터 내보내기와 시나리오 편집은 관리자 권한이 필요해요. 로그아웃한 뒤 관리자 코드로 다시 입장해 주세요.</p></section></div>`);
    return;
  }
  const activeTab = (!S.me.isAdmin && ADMIN_TABS.find((t) => t[0] === S.adminTab)?.[2]) ? 'assets' : S.adminTab;
  S.adminTab = activeTab;

  const tabsHtml = html`<div class="tabs-row" role="tablist" aria-label="관리 메뉴">
    ${ADMIN_TABS.filter(([, , sysOnly]) => !sysOnly || S.me.isAdmin).map(([id, label]) => html`
      <button type="button" role="tab" class="btn sm ${activeTab === id ? 'primary' : ''}" data-act="admin-tab" data-tab="${id}" aria-selected="${String(activeTab === id)}">${label}</button>`)}
  </div>`;

  let bodyHtml = '';
  if (activeTab === 'assets') bodyHtml = await renderAssetsTab();
  else if (activeTab === 'dashboard') bodyHtml = await renderDashboardTab();
  else if (activeTab === 'cases') bodyHtml = await renderMasterTab();
  else if (activeTab === 'campaigns') bodyHtml = await renderCampaignsTab();
  else if (activeTab === 'users') bodyHtml = await renderUsersTab();
  else if (activeTab === 'settings') bodyHtml = await renderSettingsTab();
  else if (activeTab === 'backups') bodyHtml = await renderBackupsTab();
  else if (activeTab === 'audit') bodyHtml = await renderAuditTab();

  page('data', html`
    <header class="page-head"><h1>데이터 관리</h1><p>수집한 평가를 내보내고 안건·마스터·캠페인·계정·운영 설정·백업과 감사로그를 관리합니다.</p></header>
    <div class="wrap">${tabsHtml}${bodyHtml}</div>`);

  if (activeTab === 'assets') fillAssets();
  if (activeTab === 'cases') bindMasterForms();
  if (activeTab === 'campaigns') bindCampaignForm();
  if (activeTab === 'users') bindUserCreateForm();
  if (activeTab === 'settings') bindSettingsForm();
}

async function renderAssetsTab() {
  const a = await api('/api/assets');
  S.assets = a;
  return html`
    <section class="card panel-pad"><h2 style="margin:0;font-size:17px">수집 데이터 내보내기</h2>
      <p class="help">CSV는 평가 1건당 1행입니다. JSON에는 기준안, 최종 제안, 대화 전문이 포함됩니다.</p>
      <div class="tabs-row">
        <button type="button" class="btn" data-act="export" data-kind="csv">CSV 내려받기</button>
        <button type="button" class="btn" data-act="export" data-kind="json">JSON 내려받기</button>
        <button type="button" class="btn" data-act="export" data-kind="rules">시황 규칙 JSON</button>
        <button type="button" class="btn" data-act="export" data-kind="archive">보관 시나리오 JSON</button>
      </div></section>
    <section class="card panel-pad"><h2 style="margin:0;font-size:17px">AI 학습 · 정책 데이터셋 패키지 내보내기</h2>
      <p class="help">다운스트림 AI PB 개발 및 내부망 모델 파인튜닝·평가에 바로 사용할 수 있는 표준 포맷 패키지입니다.</p>
      <div class="tabs-row">
        <button type="button" class="btn primary sm" data-act="export-ai" data-kind="rulebook">전사 정책 룰북 (JSON)</button>
        <button type="button" class="btn outline sm" data-act="export-ai" data-kind="sft">SFT 학습셋 (JSONL)</button>
        <button type="button" class="btn outline sm" data-act="export-ai" data-kind="dpo">DPO 선호쌍 (JSONL)</button>
        <button type="button" class="btn outline sm" data-act="export-ai" data-kind="golden">골든 평가셋 (JSONL)</button>
      </div></section>
    ${S.me.isAdmin ? html`<section class="card panel-pad"><h2 style="margin:0;font-size:17px">PB 비밀번호 초기화</h2>
      <p class="help">비밀번호를 잊은 PB의 이름 또는 사번을 입력하세요. 해당 PB가 다음에 입장할 때 새 비밀번호를 정합니다.</p>
      <div class="tabs-row"><label class="sr-only" for="reset-name">PB 이름</label><input class="input" id="reset-name" maxlength="40" placeholder="PB 이름 또는 사번"><button type="button" class="btn" data-act="reset-password">초기화</button></div></section>` : ''}
    <section class="card panel-pad"><h2 style="margin:0;font-size:17px">시나리오 편집</h2>
      <p class="help">기존 항목을 고르거나 고유 id로 새 항목을 만들어 저장합니다. 저장해도 기존 평가의 스냅샷은 바뀌지 않습니다.</p>
      <div class="tabs-row">
        <label class="sr-only" for="asset-kind">시나리오 종류</label><select class="select" id="asset-kind" data-ch="asset-kind"><option value="market">시장 시나리오</option><option value="client">고객 시나리오</option></select>
        <label class="sr-only" for="asset-id">시나리오</label><select class="select" id="asset-id" data-ch="asset-id"></select>
        <button type="button" class="btn" data-act="asset-load">불러오기</button><button type="button" class="btn primary" data-act="asset-save">저장</button>
      </div>
      <label class="sr-only" for="asset-json">시나리오 JSON</label><textarea class="textarea code-area" id="asset-json" spellcheck="false"></textarea></section>
    <section class="card panel-pad"><h2 style="margin:0;font-size:17px">상품 유니버스 <span class="muted small">${a.products.length}종</span></h2>
      <div class="tbl-wrap" style="max-height:360px;overflow:auto"><table class="tbl"><thead><tr><th scope="col">코드</th><th scope="col">이름</th><th scope="col">유형</th><th scope="col">위험등급</th><th scope="col">설명</th></tr></thead><tbody>
        ${a.products.map((p) => html`<tr><td class="s">${p.id}</td><td>${p.name}</td><td>${S.meta.typeLabels[p.type]}</td><td class="s">${p.risk} ${S.meta.riskLabels[p.risk]}</td><td class="s">${p.desc}</td></tr>`)}
      </tbody></table></div></section>`;
}

async function renderDashboardTab() {
  const d = await api('/api/ops/dashboard');
  const k = d.kpi;
  return html`
    <section aria-label="운영 핵심 지표" class="stats">
      <div class="card stat"><span class="k">참여 PB / 등록 계정</span><span class="v">${k.participatingPbs} <small>/ ${k.totalUsers}명</small></span></div>
      <div class="card stat"><span class="k">누적 평가 (개정 ${k.revisionTotal}회)</span><span class="v">${k.totalFeedback}<small>건</small></span></div>
      <div class="card stat"><span class="k">합의 도달 안건</span><span class="v">${k.agreedCases} <small>/ ${k.totalCases}</small></span></div>
      <div class="card stat"><span class="k">중재 필요 이견 안건</span><span class="v warn">${k.splitCases}<small>건</small></span></div>
    </section>
    <div class="tabs-row">
      <span class="badge sm draft">회사정책 v${k.companyVersion} (${k.policyItemCount}항목)</span>
      <span class="badge sm ${d.llm.enabled ? 'done' : 'todo'}">AI: ${d.llm.label}</span>
      <span class="badge sm prio">대기 후보 ${k.pendingCandidates}건 · 사례 제보 ${k.pendingProposals}건</span>
      <span class="badge sm todo">진행 캠페인 ${k.activeCampaigns}건 · 토론 ${k.discussionCount}건</span>
    </div>
    <div class="grid2">
      <section class="card panel-pad">
        <h2 style="margin:0;font-size:17px">지점별 참여 현황</h2>
        <div class="tbl-wrap"><table class="tbl"><thead><tr>
          <th scope="col">지점</th><th scope="col" class="num">참여/전체</th><th scope="col" class="num">참여율</th><th scope="col" class="num">평가 수</th><th scope="col" class="num">평균 별점</th>
        </tr></thead><tbody>
          ${d.branches.length ? d.branches.map((b) => html`<tr>
            <td class="b">${b.branch}</td>
            <td class="num">${b.participatingUsers}/${b.totalUsers}</td>
            <td class="num">${b.participationRate}%</td>
            <td class="num">${b.feedbackCount}건</td>
            <td class="num">${b.avgScore ?? '-'}</td>
          </tr>`) : html`<tr><td colspan="5" class="empty">참여 데이터가 아직 없어요.</td></tr>`}
        </tbody></table></div>
      </section>
      <section class="card panel-pad">
        <h2 style="margin:0;font-size:17px">중재 필요 이견 안건 Top</h2>
        ${d.topSplits.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr>
          <th scope="col">안건</th><th scope="col" class="num">응답</th><th scope="col" class="num">일치도</th><th scope="col">이동</th>
        </tr></thead><tbody>
          ${d.topSplits.map((s) => html`<tr>
            <td><div class="b">${s.title}</div><div class="s">${s.id} · 다수: ${s.topAction}</div></td>
            <td class="num">${s.pbs}명</td>
            <td class="num"><span class="badge xs prio">${s.consensus}%</span></td>
            <td><a class="btn sm" href="#/compare/${encodeURIComponent(s.id)}">토론·중재</a></td>
          </tr>`)}
        </tbody></table></div>` : html`<p class="muted small" style="margin:0">현재 중재가 필요한 이견 안건이 없어요.</p>`}
      </section>
    </div>
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">대분류별 평가 커버리지 및 합의도</h2>
      <div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th scope="col">대분류</th><th scope="col" class="num">전체 안건</th><th scope="col" class="num">응답 안건</th><th scope="col" class="num">합의 확정</th><th scope="col" class="num">평균 일치도</th>
      </tr></thead><tbody>
        ${d.categories.map((c) => html`<tr>
          <td class="b">${c.category}. ${c.label}</td>
          <td class="num">${c.total}</td>
          <td class="num">${c.responded}</td>
          <td class="num">${c.resolved}</td>
          <td class="num">${c.avgConsensus != null ? `${c.avgConsensus}%` : '-'}</td>
        </tr>`)}
      </tbody></table></div>
    </section>
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">자기개선 에이전트 최근 실행 로그</h2>
      ${d.agent?.recentRuns?.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th scope="col">시각</th><th scope="col">종류</th><th scope="col">상태</th><th scope="col">요약</th>
      </tr></thead><tbody>
        ${d.agent.recentRuns.map((r) => html`<tr>
          <td class="s">${fmtTime(r.createdAt)}</td>
          <td class="b">${r.kind}</td>
          <td><span class="badge xs ${r.status === 'ok' ? 'done' : 'todo'}">${r.status}</span></td>
          <td>${r.summary}</td>
        </tr>`)}
      </tbody></table></div>` : html`<p class="muted small" style="margin:0">아직 에이전트 실행 이력이 없어요.</p>`}
    </section>`;
}

async function renderMasterTab() {
  const [casesRes, prodRes, thRes, propRes] = await Promise.all([
    api('/api/master/case'),
    api('/api/master/product'),
    api('/api/master/threshold'),
    api('/api/v3/case-proposals'),
  ]);
  S.masterCache = { cases: casesRes.items, meta: casesRes.meta, products: prodRes.items, thresholds: thRes.items };
  const pendingProps = propRes.proposals.filter((p) => p.status === 'pending');
  return html`
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">PB 현장 사례 제보함 <span class="badge xs ${pendingProps.length ? 'prio' : 'todo'}">대기 ${pendingProps.length}건</span></h2>
      ${propRes.proposals.length ? html`<div class="grid2">${propRes.proposals.map((p) => html`<article class="cand">
        <div class="tabs-row">
          <span class="badge sm ${p.status === 'published' ? 'done' : p.status === 'rejected' ? 'todo' : 'prio'}">${p.status === 'published' ? `게시됨 (${p.publishedCaseId})` : p.status === 'rejected' ? '반려' : '검토 대기'}</span>
          <span class="badge xs draft">${p.category}. ${p.categoryLabel}</span>
          <span class="muted small">${p.authorName} PB · ${fmtTime(p.createdAt)}</span>
        </div>
        <h3 style="margin:0;font-size:15px">${p.title}</h3>
        <p style="margin:0;font-size:14px">${p.trigger}</p>
        ${p.clientSummary ? html`<div class="ev">고객 요약: ${p.clientSummary}</div>` : ''}
        ${p.note ? html`<div class="ev">제보 메모: ${p.note}</div>` : ''}
        ${p.status === 'pending' ? html`<div class="acts">
          <button type="button" class="btn sm" data-act="proposal-review" data-id="${p.id}" data-d="reject">반려</button>
          <button type="button" class="btn sm primary" data-act="proposal-review" data-id="${p.id}" data-d="publish">정식 안건으로 게시</button>
        </div>` : ''}
      </article>`)}</div>` : html`<p class="muted small" style="margin:0">아직 제보된 현장 사례가 없어요.</p>`}
    </section>
    <section class="card panel-pad">
      <div class="prop-top">
        <h2 style="margin:0;font-size:17px">안건 마스터 관리 <span class="muted small">${casesRes.items.length}건</span></h2>
        <button type="button" class="btn primary sm" data-act="case-new">＋ 새 안건 등록</button>
      </div>
      <div class="tbl-wrap" style="max-height:380px;overflow:auto"><table class="tbl"><thead><tr>
        <th scope="col">ID</th><th scope="col">제목</th><th scope="col">대분류</th><th scope="col">감지기</th><th scope="col">상태</th><th scope="col">작업</th>
      </tr></thead><tbody>
        ${casesRes.items.map((k) => html`<tr>
          <td class="b">${k.id}</td>
          <td>${k.title}</td>
          <td class="s">${k.category}. ${casesRes.meta.categories[k.category] || ''}</td>
          <td class="s">${casesRes.meta.detectorLabels[k.detector] || k.detector}</td>
          <td><span class="badge xs ${k.archived ? 'todo' : 'done'}">${k.archived ? '보관' : '활성'}</span></td>
          <td><div class="tabs-row">
            <button type="button" class="btn sm" data-act="case-edit" data-id="${k.id}">편집</button>
            <button type="button" class="btn sm" data-act="case-clone" data-id="${k.id}">복제</button>
            <button type="button" class="btn sm" data-act="master-archive" data-kind="case" data-id="${k.id}" data-restore="${String(!!k.archived)}">${k.archived ? '복원' : '보관'}</button>
          </div></td>
        </tr>`)}
      </tbody></table></div>
    </section>
    <div class="grid2">
      <section class="card panel-pad">
        <h2 style="margin:0;font-size:17px">상품 추가·수정 <span class="muted small">${prodRes.items.length}종</span></h2>
        <form id="product-form" class="form-row">
          <label class="lbl"><span>상품 ID</span><input class="input" name="id" required maxlength="30" placeholder="p_custom1"></label>
          <label class="lbl"><span>상품명</span><input class="input" name="name" required maxlength="60" placeholder="단기 국공채 ETF"></label>
          <label class="lbl"><span>유형</span><select class="select" name="type">
            ${Object.entries(prodRes.meta.typeLabels).map(([k, l]) => html`<option value="${k}">${l}</option>`)}
          </select></label>
          <label class="lbl"><span>위험등급(1~6)</span><input class="input" name="risk" type="number" min="1" max="6" value="4" required></label>
          <label class="lbl" style="grid-column:1/-1"><span>설명</span><input class="input" name="desc" maxlength="200" placeholder="단기 유동성 자금 운용용"></label>
          <button class="btn primary sm" type="submit">상품 저장</button>
        </form>
      </section>
      <section class="card panel-pad">
        <h2 style="margin:0;font-size:17px">기준값 추가·수정 <span class="muted small">${thRes.items.length}개</span></h2>
        <form id="threshold-form" class="form-row">
          <label class="lbl"><span>기준값 ID</span><input class="input" name="id" required maxlength="20" placeholder="P88"></label>
          <label class="lbl"><span>항목명</span><input class="input" name="label" required maxlength="60" placeholder="해외주식 양도차익 기준"></label>
          <label class="lbl"><span>값(숫자)</span><input class="input" name="value" type="number" step="any" required placeholder="250"></label>
          <label class="lbl"><span>단위</span><input class="input" name="unit" maxlength="20" placeholder="만원"></label>
          <label class="lbl" style="grid-column:1/-1"><span>근거 구분</span><input class="input" name="basis" maxlength="60" value="현업 운영 추가"></label>
          <button class="btn primary sm" type="submit">기준값 저장</button>
        </form>
      </section>
    </div>`;
}

async function renderCampaignsTab() {
  const [campRes, casesRes] = await Promise.all([api('/api/v3/campaigns'), api('/api/master/case?archived=0')]);
  return html`
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">새 평가 캠페인(라운드) 생성</h2>
      <p class="help">특정 안건 묶음과 마감일·대상을 지정하면 배정된 PB에게 알림이 자동 발송됩니다.</p>
      <form id="campaign-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="grid2">
          <label class="lbl"><span>캠페인 제목</span><input class="input" name="title" required maxlength="100" placeholder="예: 12월 유휴자금·ELS 집중 평가 라운드"></label>
          <label class="lbl"><span>마감일 <span class="n">선택</span></span><input class="input" name="dueDate" type="date"></label>
          <label class="lbl"><span>배정 대상</span><select class="select" name="targetType">
            <option value="all">전체 PB</option>
            <option value="branch">특정 지점 (쉼표 구분)</option>
          </select></label>
          <label class="lbl"><span>대상 지점명 <span class="n">지점 지정 시</span></span><input class="input" name="targetValues" placeholder="예: 강남센터, 서초센터"></label>
        </div>
        <label class="lbl"><span>설명</span><input class="input" name="description" maxlength="400" placeholder="이번 라운드의 중점 검토 포인트를 적어 주세요"></label>
        <label class="chk"><input type="checkbox" name="anonymousMode" value="1"> 이 캠페인 안건은 의견 비교·토론 시 익명 모드 적용</label>
        <fieldset class="fs"><legend>포함할 안건 선택 (1건 이상)</legend>
          <div class="camp-cases">${casesRes.items.map((k) => html`<label class="chk"><input type="checkbox" name="caseIds" value="${k.id}"><span><b>${k.id}</b> ${k.title}</span></label>`)}</div>
        </fieldset>
        <div><button class="btn primary" type="submit">캠페인 생성 및 알림 발송</button></div>
      </form>
    </section>
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">운영 중인 캠페인 <span class="muted small">${campRes.campaigns.length}건</span></h2>
      <div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th scope="col">캠페인</th><th scope="col">대상</th><th scope="col">안건</th><th scope="col">마감</th><th scope="col">전체 진행률</th><th scope="col">상태</th><th scope="col">작업</th>
      </tr></thead><tbody>
        ${campRes.campaigns.length ? campRes.campaigns.map((c) => html`<tr>
          <td><div class="b">${c.title}</div><div class="s">${c.description || ''}</div></td>
          <td class="s">${c.targetType === 'all' ? '전체' : c.targetValues.join(', ')} (${c.targetPbCount ?? '-'}명)</td>
          <td>${c.totalCases}건</td>
          <td class="s">${c.dueDate || '기한 없음'}</td>
          <td><div class="agree"><div class="bar"><div style="width:${c.teamProgress ?? 0}%"></div></div><span>${c.teamProgress ?? 0}%</span></div></td>
          <td><span class="badge xs ${c.status === 'active' ? 'done' : 'todo'}">${c.status === 'active' ? '진행 중' : '종료'}</span></td>
          <td><button type="button" class="btn sm" data-act="camp-status" data-id="${c.id}" data-status="${c.status === 'active' ? 'closed' : 'active'}">${c.status === 'active' ? '종료' : '재개'}</button></td>
        </tr>`) : html`<tr><td colspan="7" class="empty">아직 생성된 캠페인이 없어요.</td></tr>`}
      </tbody></table></div>
    </section>`;
}

function openCaseEditorModal(initial = null, isClone = false) {
  const m = S.masterCache?.meta || {};
  const cats = Object.entries(m.categories || S.meta?.categories || {}).filter(([c]) => c !== 'Z');
  const dets = Object.entries(m.detectorLabels || { custom: '자유형 현장 사례' });
  const k = initial || { id: '', category: 'A', detector: 'custom', nature: 'combined', featured: false, title: '', trigger: '', situation: [], facts: { defaultAction: 'question' } };
  const idVal = isClone ? `${k.id}-copy` : k.id;
  modalRoot.innerHTML = html`<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="case-ed-title"><form class="card modal" id="case-editor-form">
    <h2 id="case-ed-title">${initial ? (isClone ? `안건 복제 (${k.id})` : `안건 편집 (${k.id})`) : '새 안건 등록'}</h2>
    <div class="grid2">
      <label class="lbl"><span>안건 ID</span><input class="input" name="id" value="${idVal}" required maxlength="30" placeholder="예: M01-1"></label>
      <label class="lbl"><span>대분류</span><select class="select" name="category">${cats.map(([c, l]) => html`<option value="${c}" ${attr(k.category === c, 'selected')}>${c}. ${l}</option>`)}</select></label>
      <label class="lbl"><span>감지기 유형</span><select class="select" name="detector">${dets.map(([d, l]) => html`<option value="${d}" ${attr(k.detector === d, 'selected')}>${l} (${d})</option>`)}</select></label>
      <label class="lbl"><span>기본 제안 형태 <span class="n">자유형 시</span></span><select class="select" name="defaultAction">${Object.entries(S.meta?.actions || {}).map(([a, l]) => html`<option value="${a}" ${attr((k.facts?.defaultAction || 'question') === a, 'selected')}>${l}</option>`)}</select></label>
    </div>
    <label class="lbl"><span>안건 제목</span><input class="input" name="title" value="${k.title || ''}" required maxlength="120"></label>
    <label class="lbl"><span>감지 계기(설명)</span><textarea class="textarea" name="trigger" required rows="2">${k.trigger || ''}</textarea></label>
    <label class="lbl"><span>고객 상황 불릿 (줄바꿈 구분)</span><textarea class="textarea" name="situation" rows="3">${(k.situation || []).join('\n')}</textarea></label>
    <div class="grid2">
      <label class="lbl"><span>고객 ID <span class="n">선택 (예: c01)</span></span><input class="input" name="clientId" value="${k.clientId || ''}" maxlength="20"></label>
      <label class="lbl"><span>시장 ID <span class="n">선택 (예: m1)</span></span><input class="input" name="marketId" value="${k.marketId || ''}" maxlength="20"></label>
    </div>
    <label class="chk"><input type="checkbox" name="featured" value="1" ${attr(!!k.featured, 'checked')}> 우선 안건으로 표시</label>
    <div class="acts"><button type="button" class="btn" data-act="close-modal">취소</button><button class="btn primary" type="submit">저장</button></div>
  </form></div>`.s;
  document.getElementById('case-editor-form').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const situation = String(f.get('situation') || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const data = {
      ...(initial && !isClone ? initial : {}),
      id: String(f.get('id')).trim(),
      category: f.get('category'),
      detector: f.get('detector'),
      nature: k.nature || 'combined',
      ruleIds: k.ruleIds || [],
      featured: f.get('featured') === '1',
      title: String(f.get('title')).trim(),
      trigger: String(f.get('trigger')).trim(),
      clientId: String(f.get('clientId') || '').trim() || null,
      marketId: String(f.get('marketId') || '').trim() || null,
      situation: situation.length ? situation : [String(f.get('trigger')).trim()],
      facts: { ...(k.facts || {}), defaultAction: f.get('defaultAction') },
    };
    await api('/api/master/case', { data });
    modalRoot.innerHTML = '';
    S.board = null;
    toast(`안건 ${data.id}을(를) 저장했어요`);
    await viewData('cases');
  }));
}

function bindMasterForms() {
  document.getElementById('product-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/master/product', {
      data: { id: f.get('id'), name: f.get('name'), type: f.get('type'), risk: Number(f.get('risk')), desc: f.get('desc') || '' },
    });
    toast('상품을 저장했어요');
    await viewData('cases');
  }));
  document.getElementById('threshold-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/master/threshold', {
      data: { id: f.get('id'), label: f.get('label'), value: Number(f.get('value')), unit: f.get('unit') || '', basis: f.get('basis') || '현업 운영 추가' },
    });
    toast('기준값을 저장했어요');
    await viewData('cases');
  }));
}

function bindCampaignForm() {
  document.getElementById('campaign-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const caseIds = f.getAll('caseIds');
    const targetValues = String(f.get('targetValues') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const r = await api('/api/v3/campaigns', {
      title: f.get('title'), description: f.get('description'), dueDate: f.get('dueDate'),
      targetType: f.get('targetType'), targetValues, caseIds, anonymousMode: f.get('anonymousMode') === '1',
    });
    toast(`캠페인을 생성하고 ${r.notified}명에게 알림을 보냈어요`);
    await viewData('campaigns');
  }));
}

async function renderUsersTab() {
  const data = await api('/api/admin/users');
  return html`
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">신규 계정 사전 등록</h2>
      <p class="help">사전 등록(초대) 모드이거나 정책관리자/시스템관리자 권한을 미리 부여할 때 사용합니다.</p>
      <form id="user-create-form" class="form-row">
        <label class="lbl"><span>이름</span><input class="input" name="name" required maxlength="30" placeholder="홍길동"></label>
        <label class="lbl"><span>사번/아이디 <span class="n">선택</span></span><input class="input" name="loginId" maxlength="40" placeholder="E1001"></label>
        <label class="lbl"><span>지점</span><input class="input" name="branch" maxlength="30" placeholder="강남센터"></label>
        <label class="lbl"><span>역할</span><select class="select" name="role">
          ${Object.entries(data.roles).map(([k, l]) => html`<option value="${k}">${l}</option>`)}
        </select></label>
        <label class="lbl"><span>초기 비밀번호 <span class="n">비우면 첫 로그인 시 설정</span></span><input class="input" name="password" type="password" maxlength="100"></label>
        <button class="btn primary" type="submit" style="align-self:flex-end">계정 등록</button>
      </form>
    </section>
    <section class="card panel-pad">
      <h2 style="margin:0;font-size:17px">등록된 계정 <span class="muted small">${data.users.length}명</span></h2>
      <div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th scope="col">이름</th><th scope="col">사번/ID</th><th scope="col">지점</th><th scope="col">역할</th><th scope="col" class="num">평가</th><th scope="col">상태</th><th scope="col">관리</th>
      </tr></thead><tbody>
        ${data.users.map((u) => html`<tr>
          <td class="b">${u.name}</td>
          <td class="s">${u.loginId || '-'}</td>
          <td>${u.branch || '-'}</td>
          <td><label class="sr-only" for="role-${u.id}">${u.name} 역할</label><select class="select sm" id="role-${u.id}" data-ch="user-role" data-id="${u.id}">
            ${Object.entries(data.roles).map(([k, l]) => html`<option value="${k}" ${attr(u.role === k, 'selected')}>${l}</option>`)}
          </select></td>
          <td class="num">${u.done}건</td>
          <td><span class="badge xs ${u.active ? 'done' : 'prio'}">${u.active ? '활성' : '비활성'}</span></td>
          <td><div class="tabs-row">
            <button type="button" class="btn sm" data-act="user-toggle" data-id="${u.id}" data-active="${String(!u.active)}">${u.active ? '비활성화' : '활성화'}</button>
            <button type="button" class="btn sm" data-act="user-reset-pw" data-name="${u.name}">비번 초기화</button>
          </div></td>
        </tr>`)}
      </tbody></table></div>
    </section>`;
}

async function renderSettingsTab() {
  const data = await api('/api/admin/settings');
  const s = data.settings;
  const ai = data.llm;
  return html`
    <section class="card panel-pad">
      <div class="prop-top">
        <h2 style="margin:0;font-size:17px">운영 정책 · 내부망 LLM 설정</h2>
        <span class="badge sm ${ai.enabled ? 'done' : 'todo'}">${ai.label}${ai.model ? ` · ${ai.model}` : ''}</span>
      </div>
      <p class="help">인증 방식: <b>${data.authProvider}</b> · 데이터 경로: <code>${data.paths.dbFile}</code> · 백업 경로: <code>${data.paths.backupDir}</code></p>
      <form id="settings-form" style="display:flex;flex-direction:column;gap:14px">
        <div class="grid2">
          <label class="lbl"><span>회사정책 2인 승인 (준법 확인)</span>
            <select class="select" name="two_person_approval">
              <option value="0" ${attr(s.two_person_approval !== '1', 'selected')}>단독 승인 (기본)</option>
              <option value="1" ${attr(s.two_person_approval === '1', 'selected')}>2인 승인 필수 (1차·2차 서로 다른 승인자)</option>
            </select></label>
          <label class="lbl"><span>PB 의견 비교·토론 표시 모드</span>
            <select class="select" name="anonymous_compare">
              <option value="0" ${attr(s.anonymous_compare !== '1', 'selected')}>실명 표시 (기본)</option>
              <option value="1" ${attr(s.anonymous_compare === '1', 'selected')}>익명 모드 (일반 PB에게 동료 이름 숨김)</option>
            </select></label>
          <label class="lbl"><span>계정 입장 정책</span>
            <select class="select" name="registration_mode">
              <option value="open" ${attr(s.registration_mode !== 'invite', 'selected')}>자유 등록 (첫 입장 시 비밀번호 설정)</option>
              <option value="invite" ${attr(s.registration_mode === 'invite', 'selected')}>사전 등록 전용 (관리자 등록 계정만 입장)</option>
            </select></label>
          <label class="lbl"><span>정책 승인·롤백 시 자동 파일 백업</span>
            <select class="select" name="auto_backup_on_policy">
              <option value="1" ${attr(s.auto_backup_on_policy === '1', 'selected')}>활성화 (권장)</option>
              <option value="0" ${attr(s.auto_backup_on_policy !== '1', 'selected')}>비활성화</option>
            </select></label>
          <label class="lbl"><span>시황 규칙 입력 섹션 노출 범위</span>
            <select class="select" name="market_rules_scope">
              <option value="all" ${attr(s.market_rules_scope !== 'market', 'selected')}>모든 안건에서 선택 입력</option>
              <option value="market" ${attr(s.market_rules_scope === 'market', 'selected')}>시장 정보가 있는 안건만</option>
            </select></label>
        </div>
        <div class="hr"></div>
        <h3 style="margin:0;font-size:15px">LLM 프로바이더 설정 (외부 개발: Claude / 내부망 반입 후: LiteLLM)</h3>
        <p class="help">API 키는 보안상 환경변수(<code>ANTHROPIC_API_KEY</code> 또는 <code>PB_LLM_API_KEY</code>)로 주입하며 화면에 저장하지 않습니다.</p>
        <div class="grid2">
          <label class="lbl"><span>LLM 프로바이더</span>
            <select class="select" name="llm_provider">
              <option value="" ${attr(!s.llm_provider, 'selected')}>자동 감지 (환경변수 우선)</option>
              <option value="anthropic" ${attr(s.llm_provider === 'anthropic', 'selected')}>Claude (Anthropic)</option>
              <option value="litellm" ${attr(s.llm_provider === 'litellm', 'selected')}>LiteLLM (내부망 OpenAI 호환)</option>
              <option value="none" ${attr(s.llm_provider === 'none', 'selected')}>규칙 엔진 전용 (오프라인)</option>
            </select></label>
          <label class="lbl"><span>게이트웨이 Base URL <span class="n">LiteLLM 전환 시</span></span>
            <input class="input" name="llm_base_url" value="${s.llm_base_url || ''}" placeholder="예: http://litellm.internal:4000/v1"></label>
          <label class="lbl"><span>모델명 오버라이드 <span class="n">선택</span></span>
            <input class="input" name="llm_model" value="${s.llm_model || ''}" placeholder="예: claude-opus-5-5 또는 internal-qwen-72b"></label>
        </div>
        <div class="tabs-row">
          <button class="btn primary" type="submit">설정 저장</button>
          <button type="button" class="btn" data-act="llm-test">LLM 연결 테스트 (Ping)</button>
          <span class="muted small" id="llm-test-result">호출 ${ai.stats?.calls || 0}회 · 성공 ${ai.stats?.successes || 0}회 · 실패 ${ai.stats?.failures || 0}회</span>
        </div>
      </form>
    </section>`;
}

async function renderBackupsTab() {
  const data = await api('/api/admin/backups');
  return html`
    <section class="card panel-pad">
      <div class="prop-top">
        <div>
          <h2 style="margin:0;font-size:17px">파일 기반 스냅샷 백업 · 복구</h2>
          <p class="help" style="margin-top:4px">저장 경로: <code>${data.backupDir}</code> (SQLite 일관성 파일 .db + 열람용 .json 동시 생성)</p>
        </div>
        <button type="button" class="btn primary" data-act="backup-create">지금 백업 생성</button>
      </div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th scope="col">파일명</th><th scope="col">형식</th><th scope="col" class="num">크기</th><th scope="col">생성 시각</th><th scope="col">작업</th>
      </tr></thead><tbody>
        ${data.backups.length ? data.backups.map((b) => html`<tr>
          <td class="b">${b.name}</td>
          <td><span class="badge xs ${b.kind === 'sqlite' ? 'draft' : 'done'}">${b.kind.toUpperCase()}</span></td>
          <td class="num">${fmtBytes(b.size)}</td>
          <td class="s">${fmtTime(b.modifiedAt)}</td>
          <td><div class="tabs-row">
            <button type="button" class="btn sm" data-act="backup-dl" data-name="${b.name}">내려받기</button>
            ${b.kind === 'json' ? html`<button type="button" class="btn sm" data-act="backup-restore" data-name="${b.name}">설정·자산 복구</button>` : ''}
          </div></td>
        </tr>`) : html`<tr><td colspan="5" class="empty">아직 생성된 백업 파일이 없어요.</td></tr>`}
      </tbody></table></div>
    </section>`;
}

async function renderAuditTab() {
  const data = await api('/api/admin/audit?limit=120');
  return html`
    <section class="card panel-pad">
      <div class="prop-top">
        <h2 style="margin:0;font-size:17px">감사로그 <span class="muted small">총 ${data.total}건 (최근 ${data.items.length}건)</span></h2>
        <button type="button" class="btn sm" data-act="admin-tab" data-tab="audit">새로고침</button>
      </div>
      <p class="help">로그인, 권한 변경, 정책 승인·롤백, 백업·복구, 데이터 내보내기 이력이 DB와 JSONL 파일에 함께 기록됩니다.</p>
      <div class="tbl-wrap" style="max-height:520px;overflow:auto"><table class="tbl"><thead><tr>
        <th scope="col">시각</th><th scope="col">행위자</th><th scope="col">역할</th><th scope="col">행위</th><th scope="col">내용</th>
      </tr></thead><tbody>
        ${data.items.length ? data.items.map((x) => html`<tr>
          <td class="s">${fmtTime(x.createdAt)}</td>
          <td class="b">${x.actorName}</td>
          <td><span class="badge xs todo">${x.actorRole}</span></td>
          <td class="s">${x.action}</td>
          <td>${x.summary}</td>
        </tr>`) : html`<tr><td colspan="5" class="empty">감사로그가 아직 없어요.</td></tr>`}
      </tbody></table></div>
    </section>`;
}

function fillAssets() {
  const kindEl = document.getElementById('asset-kind');
  const idEl = document.getElementById('asset-id');
  if (!kindEl || !idEl || !S.assets) return;
  const list = kindEl.value === 'market' ? S.assets.markets : S.assets.clients;
  idEl.innerHTML = list.map((x) => html`<option value="${x.id}">${x.id} ${x.name}</option>`.s).join('');
  loadAsset();
}

function loadAsset() {
  const kindEl = document.getElementById('asset-kind');
  const idEl = document.getElementById('asset-id');
  const jsonEl = document.getElementById('asset-json');
  if (!kindEl || !idEl || !jsonEl || !S.assets) return;
  const list = kindEl.value === 'market' ? S.assets.markets : S.assets.clients;
  jsonEl.value = JSON.stringify(list.find((x) => x.id === idEl.value), null, 2);
}

function bindUserCreateForm() {
  document.getElementById('user-create-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/admin/users', {
      name: f.get('name'), loginId: f.get('loginId'), branch: f.get('branch'), role: f.get('role'), password: f.get('password'),
    });
    toast('계정을 등록했어요');
    await viewData('users');
  }));
}

function bindSettingsForm() {
  document.getElementById('settings-form')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await api('/api/admin/settings', Object.fromEntries(f.entries()));
    S.meta = await api('/api/meta');
    toast('운영 설정을 저장했어요');
    await viewData('settings');
  }));
}

async function download(kind) {
  const map = {
    csv: ['/api/export/feedback.csv', 'pb-feedback.csv'],
    json: ['/api/export/feedback.json', 'pb-feedback.json'],
    archive: ['/api/export/archive.json', 'pb-archive-market-client.json'],
    rules: ['/api/v3/market-rules', 'pb-market-rules.json'],
  };
  const [url, name] = map[kind];
  const res = await fetch(url, { headers: { authorization: `Bearer ${S.token}` } });
  if (!res.ok) throw new Error('내보내기에 실패했어요');
  const blob = kind === 'json' || kind === 'rules' ? new Blob([JSON.stringify(await res.json(), null, 2)], { type: 'application/json' }) : await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function downloadAi(kind) {
  const map = {
    rulebook: ['/api/export/rulebook.json', 'pb-rulebook.json'],
    sft: ['/api/export/sft.jsonl', 'pb-sft-dataset.jsonl'],
    dpo: ['/api/export/dpo.jsonl', 'pb-dpo-pairs.jsonl'],
    golden: ['/api/export/golden.jsonl', 'pb-golden-eval.jsonl'],
  };
  const [url, name] = map[kind];
  const res = await fetch(url, { headers: { authorization: `Bearer ${S.token}` } });
  if (!res.ok) throw new Error('AI 데이터셋 내보내기에 실패했어요');
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

registerActions({
  'admin-tab'(el) { return viewData(el.dataset.tab); },
  'export-ai'(el) { return downloadAi(el.dataset.kind); },
  'case-new'() { openCaseEditorModal(null, false); },
  'case-edit'(el) {
    const k = S.masterCache?.cases?.find((x) => x.id === el.dataset.id);
    if (k) openCaseEditorModal(k, false);
  },
  'case-clone'(el) {
    const k = S.masterCache?.cases?.find((x) => x.id === el.dataset.id);
    if (k) openCaseEditorModal(k, true);
  },
  async 'master-archive'(el) {
    const restore = el.dataset.restore === 'true';
    await api(`/api/master/${encodeURIComponent(el.dataset.kind)}/${encodeURIComponent(el.dataset.id)}/archive`, { restore });
    S.board = null;
    toast(restore ? '항목을 복원했어요' : '항목을 보관 처리했어요');
    await viewData('cases');
  },
  async 'proposal-review'(el) {
    const d = el.dataset.d;
    const reviewNote = d === 'reject' ? (prompt('반려 사유를 입력해 주세요 (선택)') || '') : '';
    const r = await api(`/api/v3/case-proposals/${el.dataset.id}/review`, { decision: d, reviewNote });
    S.board = null;
    toast(r.status === 'published' ? `정식 안건(${r.caseId})으로 게시했어요` : '제보를 반려했어요');
    await viewData('cases');
  },
  async 'camp-status'(el) {
    await api(`/api/v3/campaigns/${el.dataset.id}/status`, { status: el.dataset.status });
    toast('캠페인 상태를 변경했어요');
    await viewData('campaigns');
  },
  export(el) { return download(el.dataset.kind); },
  async 'reset-password'() {
    const input = document.getElementById('reset-name');
    await api('/api/admin/reset-password', { name: input.value });
    toast(`${input.value} PB의 비밀번호를 초기화했어요`);
    input.value = '';
  },
  async 'user-reset-pw'(el) {
    if (!confirm(`${el.dataset.name} 계정의 비밀번호를 초기화할까요?`)) return;
    await api('/api/admin/reset-password', { name: el.dataset.name });
    toast(`${el.dataset.name} 비밀번호를 초기화했어요`);
  },
  async 'user-toggle'(el) {
    await api(`/api/admin/users/${el.dataset.id}/update`, { active: el.dataset.active === 'true' });
    toast('계정 상태를 변경했어요');
    await viewData('users');
  },
  async 'llm-test'() {
    const out = document.getElementById('llm-test-result');
    if (out) out.textContent = '연결 테스트 중…';
    const r = await api('/api/admin/llm/test', {});
    if (out) out.textContent = r.ok ? `연결 성공 (${r.provider} · ${r.model} · ${r.latencyMs}ms)` : `연결 실패: ${r.error}`;
    toast(r.ok ? `LLM 연결 성공 (${r.latencyMs}ms)` : `LLM 연결 실패: ${r.error}`);
  },
  async 'backup-create'() {
    const r = await api('/api/admin/backups', { reason: 'manual' });
    toast(`백업을 생성했어요 (${r.jsonFile})`);
    await viewData('backups');
  },
  async 'backup-dl'(el) {
    const name = el.dataset.name;
    const res = await fetch(`/api/admin/backups/${encodeURIComponent(name)}/download`, { headers: { authorization: `Bearer ${S.token}` } });
    if (!res.ok) throw new Error('백업 파일을 내려받지 못했어요');
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  },
  async 'backup-restore'(el) {
    const name = el.dataset.name;
    if (!confirm(`${name} 스냅샷에서 시스템 설정과 시나리오 자산을 복구할까요? 복구 전 현재 상태를 자동 백업합니다.`)) return;
    const r = await api(`/api/admin/backups/${encodeURIComponent(name)}/restore`, {});
    S.meta = await api('/api/meta');
    toast(`복구 완료 (사전 백업: ${r.preBackup})`);
    await viewData('backups');
  },
  'asset-load': () => loadAsset(),
  async 'asset-save'() {
    const kind = document.getElementById('asset-kind').value;
    let data;
    try { data = JSON.parse(document.getElementById('asset-json').value); } catch { throw new Error('JSON 형식이 올바르지 않아요'); }
    await api('/api/assets', { kind, data });
    toast('저장했어요');
    await viewData('assets');
  },
});

registerChange(async (key, el) => {
  if (key === 'asset-kind') { fillAssets(); return true; }
  if (key === 'asset-id') { loadAsset(); return true; }
  if (key === 'user-role') {
    await api(`/api/admin/users/${el.dataset.id}/update`, { role: el.value });
    toast('역할을 변경했어요');
    return true;
  }
  return false;
});
