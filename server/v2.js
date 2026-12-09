// V2 화면(업무 도구형 UI)을 위한 API. 기존 API·데이터는 그대로 두고, V2에 필요한 것만 더한다.
// - 안건 상태: 미평가 / 평가 완료 두 가지. 안건을 열기만 해서는 바뀌지 않고, 평가를 제출해야 평가 완료가 된다.
// - 작성 중: PB별·안건별 임시 저장(drafts)이 있으면 미평가 목록에 '작성 중'으로 표시한다.
// - 평가서 새 항목: 우선순위 투표(상/중/하), 영역별 별점 4개, 시황별 상품 체크 규칙.
import { now, parse } from './db.js';
import { allFeedback, summarizeScenario, listCandidates, paramLabel, thresholdDirLabel } from './analysis.js';
import { computeMetrics, judgeChange, targetCases } from './agent/replay.js';
import { recentAgentRuns } from './agent/memory.js';
import { ACTIONS, ASSET_VIEWS, MARKET_TYPES, CLIENT_TYPES } from './engine.js';
import { CATEGORIES, NATURES, EXECUTION_MODES, TIMINGS, TRIGGER_VIEWS, CONFLICTS, DETECTOR_LABELS } from './cases.js';
import * as G from './guidelines.js';

export const PRIORITIES = ['상', '중', '하'];
export const RULE_INDICATORS = ['코스피', '미국 증시', '기준금리', '원/달러 환율', '유가', '금 시세'];
export const RULE_DIRECTIONS = ['오르면', '내리면', '급변하면'];
export const RULE_ACTIONS = ['보유 고객에게 알림', '비중 점검 제안', '신규 매수 검토', '매도·축소 검토'];
export const V2_SCORE_ITEMS = [
  { id: 'client', label: '고객 판단' },
  { id: 'fit', label: '제안 적합성' },
  { id: 'product', label: '상품 선정' },
  { id: 'risk', label: '리스크·고지' },
];
// 시황 규칙 섹션을 어느 안건에 보일지는 아직 정하지 않았다. 'market'으로 바꾸면 시장 정보가 있는 안건에만 보인다.
export const MARKET_RULES_SCOPE = () => (process.env.PB_MARKET_RULES_SCOPE === 'market' ? 'market' : 'all');

// 목록·요약 띠에 쓰는 짧은 고객 소개. 시나리오 편집으로 새 고객을 만들면 tagline을 그대로 쓴다.
const CLIENT_LABELS = {
  c01: { short: '예금 만기 앞둔 첫 방문 고객', role: '첫 방문 고객' },
  c02: { short: 'IT 부장, 8개월 뒤 주택 잔금', role: 'IT 부장' },
  c03: { short: '은퇴 교사', role: '은퇴 교사' },
  c04: { short: '고령 고객', role: '은퇴 자영업자' },
  c05: { short: '자영업자', role: '자영업자' },
  c06: { short: '맞벌이 회계사', role: '회계사' },
  c07: { short: '기업 대표', role: '기업 대표' },
  c08: { short: '사회초년생 투자자', role: '게임 개발자' },
};

// 규칙 문장은 AI PB가 공통으로 쓰는 프롬프트 규칙 그대로다. 화면 미리보기와 같은 형식으로 서버에서 다시 만든다.
export const ruleText = ({ indicator, threshold, direction, product, action }) =>
  `${indicator || '[시황]'} ${threshold ? `${threshold} 이상 ` : ''}${direction || '[움직임]'} → ${product || '[상품]'} · ${action || '[할 일]'}`;

// 게임 컨셉 용어를 업무 용어로 바꾼다. 기존 데이터(후보 문구, 대화)에 남아 있는 표현도 V2 화면에서는 보이지 않게 한다.
export const term = (v) => {
  if (typeof v === 'string') {
    return v
      .replace(/수습 ?PB ?새봄/g, 'AI PB')
      .replace(/수습 ?PB/g, 'AI PB')
      .replace(/새봄/g, 'AI PB')
      .replace(/고객 성향/g, '고객 투자성향')
      .replace(/(?<![가-힣])성향(보다|과|도|을|를|이|은|에)/g, '투자성향$1');
  }
  if (Array.isArray(v)) return v.map(term);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, term(x)]));
  return v;
};

export function migrateV2(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS drafts (
      pb_id INTEGER NOT NULL REFERENCES pbs(id),
      case_id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (pb_id, case_id)
    );
    CREATE TABLE IF NOT EXISTS market_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      indicator TEXT NOT NULL,
      threshold TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL,
      product TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '후보',
      author_id INTEGER NOT NULL REFERENCES pbs(id),
      agenda_id TEXT NOT NULL,
      feedback_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_market_rules_case ON market_rules(agenda_id);
  `);
  const addCol = (table, col, def) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCol('feedback', 'priority', `TEXT NOT NULL DEFAULT ''`);
  addCol('feedback', 'v2', `TEXT NOT NULL DEFAULT '{}'`);
}

const isFilled = (v) => {
  if (v == null || v === false) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (typeof v === 'number') return true;
  if (Array.isArray(v)) return v.some(isFilled);
  if (typeof v === 'object') return Object.values(v).some(isFilled);
  return !!v;
};

// 제안서 두 개를 항목별로 비교한다. 화면에서 '바뀌기 전 → 바뀐 뒤'를 나란히 보여 주는 데 쓴다.
const cmpFriendlyAction = (v) => (v === 'no_action' ? '연락 안 함(보류)' : ACTIONS[v] || v);
const cmpFriendlyMode = (v) => (v === 'auto' ? 'AI 자동 알림·기록' : EXECUTION_MODES[v] || v);
const CMP_FIELDS = [
  ['action', '응대 방식', cmpFriendlyAction],
  ['timing', '연락 시점', (v) => TIMINGS[v] || v],
  ['mode', '처리 방식', cmpFriendlyMode],
];
const CMP_LISTS = [
  ['alerts', '주의할 점', (x) => x.text],
  ['questions', '고객에게 먼저 여쭐 것', (x) => x.text],
  ['items', '추천 상품', (x) => (x.weightText ? `${x.name} (${x.weightText})` : x.name)],
  ['todos', '할 일', (x) => x.text],
  ['holds', '보류할 것', (x) => x.text],
  ['points', '상담 포인트', (x) => x.text],
];
export function compareProposals(a, b) {
  const fields = CMP_FIELDS.map(([key, label, f]) => ({ key, label, from: f(a[key]), to: f(b[key]), changed: a[key] !== b[key] }));
  const firedA = a.situation?.fired !== false;
  const firedB = b.situation?.fired !== false;
  if (firedA !== firedB) fields.unshift({ key: 'fired', label: '알림 발동', from: firedA ? '알림' : '알리지 않음', to: firedB ? '알림' : '알리지 않음', changed: true });
  const lists = CMP_LISTS.map(([key, label, f]) => {
    const A = (a[key] || []).map(f).filter(Boolean);
    const B = (b[key] || []).map(f).filter(Boolean);
    const sa = new Set(A);
    const sb = new Set(B);
    const rows = [...B.map((t) => ({ text: t, st: sa.has(t) ? 'same' : 'added' })), ...A.filter((t) => !sb.has(t)).map((t) => ({ text: t, st: 'removed' }))];
    const orderChanged = A.length >= 2 && A.length === B.length && A.every((t) => sb.has(t)) && A.join('|') !== B.join('|');
    return { key, label, rows, orderChanged, fromOrder: A.slice(0, 2).join(' > '), toOrder: B.slice(0, 2).join(' > '), changed: rows.some((r) => r.st !== 'same') || orderChanged };
  }).filter((l) => l.rows.length);
  const lines = [
    ...fields.filter((x) => x.changed).map((x) => `${x.label}: ${x.from} → ${x.to}`),
    ...lists.flatMap((l) => [
      ...l.rows.filter((r) => r.st !== 'same').map((r) => `${l.label} ${r.st === 'added' ? '추가' : '빠짐'}: ${r.text}`),
      ...(l.orderChanged ? [`${l.label} 우선순위: ${l.fromOrder} → ${l.toOrder}`] : []),
    ]),
  ];
  if (!lines.length && a.headline && b.headline && a.headline !== b.headline) {
    fields.push({ key: 'headline', label: '제안 요지', from: a.headline, to: b.headline, changed: true });
    lines.push(`제안 요지: ${a.headline} → ${b.headline}`);
  }
  if (!lines.length && JSON.stringify(a.rationale || []) !== JSON.stringify(b.rationale || [])) {
    const bR = a.rationale || [];
    const aR = b.rationale || [];
    let idx = 0;
    for (let i = 0; i < Math.max(bR.length, aR.length); i++) {
      if (bR[i] !== aR[i]) { idx = i; break; }
    }
    const fromR = bR[idx] || '-';
    const toR = aR[idx] || '-';
    fields.push({ key: 'rationale', label: '제안 근거', from: fromR, to: toR, changed: true });
    lines.push(`제안 근거: ${fromR} → ${toR}`);
  }
  return { fields, lists, lines, changed: lines.length > 0 };
}

// 사전 점검: 상충 피드백, 다른 개선안·현행 기준과의 충돌, 보호 방침 완화, 다른 안건 영향, 표본 편향·범위 격차.
const ruleKey = (r) => {
  const tgt = r.param || r.conflict || r.productId || r.tag || r.component || '';
  const dims = ['traitShift', 'marketView', 'traitBias'].includes(r.type) ? Object.keys(r).filter((k) => !['type', 'when'].includes(k)).sort().join(',') : '';
  return `${r.type}|${JSON.stringify(r.when || {})}|${tgt}|${dims}`;
};
const ruleVal = (r) => JSON.stringify(r);
// 다른 안건 변경 결과를 PB 평가와 비교한 판정의 풀이 (카드/모달 용어 통일)
const SIDE_DESC = [['improve', '개선'], ['regress', '회귀 위험'], ['mixed', '혼재'], ['neutral', '확인 필요'], ['unrated', '평가 없음']];
export function preReviewChecks(cands, { feedback, companyItems, caseOf = null, caseScene = null }) {
  const byCase = new Map();
  for (const f of feedback) {
    if (!byCase.has(f.caseId)) byCase.set(f.caseId, new Map());
    byCase.get(f.caseId).set(f.pbId, f);
  }
  const pendingByKey = new Map();
  for (const c of cands) if (c.status === 'pending' && c.rule) {
    const k = ruleKey(c.rule);
    if (!pendingByKey.has(k)) pendingByKey.set(k, []);
    pendingByKey.get(k).push(c);
  }
  const itemByKey = new Map(companyItems.filter((i) => i.rule).map((i) => [ruleKey(i.rule), i]));
  const closedByKey = new Map();
  for (const c of cands) if (c.rule && ['rejected', 'reverted'].includes(c.status)) closedByKey.set(ruleKey(c.rule), c);

  const clientProfileOf = (cid) => {
    if (!caseOf || !caseScene) return null;
    try {
      const k = caseOf(cid);
      const { client } = caseScene(k);
      if (!client) return null;
      const elder = (client.profile?.age || 0) >= 65;
      const loss = (client.events || []).some((e) => e.type === 'past' && /손실/.test(e.title || ''));
      return { id: client.id, name: client.name, elder, loss, qualified: !!client.qualified, expired: !!client.riskExpired, title: k.title };
    } catch {
      return null;
    }
  };

  const out = new Map();
  for (const c of cands) {
    if (c.status !== 'pending') continue;
    const list = [];
    const splits = [];
    // 1) 근거 안건 안에서 PB 의견이 갈림(다수 의견이 70% 미만). 공통 의견·PB 개인 설정·재설계 요청(3영역 분포와 중복)은 제외한다.
    const tcs = targetCases(c, feedback);
    const skipSplit = c.category === '공통 의견' || c.layer === 'pb' || c.category === '제안 재검토';
    if (!skipSplit) {
      for (const caseId of tcs.size <= 3 ? tcs : []) {
        const latest = [...(byCase.get(caseId)?.values() || [])];
        if (latest.length < 2) continue;
        for (const [fk, L, dim] of [['preferredAction', ACTIONS, '응대 방식'], ['execution', EXECUTION_MODES, '처리 방식'], ['timing', TIMINGS, '연락 시점']]) {
          const cnt = {};
          let answered = 0;
          for (const f of latest) if (f[fk]) { cnt[f[fk]] = (cnt[f[fk]] || 0) + 1; answered += 1; }
          const ent = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
          if (ent.length < 2 || answered < 2) continue;
          const share = ent[0][1] / answered;
          if (share >= 0.7) continue;
          const particle = dim.endsWith('점') || dim.endsWith('식') ? '이' : '가';
          const cTitle = (() => { try { return caseOf ? cleanTitle(caseOf(caseId).title) : caseId; } catch { return caseId; } })();
          const lab = (a) => (fk === 'preferredAction' ? friendlyAction(a) : fk === 'execution' ? friendlyMode(a) : L[a] || a);
          splits.push({ kind: 'split', level: share <= 0.5 ? 'high' : 'mid', share, label: 'PB 의견 갈림', text: `'${cTitle}' 사례의 ${dim}${particle} 갈립니다(${ent.map(([a, n]) => `'${lab(a)}' ${n}명`).join(', ')}, 최다 ${Math.round(share * 100)}%).` });
        }
      }
      splits.sort((a, b) => a.share - b.share);
      for (const x of splits.slice(0, 2)) list.push({ kind: x.kind, level: x.level, label: x.label, text: x.text + (splits.length > 2 && x === splits[1] ? ` 외 ${splits.length - 2}건.` : '') });
    }
    // 1-b) 재설계 요청: 현행 유지 의견이 함께 있으면 재설계 근거 강도를 확인하게 한다
    if (c.category === '제안 재검토' && c.evidence?.scenario) {
      const latest = [...(byCase.get(c.evidence.scenario)?.values() || [])];
      const rej = new Set(c.evidence?.feedbackIds || []);
      const keep = latest.filter((f) => !rej.has(f.id));
      if (keep.length && latest.length) {
        const share = (latest.length - keep.length) / latest.length;
        if (share < 0.7) list.push({ kind: 'redo_split', level: share <= 0.5 ? 'high' : 'mid', label: '현행 유지 의견 공존', text: `평가 PB ${latest.length}명 중 ${keep.length}명은 지금 제안이 괜찮다고 봤습니다. 재설계가 필요한지, 일부 문구 보완으로 충분한지 확인해 주세요.` });
      }
    }
    if (c.rule) {
      const key = ruleKey(c.rule);
      // 2) 같은 대상에 다른 값을 둔 대기 개선안
      const rivals = (pendingByKey.get(key) || []).filter((x) => x.id !== c.id && ruleVal(x.rule) !== ruleVal(c.rule));
      if (rivals.length) list.push({ kind: 'rival', level: 'high', label: '개선안 간 충돌', text: `대기 중인 다른 개선안(#${rivals.map((x) => x.id).join(', #')})과 같은 항목을 다른 값으로 바꿉니다(둘 다 승인 시 덮어씀).` });
      // 2-b) 같은 사례·같은 축에 누적 합산되는 강도·시장 보정 규칙
      if (['traitShift', 'marketView'].includes(c.rule.type)) {
        const axes = Object.keys(c.rule).filter((k) => !['type', 'when'].includes(k));
        const stack = cands.filter((x) => x.id !== c.id && x.status === 'pending' && x.rule?.type === c.rule.type
          && Object.keys(x.rule).some((k) => axes.includes(k))
          && [...targetCases(x, feedback)].some((id) => tcs.has(id)));
        if (stack.length) list.push({ kind: 'stack', level: 'high', label: '누적 중복 적용', text: `같은 사례에 같은 방향의 보정을 거는 대기 개선안 #${stack.map((x) => x.id).join(', #')}이 있습니다. 함께 승인하면 조정 폭이 합산됩니다.` });
      }
      // 3) 현행 기준 변경
      const cur = itemByKey.get(key);
      if (cur && ruleVal(cur.rule) !== ruleVal(c.rule)) list.push({ kind: 'policy', level: 'mid', label: '현행 기준 변경', text: `현재 기준("${cur.text}")을 이 개선안 내용으로 대체합니다.` });
      // 4) 이전에 반려·되돌린 방침
      const closed = closedByKey.get(key);
      if (closed) list.push({ kind: 'history', level: 'mid', label: closed.status === 'rejected' ? '반려 이력' : '되돌림 이력', text: `같은 항목의 이전 개선안 #${closed.id}("${closed.text}")이 ${closed.status === 'rejected' ? '반려된' : '되돌려진'} 이력이 있습니다.` });
    }
    const imp = c.impact || {};
    // 5) 보호 성격의 제안 형태·처리 방식·연락 시점 완화
    const strict = (imp.loosened || []).filter((x) => x.level !== 'mid');
    const soft = (imp.loosened || []).filter((x) => x.level === 'mid');
    const caseLabel = (id) => { try { return caseOf ? cleanTitle(caseOf(id).title) : id; } catch { return id; } };
    if (strict.length) list.push({ kind: 'loosen', level: 'high', label: '보호 방침 완화', text: `고객 보호 제안(알림·보류·내부통제)이 완화됩니다: ${strict.slice(0, 3).map((x) => `'${caseLabel(x.caseId)}' ${x.what ? `${x.what} ` : ''}'${x.from}' → '${x.to}'`).join(', ')}.` });
    if (soft.length) {
      const fromHold = soft.every((x) => /보류|연락 안 함/.test(x.from));
      list.push({ kind: 'loosen', level: 'mid', label: fromHold ? '보류 방침 변경' : '전문가 연결 방침 변경', text: `${fromHold ? '연락하지 않던(보류) 방침이' : '전문가 연결 방침이'} 바뀝니다: ${soft.slice(0, 3).map((x) => `'${caseLabel(x.caseId)}' '${x.from}' → '${x.to}'`).join(', ')}.` });
    }
    // 6) 기존 합의 뒤집힘·다른 안건 영향
    if (imp.regressionCount) list.push({ kind: 'regress', level: 'high', label: '기존 합의 변경', text: `PB 다수(70%+, 4점+)가 합의한 기존 제안 ${imp.regressionCount}건의 응대 방식이 바뀝니다.` });
    if (imp.side?.total) {
      const sideCases = (imp.affectedCases || []).filter((x) => x.role === 'side');
      const targetProfs = [...tcs].map(clientProfileOf).filter(Boolean);
      const sideProfs = sideCases.map((x) => clientProfileOf(x.caseId)).filter(Boolean);
      const tVulnerable = targetProfs.length > 0 && targetProfs.every((p) => p.elder || p.loss || p.expired);
      const diffSide = tVulnerable ? sideProfs.find((p) => !p.elder && !p.loss && (p.qualified || !p.expired)) : null;
      if (diffSide) {
        list.push({ kind: 'side', level: 'high', label: '적용 범위 차이', text: `근거는 고령·손실이력 고객 사례이나, 조건이 다른 '${cleanTitle(diffSide.title)}'(${diffSide.qualified ? '전문투자자' : '일반 고객'})에도 함께 적용됩니다. 조건부 적용이 맞는지 확인해 주세요.` });
      } else {
        list.push({ kind: 'side', level: imp.side.regress ? 'high' : 'mid', label: '다른 사례 영향', text: `근거 외 다른 사례 ${imp.side.total}건${imp.targetCount ? '도' : '이'} 바뀝니다(${SIDE_DESC.filter(([k]) => imp.side[k]).map(([k, l]) => `${l} ${imp.side[k]}건`).join(', ')}).` });
      }
    }
    // 7) 단일 고객 반복 표본 편향 경고(고객 유형 규칙·공통 의견)
    if ((c.rule?.when?.clientType || c.category === '공통 의견') && tcs.size >= 2 && caseOf && caseScene) {
      const profs = [...tcs].map(clientProfileOf).filter(Boolean);
      const uniqueClients = new Map(profs.map((p) => [p.id, p]));
      if (profs.length >= 2 && uniqueClients.size === 1) {
        const only = [...uniqueClients.values()][0];
        list.push({ kind: 'bias', level: 'mid', label: '단일 고객 표본', text: `근거 사례 ${profs.length}건이 모두 동일 고객(${only.name})을 대상으로 한 평가입니다. 전체 고객에게 공통 적용할지 확인해 주세요.` });
      }
    }
    // 8) 단일 사례로 전사·유형 전체 기준을 바꾸는 과잉 일반화
    const wide = c.layer === 'company' && c.rule && (['threshold', 'conflictPriority'].includes(c.rule.type) || c.rule.when?.detector);
    if (wide && tcs.size === 1) {
      const scopeWord = ['threshold', 'conflictPriority'].includes(c.rule.type) ? '전사 공통 기준이' : '같은 유형 안건 전체가';
      list.push({ kind: 'generalize', level: c.rule.type === 'threshold' ? 'high' : 'mid', label: '단일 사례 일반화', text: `근거는 '${caseLabel([...tcs][0])}' 1건뿐인데 ${scopeWord} 바뀝니다. 다른 고객 조건에서도 맞는지 확인해 주세요.` });
    }
    // 9) 보관 시나리오 전용 등 자동 시뮬레이션 대상이 없는 규칙
    if (c.layer === 'company' && c.rule && imp.simulated && !imp.affectedCount && imp.untestable) {
      list.push({ kind: 'untested', level: 'mid', label: '시뮬레이션 미검증', text: '이 규칙에 해당하는 안건이 현재 점검 대상에 없어 부작용을 자동으로 확인하지 못했습니다. 승인 후 첫 적용 사례를 확인해 주세요.' });
    }
    // 10) 같은 단일 사례에서 함께 도출된 회사정책 후보 연계 안내
    if (c.layer === 'company' && tcs.size === 1 && c.category !== '공통 의견') {
      const onlyCid = [...tcs][0];
      const excludeIds = new Set(list.filter((x) => ['rival', 'stack'].includes(x.kind)).flatMap((x) => [...x.text.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))));
      const linked = cands.filter((x) => x.id !== c.id && x.status === 'pending' && x.layer === 'company' && x.category !== '공통 의견'
        && !excludeIds.has(x.id) && targetCases(x, feedback).has(onlyCid)).slice(0, 3);
      if (linked.length) {
        list.push({ kind: 'linked', level: 'mid', label: '연계 대기 안건', text: `같은 사례에서 함께 도출된 대기 안건(#${linked.map((x) => x.id).join(', #')})이 있습니다. 방향을 맞춰 함께 검토해 주세요.` });
      }
    }
    // 11) PB 개인 설정 경계 점검 (회사 기준과 동일 여부 · 보호 기준 상충 · 재설계 대기 중복)
    if (c.layer === 'pb' && c.fingerprint?.startsWith('dissent:') && c.evidence?.scenario) {
      const myFb = feedback.find((f) => (c.evidence.feedbackIds || []).includes(f.id));
      const redoCand = cands.find((x) => x.status === 'pending' && x.category === '제안 재검토' && x.evidence?.scenario === c.evidence.scenario);
      if (redoCand) {
        list.push({ kind: 'linked', level: 'mid', label: '동일 사례 재설계 대기', text: `같은 사례의 재설계 요청(#${redoCand.id})이 함께 대기 중입니다. 회사 기준 방향을 먼저 결정해 주세요.` });
      }
      if (myFb && myFb.preferredAction === myFb.baselineAction) {
        list.push({ kind: 'same_base', level: 'mid', label: '현행 회사 기준과 동일', text: '이 PB의 의견은 현재 회사 AI 기준과 같습니다. 연동된 회사정책 변경안을 반려하면 개인 설정으로 따로 기록할 필요가 없습니다.' });
      } else if (myFb && (['alert', 'hold', 'referral'].includes(myFb.baselineAction) || (clientProfileOf(c.evidence.scenario)?.elder && myFb.preferredAction === 'new_product'))) {
        list.push({ kind: 'pb_protect', level: 'high', label: '회사 보호 기준 상충 주의', text: '현재 회사 AI는 보호·점검 중심으로 제안하나 이 개인 설정은 완화 방향입니다. 준법·보호 기준 범위 내인지 확인해 주세요.' });
      }
    }
    if (c.layer === 'pb' && !c.fingerprint?.startsWith('dissent:') && !c.fingerprint?.startsWith('lean:') && tcs.size === 1) {
      const onlyCid = [...tcs][0];
      const peers = [...(byCase.get(onlyCid)?.values() || [])].filter((p) => p.pbId !== c.pbId);
      const myThemes = extractReasons([{ f: { pbName: '' }, cmt: c.text }], (x) => x.cmt).themes;
      for (const mt of myThemes) {
        const pat = REASON_PATTERNS.find((p) => p.key === mt.key);
        const hits = pat ? peers.filter((p) => hitPattern(pat, `${p.comment || ''} ${p.principle || ''}`)) : [];
        if (hits.length >= 2) {
          list.push({ kind: 'common_cand', level: 'mid', label: '공통 기준 중복 가능', text: `같은 사례의 동료 PB ${hits.length}명도 '${mt.label}'${josaEul(mt.label)} 언급했습니다. 개인 원칙 대신 회사 공통 기준으로 검토할 수 있습니다.` });
          break;
        }
      }
    }
    if (list.length) out.set(c.id, list);
  }
  return out;
}

// ---------- 개선안 요약(관리자용) ----------
// 관리자가 안건과 PB 피드백을 모른다고 보고, 개선안마다 '무엇에 대한 개선인지',
// 'PB 피드백이 어떻게 모였는지(일치·충돌)', '개선안과 같은 의견/다른 의견'을 문장과 숫자로 정리한다.
const ITEM_INFO = {
  action: ['응대 방식', '이 상황에서 AI PB가 어떤 형태로 제안할지(상품 제안, 고객 확인 질문, 정보 브리핑, 보류 등)'],
  execution: ['처리 방식', '제안을 AI가 자동으로 처리할지, PB 확인 후 진행할지, PB가 직접 판단할지'],
  timing: ['연락 시점', '고객에게 언제 연락할지(오늘 바로, 이번 주 안에, 다음 정기 상담 때 등)'],
  threshold: ['기준값', 'AI PB가 이 상황을 감지하고 제안을 시작하는 기준 수치'],
  conflict: ['충돌 해소', '두 기준이 서로 부딪힐 때 어느 쪽을 먼저 따를지'],
  trait: ['제안 강도', '제안의 투자 과감성이나 활동 적극성을 어느 수준으로 할지'],
  removed: ['제안 상품', '이 상황에서 고객에게 제안할 상품 목록'],
  market: ['시장 판단', '시장 국면에서 자산별로 유리·불리를 어떻게 볼지'],
  component: ['제안 구성', '제안서에 포함할 질문·할 일·주의 문구 등 세부 구성 요소'],
  market_rule: ['시황 규칙', '특정 시황 지표가 움직일 때 보유 고객에게 안내할 상품 체크 규칙'],
  patch: ['제안서 보완', '반복된 PB 수정 요청을 반영해 제안서 항목을 보완하는 규칙'],
  trigger: ['알림 시점', 'AI PB가 이 상황을 PB에게 알리는 시점이 적절한지'],
  redo: ['제안 전체', '이 안건의 AI 제안 전체가 고객 상황에 맞는지'],
  theme: ['공통 의견', '여러 안건의 PB 자유 의견에서 반복 언급된 실무 원칙(참고 기준)'],
  pb_dissent: ['PB 개인 취향', '동료 다수 의견과 다른 개별 PB의 제안 스타일(회사 기준은 바꾸지 않음)'],
  pb_lean: ['PB 개인 성향', '의견이 갈린 안건들에서 개별 PB가 반복 선택한 응대 방식(해당 PB 제안에만 적용)'],
  pb_text: ['PB 개인 취향', '개별 PB가 직접 남긴 원칙·스타일(해당 PB 제안에만 적용)'],
  text: ['참고 원칙', 'AI가 제안서를 쓰거나 고칠 때 참고하는 원칙(승인해도 제안서가 바로 바뀌지는 않음)'],
};
const SIDE_DIMS = [['action', '응대 방식'], ['execution', '처리 방식'], ['timing', '연락 시점'], ['trigger', '알림 시점 판단']];
// 조사 판별용 끝 글자: 닫는 따옴표·괄호절 제거. 숫자는 한글 읽기(0영·1일·3삼·6육·7칠·8팔은 받침 있음)로 판별.
const josaTail = (w) => {
  let s = String(w).replace(/['"”’\]]+$/g, '').trim();
  s = s.replace(/\s*\([^()]*\)$/, '').trim() || s;
  return s.replace(/['"”’)\]]+$/g, '').trim();
};
const jongOf = (w) => {
  const ch = josaTail(w).at(-1) || '';
  if (/[0-9]/.test(ch)) return { 0: 21, 1: 8, 3: 4, 6: 1, 7: 8, 8: 8 }[ch] ?? 0;
  const code = ch.charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? code % 28 : 0;
};
const josaEul = (w) => (jongOf(w) !== 0 ? '을' : '를');
// 값 뒤 조사 '로/으로'(받침 없음·ㄹ 받침·기호는 '로')
const josaRo = (w) => { const j = jongOf(w); return j === 0 || j === 8 ? '로' : '으로'; };
const josaGwa = (w) => (jongOf(w) !== 0 ? '과' : '와');
const friendlyAction = (code) => (code === 'no_action' ? '연락 안 함(보류)' : ACTIONS[code] || code);
const friendlyMode = (code) => (code === 'auto' ? 'AI 자동 알림·기록' : EXECUTION_MODES[code] || code);
// 문자열 전체를 한 쌍의 따옴표가 감쌀 때만 벗긴다(중간 따옴표 짝 보존)
const cleanTitle = (s = '') => {
  const t = String(s).trim();
  const m = t.match(/^["“](.*)["”]$/) || t.match(/^['‘](.*)['’]$/);
  return (m && !/["“”]/.test(m[1]) ? m[1] : t).trim();
};

// 규칙 엔진 모드에서 PB 코멘트·이유를 공통 사유로 묶어 '왜 바꾸자고/유지하자고 하는지' 요약한다.
// re: 사유 키워드, not: 같은 문장에 있으면 반대·완화 맥락이므로 이 사유로 보지 않음
const REASON_PATTERNS = [
  { key: 'over_control', label: '과잉 통제·고객 이탈 우려', re: /과함|과하다|과해|떠난|브리핑으로 충분|위험만.*설명|서비스다/, not: /코칭/ },
  { key: 'no_rush', label: '급한 연락 불필요', re: /급하게.*아님|급할.*없|정기 상담.*충분|천천히/ },
  { key: 'kyc', label: '투자성향 재진단 선행', re: /재진단|유효기간|만료|다시 확인/ },
  { key: 'empathy', label: '고객 안심·심리 안정 선행', re: /안심|심리|공감|격앙|불안/ },
  { key: 'elder', label: '고령·대면 이해 확인 필요', re: /고령|어르신|청력|대면 설명|보호자/, not: /고령 절차.*적절|경험이 많/ },
  { key: 'els_loss', label: '과거 손실 경험 우려', re: /손실 경험|낙인|H지수/ },
  { key: 'ratio', label: '자산 대비 비중 관점', re: /자산의|자산 대비|4분의 ?1|포트폴리오 비중|단일 종목 비중|총자산|비중부터/, not: /비중만|비중 확대|비중 축소/ },
  { key: 'fatigue', label: '소액·잦은 알림 피로 우려', re: /알림.*많|소액.*알|알림.*피로|자주 연락/ },
  { key: 'immediate', label: '즉시·당일 연락 필요', re: /당일|오늘 바로|늦음|즉시/ },
  { key: 'urgent', label: '단기 필요자금 현금화 우선', re: /50일|현금화|잔금|필요자금/, not: /아님|않|불필요/ },
  { key: 'tax', label: '세금·손익통산 고려', re: /세금|손익통산|양도세|절세|종합과세/, not: /세금보다|세금.{0,6}보다/ },
  { key: 'split_trade', label: '분할 매도·분할 이동', re: /분할|나눠서|나누어/ },
  { key: 'ask_first', label: '고객 의사·활용 계획 확인 선행', re: /물어|의사|먼저 파악|추가 확인|확인부터/ },
  { key: 'payout', label: '수령 방식 확인 선행', re: /수령 방식|일시금|연금 수령/ },
  { key: 'tone', label: '설교형 톤·과잉 코칭 부담', re: /가르치|톤|코칭.*과하|부담|말 못/ },
  { key: 'analysis', label: '종목 분석 근거 부족', re: /종목 분석|설득력/ },
  { key: 'autonomy', label: '고객 자율·투자성향 존중', re: /자율|존중|고객이 원|잘 아는|경험이 많|공격투자형인데/ },
  { key: 'water', label: '물타기·손실 확대 조기 제동', re: /물타기|추가매수|늦다|일찍|조기|멈춰|제동/, not: /금지까지|자율을 해/ },
  { key: 'vol', label: '변동성·수급 공백 우려', re: /수급|변동성|급락|주가.*조정|반도체.*조정|시장.*조정|반등|타이밍/ },
  { key: 'rate', label: '금리·거시 변수 경계', re: /금리|인상|인플레|환율/ },
  { key: 'liquidity', label: '유동성·운영자금 확인 필요', re: /유동성|운영자금|비상자금|대출/ },
  { key: 'family', label: '가족 의사 확인', re: /배우자|가족|자녀/ },
  { key: 'scam', label: '사기 의심·내부통제 필요', re: /사기|리딩방|수익 보장|내부통제/, not: /과함|과하|서비스|떠난|충분/ },
];
const hitPattern = (p, text) => p.re.test(text) && !(p.not && p.not.test(text));
const LOW_INFO_RE = /^(?:(?:별로|별로임|글쎄|글쎄요|무난함|좋음|적절|동의|굳이|지금)[\s.…!?,~]*)+$/;
const clipQuote = (s = '', max = 52) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

function extractReasons(rows, readText = (x) => x.f.comment || '') {
  if (!rows.length) return { summary: '', themes: [], lowInfo: 0 };
  const themeMap = new Map();
  let lowInfo = 0;
  const meaningful = [];
  for (const x of rows) {
    const text = String(readText(x) || '').trim();
    if (!text) continue;
    if (LOW_INFO_RE.test(text)) {
      lowInfo += 1;
      continue;
    }
    const hitAny = REASON_PATTERNS.some((p) => hitPattern(p, text));
    if (!hitAny && text.length < 8) {
      lowInfo += 1;
      continue;
    }
    meaningful.push({ pb: x.f.pbName, text });
    for (const p of REASON_PATTERNS) {
      if (!hitPattern(p, text)) continue;
      if (!themeMap.has(p.key)) themeMap.set(p.key, { key: p.key, label: p.label, pbs: new Set(), quote: text });
      themeMap.get(p.key).pbs.add(x.f.pbName);
    }
  }
  const themes = [...themeMap.values()].sort((a, b) => b.pbs.size - a.pbs.size);
  // 서로 다른 PB의 사유가 빠지지 않도록 아직 대표되지 않은 PB를 덮는 사유를 우선 고른다
  const picked = [];
  const covered = new Set();
  for (let i = 0; i < 2 && picked.length < themes.length; i++) {
    const rest = themes.filter((t) => !picked.includes(t));
    rest.sort((a, b) => [...b.pbs].filter((p) => !covered.has(p)).length - [...a.pbs].filter((p) => !covered.has(p)).length || b.pbs.size - a.pbs.size);
    const t = rest[0];
    if (!t || (picked.length && ![...t.pbs].some((p) => !covered.has(p)) && t.pbs.size < 2)) break;
    picked.push(t);
    t.pbs.forEach((p) => covered.add(p));
  }
  let summary = '';
  if (picked.length) {
    summary = picked.map((t) => `${t.label}${t.pbs.size >= 2 ? `(${t.pbs.size}명)` : ''}`).join(' · ');
    if (meaningful.length === 1) summary = `${picked[0].label} — "${clipQuote(meaningful[0].text, 64)}"`;
  } else if (meaningful.length) {
    summary = `"${clipQuote(meaningful[0].text, 64)}"${meaningful.length > 1 ? ` 외 ${meaningful.length - 1}건` : ''}`;
  } else if (lowInfo) {
    summary = `구체 사유 미기재(단답 ${lowInfo}건)`;
  }
  return { summary, themes, lowInfo };
}
const avgOf = (s) => {
  const v = Object.values(s || {}).filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const tally = (labels) => {
  const m = new Map();
  for (const l of labels) if (l) m.set(l, (m.get(l) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const joinPbs = (list, max = 5) => {
  const u = [...new Set(list.filter(Boolean))];
  return u.length <= max ? u.join(', ') : `${u.slice(0, max).join(', ')} 외 ${u.length - max}명`;
};

export function digestCandidate(c, { raw, caseInfo, paramTable = [], productName = (id) => id, marketName = (id) => id, marketObj = () => null, checks = [], marketRules = [] }) {
  const r = c.rule;
  const fp = c.fingerprint || '';
  const kind = r
    ? { actionPreference: 'action', execution: 'execution', timing: 'timing', threshold: 'threshold', conflictPriority: 'conflict', traitShift: 'trait', traitBias: 'trait', productBan: 'removed', productPrefer: 'text', marketView: 'market', componentBan: 'component', marketRule: 'market_rule', proposalPatch: 'patch' }[r.type] || 'text'
    : c.category === '제안 재검토' ? 'redo'
      : c.category === '발동 조건' ? 'trigger'
        : c.layer === 'pb' && fp.startsWith('dissent:') ? 'pb_dissent'
          : c.layer === 'pb' && fp.startsWith('lean:') ? 'pb_lean'
            : c.layer === 'pb' ? 'pb_text'
              : c.category === '공통 의견' ? 'theme' : 'text';

  // 재설계 요청·PB 이견은 일부 PB만 근거로 잡혀 있으므로 같은 안건의 평가 전체를 놓고 대조한다.
  const latestOfCase = (cid) => [...new Map([...raw.values()].filter((f) => f.caseId === cid).map((f) => [f.pbId, f])).values()];
  let fbs = (kind === 'redo' || kind === 'pb_dissent') && c.evidence?.scenario
    ? latestOfCase(c.evidence.scenario)
    : c.feedbackIds.map((id) => raw.get(id)).filter(Boolean);
  if (!fbs.length) fbs = c.feedbackIds.map((id) => raw.get(id)).filter(Boolean);

  // 시장 판단은 PB 1인 1표로 집계하되 원래 근거 안건 ID 목록은 보존한다.
  const origCaseIds = [...new Set(fbs.map((f) => f.caseId))];
  const param = kind === 'threshold' ? paramTable.find((x) => x.id === r.param) : null;
  const conflict = kind === 'conflict' ? CONFLICTS[r.conflict] : null;
  const traitDim = kind === 'trait' ? (r.boldness != null ? ['boldnessDelta', '투자 과감성', r.boldness] : ['activityDelta', '활동 적극성', r.activity]) : null;
  const tag = kind === 'market' ? Object.keys(r.tilts || {})[0] : null;
  const rejectIdSet = new Set(c.feedbackIds || []);
  const rejecters = new Set(c.evidence?.pbs || []);
  const isRejecter = (f) => (rejectIdSet.size ? rejectIdSet.has(f.id) : rejecters.has(f.pbName));
  const sgn = (x) => (x > 0 ? '더 높여야 함' : x < 0 ? '더 낮춰야 함' : '현재 수준 유지');

  const marketByPb = new Map();
  if (kind === 'market') {
    for (const f of fbs) {
      if (f.marketView?.stance == null) continue;
      if (!marketByPb.has(f.pbId)) marketByPb.set(f.pbId, []);
      marketByPb.get(f.pbId).push(f);
    }
    if (marketByPb.size) {
      fbs = [...marketByPb.values()].map((list) => list.find((f) => f.marketView?.reason) || list[0]);
    }
  }

  const baseAiFriendly = tally(fbs.map((f) => friendlyAction(f.baselineAction)))[0]?.[0] || null;
  const marketDir = kind === 'market' ? (tag ? r.tilts[tag] : r.boldness || 0) : 0;
  const thresholdDir = kind === 'threshold' && param ? Math.sign(r.value - param.value) : 0;
  const marketLabel = (net) => (tag
    ? (net > 0 ? '유리하게 봄' : net < 0 ? '불리하게 봄' : '해당 자산 별도 조정 없음')
    : (net > 0 ? '더 낙관적으로 봄' : net < 0 ? '더 신중하게 봄' : 'AI 판단에 동의'));

  // PB 한 명의 평가에서 이 개선안이 다루는 항목에 고른 값
  const valueOf = (f) => {
    switch (kind) {
      case 'action': return friendlyAction(f.preferredAction) || null;
      case 'execution': return f.execution ? friendlyMode(f.execution) : null;
      case 'timing': return f.timing ? TIMINGS[f.timing] || f.timing : null;
      case 'threshold': {
        const v = f.thresholdViews?.[r.param];
        return v ? thresholdDirLabel(Math.sign(v.dir || 0), param?.value ?? 0) : null;
      }
      case 'conflict': { const o = f.conflictChoice?.[r.conflict]; return o ? conflict?.options[o] || o : null; }
      case 'trait': return sgn(Math.sign(f[traitDim[0]] || 0));
      case 'removed': return (f.removed || []).includes(r.productId) ? '제외 요청' : '유지해도 됨';
      case 'component': return (f.components?.rejected || []).some((x) => x.id === r.component) ? '빼자는 의견' : '유지해도 됨';
      case 'market': {
        const list = marketByPb.get(f.pbId) || [f];
        const net = !tag
          ? Math.sign(list.reduce((s, x) => s + (x.marketView?.stance || 0), 0))
          : Math.sign(list.reduce((s, x) => s + ((x.marketView?.up || []).includes(tag) ? 1 : 0) - ((x.marketView?.down || []).includes(tag) ? 1 : 0), 0));
        return marketLabel(net);
      }
      case 'trigger': return f.triggerView ? TRIGGER_VIEWS[f.triggerView] || f.triggerView : null;
      case 'redo': {
        if (!isRejecter(f)) return `지금 제안 괜찮음('${baseAiFriendly || 'AI 제안'}')`;
        return f.preferredAction && f.preferredAction !== f.baselineAction
          ? `안 맞음 → '${friendlyAction(f.preferredAction)}'`
          : '안 맞음 (대안 없음)';
      }
      case 'theme': {
        const sc = avgOf(f.scores);
        const critique = f.preferredAction !== f.baselineAction || (sc != null && sc <= 3.5);
        return critique ? '개선 요청 중 언급' : '현 제안 수용 중 언급';
      }
      case 'pb_dissent': {
        const sc = avgOf(f.scores);
        if (f.pbId !== c.pbId && f.preferredAction === f.baselineAction && sc != null && sc <= 3.0) {
          return '안 맞음 (대안 없음)';
        }
        return friendlyAction(f.preferredAction) || null;
      }
      case 'pb_lean': return friendlyAction(f.preferredAction) || null;
      case 'market_rule': return '시황 규칙 등록';
      default: return null;
    }
  };
  const detailOf = (f) => {
    if (kind === 'threshold') {
      const v = f.thresholdViews?.[r.param];
      if (v?.value != null) return `제시값 ${v.value}${param?.unit || ''}`;
    }
    if (kind === 'market_rule' && r?.reason) return `등록 이유: ${r.reason}`;
    return '';
  };
  const commentOf = (f) => (kind === 'market' ? (f.marketView?.reason || f.comment || '') : (f.comment || ''));

  const vals = fbs.map((f) => ({ f, v: valueOf(f), detail: detailOf(f), cmt: commentOf(f) }));
  const votes = tally(vals.map((x) => x.v));
  let proposed = null;
  let ai = null;
  let peerMajor = null;
  if (kind === 'action') { proposed = friendlyAction(r.action); ai = baseAiFriendly; }
  if (kind === 'execution') { proposed = friendlyMode(r.mode); ai = tally(fbs.map((f) => friendlyMode(f.baselineMeta?.mode)))[0]?.[0] || null; }
  if (kind === 'timing') { proposed = TIMINGS[r.timing]; ai = tally(fbs.map((f) => TIMINGS[f.baselineMeta?.timing]))[0]?.[0] || null; }
  if (kind === 'threshold') {
    proposed = thresholdDir ? thresholdDirLabel(thresholdDir, param?.value ?? 0) : votes.find(([l]) => l !== '현재 기준 유지')?.[0] || null;
    ai = '현재 기준 유지';
  }
  if (kind === 'conflict') { proposed = conflict?.options[r.option]; ai = conflict?.options[conflict.default]; }
  if (kind === 'trait') { proposed = sgn(traitDim[2]); ai = '현재 수준 유지'; }
  if (kind === 'removed') { proposed = '제외 요청'; ai = '유지해도 됨'; }
  if (kind === 'component') { proposed = '빼자는 의견'; ai = '유지해도 됨'; }
  if (kind === 'market') { proposed = marketLabel(marketDir); ai = tag ? '해당 자산 별도 조정 없음' : 'AI 판단에 동의'; }
  if (kind === 'trigger') { proposed = TRIGGER_VIEWS.late; ai = TRIGGER_VIEWS.right; }
  if (kind === 'redo') { proposed = null; ai = `지금 제안 괜찮음('${baseAiFriendly || 'AI 제안'}')`; }
  if (kind === 'theme') { proposed = '개선 요청 중 언급'; ai = null; }
  if (kind === 'pb_dissent') {
    const mine = fbs.find((f) => f.pbId === c.pbId);
    proposed = mine ? friendlyAction(mine.preferredAction) : null;
    ai = baseAiFriendly;
    peerMajor = tally(vals.filter((x) => x.f.pbId !== c.pbId && x.v && x.v !== '안 맞음 (대안 없음)').map((x) => x.v))[0]?.[0] || null;
  }
  if (kind === 'pb_lean') {
    const act = fp.split(':')[2];
    proposed = act ? friendlyAction(act) : votes[0]?.[0] || null;
    ai = baseAiFriendly;
  }
  if (kind === 'market_rule') proposed = '시황 규칙 등록';

  // 적용 범위: 실제 규칙 적용 대상 (공통 의견 등 참고 원칙은 전사 적용, theme 사례 순서는 개선 요청 우선 정렬)
  let caseIds = origCaseIds.length ? origCaseIds : [...new Set(fbs.map((f) => f.caseId))];
  if (kind === 'theme' && caseIds.length > 1) {
    const supCases = new Set(vals.filter((x) => x.v === '개선 요청 중 언급').map((x) => x.f.caseId));
    caseIds = [...caseIds].sort((a, b) => (supCases.has(b) ? 1 : 0) - (supCases.has(a) ? 1 : 0));
  }
  const global = kind === 'threshold' || kind === 'conflict';
  const plainCase = (id) => cleanTitle(caseInfo[id]?.title || id);
  const caseName = (id) => `'${plainCase(id)}'`;
  let scope;
  if (c.layer === 'pb') scope = `${c.pbName || ''} PB 개인 제안에만 적용 (회사 공통 기준 불변)`;
  else if (!r && kind !== 'redo') scope = '전체 고객 제안서 (회사 공통 참고 원칙)';
  else if (global) scope = '전사 공통 기준 (이 항목을 쓰는 모든 사례)';
  else if (r?.when?.detector) scope = `'${DETECTOR_LABELS[r.when.detector] || r.when.detector}' 유형 전체`;
  else if (r?.when?.marketType && r?.when?.clientType) scope = `${MARKET_TYPES[r.when.marketType] || r.when.marketType}의 ${CLIENT_TYPES[r.when.clientType] || r.when.clientType} 전체`;
  else if (r?.when?.clientType) scope = `${CLIENT_TYPES[r.when.clientType] || r.when.clientType} 전체`;
  else if (r?.when?.market && !r?.when?.client) scope = `'${marketName(r.when.market)}' 시장 국면 전체`;
  else if (kind === 'market_rule') scope = `'${r.indicator}' 시황 조건 충족 사례 전체`;
  else scope = caseIds.length === 1 ? `${caseName(caseIds[0])} 안건` : caseIds.length ? `${caseName(caseIds[0])} 등 ${caseIds.length}개 안건` : '';

  const [itemLabel, itemDesc] = ITEM_INFO[kind] || ITEM_INFO.text;
  const item = kind === 'threshold' && param ? paramLabel(param.label)
    : kind === 'conflict' && conflict ? conflict.title
      : kind === 'trait' ? traitDim[1]
        : itemLabel;

  // 자연스러운 결론 중심 카드 제목(내부 코드 제거)
  let cardTitle;
  const pCase = caseIds.length ? plainCase(caseIds[0]) : '';
  if (kind === 'threshold' && param) {
    const dirWord = param.value < 0
      ? (r.value > param.value ? '강화(조기 감지)' : '완화')
      : (r.value < param.value ? '낮춤' : '높임');
    cardTitle = `${item}${josaEul(item)} ${param.value}${param.unit}에서 ${r.value}${param.unit}${josaRo(param.unit)} ${dirWord}`;
  } else if (kind === 'conflict') {
    cardTitle = `${item}: '${proposed}' 우선 적용`;
  } else if (kind === 'execution') {
    const det = r?.when?.detector ? (DETECTOR_LABELS[r.when.detector] || r.when.detector) : pCase;
    cardTitle = `${det} 건은 '${proposed}'${josaRo(proposed)} 변경`;
  } else if (kind === 'timing') {
    cardTitle = `${pCase} 사례: 연락 시점을 '${proposed}'${josaRo(proposed)} 변경`;
  } else if (kind === 'action') {
    const toDisp = friendlyAction(r.action);
    const tgtLabel = (r?.when?.clientType || r?.when?.detector) ? scope : `${pCase || scope} 사례`;
    cardTitle = `${tgtLabel}: '${toDisp}'${josaRo(toDisp)} 변경`;
  } else if (kind === 'trait') {
    cardTitle = `${r?.when?.clientType ? CLIENT_TYPES[r.when.clientType] : pCase}: ${item} ${traitDim[2] > 0 ? '높임' : '낮춤'}`;
  } else if (kind === 'removed') {
    cardTitle = `${pCase} 사례에서 ${productName(r.productId)} 제외`;
  } else if (kind === 'market') {
    const mTitle = marketName(r.when?.market);
    cardTitle = tag
      ? `${mTitle} 국면: '${ASSET_VIEWS[tag] || tag}' 전망을 더 ${marketDir > 0 ? '긍정적으로' : '보수적으로'} 조정`
      : `${mTitle} 국면: 시장 판단을 더 ${marketDir > 0 ? '낙관적으로' : '보수적으로'} 조정`;
  } else if (kind === 'trigger') {
    cardTitle = `${pCase} 사례: 알림 시점을 지금보다 앞당김 검토`;
  } else if (kind === 'redo') {
    cardTitle = `${pCase} 사례 — 제안 전면 재검토 필요`;
  } else if (kind === 'theme') {
    cardTitle = cleanTitle(c.text).replace(/\.$/, '');
  } else if (kind === 'pb_dissent') {
    cardTitle = `'${pCase}' 사례에서 '${proposed || '-'}' 선호`;
  } else if (kind === 'pb_text' || kind === 'pb_lean') {
    cardTitle = `${cleanTitle(c.text).replace(/\.$/, '')}`;
  } else if (kind === 'market_rule') {
    cardTitle = `시황 규칙 추가: ${cleanTitle(c.text)}`;
  } else {
    cardTitle = cleanTitle(c.text).replace(/\.$/, '') || item;
  }

  // 기존 호환 한 줄 요약(API·단위검사 유지)
  let headline;
  if (kind === 'threshold' && param) headline = `${item}${josaEul(item)} 현재 ${param.value}${param.unit}에서 ${r.value}${param.unit}${josaRo(param.unit)} 바꾸자는 개선안입니다. ${scope}에 적용됩니다.`;
  else if (kind === 'conflict') headline = `'${item}' 상황에서 '${ai}' 대신 '${proposed}'${josaEul(proposed)} 먼저 따르자는 개선안입니다. ${scope}에 적용됩니다.`;
  else if (kind === 'pb_dissent') headline = `${c.pbName || ''} PB는 '${pCase}' 사례에서 동료 다수 의견('${peerMajor || ai || '-'}')과 달리 '${proposed || '-'}'${josaEul(proposed || '것')} 선호해, 개인 취향으로 기록하자는 개선안입니다.`;
  else if (kind === 'pb_text' || kind === 'pb_lean') headline = `${c.pbName || ''} PB의 평가에서 나온 기준을 회사 기준이 아닌 개인 취향으로 기록하자는 개선안입니다.`;
  else if (kind === 'market_rule') headline = `'${r.indicator}' 조건에서 '${r.product}'에 대해 '${r.action}' 시황 규칙을 추가하자는 개선안입니다.`;
  else if (kind === 'component') headline = `${scope}의 제안서에서 PB 다수가 빼자고 한 구성 요소를 제외하는 개선안입니다.`;
  else if (kind === 'theme') headline = `사례 ${caseIds.length}건에서 반복 제기된 '${fp.startsWith('theme:') ? fp.slice(6) : '공통 주제'}' 원칙을 참고 기준으로 추가하자는 개선안입니다.`;
  else if (ai && proposed && ai !== proposed && ['action', 'execution', 'timing'].includes(kind)) headline = `${scope}의 ${item}${josaEul(item)} 지금의 '${ai}'에서 '${proposed}'${josaRo(proposed)} 바꾸자는 개선안입니다.`;
  else if (kind === 'trait') headline = `${scope}에서 ${item}${josaEul(item)} 기본보다 ${traitDim[2] > 0 ? '높이' : '낮추'}자는 개선안입니다.`;
  else if (kind === 'removed') headline = `${scope}에서 ${productName(r.productId)}${josaEul(productName(r.productId))} 제안 상품에서 빼자는 개선안입니다.`;
  else if (kind === 'market') headline = tag
    ? `${marketName(r.when?.market)} 국면에서 '${ASSET_VIEWS[tag] || tag}' 자산을 AI PB보다 ${marketDir > 0 ? '유리하게' : '불리하게'} 보자는 개선안입니다.`
    : `${marketName(r.when?.market)} 국면 전체를 AI PB보다 ${marketDir > 0 ? '낙관적으로' : '신중하게'} 보자는 개선안입니다.`;
  else if (kind === 'trigger') headline = `${scope}${scope ? josaEul(scope) : ''} PB에게 지금보다 일찍 알리자는 개선안입니다.`;
  else if (kind === 'redo') headline = `${scope}의 AI 제안을 다시 설계해야 한다는 요청입니다. PB들이 제안이 맞지 않다고 했지만 무엇으로 바꿀지는 의견이 모이지 않았습니다.`;
  else headline = `PB 의견에서 나온 원칙을 회사 기준에 참고 항목으로 추가하자는 개선안입니다.`;

  // 의견 분포, 일치·충돌 요약, 입장별 그룹
  const counted = vals.filter((x) => x.v);
  const n = counted.length;
  const pbCount = new Set(fbs.map((f) => f.pbId)).size;
  let support = [];
  let other = [];
  let supportTitle = '바꾸자는 의견';
  let otherTitle = '유지·다른 의견';
  if (kind === 'redo') {
    support = vals.filter((x) => isRejecter(x.f));
    other = vals.filter((x) => !isRejecter(x.f));
    supportTitle = '제안이 맞지 않다는 의견';
    otherTitle = '지금 제안이 괜찮다는 의견';
  } else if (kind === 'pb_dissent') {
    support = counted.filter((x) => x.f.pbId === c.pbId);
    other = counted.filter((x) => x.f.pbId !== c.pbId);
    supportTitle = `${c.pbName || '본인'} 의견`;
    otherTitle = '동료 PB 의견';
  } else if (kind === 'pb_lean') {
    support = counted.filter((x) => x.v === proposed);
    other = counted.filter((x) => x.v !== proposed);
    supportTitle = `${c.pbName || '본인'} 선호 선택`;
    otherTitle = '함께 남긴 다른 선택';
  } else if (kind === 'theme') {
    support = counted.filter((x) => x.v === proposed);
    other = counted.filter((x) => x.v !== proposed);
    supportTitle = '개선 요청 중 언급';
    otherTitle = '현 제안 수용 중 언급';
  } else if (proposed) {
    support = counted.filter((x) => x.v === proposed);
    other = counted.filter((x) => x.v !== proposed);
  } else {
    other = counted;
  }

  const pct = n ? Math.round((support.length / n) * 100) : 0;
  let level = null;
  if (kind === 'redo') level = 'split';
  else if (kind === 'pb_dissent' || kind === 'pb_lean') level = 'personal';
  else if (kind === 'theme' && n) level = pct >= 75 ? 'strong' : pct > 50 ? 'majority' : 'split';
  else if (proposed && n) level = pct >= 75 ? 'strong' : pct > 50 ? 'majority' : 'split';

  const unitWord = (n && n === pbCount) || ['market', 'threshold', 'conflict', 'redo', 'pb_dissent'].includes(kind) ? '명' : '건';
  const countPrefix = unitWord === '명' ? `PB ${n}명` : `평가 ${n}건`;

  // '왜(Why)' 원인 추출 (규칙 기반 도메인 이유 사전)
  const supWhy = extractReasons(support, (x) => x.cmt);
  const othWhy = extractReasons(other, (x) => x.cmt);
  const sharedKeys = supWhy.themes.filter((t) => othWhy.themes.some((o) => o.key === t.key)).map((t) => t.label);
  const reasonBrief = {
    supportWhy: supWhy.summary,
    otherWhy: othWhy.summary,
    sharedPoint: sharedKeys[0] || '',
    lowInfoCount: supWhy.lowInfo,
  };

  let summary = '';
  let agreeNote = '';
  const conflictParts = [];
  const evs = c.evidence?.summary || '';

  if (kind === 'redo') {
    const alt = tally(support.filter((x) => x.f.preferredAction && x.f.preferredAction !== x.f.baselineAction).map((x) => friendlyAction(x.f.preferredAction)));
    const noAlt = support.filter((x) => !x.f.preferredAction || x.f.preferredAction === x.f.baselineAction).length;
    summary = `이 사례를 평가한 PB ${n}명 중 ${support.length}명(${pct}%)이 AI 제안('${baseAiFriendly || '-'}')이 맞지 않다고 평가했습니다.`
      + (alt.length ? ` 대신 고른 방식은 ${alt.map(([l, k]) => `'${l}' ${k}명`).join(', ')}${noAlt ? `, 대안 없음 ${noAlt}명` : ''}${alt.length > 1 ? '으로 갈렸습니다' : '뿐이라 자동 변경 근거가 부족합니다'}.` : ' 대신할 방식은 고르지 않았습니다.')
      + (other.length ? ` 나머지 ${other.length}명은 지금 제안이 괜찮다고 봤습니다.` : '');
    agreeNote = supWhy.summary ? `부적합 ${support.length}/${n}명 주요 사유: ${supWhy.summary}` : `PB ${n}명 중 ${support.length}명이 현재 제안이 맞지 않는다고 봤습니다.`;
    conflictParts.push(alt.length > 1
      ? `대안이 ${alt.map(([l, k]) => `'${l}' ${k}명`).join(', ')}으로 갈려 자동 규칙으로 바꿀 수 없습니다.`
      : '대신할 구체적 대안이 하나로 모이지 않았습니다.');
    if (other.length) {
      const accScores = other.map((x) => avgOf(x.f.scores)).filter((v) => v != null);
      const accAvg = accScores.length ? (accScores.reduce((a, b) => a + b, 0) / accScores.length).toFixed(1) : null;
      conflictParts.push(`나머지 ${other.length}명(${joinPbs(other.map((x) => x.f.pbName))})은 지금 제안이 괜찮다고 평가${accAvg ? `(평균 ${accAvg}점)` : ''}해 의견이 갈립니다.`);
    }
  } else if (kind === 'pb_dissent') {
    const peerList = other.filter((x) => x.v !== '안 맞음 (대안 없음)');
    const peerTop = tally(peerList.map((x) => x.v))[0];
    const propWord = proposed || '-';
    summary = peerTop
      ? `동료 ${peerTop[1]}명은 '${peerTop[0]}' 쪽이나, ${c.pbName || ''} PB는 '${propWord}'${josaEul(propWord)} 선호했습니다.`
      : `${c.pbName || ''} PB는 '${propWord}'${josaEul(propWord)} 선호했습니다.`;
    agreeNote = supWhy.summary || `${c.pbName || ''} PB는 '${propWord}' 방식을 선호합니다.`;
    if (peerTop) {
      conflictParts.push(`동료 PB(${joinPbs(peerList.filter((x) => x.v === peerTop[0]).map((x) => x.f.pbName))})는 '${peerTop[0]}'${josaEul(peerTop[0])} 선택했습니다.`);
    }
  } else if (kind === 'pb_lean') {
    const pbs = [...new Set(fbs.map((f) => f.pbName))];
    summary = `${c.pbName || joinPbs(pbs)} PB가 의견이 갈린 안건 ${n}건 중 ${support.length}건(${pct}%)에서 '${proposed || '-'}'${josaEul(proposed || '것')} 선택했습니다.`;
    agreeNote = supWhy.summary || summary;
  } else if (kind === 'theme') {
    const pbs = [...new Set(fbs.map((f) => f.pbName))];
    summary = `PB ${pbs.length}명이 사례 ${caseIds.length}건에서 총 ${n}회 언급했습니다 (개선 요청 중 언급 ${support.length}건 · 현 제안 수용 중 언급 ${other.length}건).`;
    agreeNote = supWhy.summary || `PB ${pbs.length}명(${joinPbs(pbs)})이 공통으로 이 원칙을 언급했습니다.`;
    if (other.length && support.length) {
      conflictParts.push(`공통 키워드로 묶인 의견 중 현재 제안에 동의하며 언급한 평가 ${other.length}건도 함께 포함되어 있습니다.`);
    } else if (other.length && !support.length) {
      conflictParts.push(`관련 언급 ${other.length}건이 모두 현재 제안에 동의하며 언급한 평가입니다.`);
    }
  } else if (kind === 'market_rule') {
    const pbs = c.evidence?.pbs || [...new Set(fbs.map((f) => f.pbName))];
    summary = `PB ${pbs.length}명(${joinPbs(pbs)})이 동일한 시황 규칙을 등록했습니다.${r.reason ? ` 이유: "${r.reason}"` : ''}`;
    agreeNote = summary;
    const sameTopic = marketRules.filter((x) => !(r.marketRuleIds || []).includes(x.id) && x.indicator === r.indicator && String(x.product || '').toLowerCase() === String(r.product || '').toLowerCase() && x.text !== c.text);
    if (sameTopic.length) conflictParts.push(`같은 지표·상품의 다른 시황 규칙 ${sameTopic.length}건과 중복·충돌 확인이 필요합니다.`);
  } else if (!proposed) {
    const pbs = [...new Set(fbs.map((f) => f.pbName))];
    summary = evs === '평가서에 직접 입력' && pbs.length === 1 ? `${pbs[0]} PB가 평가서의 '일반 원칙' 칸에 직접 적은 내용입니다.`
      : fbs.length ? `PB ${pbs.length}명의 평가 ${fbs.length}건에서 나온 의견입니다.` : evs;
    agreeNote = summary;
  } else {
    const rest = votes.filter(([l]) => l !== proposed);
    const keepTag = (l, tagText) => (l === ai && !/유지|동의|괜찮|됨/.test(l) ? `(${tagText})` : '');
    summary = `${countPrefix} 중 ${support.length}${unitWord}(${pct}%)이 개선안과 같은 쪽('${proposed}')${josaEul('쪽')} 택했습니다.`
      + (ai && ai !== proposed && !/유지|동의|괜찮|됨/.test(ai) ? ` 지금 AI 제안은 '${ai}'입니다.` : '')
      + (rest.length === 1 ? ` 나머지 ${other.length}${unitWord}은 '${rest[0][0]}'${keepTag(rest[0][0], '지금 AI 제안 유지')}입니다.` : rest.length ? ` 나머지 ${other.length}${unitWord}은 ${rest.map(([l, k]) => `'${l}'${keepTag(l, '지금 AI 제안 유지')} ${k}${unitWord}`).join(', ')}으로 나뉩니다.` : ' 다른 의견은 없습니다.')
      + { strong: ' 의견이 한쪽으로 모였습니다.', majority: ' 과반이지만 다른 의견도 적지 않습니다.', split: ' 의견이 갈려 다수 의견이라고 보기 어렵습니다.' }[level];

    agreeNote = `${countPrefix} 중 ${support.length}${unitWord}(${pct}%, ${joinPbs(support.map((x) => x.f.pbName))})이 '${proposed}' 방향으로 일치했습니다.`;
    if (kind === 'threshold' && param) {
      const nums = support.map((x) => x.f.thresholdViews?.[r.param]?.value).filter((v) => v != null).sort((a, b) => a - b);
      if (nums.length) {
        agreeNote += ` 제시값은 ${nums.map((v) => `${v}${param.unit}`).join(', ')}이며 중앙값 ${r.value}${param.unit}${josaEul(param.unit)} 채택했습니다.`;
        if (new Set(nums).size > 1) conflictParts.push(`조정 방향은 일치하지만 제시 수치는 ${nums[0]}${param.unit}~${nums.at(-1)}${param.unit} 사이로 차이가 있습니다.`);
      }
    }
    if (rest.length) {
      conflictParts.push(`반면 ${rest.map(([l, k]) => {
        const pbs = counted.filter((x) => x.v === l).map((x) => x.f.pbName);
        return `'${l}'${keepTag(l, '기존 AI 유지')} ${k}${unitWord}(${joinPbs(pbs, 3)})`;
      }).join(', ')} 의견이 남아 있습니다.`);
    }
  }

  // 같은 평가에서 함께 고른 다른 항목
  const focusPoint = { action: 'action', execution: 'execution', timing: 'timing', trigger: 'trigger', redo: 'action', pb_dissent: 'action' }[kind];
  const others = caseIds.length > 1 ? [] : SIDE_DIMS.filter(([k]) => k !== focusPoint).map(([k, label]) => {
    const t = tally(fbs.map((f) => (k === 'action' ? friendlyAction(f.preferredAction) : k === 'execution' ? friendlyMode(f.execution) : k === 'timing' ? TIMINGS[f.timing] : TRIGGER_VIEWS[f.triggerView])));
    const tot = t.reduce((s, [, x]) => s + x, 0);
    if (!tot || fbs.length < 2) return null;
    const share = t[0][1] / tot;
    return { label, votes: t.map(([l, x]) => ({ label: l, n: x })), state: t.length === 1 ? 'same' : share >= 0.7 ? 'mostly' : 'split' };
  }).filter(Boolean);

  for (const o of others.filter((x) => x.state === 'split')) {
    conflictParts.push(`같은 사례의 '${o.label}'에서는 의견이 갈립니다(${o.votes.map((v) => `'${v.label}' ${v.n}`).join(' · ')}).`);
  }
  const hasConflict = conflictParts.length > 0 || level === 'split';
  const conflictNote = conflictParts.length ? conflictParts.join(' ') : '이견이나 기존 기준과의 충돌이 없습니다.';

  // 카드 본문용 보충 메모 (중복 없이 핵심 1줄만)
  const notes = [];
  if (kind === 'threshold' && param) {
    const nums = support.map((x) => x.f.thresholdViews?.[r.param]?.value).filter((v) => v != null).sort((a, b) => a - b);
    if (nums.length) notes.push(`조정 찬성 ${nums.length}명 제시값: ${nums.map((v) => `${v}${param.unit}`).join(', ')} → 중앙값 ${r.value}${param.unit}${new Set(nums).size > 1 ? ` (범위 ${nums[0]}${param.unit}~${nums.at(-1)}${param.unit})` : ''}`);
    else notes.push(`PB 제시 수치 미기재 → 방향 기준 기본 조정값(${r.value}${param.unit}) 적용`);
  } else if (kind === 'trait' && traitDim) {
    notes.push(`조정 폭: 기본 50 → ${50 + traitDim[2]} (${traitDim[2] > 0 ? '+' : ''}${traitDim[2]}p)`);
  } else if (kind === 'redo') {
    const rejAvg = avgOf(support.map((x) => avgOf(x.f.scores)).filter((v) => v != null));
    const accAvg = avgOf(other.map((x) => avgOf(x.f.scores)).filter((v) => v != null));
    notes.push(`부적합 ${support.length}/${n}명${rejAvg != null ? `(평균 ${rejAvg.toFixed(1)}점)` : ''}${supWhy.lowInfo ? ` · 단답 ${supWhy.lowInfo}건 포함` : ''}${other.length ? ` · 지금 제안 괜찮음 ${other.length}명${accAvg != null ? `(평균 ${accAvg.toFixed(1)}점)` : ''}` : ''}`);
  } else if (kind === 'theme' && other.length) {
    notes.push(`공통 키워드로 묶인 의견 중 현재 제안에 동의한 평가 ${other.length}건이 함께 포함되어 있습니다. 아래 원문을 확인해 주세요.`);
  } else if (kind === 'pb_dissent' && reasonBrief.sharedPoint) {
    notes.push(`다만 '${reasonBrief.sharedPoint}' 원칙에는 동료 PB와도 의견이 같습니다.`);
  } else if (kind === 'pb_text' && caseIds.length === 1) {
    // 같은 사례의 동료 PB 코멘트와 공통 사유가 겹치는지 교차 확인
    const peers = latestOfCase(caseIds[0]).filter((f) => f.pbId !== c.pbId);
    const myThemes = extractReasons([{ f: { pbName: c.pbName }, cmt: c.text }], (x) => x.cmt).themes;
    for (const mt of myThemes) {
      const pat = REASON_PATTERNS.find((p) => p.key === mt.key);
      const hits = pat ? peers.filter((p) => hitPattern(pat, `${p.comment || ''} ${p.principle || ''}`)) : [];
      if (hits.length >= 2) {
        notes.push(`같은 사례의 동료 PB ${hits.length}명(${joinPbs(hits.map((p) => p.pbName))})도 '${mt.label}'${josaEul(mt.label)} 함께 언급해 공통 기준 후보로 검토할 수 있습니다.`);
        break;
      }
    }
  } else if (kind === 'market_rule') {
    const sameTopic = marketRules.filter((x) => !(r.marketRuleIds || []).includes(x.id) && x.indicator === r.indicator && String(x.product || '').toLowerCase() === String(r.product || '').toLowerCase() && x.text !== c.text);
    if (sameTopic.length) notes.push(`같은 지표·상품의 다른 시황 규칙 ${sameTopic.length}건과 중복·충돌 확인 필요`);
  }

  // 시장 판단 카드에는 AI의 기존 시장 판단 기준점 + 대상 자산 스탠스 제공
  const mObj = kind === 'market' && r?.when?.market ? marketObj(r.when.market) : null;
  const tiltDesc = (v) => (v >= 0.4 ? '긍정' : v > 0 ? '소폭 긍정' : v <= -0.4 ? '신중' : v < 0 ? '소폭 신중' : '중립');
  const tagTiltVal = tag && mObj?.tilts ? (mObj.tilts[tag] ?? 0) : null;
  const marketBaseline = mObj ? {
    name: mObj.name,
    summary: mObj.summary || '',
    aiSummary: mObj.aiView?.summary || '',
    aiPoints: (mObj.aiView?.points || []).slice(0, 2),
    tagLabel: tag ? (ASSET_VIEWS[tag] || tag) : '',
    tagTilt: tagTiltVal,
    tagTiltText: tagTiltVal != null ? `${tiltDesc(tagTiltVal)} (${tagTiltVal})` : '',
  } : null;

  // 현재 항목 핵심 값 (변경 비교 영역과 연동)
  let currentFocus = '';
  if (kind === 'threshold' && param) currentFocus = `${item} ${param.value}${param.unit}`;
  else if (kind === 'conflict' && ai) currentFocus = ai;
  else if (kind === 'trait' && traitDim) currentFocus = `${item} 기본 50`;
  else if (kind === 'execution' && ai) currentFocus = `처리 방식: '${ai}'`;
  else if (kind === 'timing' && ai) currentFocus = `연락 시점: '${ai}'`;
  else if (kind === 'action' && baseAiFriendly) currentFocus = `응대 방식: '${baseAiFriendly}'`;
  else if (kind === 'market' && marketBaseline) {
    currentFocus = marketBaseline.tagLabel
      ? `'${marketBaseline.tagLabel}' 현재 AI 전망: ${marketBaseline.tagTiltText}`
      : `'${marketBaseline.name}' 현재 AI 국면 판단 유지`;
  }

  const caseAi = {};
  for (const id of caseIds.slice(0, 4)) {
    const sf = fbs.find((f) => f.caseId === id) || [...raw.values()].find((f) => f.caseId === id);
    if (!sf) continue;
    const parts = [];
    if (sf.baselineAction) parts.push(friendlyAction(sf.baselineAction));
    if (sf.baselineMeta?.mode) parts.push(friendlyMode(sf.baselineMeta.mode));
    if (sf.baselineMeta?.timing) parts.push(TIMINGS[sf.baselineMeta.timing] || sf.baselineMeta.timing);
    if (parts.length) caseAi[id] = parts.join(' · ');
  }

  const scopeWide = c.layer !== 'pb' && (global || (!r && kind !== 'redo') || !!(r?.when?.detector || r?.when?.clientType || r?.when?.marketType || (r?.when?.market && !r?.when?.client)) || kind === 'market_rule');

  // 성격별 배지 & 결정 버튼 문구 & 5대 영역 라벨
  const impCount = c.impact?.affectedCount || 0;
  const effectTag = kind === 'redo' ? '재설계 요청'
    : c.layer === 'pb' ? (c.rule ? '개인 규칙 반영' : '개인 참고 원칙')
      : !r ? '참고 원칙'
        : impCount > 0 ? `제안서 변경 ${impCount}건`
          : '향후 기준 변경';
  const ctaLabel = kind === 'redo' ? '재설계 대상으로 접수'
    : c.layer === 'pb' ? '개인 설정 기록'
      : !r ? '참고 원칙 등록'
        : '승인·정책 반영';
  const footerHint = kind === 'redo' ? '접수 시 기존 제안서는 유지되며, AI 제안 재설계 목록에 기록됩니다.'
    : c.layer === 'pb' ? `승인 시 ${c.pbName || '해당'} PB 개인 제안에만 반영되며, 회사 공통 기준은 유지됩니다.`
      : !r ? '승인 시 AI 제안서 작성 시 참고할 회사 공통 원칙으로 등록됩니다.'
        : impCount > 0 ? '승인 시 회사정책에 규칙이 반영되어 위 사례의 제안서가 바로 바뀝니다.'
          : '승인 시 회사정책에 기준이 반영되어 향후 조건이 맞을 때 자동 적용됩니다.';
  const zone1Title = kind === 'market' ? '1. 시장 상황' : kind === 'theme' ? '1. 나온 사례' : '1. 안건 상황';
  const zone2Title = kind === 'market' ? '2. 현재 AI 시장 판단' : (kind === 'theme' || kind === 'pb_text' || kind === 'pb_lean') ? '2. 현재 기준 상태' : '2. 현재 AI 제안';
  const rawTrace = r?.param || r?.conflict || (caseIds.length === 1 ? caseIds[0] : '');
  const traceCode = rawTrace && !rawTrace.includes(':') ? rawTrace : '';

  // 다건 사례의 고객 분포 요약(단일 고객 편향 등을 1. 안건 상황에서 즉시 인지)
  let clientSummary = '';
  if (caseIds.length >= 2) {
    const names = [...new Set(caseIds.map((id) => caseInfo[id]?.clientName).filter(Boolean))];
    if (names.length === 1) clientSummary = `사례 ${caseIds.length}건 · 동일 고객(${names[0]})`;
    else if (names.length > 1) clientSummary = `사례 ${caseIds.length}건 · 고객 ${names.length}명`;
    else clientSummary = `관련 사례 ${caseIds.length}건`;
  }

  const row = (x) => ({
    id: x.f.id, pbName: x.f.pbName, caseId: x.f.caseId, value: x.v, detail: x.detail || '',
    score: avgOf(x.f.scores) == null ? null : Math.round(avgOf(x.f.scores) * 10) / 10,
    comment: x.cmt || '', createdAt: x.f.createdAt,
    lowInfo: !!x.cmt && LOW_INFO_RE.test(String(x.cmt).trim()),
  });
  const bySubstance = (a, b) => (a.lowInfo === b.lowInfo ? (b.comment ? 1 : 0) - (a.comment ? 1 : 0) : a.lowInfo ? 1 : -1);
  const supportRows = support.map(row).sort(bySubstance);
  const otherRows = other.map(row).sort(bySubstance);
  const noValRows = vals.filter((x) => !x.v).map(row).sort(bySubstance);

  const voteList = [...votes]
    .sort((a, b) => (b[0] === proposed) - (a[0] === proposed) || b[1] - a[1])
    .map(([l, k]) => ({
      label: l, n: k, pct: n ? Math.round((k / n) * 100) : 0, unit: unitWord,
      proposed: l === proposed, ai: l === ai, peerMajor: kind === 'pb_dissent' && l === peerMajor,
      pbs: [...new Set(counted.filter((x) => x.v === l).map((x) => x.f.pbName))],
    }));
  if (ai && ['action', 'execution', 'timing'].includes(kind) && !voteList.some((v) => v.label === ai)) {
    voteList.push({ label: ai, n: 0, pct: 0, unit: unitWord, proposed: false, ai: true, peerMajor: false, pbs: [] });
  }

  return {
    kind, item, itemDesc, cardTitle, effectTag, ctaLabel, footerHint, zone1Title, zone2Title, clientSummary, traceCode, currentFocus, marketBaseline,
    scope, scopeWide, global, caseIds, caseAi, headline, summary, agreeNote, conflictNote, hasConflict, reasonBrief, notes, pbCount, level, ai, proposed,
    supportTitle, otherTitle, votes: voteList,
    support: supportRows, other: otherRows, noValue: noValRows, others,
  };
}

export function registerV2(ctx) {
  const { route, db, HttpError, caseOf, caseScene, sessionView, getSession, normalize, draftFor, openSessionRow, chatTurn, products, markets, clients, caseData, paramTable = [], canSeeAnswers, isArchived, readJson, learnFromPbFeedback, retrieveMemories, polishProposal, llmEnabled } = ctx;
  migrateV2(db);
  const STRIP = (() => {
    try {
      return readJson('case_strip.json');
    } catch {
      return {};
    }
  })();

  const shortOf = (c) => CLIENT_LABELS[c.id]?.short || c.tagline || '';
  const roleOf = (c) => CLIENT_LABELS[c.id]?.role || c.profile?.job || '';
  const isDone = (pbId, caseId) => !!db.prepare('SELECT 1 FROM feedback WHERE pb_id=? AND case_id=?').get(pbId, caseId);
  const draftOf = (pbId, caseId) => parse(db.prepare('SELECT data FROM drafts WHERE pb_id=? AND case_id=?').get(pbId, caseId)?.data, null);
  const responderCount = (caseId) => db.prepare('SELECT COUNT(DISTINCT pb_id) AS n FROM feedback WHERE case_id=?').get(caseId).n;
  const latestPerPb = (list) => [...new Map(list.map((f) => [f.pbId, f])).values()];

  // 우선순위 투표 집계. 같은 PB가 다시 평가했으면 마지막 표만 센다.
  const priorityVotes = (caseId) => {
    const rows = db.prepare(`SELECT priority, COUNT(*) AS n FROM feedback WHERE case_id=? AND priority!='' AND id IN (SELECT MAX(id) FROM feedback WHERE case_id=? AND priority!='' GROUP BY pb_id) GROUP BY priority`).all(caseId, caseId);
    const out = { 상: 0, 중: 0, 하: 0 };
    for (const r of rows) out[r.priority] = r.n;
    return out;
  };

  const ruleRow = (r) => ({
    id: r.id, indicator: r.indicator, threshold: r.threshold, direction: r.direction, product: r.product, action: r.action, reason: r.reason,
    text: r.text, status: r.status, authorId: r.author_id, authorName: r.author_name, agendaId: r.agenda_id, createdAt: r.created_at,
  });

  const caseClientLabel = (k, cs, ms) => {
    if (k.clientId) {
      const c = cs.find((x) => x.id === k.clientId);
      return c ? `${c.name} · ${shortOf(c)}` : '';
    }
    if (k.targets?.length) return `대상 고객 ${k.targets.length}명`;
    return k.marketId ? ms.find((m) => m.id === k.marketId)?.name || '' : '';
  };

  // ---------- 화면 1: 평가할 안건 ----------
  route('GET', '/api/v2/board', ({ me }) => {
    const cs = clients();
    const ms = markets();
    const done = new Set(db.prepare('SELECT DISTINCT case_id FROM feedback WHERE pb_id=?').all(me.id).map((r) => r.case_id));
    const drafts = new Set(db.prepare('SELECT case_id FROM drafts WHERE pb_id=?').all(me.id).map((r) => r.case_id));
    const groups = {};
    for (const f of allFeedback(db)) (groups[f.caseId] ||= []).push(f);
    const pbCount = (id) => new Set((groups[id] || []).map((f) => f.pbId)).size;
    const cases = caseData.map((k) => {
      const isMine = done.has(k.id);
      const sum = isMine && groups[k.id] ? summarizeScenario(groups[k.id]) : null;
      return {
        id: k.id, title: k.title, desc: k.trigger, category: k.category, categoryLabel: CATEGORIES[k.category], nature: k.nature, natureLabel: NATURES[k.nature],
        ruleIds: k.ruleIds, client: caseClientLabel(k, cs, ms), priority: !!k.featured, drafting: !isMine && drafts.has(k.id),
        status: isMine ? 'done' : 'todo', responders: pbCount(k.id), agree: sum ? Math.round(sum.consensus * 100) : null,
      };
    });
    const archived = db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE case_id LIKE '%:%'`).get().n;
    return term({ me: { name: me.name, isAdmin: !!me.is_admin }, categories: Object.fromEntries(Object.entries(CATEGORIES).filter(([c]) => c !== 'Z')), cases, archive: { scenarios: ms.length * cs.length, feedback: archived } });
  });

  // ---------- 화면 2: 안건 검토 ----------
  const strip = (k, view) => {
    const c = view.client;
    const facts = [...(STRIP[k.id] || [])];
    if (c && facts.length < 3) {
      const ev = (c.events || []).find((e) => e.type !== 'past');
      if (ev) facts.push(['이벤트', `${ev.when} ${ev.title}`]);
    }
    if (c) {
      const age = c.profile?.age ? `${c.profile.age}세` : c.profile?.ageHint || '';
      return { name: `${c.name} 고객`, desc: [[age, roleOf(c)].filter(Boolean).join(' '), c.riskLabel].filter(Boolean).join(' · '), facts };
    }
    return { name: view.targets?.length ? `대상 고객 ${view.targets.length}명` : '시장 안건', desc: view.market ? view.market.name : '', facts };
  };

  const reviewView = (me, row) => {
    const view = sessionView(row);
    const k = caseOf(row.case_id);
    const fbRow = db.prepare('SELECT * FROM feedback WHERE session_id=?').get(row.id);
    const submitted = row.status === 'submitted';
    const draft = submitted ? null : draftOf(me.id, view.caseId);
    const msgs = db.prepare('SELECT role, text, meta, created_at FROM messages WHERE session_id=? ORDER BY id').all(row.id);
    const revisions = msgs.filter((m) => m.role === 'ai' && parse(m.meta, {}).revised).length;
    const reviseLog = submitted ? msgs.filter((m) => m.role !== 'system' && m.created_at >= row.submitted_at).map((m) => ({ who: m.role === 'pb' ? 'me' : 'ai', text: m.text })) : [];
    const v2 = parse(fbRow?.v2, {});
    const pbVer = G.latest(db, 'pb', me.id);
    return term({
      session: { id: view.id, status: view.status, caseId: view.caseId, case: view.case, market: view.market, client: view.client, targets: view.targets, baseline: view.baseline, proposal: view.proposal, companyVersion: view.companyVersion },
      status: submitted || isDone(me.id, view.caseId) ? 'done' : isFilled(draft) ? 'draft' : 'todo',
      draft,
      submittedForm: submitted ? v2.form || null : null,
      strip: strip(k, view),
      responders: responderCount(view.caseId),
      revision: revisions + 1,
      reviseLog,
      showMarketRules: MARKET_RULES_SCOPE() === 'all' || !!k.marketId,
      pbProfile: { version: pbVer?.version || null, count: pbVer?.items?.length || 0 },
    });
  };

  route('POST', '/api/v2/review', async ({ me, body }) => {
    const caseId = String(body.caseId || '');
    // 이미 제출한 안건은 제출한 세션을 연다. 안건을 열어도 평가 상태는 바뀌지 않는다.
    const row = await openSessionRow(me, caseId, false);
    return reviewView(me, row);
  });

  // 내 PB 취향 적용 미리보기: 1차 기준안과 세션 스냅샷을 바꾸지 않고, 개인 기준·교정 기억이 반영된 참고 제안서를 생성한다.
  route('POST', '/api/v2/review/preview', async ({ me, body }) => {
    const k = caseOf(String(body.caseId || ''));
    const { market: m, client: c } = caseScene(k);
    const pbVer = G.latest(db, 'pb', me.id);
    const rules = G.effectiveRules(db, me.id);
    const bias = G.traitBias(rules);
    const memories = retrieveMemories(db, { layer: 'both', pbId: me.id, kase: k, market: m, client: c, limit: 5 });
    const draft = draftFor(k, { rules, traits: { activity: 50 + bias.activity, boldness: 50 + bias.boldness } });
    const proposal = await polishProposal(draft, { market: m, client: c, rules, memories });
    const appliedPbRules = (proposal.citations || []).filter((x) => x.layer === 'pb');
    const appliedMemories = memories.filter((x) => x.layer === 'pb').map((x) => x.lesson);
    return term({
      proposal: normalize(proposal, k),
      pbVersion: pbVer?.version || null,
      pbItemCount: pbVer?.items?.length || 0,
      appliedPbRules,
      appliedMemories,
    });
  });

  route('POST', '/api/v2/drafts/:caseId', ({ me, params, body }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (isDone(me.id, k.id)) return { drafting: false, done: true };
    const data = body.data;
    if (!isFilled(data)) {
      db.prepare('DELETE FROM drafts WHERE pb_id=? AND case_id=?').run(me.id, k.id);
      return { drafting: false };
    }
    const json = JSON.stringify(data);
    if (json.length > 60000) throw new HttpError(413, '임시 저장 내용이 너무 깁니다');
    db.prepare('INSERT OR REPLACE INTO drafts (pb_id, case_id, data, updated_at) VALUES (?,?,?,?)').run(me.id, k.id, json, now());
    return { drafting: true };
  });

  const readRules = (raw) => {
    const list = Array.isArray(raw) ? raw.slice(0, 20) : [];
    return list.map((r) => {
      const rule = {
        indicator: String(r?.indicator || ''), threshold: String(r?.threshold || '').trim().slice(0, 20), direction: String(r?.direction || ''),
        product: String(r?.product || '').trim().slice(0, 100), action: String(r?.action || ''), reason: String(r?.reason || '').trim().slice(0, 300),
      };
      if (!RULE_INDICATORS.includes(rule.indicator) || !RULE_DIRECTIONS.includes(rule.direction) || !RULE_ACTIONS.includes(rule.action) || !rule.product) {
        throw new HttpError(400, '시황 규칙의 시황·움직임·상품·할 일을 모두 입력하십시오');
      }
      return { ...rule, text: ruleText(rule) };
    });
  };

  route('POST', '/api/v2/sessions/:id/submit', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 제출할 수 있습니다');
    const k = caseOf(s.case_id);
    const baseline = normalize(parse(s.baseline), k);
    const final = normalize(parse(s.current), k);
    if (!PRIORITIES.includes(body.priority)) throw new HttpError(400, '안건 우선순위를 선택하십시오');
    if (!TRIGGER_VIEWS[body.triggerView]) throw new HttpError(400, '알림 시점 평가를 선택하십시오');
    const thresholdViews = {};
    for (const t of baseline.situation?.thresholds || []) {
      const v = body.thresholdViews?.[t.id];
      if (!v || v.dir == null) throw new HttpError(400, `${t.id} ${t.label} 수치 평가를 선택하십시오`);
      const dir = Math.sign(Number(v.dir) || 0);
      let value = null;
      if (dir) {
        value = Number(String(v.value ?? '').replace(/[,\s]/g, ''));
        if (String(v.value ?? '').trim() === '' || !Number.isFinite(value)) throw new HttpError(400, `${t.label} 제안값을 숫자로 입력하십시오`);
      }
      thresholdViews[t.id] = { dir, value };
    }
    const scores = {};
    for (const item of V2_SCORE_ITEMS) {
      const v = Number(body.scores?.[item.id]);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 별점을 선택하십시오`);
      scores[item.id] = v;
    }
    const comment = String(body.comment || '').trim().slice(0, 2000);
    if (!comment) throw new HttpError(400, '평가 근거를 입력하십시오');
    const rules = readRules(body.marketRules);
    // 3번(내가 제안한다면)은 선택 항목이다. 고르지 않으면 AI PB의 선택에 동의한 것으로 기록하고, 고른 적이 있는지 따로 남긴다.
    const proposalAnswered = { action: !!ACTIONS[body.preferredAction], execution: !!EXECUTION_MODES[body.execution], timing: !!TIMINGS[body.timing] };
    const preferredAction = ACTIONS[body.preferredAction] ? body.preferredAction : baseline.action;
    const execution = EXECUTION_MODES[body.execution] ? body.execution : baseline.mode || 'confirm';
    const timing = TIMINGS[body.timing] ? body.timing : baseline.timing || 'week';
    const ad = Math.max(-2, Math.min(2, Math.trunc(Number(body.activityDelta) || 0)));
    const bd = Math.max(-2, Math.min(2, Math.trunc(Number(body.boldnessDelta) || 0)));
    const known = new Map([...baseline.components, ...final.components].map((x) => [x.id, x]));
    const rejectedIds = [...new Set(Array.isArray(body.rejected) ? body.rejected : [])].filter((id) => known.has(id));
    const componentsView = { rejected: rejectedIds.map((id) => known.get(id)), missing: String(body.missing || '').trim().slice(0, 500) };
    const removed = rejectedIds.filter((id) => id.startsWith('item:')).map((id) => id.slice(5));
    const form = body.form && typeof body.form === 'object' && JSON.stringify(body.form).length < 60000 ? body.form : null;
    const v2 = { version: 2, priority: body.priority, scores, proposalAnswered, form };
    const baselineMeta = { mode: baseline.mode, timing: baseline.timing, detector: k.detector || null };
    const ts = now();
    db.exec('BEGIN');
    try {
      const r = db.prepare(`INSERT INTO feedback (session_id, pb_id, market_id, client_id, case_id, company_version, baseline_action, final_action, preferred_action, scores, activity_delta, boldness_delta, removed, added, comment, principle, market_view, trigger_view, threshold_views, components, conflict_choice, execution, timing, baseline_meta, priority, v2, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(s.id, s.pb_id, s.market_id, s.client_id, k.id, s.company_version, baseline.action, final.action, preferredAction, JSON.stringify(scores), ad, bd, JSON.stringify(removed), '[]', comment,
        String(body.principle || '').trim().slice(0, 500), JSON.stringify({ stance: 0, up: [], down: [], reason: '' }), body.triggerView, JSON.stringify(thresholdViews), JSON.stringify(componentsView), '{}', execution, timing, JSON.stringify(baselineMeta), body.priority, JSON.stringify(v2), ts);
      const insertRule = db.prepare('INSERT INTO market_rules (indicator, threshold, direction, product, action, reason, text, status, author_id, agenda_id, feedback_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const rule of rules) insertRule.run(rule.indicator, rule.threshold, rule.direction, rule.product, rule.action, rule.reason, rule.text, '후보', me.id, k.id, r.lastInsertRowid, ts);
      db.prepare(`UPDATE sessions SET status='submitted', submitted_at=? WHERE id=?`).run(ts, s.id);
      db.prepare('DELETE FROM drafts WHERE pb_id=? AND case_id=?').run(me.id, k.id);
      db.exec('COMMIT');
      let autoLearned = [];
      if (llmEnabled()) {
        const { market: m, client: c } = caseScene(k);
        const fbSaved = allFeedback(db, 'WHERE f.id=?', Number(r.lastInsertRowid))[0];
        const msgs = db.prepare(`SELECT role, text FROM messages WHERE session_id=? AND role!='system' ORDER BY id`).all(s.id);
        const learned = await learnFromPbFeedback({
          db, pbId: me.id, pbName: me.name, kase: k, market: m, client: c,
          baseline, finalProposal: final, feedback: fbSaved, messages: msgs, products, trigger: 'submit',
        });
        autoLearned = learned.learned || [];
      }
      return term({ ok: true, status: 'done', feedbackId: Number(r.lastInsertRowid), rules: rules.length, autoLearned });
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  // 평가를 제출한 뒤에만 AI와 대화하며 제안서를 고친다. 고친 제안은 세션의 최종안(정답 데이터)으로 남는다.
  route('POST', '/api/v2/sessions/:id/revise', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 고칠 수 있습니다');
    if (s.status !== 'submitted') throw new HttpError(400, '평가 제출 후 제안서 수정 가능');
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, '내용을 입력하십시오');
    const r = await chatTurn(s, text);
    db.prepare('UPDATE feedback SET final_action=? WHERE session_id=?').run(r.proposal.action, s.id);
    const revisions = db.prepare(`SELECT meta FROM messages WHERE session_id=? AND role='ai'`).all(s.id).filter((m) => parse(m.meta, {}).revised).length;
    return term({ reply: r.reply, revised: r.revised, proposal: normalize(r.proposal, caseOf(s.case_id)), revision: revisions + 1, autoLearned: r.autoLearned || [], blocked: r.blocked || [] });
  });

  // ---------- 화면 3: PB 의견 비교 ----------
  route('GET', '/api/v2/compare', ({ me }) => {
    const fb = allFeedback(db).filter((f) => !isArchived(f.caseId));
    const groups = {};
    for (const f of fb) (groups[f.caseId] ||= []).push(f);
    const rows = caseData.filter((k) => groups[k.id]).map((k) => {
      const list = latestPerPb(groups[k.id]);
      const sum = summarizeScenario(list);
      const open = canSeeAnswers(me, k.id);
      return {
        id: k.id, title: k.title, category: k.category, categoryLabel: CATEGORIES[k.category], pbs: list.length, open,
        agree: open ? Math.round(sum.consensus * 100) : null, major: open ? ACTIONS[sum.topAction] || sum.topAction : null,
        split: list.length >= 2 && sum.consensus < 0.8,
      };
    });
    rows.sort((a, b) => Number(b.open) - Number(a.open) || b.pbs - a.pbs);
    return term({
      summary: { withResponses: rows.length, total: caseData.length, feedback: fb.length, pbs: new Set(fb.map((f) => f.pbId)).size, split: rows.filter((r) => r.split).length },
      rows: rows.map(({ split, ...r }) => r),
      noResponse: caseData.length - rows.length,
    });
  });

  route('GET', '/api/v2/compare/:id/extras', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 다른 PB의 의견을 볼 수 있습니다');
    const rules = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id WHERE r.agenda_id=? ORDER BY r.id`).all(k.id).map(ruleRow);
    const v2 = db.prepare(`SELECT f.id, f.priority, f.v2 FROM feedback f WHERE f.case_id=?`).all(k.id).map((r) => ({ id: r.id, priority: r.priority, ...parse(r.v2, {}), form: undefined }));
    return term({ priority: priorityVotes(k.id), rules, feedback: v2 });
  });

  // 안건별 우선순위 집계. 이 집계로 안건 순서를 정하는 화면은 다음 단계에서 만든다.
  route('GET', '/api/v2/priority', ({ me }) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 볼 수 있습니다');
    return caseData.map((k) => ({ id: k.id, title: k.title, votes: priorityVotes(k.id) })).filter((x) => x.votes.상 + x.votes.중 + x.votes.하 > 0);
  });

  route('GET', '/api/v2/priority/:id', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    if (!canSeeAnswers(me, k.id)) throw new HttpError(403, '이 안건을 먼저 평가하면 볼 수 있습니다');
    return { id: k.id, votes: priorityVotes(k.id) };
  });

  // 시황별 상품 체크 규칙. 관리자는 전체를, PB는 자기가 만든 규칙을 본다. 공용 규칙 승인은 다음 단계.
  route('GET', '/api/v2/market-rules', ({ me }) => {
    const rows = db.prepare(`SELECT r.*, p.name AS author_name FROM market_rules r JOIN pbs p ON p.id=r.author_id ${me.is_admin ? '' : 'WHERE r.author_id=?'} ORDER BY r.id DESC`).all(...(me.is_admin ? [] : [me.id]));
    return rows.map(ruleRow);
  });

  // 관리자 · 제안 개선 관리: 피드백 수집 → AI 개선안 → 관리자 검토 → 제안 반영의 흐름을 한 번에 본다.
  route('GET', '/api/v2/admin/pipeline', ({ me }) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 볼 수 있습니다');
    const titleOf = (id) => {
      try {
        return caseOf(id).title;
      } catch {
        return id;
      }
    };
    const fb = allFeedback(db);
    const cands = listCandidates(db);
    const runs = recentAgentRuns(db, { kind: 'company_reflect', limit: 10 });
    const lastAnalysisAt = [runs[0]?.createdAt, ...cands.map((c) => c.createdAt)].filter(Boolean).sort().at(-1) || null;

    // 후보가 어떤 피드백에서 나왔는지 잇는다. 근거에 피드백 id가 없으면 같은 안건의 피드백으로 잇는다.
    const linkIds = (c) => {
      const ids = new Set(c.evidence?.feedbackIds || []);
      if (!ids.size && c.evidence?.scenario) for (const f of fb) if (f.caseId === c.evidence.scenario) ids.add(f.id);
      return [...ids];
    };
    const usedBy = new Map();
    const candRows = cands.map((c) => {
      const ids = linkIds(c);
      for (const id of ids) {
        if (!usedBy.has(id)) usedBy.set(id, []);
        usedBy.get(id).push({ id: c.id, status: c.status });
      }
      return { ...c, feedbackIds: ids };
    });

    const avgScore = (s) => {
      const v = Object.values(s || {}).filter((x) => Number.isFinite(x));
      return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
    };
    // PB가 평가서에서 고른 값을 AI 제안과 나란히 보여 주기 위한 항목별 정리
    const lab = (m, k) => (k ? m[k] || k : '');
    const prodName = (id) => products.find((x) => x.id === id)?.name || id;
    const pointsOf = (f) => {
      const bm = f.baselineMeta || {};
      const pts = [{ key: 'action', label: '제안 형태', ai: lab(ACTIONS, f.baselineAction), pb: lab(ACTIONS, f.preferredAction) }];
      if (f.execution) pts.push({ key: 'execution', label: '처리 방식', ai: lab(EXECUTION_MODES, bm.mode), pb: lab(EXECUTION_MODES, f.execution) });
      if (f.timing) pts.push({ key: 'timing', label: '연락 시점', ai: lab(TIMINGS, bm.timing), pb: lab(TIMINGS, f.timing) });
      if (f.triggerView) pts.push({ key: 'trigger', label: '알림 시점 판단', ai: '', pb: lab(TRIGGER_VIEWS, f.triggerView) });
      for (const [pid, v] of Object.entries(f.thresholdViews || {})) {
        const t = paramTable.find((x) => x.id === pid);
        const dir = thresholdDirLabel(v.dir, t?.value ?? 0);
        pts.push({ key: `threshold:${pid}`, label: t ? paramLabel(t.label) : pid, ai: t ? `${t.value}${t.unit}` : '', pb: `${dir}${v.value != null ? `, ${v.value}${t?.unit || ''} 제시` : ''}` });
      }
      for (const [cid, opt] of Object.entries(f.conflictChoice || {})) {
        const x = CONFLICTS[cid];
        pts.push({ key: `conflict:${cid}`, label: x?.title || cid, ai: x ? x.options[x.default] : '', pb: x?.options[opt] || opt });
      }
      if (f.boldnessDelta) pts.push({ key: 'boldness', label: '투자 과감성', ai: '', pb: f.boldnessDelta < 0 ? 'AI 제안보다 낮춰야 함' : 'AI 제안보다 높여야 함' });
      if (f.activityDelta) pts.push({ key: 'activity', label: '활동 적극성', ai: '', pb: f.activityDelta < 0 ? 'AI 제안보다 낮춰야 함' : 'AI 제안보다 높여야 함' });
      if (f.removed?.length) pts.push({ key: 'removed', label: '빼야 할 상품', ai: '', pb: f.removed.map(prodName).join(', ') });
      const rejComps = (f.components?.rejected || []).filter((x) => !String(x.id || '').startsWith('item:'));
      if (rejComps.length) pts.push({ key: 'components', label: '불필요 표시 요소', ai: '', pb: rejComps.map((x) => `${x.kind}: ${x.text}`).join(', ') });
      if (f.components?.missing) pts.push({ key: 'missing', label: '빠진 요소 지적', ai: '', pb: f.components.missing });
      const mv = f.marketView || {};
      const mvParts = [];
      if (mv.stance) mvParts.push(mv.stance < 0 ? 'AI PB보다 신중하게 봄' : 'AI PB보다 낙관적으로 봄');
      if (mv.up?.length) mvParts.push(`유리: ${mv.up.map((tag) => ASSET_VIEWS[tag] || tag).join(', ')}`);
      if (mv.down?.length) mvParts.push(`불리: ${mv.down.map((tag) => ASSET_VIEWS[tag] || tag).join(', ')}`);
      if (mv.reason) mvParts.push(mv.reason);
      if (mvParts.length) pts.push({ key: 'market', label: '시장 판단', ai: '', pb: mvParts.join(' · ') });
      return pts.map((x) => ({ ...x, same: !!x.ai && x.ai === x.pb }));
    };
    const metrics = computeMetrics(db);
    const byVer = new Map(metrics.versions.map((v) => [v.version, v]));
    const hist = G.history(db, 'company');
    const curCompanyItems = hist[0]?.items || [];
    const versions = hist.map((v) => ({
      version: v.version, note: v.note, author: v.author, createdAt: v.createdAt, itemCount: v.items.length,
      changes: v.changes.map((ch) => ({ op: ch.op, id: ch.id, text: ch.text || ch.before || '' })),
      candidates: candRows.filter((c) => c.appliedVersion === v.version && c.layer === 'company').map((c) => c.id),
      metrics: byVer.get(v.version) || null,
    }));

    const caseInfo = {};
    const ensureCaseInfo = (cid) => {
      if (!cid || caseInfo[cid]) return;
      let k = null;
      try { k = caseOf(cid); } catch { /* 지워진 안건 */ }
      if (!k) { caseInfo[cid] = { title: cid, desc: '' }; return; }
      let scene = { market: null, client: null };
      try { scene = caseScene(k); } catch { /* ignore */ }
      const c = scene.client;
      const m = scene.market;
      // 핵심 수치·상황 팩트 (case_strip.json 우선, 없으면 situation 앞 2줄)
      const stripFacts = (STRIP[cid] || []).map(([lbl, val]) => `${lbl} ${val}`);
      const facts = stripFacts.length ? stripFacts.slice(0, 3) : (k.situation || []).slice(0, 2);
      // 고객 1줄 요약 + 핵심 제약 플래그 + 고객 발언(quote)
      let clientLine = '';
      const clientFlags = [];
      let clientQuote = '';
      if (k.overlay?.notes?.length) {
        clientQuote = clipQuote(k.overlay.notes[0].text || '', 72);
      } else {
        const quotedSit = (k.situation || []).find((s) => /^["'“]/.test(String(s).trim()));
        if (quotedSit) clientQuote = clipQuote(quotedSit, 72);
      }
      if (c) {
        const age = c.profile?.age ? `${c.profile.age}세` : c.profile?.ageHint || '';
        const job = roleOf(c);
        const assets = c.totalAssets ? `자산 ${c.totalAssets >= 10000 ? `${Math.round(c.totalAssets / 1000) / 10}억` : `${c.totalAssets.toLocaleString()}만원`}` : '';
        clientLine = [c.name, [age, job].filter(Boolean).join(' '), c.riskLabel || '', assets].filter(Boolean).join(' · ');
        if (c.riskExpired) clientFlags.push('투자성향 유효기간 만료');
        const pastLoss = (c.events || []).find((e) => e.type === 'past' && /손실/.test(e.title || ''));
        if (pastLoss) clientFlags.push(`과거 ${pastLoss.title}`);
        const needEv = (c.events || []).find((e) => e.type !== 'past' && e.funded === false && e.months != null && e.months <= 12);
        const nextEv = needEv || (c.events || []).find((e) => e.type !== 'past' && e.months != null && e.months <= 12);
        if (nextEv) {
          const evText = `${nextEv.when} ${nextEv.title}${nextEv.amount ? `(${nextEv.amount})` : ''}`;
          const factBlob = facts.join(' ').replace(/\s+/g, '');
          const evKey = String(nextEv.title || '').replace(/\s+/g, '');
          if (!factBlob.includes(evKey) && !(nextEv.amount && factBlob.includes(String(nextEv.amount).replace(/\s+/g, '')))) {
            clientFlags.push(evText);
          }
        }
        const noteText = (c.notes || []).map((n) => n.text).join(' ');
        if (/청력/.test(noteText)) clientFlags.push('청력 저하·통화 재확인 필요');
        if (/대면\s*(선호|필수|요청)/.test(noteText)) clientFlags.push('대면 상담 선호');
        if (c.contactLow) clientFlags.push('연락 최소화 선호');
        if (/가족 동석.*원치|자녀 동석.*원치/.test(noteText)) clientFlags.push('가족 동석 비희망');
      } else if (k.targets?.length) {
        clientLine = `대상 고객 ${k.targets.length}명`;
      }
      // AI 제안 실물 요약 (내부 규칙 코드 꼬리 제거)
      const stripRuleCode = (s = '') => String(s).replace(/\s*\((?:[A-Z]-\d\d|X\d\d)\)\s*$/g, '').trim();
      let aiProposal = null;
      try {
        const p = draftFor(k, { rules: curCompanyItems });
        if (p) {
          const holds = (p.holds || []).slice(0, 2).map((x) => stripRuleCode(x.text)).filter(Boolean);
          const items = (p.items || []).slice(0, 2).map((x) => (x.weightText ? `${x.name}(${x.weightText})` : x.name)).filter(Boolean);
          const qs = (p.questions || []).slice(0, 2).map((x) => stripRuleCode(x.text)).filter(Boolean);
          const points = (p.points || []).slice(0, 2).map((x) => stripRuleCode(x.text)).filter(Boolean);
          const alerts = (p.alerts || []).slice(0, 1).map((x) => stripRuleCode(x.text)).filter(Boolean);
          const todos = (p.todos || []).slice(0, 1).map((x) => stripRuleCode(x.text)).filter(Boolean);
          aiProposal = {
            action: friendlyAction(p.action),
            mode: p.mode ? friendlyMode(p.mode) : '',
            timing: p.timing ? (TIMINGS[p.timing] || p.timing) : '',
            fired: p.situation?.fired !== false,
            headline: p.headline || '',
            rationale: (p.rationale || [])[0] || '',
            holds,
            items,
            questions: qs,
            points,
            alerts,
            todos,
            script: p.script && p.script !== '(연락하지 않습니다.)' ? clipQuote(p.script, 85) : '',
          };
        }
      } catch { /* ignore */ }
      const marketView = m ? { name: m.name, summary: m.summary || '', aiSummary: m.aiView?.summary || '' } : null;
      caseInfo[cid] = {
        title: k.title || cid, desc: k.trigger || '', facts,
        clientId: c?.id || null, clientName: c?.name || '', clientLine, clientFlags: clientFlags.slice(0, 3), clientQuote,
        aiProposal, marketView,
      };
    };

    const feedback = fb.slice().reverse().map((f) => {
      ensureCaseInfo(f.caseId);
      return {
        id: f.id, caseId: f.caseId, title: titleOf(f.caseId), pbName: f.pbName, createdAt: f.createdAt, companyVersion: f.companyVersion, points: pointsOf(f),
        accepted: f.preferredAction === f.baselineAction, preferred: friendlyAction(f.preferredAction), baseline: friendlyAction(f.baselineAction),
        score: avgScore(f.scores), comment: f.comment, candidates: usedBy.get(f.id) || [],
        isNew: !lastAnalysisAt || f.createdAt > lastAnalysisAt,
      };
    });
    for (const c of candRows) {
      for (const a of c.impact?.affectedCases || []) ensureCaseInfo(a.caseId);
    }

    const chk = preReviewChecks(candRows, { feedback: fb, companyItems: curCompanyItems, caseOf, caseScene });
    const rawById = new Map(fb.map((f) => [f.id, f]));
    const marketRules = db.prepare('SELECT * FROM market_rules ORDER BY id DESC').all();
    const marketList = markets();
    // 개선안이 바꾸게 될 현재 기준 항목(같은 대상의 규칙). 없으면 새 항목으로 추가된다.
    const itemsOf = new Map();
    const layerItems = (c) => {
      const k = c.layer === 'company' ? 'company' : `pb:${c.pbId}`;
      if (!itemsOf.has(k)) itemsOf.set(k, c.layer === 'company' ? curCompanyItems : G.history(db, 'pb', c.pbId)[0]?.items || []);
      return itemsOf.get(k);
    };
    for (const c of candRows) {
      const cur = c.rule ? layerItems(c).find((i) => i.rule && ruleKey(i.rule) === ruleKey(c.rule)) : null;
      c.before = cur ? { id: cur.id, text: cur.text } : null;
      // 기준값·충돌 해소는 항목이 없어도 지금 쓰는 기본값이 있다.
      if (!cur && c.rule?.type === 'threshold') {
        const t = paramTable.find((x) => x.id === c.rule.param);
        if (t) c.before = { id: t.rule, text: `${paramLabel(t.label)}: 현재 ${t.value}${t.unit}` };
      }
      if (!cur && c.rule?.type === 'conflictPriority') {
        const x = CONFLICTS[c.rule.conflict];
        if (x) c.before = { id: c.rule.conflict, text: `${x.title}: ${x.options[x.default]}` };
      }
      c.checks = chk.get(c.id) || [];
      c.digest = digestCandidate(c, {
        raw: rawById, caseInfo, paramTable, productName: prodName,
        marketName: (id) => marketList.find((m) => m.id === id)?.name || id,
        marketObj: (id) => marketList.find((m) => m.id === id) || null,
        checks: c.checks, marketRules,
      });
      c.priority = c.checks.some((x) => x.level === 'high') ? 'high' : c.checks.length ? 'mid' : '';
    }
    const count = (st, layer) => candRows.filter((c) => c.status === st && (!layer || c.layer === layer)).length;
    const company = candRows.filter((c) => c.layer === 'company');
    return term({
      llm: llmEnabled(),
      lastAnalysisAt,
      stages: {
        feedback: { total: fb.length, fresh: feedback.filter((f) => f.isNew).length, pbs: new Set(fb.map((f) => f.pbId)).size, cases: new Set(fb.map((f) => f.caseId)).size },
        ai: { pending: count('pending', 'company'), pbPending: count('pending', 'pb'), total: company.length, flagged: company.filter((c) => c.status === 'pending' && c.priority).length, high: company.filter((c) => c.status === 'pending' && c.priority === 'high').length },
        review: { approved: count('approved', 'company'), rejected: count('rejected', 'company'), reverted: count('reverted', 'company') },
        applied: { current: hist[0]?.version || null, versions: hist.length, acceptance: metrics.versions.map((v) => ({ version: v.version, rate: v.acceptanceRate, n: v.feedbackCount })) },
      },
      feedback,
      cases: caseInfo,
      candidates: candRows,
      versions,
      runs,
      memories: metrics.memories,
    });
  });

  // 피드백으로 승인된 회사정책 항목(규칙)과, 그 항목이 이 안건의 제안을 어떻게 바꿨는지
  const feedbackItems = () => {
    const cur = G.latest(db, 'company')?.items || [];
    const approved = new Map(db.prepare(`SELECT id, item_id, evidence, applied_version, decided_by, decided_at FROM candidates WHERE status='approved' AND layer='company' AND item_id IS NOT NULL`).all().map((r) => [r.item_id, r]));
    return { cur, fb: cur.filter((i) => approved.has(i.id)).map((i) => ({ item: i, cand: approved.get(i.id) })) };
  };
  const caseFeedbackChanges = (k) => {
    const { cur, fb } = feedbackItems();
    const ruled = fb.filter((x) => x.item.rule);
    const after = draftFor(k, { rules: cur });
    const fbIds = new Set(ruled.map((x) => x.item.id));
    const before = draftFor(k, { rules: cur.filter((i) => !fbIds.has(i.id)) });
    const items = [];
    for (const { item, cand } of ruled) {
      const cmp = compareProposals(draftFor(k, { rules: cur.filter((i) => i.id !== item.id) }), after);
      if (!cmp.changed) continue;
      const ev = parse(cand.evidence, {});
      items.push({ itemId: item.id, text: item.text, category: item.category, version: cand.applied_version, candidateId: cand.id, decidedAt: cand.decided_at, evidence: ev.summary || '', quotes: (ev.quotes || []).slice(0, 2), feedbackCount: (ev.feedbackIds || []).length, lines: cmp.lines });
    }
    return { version: G.latest(db, 'company')?.version || null, totalFeedbackItems: fb.length, items, compare: compareProposals(before, after) };
  };

  route('GET', '/api/v2/review/:caseId/feedback-changes', ({ me, params }) => {
    const k = caseOf(decodeURIComponent(params[0]));
    const s = db.prepare('SELECT company_version FROM sessions WHERE pb_id=? AND case_id=? ORDER BY id DESC LIMIT 1').get(me.id, k.id);
    return term({ ...caseFeedbackChanges(k), sessionVersion: s?.company_version || null });
  });

  // 관리자: 개선안을 승인하면(승인했으면) 제안서가 어떻게 바뀌는지 안건별로 비교한다.
  route('GET', '/api/v2/admin/candidates/:id/preview', ({ me, params, query }) => {
    if (!me.is_admin) throw new HttpError(403, '관리자만 볼 수 있습니다');
    const row = db.prepare('SELECT * FROM candidates WHERE id=?').get(Number(params[0]));
    if (!row) throw new HttpError(404, '개선안을 찾을 수 없습니다');
    const rule = parse(row.rule);
    const cur = row.layer === 'company' ? G.latest(db, 'company')?.items || [] : G.effectiveRules(db, row.pb_id);
    const applied = row.status === 'approved' && row.item_id && cur.some((i) => i.id === row.item_id);
    const mode = applied ? 'applied' : 'preview';
    if (!rule) return term({ mode, hasRule: false, cases: [], caseId: null, compare: null });
    const withRule = applied ? cur : [...cur, { id: 'CAND-PREVIEW', layer: row.layer, category: row.category, text: row.text, rule }];
    const without = applied ? cur.filter((i) => i.id !== row.item_id) : cur;
    const fbAll = allFeedback(db);
    const fbBy = new Map();
    for (const f of fbAll) {
      if (!fbBy.has(f.caseId)) fbBy.set(f.caseId, []);
      fbBy.get(f.caseId).push(f);
    }
    const targets = targetCases({ evidence: parse(row.evidence, {}), rule }, fbAll);
    const cases = [];
    const cmpOf = new Map();
    for (const k of caseData) {
      let cmp;
      let b;
      let a;
      try {
        b = draftFor(k, { rules: without });
        a = draftFor(k, { rules: withRule });
        cmp = compareProposals(b, a);
      } catch {
        continue;
      }
      if (!cmp.changed) continue;
      cmpOf.set(k.id, cmp);
      const j = judgeChange(b, a, fbBy.get(k.id) || []);
      cases.push({ id: k.id, title: k.title, lines: cmp.lines.slice(0, 3), changeCount: cmp.lines.length, role: targets.has(k.id) ? 'target' : 'side', verdict: j.verdict, reason: j.reason, pbs: j.n });
    }
    cases.sort((x, y) => (x.role === y.role ? 0 : x.role === 'target' ? -1 : 1));
    const summary = { target: cases.filter((x) => x.role === 'target').length, side: cases.filter((x) => x.role === 'side').length };
    for (const v of ['improve', 'regress', 'mixed', 'neutral', 'unrated']) summary[v] = cases.filter((x) => x.role === 'side' && x.verdict === v).length;
    const want = String(query?.get('case') || '');
    const caseId = cmpOf.has(want) ? want : cases[0]?.id || null;
    return term({ mode, hasRule: true, totalCases: caseData.length, cases, summary, caseId, compare: caseId ? cmpOf.get(caseId) : null });
  });

  return { caseScene };
}
