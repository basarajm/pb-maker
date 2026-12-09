// 피드백 비교와 가이드라인 후보 도출. 공통 패턴은 회사정책 후보, 개인 차이는 PB 취향 후보가 된다.
import { ACTIONS, SCORE_ITEMS, ASSET_VIEWS, MARKET_TYPES, CLIENT_TYPES, marketTypes, clientTypes } from './engine.js';
import { CONFLICTS, EXECUTION_MODES, TIMINGS, DETECTOR_LABELS } from './cases.js';
import { now, parse } from './db.js';

// traitDiff는 평가서 조정값(-2~+2) 기준이다. 같은 안건 동료와의 차이를 평균한 값과 비교한다.
export const THRESHOLDS = { minPbs: 3, consensus: 0.7, removal: 0.6, traitDiff: 0.7, biasScenarios: 3, biasConsistency: 0.6, minSessions: 2, keywordShare: 0.6, marketShare: 0.6, generalScenarios: 2, leanShare: 0.6 };

const KEYWORDS = [
  { key: '분할', re: /분할|나눠서|나누어/, label: '매매와 자금 이동은 분할로 실행한다' },
  { key: '고령', re: /고령|어르신|청력|보호자|가족 동석/, label: '고령 고객은 이해 여부를 재확인하는 절차를 더 둔다' },
  { key: '세금', re: /세금|절세|양도세|종합과세|손익통산|증여/, label: '제안 시 세후 효과를 함께 설명한다' },
  { key: '환율', re: /환율|환헤지|달러/, label: '해외자산 제안 시 환 노출을 명시한다' },
  { key: '유동성', re: /유동성|환매|비상자금|운영자금/, label: '제안 전에 고객의 유동성과 비상자금을 확인한다' },
  { key: '정보파악', re: /먼저 파악|더 물어|추가 확인|니즈 확인|정보가 부족/, label: '정보가 부족하면 제안보다 질문을 먼저 한다' },
  { key: '심리', re: /심리|감정|안심|위로|격앙|달래/, label: '손실 고객에게는 제안 전에 상황 설명과 공감을 먼저 한다' },
  { key: '가족', re: /배우자|자녀|가족/, label: '가족 관련 자금 계획은 가족 의사를 함께 확인한다' },
  { key: '비용', re: /수수료|보수|비용/, label: '제안 시 수수료와 비용을 함께 설명한다' },
  { key: '시점', re: /타이밍|시점|서두르|급하게/, label: '제안 내용과 함께 연락 시점이 적절한지 먼저 판단한다' },
  { key: '레버리지', re: /대출|레버리지|신용융자|미수/, label: '대출과 레버리지 현황을 제안 전에 확인한다' },
];

export function allFeedback(db, where = '', ...args) {
  return db.prepare(`SELECT f.*, p.name AS pb_name, p.branch AS pb_branch FROM feedback f JOIN pbs p ON p.id=f.pb_id ${where} ORDER BY f.id`).all(...args).map(mapFeedback);
}

function mapFeedback(r) {
  return {
    id: r.id, sessionId: r.session_id, pbId: r.pb_id, pbName: r.pb_name, pbBranch: r.pb_branch,
    marketId: r.market_id, clientId: r.client_id, companyVersion: r.company_version,
    baselineAction: r.baseline_action, finalAction: r.final_action, preferredAction: r.preferred_action,
    scores: parse(r.scores, {}), activityDelta: r.activity_delta, boldnessDelta: r.boldness_delta,
    removed: parse(r.removed, []), added: parse(r.added, []), comment: r.comment, principle: r.principle, marketView: parse(r.market_view, {}), createdAt: r.created_at,
    caseId: r.case_id || `${r.market_id}:${r.client_id}`, triggerView: r.trigger_view || '', thresholdViews: parse(r.threshold_views, {}), components: parse(r.components, {}),
    conflictChoice: parse(r.conflict_choice, {}), execution: r.execution || '', timing: r.timing || '', baselineMeta: parse(r.baseline_meta, {}),
  };
}

export function stdev(values) {
  if (values.length < 2) return 0;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
}

const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

export function summarizeScenario(list) {
  const n = list.length;
  const dist = {};
  for (const f of list) dist[f.preferredAction] = (dist[f.preferredAction] || 0) + 1;
  const top = Object.entries(dist).sort((a, b) => b[1] - a[1])[0];
  const items = {};
  for (const s of SCORE_ITEMS) {
    const vals = list.map((f) => f.scores[s.id]).filter((v) => v != null);
    items[s.id] = { avg: Math.round(avg(vals) * 10) / 10, stdev: Math.round(stdev(vals) * 10) / 10, min: vals.length ? Math.min(...vals) : null, max: vals.length ? Math.max(...vals) : null };
  }
  const removed = {};
  const added = {};
  for (const f of list) {
    for (const id of f.removed) removed[id] = (removed[id] || 0) + 1;
    for (const id of f.added) added[id] = (added[id] || 0) + 1;
  }
  const tally = (key) => {
    const out = {};
    for (const f of list) if (f[key]) out[f[key]] = (out[f[key]] || 0) + 1;
    return out;
  };
  const conflicts = {};
  const params = {};
  const rejected = {};
  const missing = [];
  for (const f of list) {
    for (const [id, opt] of Object.entries(f.conflictChoice || {})) ((conflicts[id] ||= {})[opt] = (conflicts[id][opt] || 0) + 1);
    for (const [id, v] of Object.entries(f.thresholdViews || {})) {
      const p = (params[id] ||= { down: 0, same: 0, up: 0, values: [] });
      p[v.dir > 0 ? 'up' : v.dir < 0 ? 'down' : 'same'] += 1;
      if (v.value != null) p.values.push(v.value);
    }
    for (const c of f.components?.rejected || []) (rejected[c.id] ||= { ...c, n: 0 }).n += 1;
    if (f.components?.missing) missing.push({ pb: f.pbName, text: f.components.missing });
  }
  return {
    n,
    actionDist: dist,
    topAction: top?.[0] || null,
    consensus: n ? Math.round((top[1] / n) * 100) / 100 : 0,
    items,
    activity: { avg: Math.round(avg(list.map((f) => f.activityDelta)) * 10) / 10, stdev: Math.round(stdev(list.map((f) => f.activityDelta)) * 10) / 10 },
    boldness: { avg: Math.round(avg(list.map((f) => f.boldnessDelta)) * 10) / 10, stdev: Math.round(stdev(list.map((f) => f.boldnessDelta)) * 10) / 10 },
    removed,
    added,
    trigger: tally('triggerView'),
    timing: tally('timing'),
    execution: tally('execution'),
    conflicts,
    params,
    rejected: Object.values(rejected).sort((a, b) => b.n - a.n),
    missing,
  };
}

const groupBy = (list, fn) => {
  const m = new Map();
  for (const x of list) {
    const k = fn(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
};

const legacyInfo = (id) => {
  const [marketId, clientId] = id.split(':');
  return { id, legacy: true, title: id, marketId, clientId };
};

// 단위·문구 뒤 조사 '로/으로': 닫는 따옴표·괄호를 빼고 마지막 한글 음절로 판별. 받침이 없거나 ㄹ 받침·기호면 '로'.
const josaRo = (unit) => {
  const s = String(unit).replace(/['"”’)\]]+$/g, '').trim();
  const code = s.at(-1)?.charCodeAt(0) - 0xac00;
  if (!(code >= 0 && code < 11172)) return '로';
  const jong = code % 28;
  return jong === 0 || jong === 8 ? '로' : '으로';
};
const friendlyAction = (code) => (code === 'no_action' ? '연락 안 함(보류)' : ACTIONS[code] || code);
export const paramLabel = (label = '') => (/기준/.test(label) ? label : `${label} 기준`);
// 기준값이 음수(예: 종목 평가손실 -20%)이면 수치를 높이는 것(-20% → -15%)이 더 앞당겨(손실폭 축소) 알리는 방향이다.
export function thresholdDirLabel(dir, currentVal) {
  if (!dir) return '현재 기준 유지';
  if (currentVal < 0) return dir > 0 ? '더 앞당김(손실폭 축소)' : '더 완화(손실폭 확대)';
  return dir > 0 ? '더 높게(덜 민감하게)' : '더 낮게(더 민감하게)';
}
export function deriveCandidates({ feedback, markets, clients, products, thresholds = THRESHOLDS, caseInfo = legacyInfo, params = [], conflictNow = (id) => CONFLICTS[id]?.default }) {
  const out = [];
  const mName = (id) => markets.find((m) => m.id === id)?.name || id;
  const cName = (id) => { const c = clients.find((x) => x.id === id); return c ? `${c.name} (${c.tagline})` : id; };
  const pName = (id) => products.find((p) => p.id === id)?.name || id;
  const bySc = groupBy(feedback, (f) => f.caseId);

  for (const [key, list] of bySc) {
    const info = caseInfo(key);
    const pbs = new Set(list.map((f) => f.pbId));
    if (pbs.size < thresholds.minPbs) continue;
    const s = summarizeScenario(list);
    const scenarioLabel = info.legacy ? `[${mName(info.marketId)}] × ${cName(info.clientId)}` : `'${info.title}'`;
    const when = info.legacy ? { market: info.marketId, client: info.clientId } : { case: key };
    const baseEvidence = { scenario: key, pbs: [...new Set(list.map((f) => f.pbName))], n: s.n, feedbackIds: list.map((f) => f.id) };

    const baselineAction = list[list.length - 1].baselineAction;
    if (s.consensus >= thresholds.consensus && s.topAction !== baselineAction) {
      const topCnt = s.actionDist[s.topAction] || 0;
      out.push({
        layer: 'company', fingerprint: `action:${key}:${s.topAction}`, category: '활동 유형',
        text: `${scenarioLabel} 상황의 기본 활동은 '${friendlyAction(baselineAction)}'이 아니라 '${friendlyAction(s.topAction)}'으로 한다.`,
        rule: { type: 'actionPreference', when, action: s.topAction },
        evidence: { ...baseEvidence, summary: `평가 ${s.n}건(PB ${pbs.size}명) 중 ${topCnt}건(${Math.round(s.consensus * 100)}%)이 '${friendlyAction(s.topAction)}'을 선택 (AI 기본: '${friendlyAction(baselineAction)}')` },
      });
    }
    for (const [id, count] of Object.entries(s.removed)) {
      if (count / s.n >= thresholds.removal) {
        out.push({
          layer: 'company', fingerprint: `ban:${key}:${id}`, category: '상품 제외',
          text: `${scenarioLabel} 상황에서는 ${pName(id)}을 제안하지 않는다.`,
          rule: { type: 'productBan', when, productId: id },
          evidence: { ...baseEvidence, summary: `평가 ${s.n}건 중 ${count}건(${Math.round((count / s.n) * 100)}%)이 ${pName(id)}을(를) 제안에서 빼야 한다고 평가` },
        });
      }
    }
    for (const [dim, label, up, down] of [['activity', '활동 적극성', '높여', '낮춰'], ['boldness', '투자 과감성', '높여', '낮춰']]) {
      const key2 = `${dim}Delta`;
      const signs = list.map((f) => Math.sign(f[key2]));
      const posN = signs.filter((x) => x > 0).length;
      const negN = signs.filter((x) => x < 0).length;
      const pos = posN / s.n;
      const neg = negN / s.n;
      if (pos >= thresholds.consensus || neg >= thresholds.consensus) {
        const dir = pos >= thresholds.consensus ? 1 : -1;
        const cnt = dir > 0 ? posN : negN;
        out.push({
          layer: 'company', fingerprint: `trait:${key}:${dim}:${dir}`, category: '제안 강도',
          text: `${scenarioLabel} 상황에서는 ${label}을 기본보다 ${dir > 0 ? up : down} 제안한다.`,
          rule: { type: 'traitShift', when, [dim]: dir * 15 },
          evidence: { ...baseEvidence, summary: `평가 ${s.n}건 중 ${cnt}건(${Math.round((cnt / s.n) * 100)}%)이 ${label}을 ${dir > 0 ? '높이' : '낮추'}는 쪽으로 조정 요청` },
        });
      }
    }

    // 합의된 시나리오에서 혼자 다른 의견은 개인 취향 후보로 남긴다.
    if (s.consensus >= thresholds.consensus) {
      for (const f of list) {
        if (f.preferredAction !== s.topAction) {
          out.push({
            layer: 'pb', pbId: f.pbId, fingerprint: `dissent:${f.pbId}:${key}`, category: '활동 스타일',
            text: `${scenarioLabel} 상황에서 다수 의견('${friendlyAction(s.topAction)}')과 달리 '${friendlyAction(f.preferredAction)}'을 선호한다.${f.comment ? ` 근거: ${f.comment.slice(0, 80)}` : ''}`,
            rule: null,
            evidence: { scenario: key, summary: `합의율 ${Math.round(s.consensus * 100)}%에서 이견`, feedbackIds: [f.id] },
          });
        }
      }
    }
  }

  // 고객 유형 일반화는 같은 틀(시장×고객 종합 점검) 안에서만 한다. 기준집 안건은 계기가 서로 달라 묶지 않는다.
  deriveTypeRules({ feedback: feedback.filter((f) => f.caseId.includes(':')), markets, clients, pName, thresholds, out });
  deriveMarketViews({ feedback: feedback.filter((f) => f.marketId), mName, thresholds, out });
  deriveSplitLeans({ bySc, thresholds, out });
  deriveCaseSignals({ bySc, feedback, caseInfo, params, conflictNow, thresholds, out });

  // 시나리오를 가로지르는 공통 표현 키워드
  const allPbs = new Set(feedback.map((f) => f.pbId));
  if (allPbs.size >= thresholds.minPbs) {
    for (const k of KEYWORDS) {
      const hits = feedback.filter((f) => k.re.test(`${f.comment} ${f.principle}`));
      const pbs = new Set(hits.map((f) => f.pbId));
      if (pbs.size / allPbs.size >= thresholds.keywordShare) {
        out.push({
          layer: 'company', fingerprint: `theme:${k.key}`, category: '공통 의견',
          text: `${k.label}.`, rule: null,
          evidence: { pbs: [...new Set(hits.map((f) => f.pbName))], n: hits.length, summary: `PB ${allPbs.size}명 중 ${pbs.size}명이 '${k.key}'에 관한 의견을 남김`, quotes: hits.slice(0, 3).map((f) => `${f.pbName}: ${f.comment.slice(0, 70)}`), feedbackIds: hits.map((f) => f.id) },
        });
      }
    }
  }

  // PB별 성향 차이 (동료 평균 대비)
  const byPb = groupBy(feedback, (f) => f.pbId);
  for (const [pbId, list] of byPb) {
    if (list.length < thresholds.minSessions) continue;
    // 안건 때문에 생긴 조정은 빼고, 같은 안건의 동료와 비교해 남는 차이만 개인 성향으로 본다.
    for (const [dim, label] of [['activity', '활동 적극성'], ['boldness', '투자 과감성']]) {
      const residuals = peerResiduals(list, bySc, `${dim}Delta`);
      if (residuals.length < thresholds.biasScenarios) continue;
      const diff = avg(residuals);
      const dir = diff > 0 ? 1 : -1;
      const steady = residuals.filter((r) => Math.sign(r) === dir).length / residuals.length;
      if (Math.abs(diff) >= thresholds.traitDiff && steady >= thresholds.biasConsistency) {
        out.push({
          layer: 'pb', pbId, fingerprint: `bias:${pbId}:${dim}:${dir}`, category: '성향',
          text: `${label}을 같은 안건의 동료보다 ${dir > 0 ? '높게' : '낮게'} 선호한다.`,
          rule: { type: 'traitBias', [dim]: dir * 10 },
          evidence: { summary: `안건 ${residuals.length}건 중 ${Math.round(steady * 100)}%에서 같은 방향, 동료 대비 평균 ${diff > 0 ? '+' : ''}${diff.toFixed(1)}`, feedbackIds: list.map((f) => f.id) },
        });
      }
    }
    // 시장을 보는 시각의 개인 차이. 시장 판단 자체는 회사 공통으로 두고 여기서는 기록만 한다.
    const stances = peerResiduals(list.filter(hasMarketView), bySc, (f) => f.marketView.stance, hasMarketView);
    if (stances.length >= thresholds.biasScenarios) {
      const diff = avg(stances);
      const dir = diff > 0 ? 1 : -1;
      if (Math.abs(diff) >= thresholds.traitDiff) {
        out.push({
          layer: 'pb', pbId, fingerprint: `outlook:${pbId}:${dir}`, category: '시장관',
          text: `시장을 같은 안건의 동료보다 ${dir > 0 ? '낙관적으로' : '신중하게'} 보는 편이다.`,
          rule: null,
          evidence: { summary: `안건 ${stances.length}건, 동료 대비 평균 ${diff > 0 ? '+' : ''}${diff.toFixed(1)}`, feedbackIds: list.map((f) => f.id) },
        });
      }
    }
    const adds = {};
    for (const f of list) for (const id of f.added) adds[id] = (adds[id] || 0) + 1;
    for (const [id, count] of Object.entries(adds)) {
      if (count >= thresholds.minSessions) {
        out.push({
          layer: 'pb', pbId, fingerprint: `prefer:${pbId}:${id}`, category: '선호 상품',
          text: `${pName(id)}을 자주 제안에 포함한다.`,
          rule: { type: 'productPrefer', productId: id },
          evidence: { summary: `시나리오 ${count}건에서 추가 요청`, feedbackIds: list.filter((f) => f.added.includes(id)).map((f) => f.id) },
        });
      }
    }
  }

  // PB가 직접 제안한 원칙은 본인 취향 후보로 받는다. 공통이면 키워드 후보로도 잡힌다.
  for (const f of feedback) {
    if (f.principle) {
      out.push({
        layer: 'pb', pbId: f.pbId, fingerprint: `principle:${f.id}`, category: 'PB 제안 원칙',
        text: f.principle, rule: null,
        evidence: { scenario: f.caseId, summary: '평가서에 직접 입력', feedbackIds: [f.id] },
      });
    }
  }
  return out;
}

const hasMarketView = (f) => f.marketView?.stance != null;

// 평가마다 같은 안건을 평가한 다른 PB 평균과의 차이를 구한다. 혼자 평가한 안건은 비교할 수 없어 뺀다.
function peerResiduals(list, bySc, field, include = () => true) {
  const read = typeof field === 'function' ? field : (f) => f[field];
  const out = [];
  for (const f of list) {
    const peers = (bySc.get(f.caseId) || []).filter((x) => x.pbId !== f.pbId && include(x));
    if (peers.length) out.push(read(f) - avg(peers.map(read)));
  }
  return out;
}

// 여러 안건에 걸쳐 같은 판단이 나오면 고객 유형, 또는 시장 유형 × 고객 유형 단위 규칙 후보로 올린다.
function deriveTypeRules({ feedback, markets, clients, pName, thresholds, out }) {
  const mTypes = new Map(markets.map((m) => [m.id, marketTypes(m)]));
  const cTypes = new Map(clients.map((c) => [c.id, clientTypes(c)]));
  const groups = new Map();
  const put = (marketType, clientType, f) => {
    const k = `${marketType || '*'}|${clientType}`;
    if (!groups.has(k)) groups.set(k, { marketType, clientType, list: [] });
    groups.get(k).list.push(f);
  };
  for (const f of feedback) {
    for (const ct of cTypes.get(f.clientId) || []) {
      put(null, ct, f);
      for (const mt of mTypes.get(f.marketId) || []) put(mt, ct, f);
    }
  }
  // 넓은 조건에서 이미 나온 결론은 좁은 조건에서 반복하지 않고, 범위가 같은 조건끼리도 하나만 남긴다.
  const ordered = [...groups.values()].sort((a, b) => (a.marketType ? 1 : 0) - (b.marketType ? 1 : 0));
  const seen = new Set();
  for (const { marketType, clientType, list } of ordered) {
    const scenarios = new Set(list.map((f) => `${f.marketId}:${f.clientId}`));
    const pbs = new Set(list.map((f) => f.pbId));
    if (scenarios.size < thresholds.generalScenarios || pbs.size < thresholds.minPbs) continue;
    const s = summarizeScenario(list);
    const when = marketType ? { marketType, clientType } : { clientType };
    const label = `${marketType ? `${MARKET_TYPES[marketType]}의 ` : ''}${CLIENT_TYPES[clientType]}`;
    const scope = [...scenarios].sort().join(',');
    const evidence = { pbs: [...new Set(list.map((f) => f.pbName))], n: s.n, scenarios: [...scenarios], feedbackIds: list.map((f) => f.id) };
    const once = (sig) => {
      const wide = `${sig}|${clientType}`;
      const same = `${sig}|${scope}`;
      if (seen.has(wide) || seen.has(same)) return false;
      seen.add(wide);
      seen.add(same);
      return true;
    };
    const fp = `${marketType || '*'}:${clientType}`;
    const differs = list.filter((f) => f.baselineAction !== s.topAction).length / s.n;
    if (s.consensus >= thresholds.consensus && differs >= 0.5 && once(`action:${s.topAction}`)) {
      out.push({
        layer: 'company', fingerprint: `type-action:${fp}:${s.topAction}`, category: '활동 유형 (유형 규칙)',
        text: `${label}에게는 기본 활동을 '${ACTIONS[s.topAction]}'으로 한다.`,
        rule: { type: 'actionPreference', when, action: s.topAction },
        evidence: { ...evidence, summary: `안건 ${scenarios.size}개, 평가 ${s.n}건 중 ${Math.round(s.consensus * 100)}%가 '${ACTIONS[s.topAction]}'을(를) 선택` },
      });
    }
    for (const [id, count] of Object.entries(s.removed)) {
      if (count / s.n >= thresholds.removal && once(`ban:${id}`)) {
        out.push({
          layer: 'company', fingerprint: `type-ban:${fp}:${id}`, category: '상품 제외 (유형 규칙)',
          text: `${label}에게는 ${pName(id)}을 제안하지 않는다.`,
          rule: { type: 'productBan', when, productId: id },
          evidence: { ...evidence, summary: `안건 ${scenarios.size}개, 평가 ${s.n}건 중 ${count}건이 이 상품을 제안에서 빼야 한다고 평가` },
        });
      }
    }
    for (const [dim, name, up, down] of [['activity', '활동 적극성', '높여', '낮춰'], ['boldness', '투자 과감성', '높여', '낮춰']]) {
      const signs = list.map((f) => Math.sign(f[`${dim}Delta`]));
      const pos = signs.filter((x) => x > 0).length / s.n;
      const neg = signs.filter((x) => x < 0).length / s.n;
      if (pos < thresholds.consensus && neg < thresholds.consensus) continue;
      const dir = pos >= thresholds.consensus ? 1 : -1;
      if (!once(`trait:${dim}:${dir}`)) continue;
      out.push({
        layer: 'company', fingerprint: `type-trait:${fp}:${dim}:${dir}`, category: '제안 강도 (유형 규칙)',
        text: `${label}에게는 ${name}을 기본보다 ${dir > 0 ? up : down} 제안한다.`,
        rule: { type: 'traitShift', when, [dim]: dir * 15 },
        evidence: { ...evidence, summary: `안건 ${scenarios.size}개, 평가 ${s.n}건 중 ${Math.round(Math.max(pos, neg) * 100)}%가 ${name}을 ${dir > 0 ? '높이' : '낮추'}는 쪽으로 평가` },
      });
    }
  }
}

const median = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};
const niceNumber = (v) => {
  const abs = Math.abs(v);
  const step = abs >= 1000 ? 100 : abs >= 100 ? 10 : abs >= 10 ? 1 : 0.5;
  return Math.round(v / step) * step;
};
// PB 한 명의 여러 답은 평균 방향 하나로 센다.
const votesByPb = (list, read) => [...groupBy(list, (f) => f.pbId).values()].map((fs) => Math.sign(fs.reduce((sum, f) => sum + read(f), 0)));

// 기준집 안건에서 나오는 후보: 발동 조건, 기준값, 제안 구성, 충돌 해소, 처리 방식, 연락 시점
function deriveCaseSignals({ bySc, feedback, caseInfo, params, conflictNow, thresholds, out }) {
  for (const [key, list] of bySc) {
    const info = caseInfo(key);
    if (info.legacy) continue;
    const pbs = new Set(list.map((f) => f.pbId));
    if (pbs.size < thresholds.minPbs) continue;
    const n = list.length;
    const base = { scenario: key, pbs: [...new Set(list.map((f) => f.pbName))], n, feedbackIds: list.map((f) => f.id) };
    const share = (pred) => list.filter(pred).length / n;
    const rules = (info.ruleIds || []).join('·');
    const noiseN = list.filter((f) => f.triggerView === 'noise').length;
    const noise = noiseN / n;
    if (noise >= thresholds.consensus) {
      out.push({
        layer: 'company', fingerprint: `trigger:${key}:noise`, category: '발동 조건',
        text: `'${info.title}' 같은 상황은 PB에게 알리지 않는다 (${rules}).`,
        rule: { type: 'actionPreference', when: { case: key }, action: 'no_action' },
        evidence: { ...base, summary: `평가 ${n}건 중 ${noiseN}건(${Math.round(noise * 100)}%)이 '알릴 필요 없음'으로 평가` },
      });
    }
    const lateN = list.filter((f) => f.triggerView === 'late').length;
    const late = lateN / n;
    if (late >= thresholds.consensus) {
      out.push({
        layer: 'company', fingerprint: `trigger:${key}:late`, category: '발동 조건',
        text: `'${info.title}' 같은 상황은 지금보다 일찍 PB에게 알린다 (${rules} 기준값 재검토).`,
        rule: null,
        evidence: { ...base, summary: `평가 ${n}건 중 ${lateN}건(${Math.round(late * 100)}%)이 '더 일찍 알렸어야 함'으로 평가` },
      });
    }
    const timing = Object.entries(summarizeScenario(list).timing).sort((a, b) => b[1] - a[1])[0];
    const baseTiming = list[list.length - 1].baselineMeta?.timing;
    if (timing && timing[1] / n >= thresholds.consensus && baseTiming && timing[0] !== baseTiming) {
      out.push({
        layer: 'company', fingerprint: `timing:${key}:${timing[0]}`, category: '연락 시점',
        text: `'${info.title}' 같은 상황의 연락 시점은 '${TIMINGS[timing[0]]}'로 한다.`,
        rule: { type: 'timing', when: { case: key }, timing: timing[0] },
        evidence: { ...base, summary: `평가 ${n}건 중 ${timing[1]}건(${Math.round((timing[1] / n) * 100)}%)이 '${TIMINGS[timing[0]]}' 선택 (AI 기본: '${TIMINGS[baseTiming]}')` },
      });
    }
    const rejected = {};
    for (const f of list) for (const c of f.components?.rejected || []) if (!c.id.startsWith('item:')) (rejected[c.id] ||= { ...c, pbs: new Set() }).pbs.add(f.pbId);
    for (const c of Object.values(rejected)) {
      if (c.pbs.size / pbs.size >= thresholds.removal) {
        out.push({
          layer: 'company', fingerprint: `component:${key}:${c.id}`, category: '제안 구성',
          text: `'${info.title}' 같은 상황에서는 ${c.kind} '${c.text}'을(를) 넣지 않는다.`,
          rule: { type: 'componentBan', when: { case: key }, component: c.id },
          evidence: { ...base, summary: `PB ${pbs.size}명 중 ${c.pbs.size}명이 불필요하다고 표시` },
        });
      }
    }
  }

  // 처리 방식은 같은 감지기(규칙 묶음)의 안건을 모아 본다.
  const byDetector = groupBy(feedback.filter((f) => f.execution && f.baselineMeta?.detector), (f) => f.baselineMeta.detector);
  for (const [detector, list] of byDetector) {
    if (new Set(list.map((f) => f.pbId)).size < thresholds.minPbs) continue;
    const top = Object.entries(summarizeScenario(list).execution).sort((a, b) => b[1] - a[1])[0];
    const baseMode = list[list.length - 1].baselineMeta.mode;
    if (top && top[1] / list.length >= thresholds.consensus && top[0] !== baseMode) {
      out.push({
        layer: 'company', fingerprint: `execution:${detector}:${top[0]}`, category: '처리 방식',
        text: `${DETECTOR_LABELS[detector] || detector} 안건은 '${EXECUTION_MODES[top[0]]}'${josaRo(EXECUTION_MODES[top[0]])} 처리한다.`,
        rule: { type: 'execution', when: { detector }, mode: top[0] },
        evidence: { pbs: [...new Set(list.map((f) => f.pbName))], n: list.length, summary: `평가 ${list.length}건 중 ${top[1]}건(${Math.round((top[1] / list.length) * 100)}%)이 '${EXECUTION_MODES[top[0]]}' 처리를 선택`, feedbackIds: list.map((f) => f.id) },
      });
    }
  }

  // 기준값과 충돌 해소는 안건을 가로질러 같은 항목끼리 모은다. PB 한 명이 한 표다.
  for (const p of params) {
    const list = feedback.filter((f) => f.thresholdViews?.[p.id]);
    const voters = new Set(list.map((f) => f.pbId)).size;
    if (voters < thresholds.minPbs) continue;
    const votes = votesByPb(list, (f) => f.thresholdViews[p.id].dir);
    for (const dir of [1, -1]) {
      const count = votes.filter((v) => v === dir).length;
      if (count / votes.length < thresholds.marketShare) continue;
      const given = list.filter((f) => Math.sign(f.thresholdViews[p.id].dir) === dir && f.thresholdViews[p.id].value != null).map((f) => f.thresholdViews[p.id].value);
      const value = given.length ? niceNumber(median(given)) : niceNumber(p.current * (dir > 0 ? 1.5 : 0.67));
      if (value === p.current) continue;
      out.push({
        layer: 'company', fingerprint: `threshold:${p.id}:${value}`, category: '기준값',
        text: `${paramLabel(p.label)}을 ${p.current}${p.unit}에서 ${value}${p.unit}${josaRo(p.unit)} 바꾼다 (${p.rule}).`,
        rule: { type: 'threshold', param: p.id, value },
        evidence: { pbs: [...new Set(list.map((f) => f.pbName))], n: list.length, summary: `PB ${votes.length}명 중 ${count}명(${Math.round((count / votes.length) * 100)}%)이 '${thresholdDirLabel(dir, p.current)}'${given.length ? `, 제시값 중앙값 ${median(given)}${p.unit}` : ''} · 근거구분: ${p.basis}`, feedbackIds: list.map((f) => f.id) },
      });
    }
  }
  for (const [id, c] of Object.entries(CONFLICTS)) {
    const list = feedback.filter((f) => f.conflictChoice?.[id]);
    const latest = new Map();
    for (const f of list) latest.set(f.pbId, f.conflictChoice[id]);
    if (latest.size < thresholds.minPbs) continue;
    const counts = {};
    for (const opt of latest.values()) counts[opt] = (counts[opt] || 0) + 1;
    const [opt, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (count / latest.size >= thresholds.marketShare && opt !== conflictNow(id) && c.options[opt]) {
      out.push({
        layer: 'company', fingerprint: `conflict:${id}:${opt}`, category: '충돌 해소',
        text: `${c.title}: ${c.options[opt]} (${id}).`,
        rule: { type: 'conflictPriority', conflict: id, option: opt },
        evidence: { pbs: [...new Set(list.map((f) => f.pbName))], n: list.length, summary: `PB ${latest.size}명 중 ${count}명이 '${c.options[opt]}'를 선택`, feedbackIds: list.map((f) => f.id) },
      });
    }
  }
}

// PB 한 명을 한 표로 세어 시장별 판단 보정 후보를 만든다. 한 사람이 여러 안건을 평가해도 표가 늘지 않는다.
function deriveMarketViews({ feedback, mName, thresholds, out }) {
  const byMarket = groupBy(feedback.filter(hasMarketView), (f) => f.marketId);
  for (const [marketId, list] of byMarket) {
    const votes = [...groupBy(list, (f) => f.pbId).values()];
    const n = votes.length;
    if (n < thresholds.minPbs) continue;
    const when = { market: marketId };
    const quotes = list.filter((f) => f.marketView.reason).slice(0, 3).map((f) => `${f.pbName}: ${f.marketView.reason.slice(0, 70)}`);
    const evidence = { pbs: [...new Set(list.map((f) => f.pbName))], n: list.length, quotes, feedbackIds: list.map((f) => f.id) };
    const stanceOf = (fs) => Math.sign(fs.reduce((sum, f) => sum + f.marketView.stance, 0));
    for (const dir of [1, -1]) {
      const count = votes.filter((fs) => stanceOf(fs) === dir).length;
      if (count / n >= thresholds.marketShare) {
        out.push({
          layer: 'company', fingerprint: `market:${marketId}:stance:${dir}`, category: '시장 판단',
          text: `${mName(marketId)}: PB 다수는 이 시장을 새봄의 판단보다 ${dir > 0 ? '낙관적으로' : '신중하게'} 봅니다.`,
          rule: { type: 'marketView', when, boldness: dir * 10 },
          evidence: { ...evidence, summary: `PB ${n}명 중 ${count}명이 ${dir > 0 ? '더 낙관' : '더 신중'}` },
        });
      }
    }
    for (const [tag, label] of Object.entries(ASSET_VIEWS)) {
      const netOf = (fs) => Math.sign(fs.reduce((sum, f) => sum + ((f.marketView.up || []).includes(tag) ? 1 : 0) - ((f.marketView.down || []).includes(tag) ? 1 : 0), 0));
      for (const dir of [1, -1]) {
        const count = votes.filter((fs) => netOf(fs) === dir).length;
        if (count / n >= thresholds.marketShare) {
          out.push({
            layer: 'company', fingerprint: `market:${marketId}:${tag}:${dir}`, category: '시장 판단',
            text: `${mName(marketId)}: '${label}' 자산을 새봄의 판단보다 ${dir > 0 ? '유리하게' : '불리하게'} 봅니다.`,
            rule: { type: 'marketView', when, tilts: { [tag]: dir * 0.5 } },
            evidence: { ...evidence, summary: `PB ${n}명 중 ${count}명이 '${label}' 자산을 AI PB보다 ${dir > 0 ? '유리하게' : '불리하게'} 봄` },
          });
        }
      }
    }
  }
}

// 합의가 안 된 안건에서 한 PB가 반복해서 고르는 활동은 그 PB의 스타일로 본다.
function deriveSplitLeans({ bySc, thresholds, out }) {
  const picks = new Map();
  for (const list of bySc.values()) {
    if (new Set(list.map((f) => f.pbId)).size < thresholds.minPbs) continue;
    if (summarizeScenario(list).consensus >= thresholds.consensus) continue;
    for (const f of list) {
      if (!picks.has(f.pbId)) picks.set(f.pbId, []);
      picks.get(f.pbId).push(f);
    }
  }
  for (const [pbId, list] of picks) {
    const dist = {};
    for (const f of list) dist[f.preferredAction] = (dist[f.preferredAction] || 0) + 1;
    const [action, count] = Object.entries(dist).sort((a, b) => b[1] - a[1])[0];
    if (count >= thresholds.minSessions && count / list.length >= thresholds.leanShare) {
      out.push({
        layer: 'pb', pbId, fingerprint: `lean:${pbId}:${action}`, category: '활동 스타일',
        text: `의견이 갈리는 안건에서는 '${friendlyAction(action)}'을 택하는 편이다.`,
        rule: null,
        evidence: { summary: `의견이 갈린 안건 ${list.length}건 중 ${count}건`, feedbackIds: list.map((f) => f.id) },
      });
    }
  }
}

// 후보로 올리기 전 단계의 현황. PB 답변이 드러나므로 관리자에게만 보여 준다.
export function reviewSummary({ feedback, markets, clients, thresholds = THRESHOLDS, caseTitle = (id) => id, params = [] }) {
  const nameOfMarket = (id) => markets.find((m) => m.id === id)?.name || id;
  const marketRows = markets.map((m) => {
    const list = feedback.filter((f) => f.marketId === m.id);
    const views = list.filter(hasMarketView);
    const tally = (key) => {
      const counts = {};
      for (const f of views) for (const tag of f.marketView[key] || []) counts[tag] = (counts[tag] || 0) + 1;
      return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([tag, n]) => ({ tag, label: ASSET_VIEWS[tag] || tag, n }));
    };
    const score = list.map((f) => f.scores.market).filter((v) => v != null);
    return {
      id: m.id, name: m.name, n: list.length, pbs: new Set(list.map((f) => f.pbId)).size,
      score: score.length ? Math.round(avg(score) * 10) / 10 : null,
      stance: { up: views.filter((f) => f.marketView.stance > 0).length, same: views.filter((f) => f.marketView.stance === 0).length, down: views.filter((f) => f.marketView.stance < 0).length },
      up: tally('up'), down: tally('down'),
      reasons: views.filter((f) => f.marketView.reason).slice(-5).map((f) => ({ pb: f.pbName, text: f.marketView.reason })),
    };
  });
  const splits = [];
  for (const [key, list] of groupBy(feedback, (f) => f.caseId)) {
    if (new Set(list.map((f) => f.pbId)).size < thresholds.minPbs) continue;
    const s = summarizeScenario(list);
    if (s.consensus >= thresholds.consensus) continue;
    splits.push({ key, title: caseTitle(key), n: s.n, consensus: s.consensus, dist: Object.entries(s.actionDist).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ label: ACTIONS[id] || id, n })) });
  }
  const unclassified = feedback
    .filter((f) => !KEYWORDS.some((k) => k.re.test(`${f.comment} ${f.principle}`)))
    .map((f) => ({ pb: f.pbName, title: caseTitle(f.caseId), text: f.comment }));
  // 기준값별 PB 의견. 원문에 수치가 없던 임시값부터 확정할 수 있도록 근거구분을 함께 보여 준다.
  const paramRows = params.map((p) => {
    const views = feedback.filter((f) => f.thresholdViews?.[p.id]).map((f) => f.thresholdViews[p.id]);
    return { id: p.id, label: p.label, unit: p.unit, basis: p.basis, rule: p.rule, current: p.current, down: views.filter((v) => v.dir < 0).length, same: views.filter((v) => v.dir === 0).length, up: views.filter((v) => v.dir > 0).length, values: views.map((v) => v.value).filter((v) => v != null) };
  }).filter((r) => r.down + r.same + r.up > 0);
  const conflictRows = Object.entries(CONFLICTS).map(([id, c]) => {
    const counts = {};
    for (const f of feedback) if (f.conflictChoice?.[id]) counts[f.conflictChoice[id]] = (counts[f.conflictChoice[id]] || 0) + 1;
    return { id, title: c.title, options: Object.entries(c.options).map(([opt, label]) => ({ opt, label, n: counts[opt] || 0, isDefault: opt === c.default })) };
  }).filter((r) => r.options.some((o) => o.n));
  return { markets: marketRows, splits, unclassified, params: paramRows, conflicts: conflictRows };
}

// 이미 결정한 후보는 다시 올리지 않는다.
export function saveCandidates(db, cands) {
  const ins = db.prepare(`INSERT OR IGNORE INTO candidates (layer, pb_id, fingerprint, category, text, rule, evidence, impact, source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const upd = db.prepare(`UPDATE candidates SET text=?, rule=?, evidence=?, impact=?, source=? WHERE fingerprint=? AND status='pending'`);
  let added = 0;
  for (const c of cands) {
    const ruleJson = c.rule ? JSON.stringify(c.rule) : null;
    const evJson = JSON.stringify(c.evidence || {});
    const impJson = JSON.stringify(c.impact || {});
    const src = c.source || 'stat';
    const r = ins.run(c.layer, c.pbId ?? null, c.fingerprint, c.category, c.text, ruleJson, evJson, impJson, src, now());
    if (r.changes) added += 1;
    else upd.run(c.text, ruleJson, evJson, impJson, src, c.fingerprint);
  }
  return added;
}

export function listCandidates(db, { status, layer, pbId } = {}) {
  const conds = [];
  const args = [];
  if (status) { conds.push('status=?'); args.push(status); }
  if (layer) { conds.push('layer=?'); args.push(layer); }
  if (pbId != null) { conds.push('pb_id=?'); args.push(pbId); }
  const sql = `SELECT c.*, p.name AS pb_name FROM candidates c LEFT JOIN pbs p ON p.id=c.pb_id ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY c.id DESC`;
  return db.prepare(sql).all(...args).map((r) => ({
    id: r.id, layer: r.layer, pbId: r.pb_id, pbName: r.pb_name, fingerprint: r.fingerprint, category: r.category, text: r.text, rule: parse(r.rule), evidence: parse(r.evidence, {}), impact: parse(r.impact, {}), source: r.source || 'stat', status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at, appliedVersion: r.applied_version, createdAt: r.created_at,
  }));
}

// 단순 거절·방향 불일치: 같은 안건에서 PB 여러 명이 제안을 부적합으로 봤지만 대안이 모이지 않은 경우.
// 대안이 모인 경우는 제안 형태 후보(actionPreference)가 따로 만든다.
const REJECT_RE = /별로|아닌 ?것 ?같|아니다|아님|안 ?맞|못 ?쓰|쓸 ?수 ?없|이상하|틀렸|말이 ?안|비추|의미 ?없|필요 ?없|과하다|부담|엉뚱|글쎄|에바|아니요/;
export function deriveRejectionCandidates({ feedback, caseTitle = (id) => id, minPbs = 2 }) {
  const byCase = new Map();
  for (const f of feedback) {
    if (!byCase.has(f.caseId)) byCase.set(f.caseId, new Map());
    byCase.get(f.caseId).set(f.pbId, f);
  }
  const out = [];
  for (const [caseId, m] of byCase) {
    const latest = [...m.values()];
    const avgOf = (f) => {
      const v = Object.values(f.scores || {}).filter((x) => Number.isFinite(x));
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    const rejecters = latest.filter((f) => {
      const a = avgOf(f);
      return (a != null && a <= 2.5) || (REJECT_RE.test(f.comment || '') && f.preferredAction !== f.baselineAction) || (a != null && a <= 3 && REJECT_RE.test(f.comment || ''));
    });
    if (rejecters.length < minPbs || rejecters.length / latest.length < 0.5) continue;
    const alt = {};
    for (const f of rejecters) if (f.preferredAction !== f.baselineAction) alt[f.preferredAction] = (alt[f.preferredAction] || 0) + 1;
    const top = Object.entries(alt).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] / rejecters.length >= 0.6 && top[1] >= minPbs) continue;
    const altText = Object.entries(alt).map(([a, n]) => `'${ACTIONS[a] || a}' ${n}명`).join(', ');
    out.push({
      layer: 'company', pbId: null, fingerprint: `reject:${caseId}`, category: '제안 재검토', rule: null, source: 'stat',
      text: `${caseId} 안건의 AI 제안을 다시 설계한다. PB ${latest.length}명 중 ${rejecters.length}명이 제안이 맞지 않다고 평가했지만, 대신할 제안은 의견이 모이지 않았다.`,
      evidence: {
        scenario: caseId, pbs: rejecters.map((f) => f.pbName), n: rejecters.length,
        summary: `${caseTitle(caseId)}: PB ${latest.length}명 중 ${rejecters.length}명이 제안이 맞지 않다고 평가${altText ? `, 대신 고른 제안은 ${altText}` : ', 대신할 제안은 고르지 않음'}`,
        quotes: rejecters.slice(0, 3).map((f) => `${f.pbName}: ${(f.comment || '').slice(0, 70)}`), feedbackIds: rejecters.map((f) => f.id),
      },
    });
  }
  return out;
}
