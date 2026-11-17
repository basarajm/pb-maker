// V2 화면(업무 도구형 UI)을 위한 API. 기존 API·데이터는 그대로 두고, V2에 필요한 것만 더한다.
// - 안건 상태: 미평가 / 평가 완료 두 가지. 안건을 열기만 해서는 바뀌지 않고, 평가를 제출해야 평가 완료가 된다.
// - 작성 중: PB별·안건별 임시 저장(drafts)이 있으면 미평가 목록에 '작성 중'으로 표시한다.
// - 평가서 새 항목: 우선순위 투표(상/중/하), 영역별 별점 4개, 시황별 상품 체크 규칙.
import { now, parse } from './db.js';
import { allFeedback, summarizeScenario } from './analysis.js';
import { ACTIONS } from './engine.js';
import { CATEGORIES, NATURES, EXECUTION_MODES, TIMINGS, TRIGGER_VIEWS } from './cases.js';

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
  if (typeof v === 'string') return v.replace(/수습 ?PB ?새봄/g, 'AI PB').replace(/수습 ?PB/g, 'AI PB').replace(/새봄/g, 'AI PB');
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

export function registerV2(ctx) {
  const { route, db, HttpError, caseOf, caseScene, sessionView, getSession, normalize, openSessionRow, chatTurn, markets, clients, caseData, canSeeAnswers, isArchived, readJson } = ctx;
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
    });
  };

  route('POST', '/api/v2/review', async ({ me, body }) => {
    const caseId = String(body.caseId || '');
    // 이미 제출한 안건은 제출한 세션을 연다. 안건을 열어도 평가 상태는 바뀌지 않는다.
    const row = await openSessionRow(me, caseId, false);
    return reviewView(me, row);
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
        throw new HttpError(400, '시황 규칙의 시황·움직임·상품·할 일을 모두 채워 주세요');
      }
      return { ...rule, text: ruleText(rule) };
    });
  };

  route('POST', '/api/v2/sessions/:id/submit', ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.status !== 'open') throw new HttpError(400, '이미 제출한 평가입니다');
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 제출할 수 있습니다');
    const k = caseOf(s.case_id);
    const baseline = normalize(parse(s.baseline), k);
    const final = normalize(parse(s.current), k);
    if (!PRIORITIES.includes(body.priority)) throw new HttpError(400, '이 안건을 얼마나 우선해서 다뤄야 할지 골라 주세요');
    if (!TRIGGER_VIEWS[body.triggerView]) throw new HttpError(400, '알림 시점이 적절했는지 골라 주세요');
    const thresholdViews = {};
    for (const t of baseline.situation?.thresholds || []) {
      const v = body.thresholdViews?.[t.id];
      if (!v || v.dir == null) throw new HttpError(400, `${t.id} ${t.label} 수치가 적절한지 골라 주세요`);
      const dir = Math.sign(Number(v.dir) || 0);
      let value = null;
      if (dir) {
        value = Number(String(v.value ?? '').replace(/[,\s]/g, ''));
        if (String(v.value ?? '').trim() === '' || !Number.isFinite(value)) throw new HttpError(400, `${t.label} 제안값을 숫자로 적어 주세요`);
      }
      thresholdViews[t.id] = { dir, value };
    }
    const scores = {};
    for (const item of V2_SCORE_ITEMS) {
      const v = Number(body.scores?.[item.id]);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${item.label} 별점을 선택해 주세요`);
      scores[item.id] = v;
    }
    const comment = String(body.comment || '').trim().slice(0, 2000);
    if (!comment) throw new HttpError(400, '어떤 근거로 평가하셨는지 적어 주세요');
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
      return { ok: true, status: 'done', feedbackId: Number(r.lastInsertRowid), rules: rules.length };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });

  // 평가를 제출한 뒤에만 AI와 대화하며 제안서를 고친다. 고친 제안은 세션의 최종안(정답 데이터)으로 남는다.
  route('POST', '/api/v2/sessions/:id/revise', async ({ me, params, body }) => {
    const s = getSession(Number(params[0]), me);
    if (s.pb_id !== me.id) throw new HttpError(403, '본인 평가만 고칠 수 있습니다');
    if (s.status !== 'submitted') throw new HttpError(400, '평가를 제출한 뒤 제안서를 고칠 수 있어요');
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, '내용을 입력해 주세요');
    const r = await chatTurn(s, text);
    db.prepare('UPDATE feedback SET final_action=? WHERE session_id=?').run(r.proposal.action, s.id);
    const revisions = db.prepare(`SELECT meta FROM messages WHERE session_id=? AND role='ai'`).all(s.id).filter((m) => parse(m.meta, {}).revised).length;
    return term({ reply: r.reply, revised: r.revised, proposal: normalize(r.proposal, caseOf(s.case_id)), revision: revisions + 1 });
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

  return { caseScene };
}
