// 피드백 비교와 가이드라인 후보 도출. 공통 패턴은 회사정책 후보, 개인 차이는 PB 취향 후보가 된다.
import { ACTIONS, SCORE_ITEMS } from './engine.js';
import { now, parse } from './db.js';

export const THRESHOLDS = { minPbs: 3, consensus: 0.7, removal: 0.6, traitDiff: 7, minSessions: 2, keywordShare: 0.6 };

const KEYWORDS = [
  { key: '분할', re: /분할|나눠서|나누어/, label: '매매와 자금 이동은 분할로 실행한다' },
  { key: '고령', re: /고령|어르신|청력|보호자|가족 동석/, label: '고령 고객은 이해 여부를 재확인하는 절차를 더 둔다' },
  { key: '세금', re: /세금|절세|양도세|종합과세|손익통산|증여/, label: '제안 시 세후 효과를 함께 설명한다' },
  { key: '환율', re: /환율|환헤지|달러/, label: '해외자산 제안 시 환 노출을 명시한다' },
  { key: '유동성', re: /유동성|환매|비상자금|운영자금/, label: '제안 전에 고객의 유동성과 비상자금을 확인한다' },
  { key: '정보파악', re: /먼저 파악|더 물어|추가 확인|니즈 확인|정보가 부족/, label: '정보가 부족하면 제안보다 질문을 먼저 한다' },
  { key: '심리', re: /심리|감정|안심|위로|격앙|달래/, label: '손실 고객에게는 제안 전에 상황 설명과 공감을 먼저 한다' },
  { key: '가족', re: /배우자|자녀|가족/, label: '가족 관련 자금 계획은 가족 의사를 함께 확인한다' },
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
    removed: parse(r.removed, []), added: parse(r.added, []), comment: r.comment, principle: r.principle, createdAt: r.created_at,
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

export function deriveCandidates({ feedback, markets, clients, products, thresholds = THRESHOLDS }) {
  const out = [];
  const mName = (id) => markets.find((m) => m.id === id)?.name || id;
  const cName = (id) => { const c = clients.find((x) => x.id === id); return c ? `${c.name} (${c.tagline})` : id; };
  const pName = (id) => products.find((p) => p.id === id)?.name || id;
  const bySc = groupBy(feedback, (f) => `${f.marketId}:${f.clientId}`);

  for (const [key, list] of bySc) {
    const [marketId, clientId] = key.split(':');
    const pbs = new Set(list.map((f) => f.pbId));
    if (pbs.size < thresholds.minPbs) continue;
    const s = summarizeScenario(list);
    const scenarioLabel = `[${mName(marketId)}] × ${cName(clientId)}`;
    const when = { market: marketId, client: clientId };
    const baseEvidence = { scenario: key, pbs: [...new Set(list.map((f) => f.pbName))], n: s.n, feedbackIds: list.map((f) => f.id) };

    const baselineAction = list[list.length - 1].baselineAction;
    if (s.consensus >= thresholds.consensus && s.topAction !== baselineAction) {
      out.push({
        layer: 'company', fingerprint: `action:${key}:${s.topAction}`, category: '활동 유형',
        text: `${scenarioLabel} 상황의 기본 활동은 '${ACTIONS[baselineAction]}'이 아니라 '${ACTIONS[s.topAction]}'으로 한다.`,
        rule: { type: 'actionPreference', when, action: s.topAction },
        evidence: { ...baseEvidence, summary: `PB ${pbs.size}명 중 ${Math.round(s.consensus * 100)}%가 '${ACTIONS[s.topAction]}'을 선택` },
      });
    }
    for (const [id, count] of Object.entries(s.removed)) {
      if (count / s.n >= thresholds.removal) {
        out.push({
          layer: 'company', fingerprint: `ban:${key}:${id}`, category: '상품 제외',
          text: `${scenarioLabel} 상황에서는 ${pName(id)}을 제안하지 않는다.`,
          rule: { type: 'productBan', when, productId: id },
          evidence: { ...baseEvidence, summary: `${count}/${s.n}명이 제외 의견` },
        });
      }
    }
    for (const [dim, label, up, down] of [['activity', '활동 적극성', '높여', '낮춰'], ['boldness', '투자 과감성', '높여', '낮춰']]) {
      const key2 = `${dim}Delta`;
      const signs = list.map((f) => Math.sign(f[key2]));
      const pos = signs.filter((x) => x > 0).length / s.n;
      const neg = signs.filter((x) => x < 0).length / s.n;
      if (pos >= thresholds.consensus || neg >= thresholds.consensus) {
        const dir = pos >= thresholds.consensus ? 1 : -1;
        out.push({
          layer: 'company', fingerprint: `trait:${key}:${dim}:${dir}`, category: '제안 강도',
          text: `${scenarioLabel} 상황에서는 ${label}을 기본보다 ${dir > 0 ? up : down} 제안한다.`,
          rule: { type: 'traitShift', when, [dim]: dir * 15 },
          evidence: { ...baseEvidence, summary: `${Math.round(Math.max(pos, neg) * 100)}%가 같은 방향 조정 요청` },
        });
      }
    }

    // 합의된 시나리오에서 혼자 다른 의견은 개인 취향 후보로 남긴다.
    if (s.consensus >= thresholds.consensus) {
      for (const f of list) {
        if (f.preferredAction !== s.topAction) {
          out.push({
            layer: 'pb', pbId: f.pbId, fingerprint: `dissent:${f.pbId}:${key}`, category: '활동 스타일',
            text: `${scenarioLabel} 상황에서 다수 의견('${ACTIONS[s.topAction]}')과 달리 '${ACTIONS[f.preferredAction]}'을 선호한다.${f.comment ? ` 근거: ${f.comment.slice(0, 80)}` : ''}`,
            rule: null,
            evidence: { scenario: key, summary: `합의율 ${Math.round(s.consensus * 100)}%에서 이견`, feedbackIds: [f.id] },
          });
        }
      }
    }
  }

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
          evidence: { pbs: [...new Set(hits.map((f) => f.pbName))], n: hits.length, summary: `PB ${pbs.size}/${allPbs.size}명이 '${k.key}' 관련 의견 제시`, quotes: hits.slice(0, 3).map((f) => `${f.pbName}: ${f.comment.slice(0, 70)}`), feedbackIds: hits.map((f) => f.id) },
        });
      }
    }
  }

  // PB별 성향 차이 (동료 평균 대비)
  const byPb = groupBy(feedback, (f) => f.pbId);
  for (const [pbId, list] of byPb) {
    if (list.length < thresholds.minSessions) continue;
    const others = feedback.filter((f) => f.pbId !== pbId);
    if (!others.length) continue;
    for (const [dim, label] of [['activity', '활동 적극성'], ['boldness', '투자 과감성']]) {
      const mine = avg(list.map((f) => f[`${dim}Delta`]));
      const diff = mine - avg(others.map((f) => f[`${dim}Delta`]));
      if (Math.abs(diff) >= thresholds.traitDiff) {
        const dir = diff > 0 ? 1 : -1;
        out.push({
          layer: 'pb', pbId, fingerprint: `bias:${pbId}:${dim}:${dir}`, category: '성향',
          text: `${label}을 동료 평균보다 ${dir > 0 ? '높게' : '낮게'} 선호한다.`,
          rule: { type: 'traitBias', [dim]: dir * 10 },
          evidence: { summary: `평가 ${list.length}건, 동료 대비 평균 ${diff > 0 ? '+' : ''}${diff.toFixed(1)}`, feedbackIds: list.map((f) => f.id) },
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
        evidence: { scenario: `${f.marketId}:${f.clientId}`, summary: '평가서에 직접 입력', feedbackIds: [f.id] },
      });
    }
  }
  return out;
}

// 이미 결정한 후보는 다시 올리지 않는다.
export function saveCandidates(db, cands) {
  const ins = db.prepare(`INSERT OR IGNORE INTO candidates (layer, pb_id, fingerprint, category, text, rule, evidence, created_at) VALUES (?,?,?,?,?,?,?,?)`);
  const upd = db.prepare(`UPDATE candidates SET text=?, evidence=? WHERE fingerprint=? AND status='pending'`);
  let added = 0;
  for (const c of cands) {
    const r = ins.run(c.layer, c.pbId ?? null, c.fingerprint, c.category, c.text, c.rule ? JSON.stringify(c.rule) : null, JSON.stringify(c.evidence), now());
    if (r.changes) added += 1;
    else upd.run(c.text, JSON.stringify(c.evidence), c.fingerprint);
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
    id: r.id, layer: r.layer, pbId: r.pb_id, pbName: r.pb_name, category: r.category, text: r.text, rule: parse(r.rule), evidence: parse(r.evidence, {}), status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at, appliedVersion: r.applied_version, createdAt: r.created_at,
  }));
}
