// 회사정책/PB취향 2중 가이드라인과 버전 이력. 모든 변경은 새 버전을 쌓고 이전 버전은 지우지 않는다.
import { now, parse } from './db.js';

const rowToVersion = (r) => r && { id: r.id, layer: r.layer, pbId: r.pb_id, version: r.version, items: parse(r.items, []), changes: parse(r.changes, []), note: r.note, author: r.author, createdAt: r.created_at };

export function latest(db, layer, pbId = null) {
  const r = layer === 'company'
    ? db.prepare(`SELECT * FROM guideline_versions WHERE layer='company' ORDER BY id DESC LIMIT 1`).get()
    : db.prepare(`SELECT * FROM guideline_versions WHERE layer='pb' AND pb_id=? ORDER BY id DESC LIMIT 1`).get(pbId);
  return rowToVersion(r);
}

export function history(db, layer, pbId = null) {
  const rows = layer === 'company'
    ? db.prepare(`SELECT * FROM guideline_versions WHERE layer='company' ORDER BY id DESC`).all()
    : db.prepare(`SELECT * FROM guideline_versions WHERE layer='pb' AND pb_id=? ORDER BY id DESC`).all(pbId);
  return rows.map(rowToVersion);
}

function nextVersion(prev, major = false) {
  if (!prev) return '1.0';
  const [a, b] = prev.split('.').map(Number);
  return major ? `${a + 1}.0` : `${a}.${b + 1}`;
}

export function addVersion(db, { layer, pbId = null, items, changes, note, author, major = false }) {
  const prev = latest(db, layer, pbId);
  const version = nextVersion(prev?.version, major);
  db.prepare(`INSERT INTO guideline_versions (layer, pb_id, version, items, changes, note, author, created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(layer, pbId, version, JSON.stringify(items), JSON.stringify(changes), note, author, now());
  syncCandidates(db, layer, pbId, items);
  return latest(db, layer, pbId);
}

// 후보 상태와 에피소드 메모리는 항목이 현재 버전에 남아 있는지에 맞춘다. 복원과 삭제 모두 여기를 지난다.
function syncCandidates(db, layer, pbId, items) {
  const ids = new Set(items.map((i) => i.id));
  const set = db.prepare('UPDATE candidates SET status=? WHERE id=?');
  for (const c of db.prepare('SELECT id, status, item_id FROM candidates WHERE layer=? AND pb_id IS ? AND item_id IS NOT NULL').all(layer, pbId)) {
    if (ids.has(c.item_id)) {
      if (c.status !== 'approved') set.run('approved', c.id);
    } else if (c.status === 'approved') set.run('reverted', c.id);
  }
  const setMem = db.prepare('UPDATE agent_memories SET active=? WHERE id=?');
  for (const m of db.prepare('SELECT id, active, item_id FROM agent_memories WHERE layer=? AND pb_id IS ? AND item_id IS NOT NULL').all(layer, pbId)) {
    const want = ids.has(m.item_id) ? 1 : 0;
    if (m.active !== want) setMem.run(want, m.id);
  }
}

export function suppressLesson(db, pbId, fingerprint, reason = '') {
  if (!pbId || !fingerprint) return;
  db.prepare(`INSERT OR REPLACE INTO suppressed_lessons (pb_id, fingerprint, reason, created_at) VALUES (?,?,?,?)`).run(pbId, fingerprint, reason, now());
}

export function unsuppressLesson(db, pbId, fingerprint) {
  if (!pbId || !fingerprint) return;
  db.prepare(`DELETE FROM suppressed_lessons WHERE pb_id=? AND fingerprint=?`).run(pbId, fingerprint);
}

export function suppressedSet(db, pbId) {
  if (!pbId) return new Set();
  return new Set(db.prepare('SELECT fingerprint FROM suppressed_lessons WHERE pb_id=?').all(pbId).map((r) => r.fingerprint));
}

// 항목 연결이 없던 시기에 승인한 후보를 승인 당시 버전의 변경 내역으로 잇는다.
export function linkCandidates(db) {
  const rows = db.prepare(`SELECT * FROM candidates WHERE status='approved' AND item_id IS NULL AND applied_version IS NOT NULL`).all();
  const set = db.prepare('UPDATE candidates SET item_id=? WHERE id=?');
  for (const r of rows) {
    const v = history(db, r.layer, r.pb_id).find((x) => x.version === r.applied_version);
    const change = v?.changes.find((c) => c.op === 'add' && c.text === r.text);
    if (change) set.run(change.id, r.id);
  }
  for (const { layer, pb_id: pbId } of db.prepare('SELECT DISTINCT layer, pb_id FROM candidates').all()) {
    const cur = latest(db, layer, pbId);
    if (cur) syncCandidates(db, layer, pbId, cur.items);
  }
}

export function seedCompany(db, items) {
  if (latest(db, 'company')) return;
  addVersion(db, {
    layer: 'company',
    items: items.map((i) => ({ ...i, layer: 'company' })),
    changes: items.map((i) => ({ op: 'add', id: i.id, text: i.text })),
    note: '초기 회사정책 초안 (준법 부서 검토 전)',
    author: '시스템',
  });
}

// 복원으로 빠진 번호도 다시 쓰지 않는다. 같은 번호가 이력과 인용에서 다른 항목을 가리키면 추적할 수 없다.
function nextItemId(db, layer, pbId, prefix) {
  const items = history(db, layer, pbId).flatMap((v) => v.items);
  const nums = items.map((i) => Number(String(i.id).split('-')[1])).filter(Number.isFinite);
  return `${prefix}-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0')}`;
}

export function applyEdit(db, { layer, pbId = null, op, itemId, text, category, rule, note, author, evidence, fingerprint, auto = false }) {
  const cur = latest(db, layer, pbId);
  const items = cur ? [...cur.items] : [];
  const prefix = layer === 'company' ? 'G' : 'P';
  const changes = [];
  if (op === 'add') {
    const item = { id: nextItemId(db, layer, pbId, prefix), category: category || '기타', text, layer };
    if (rule) item.rule = rule;
    if (fingerprint) item.fingerprint = fingerprint;
    if (auto) item.auto = true;
    items.push(item);
    changes.push({ op, id: item.id, text, evidence });
  } else if (op === 'edit') {
    const i = items.findIndex((x) => x.id === itemId);
    if (i < 0) throw new Error('해당 항목을 찾을 수 없습니다');
    changes.push({ op, id: itemId, before: items[i].text, text, evidence });
    items[i] = { ...items[i], text, category: category || items[i].category };
  } else if (op === 'delete') {
    const i = items.findIndex((x) => x.id === itemId);
    if (i < 0) throw new Error('해당 항목을 찾을 수 없습니다');
    const removed = items[i];
    changes.push({ op, id: itemId, before: removed.text });
    items.splice(i, 1);
    if (layer === 'pb' && pbId && removed.fingerprint) suppressLesson(db, pbId, removed.fingerprint, note || 'PB 직접 삭제');
  } else throw new Error('알 수 없는 변경 유형입니다');
  return addVersion(db, { layer, pbId, items, changes, note: note || '', author });
}

export const INITIAL = 'initial';

function diffItems(from, to) {
  const before = new Map(from.map((i) => [i.id, i]));
  const after = new Map(to.map((i) => [i.id, i]));
  return {
    removed: from.filter((i) => !after.has(i.id)),
    restored: to.filter((i) => !before.has(i.id)),
    changed: to.filter((i) => before.has(i.id) && (before.get(i.id).text !== i.text || before.get(i.id).category !== i.category)).map((i) => ({ ...i, before: before.get(i.id).text })),
  };
}

// 이전 버전을 지우지 않고, 그 시점의 항목을 담은 새 버전을 쌓는다. PB 취향은 항목이 하나도 없던 시점으로도 돌아갈 수 있다.
export function rollback(db, { layer, pbId = null, version, author, reason, expected }) {
  const cur = latest(db, layer, pbId);
  const initial = layer === 'pb' && version === INITIAL;
  const target = initial ? { items: [] } : history(db, layer, pbId).find((v) => v.version === version);
  if (!cur || !target) throw new Error('해당 버전을 찾을 수 없습니다');
  if (expected && cur.version !== expected) throw new Error('그 사이 새 버전이 생겼습니다. 이력을 다시 확인해 주세요');
  const diff = diffItems(cur.items, target.items);
  if (!diff.removed.length && !diff.restored.length && !diff.changed.length) throw new Error('현재 내용과 같아 되돌릴 것이 없습니다');
  const label = initial ? '초기 상태' : `v${version}`;
  const brief = ({ id, text, category }) => ({ id, text, category });
  if (layer === 'pb' && pbId) {
    for (const i of diff.removed) if (i.fingerprint) suppressLesson(db, pbId, i.fingerprint, `되돌림(${label}): ${reason}`);
    for (const i of diff.restored) if (i.fingerprint) unsuppressLesson(db, pbId, i.fingerprint);
  }
  return addVersion(db, {
    layer,
    pbId,
    items: target.items,
    changes: [
      { op: 'rollback', id: label, text: `${label} 시점으로 복원`, reason },
      ...diff.removed.map((i) => ({ op: 'revert', ...brief(i) })),
      ...diff.restored.map((i) => ({ op: 'restore', ...brief(i) })),
      ...diff.changed.map((i) => ({ op: 'edit', ...brief(i), before: i.before })),
    ],
    note: `${label} 시점으로 복원: ${reason}`,
    author,
    major: true,
  });
}

export function versionById(db, id) {
  return rowToVersion(db.prepare('SELECT * FROM guideline_versions WHERE id=?').get(id));
}

const kindOf = (v) => {
  if (v.changes.some((c) => c.op === 'rollback')) return 'rollback';
  if (v.changes.some((c) => c.evidence?.auto)) return 'auto';
  if (v.changes.some((c) => c.evidence)) return 'feedback';
  return v.author === '시스템' ? 'seed' : 'manual';
};

// 버전마다 무엇이 왜 바뀌었는지, 지금도 적용 중인지, 이 시점으로 돌아가면 무엇이 달라지는지를 함께 돌려준다.
export function timeline(db, layer, pbId = null) {
  const versions = history(db, layer, pbId);
  const cur = versions[0];
  const active = new Set((cur?.items || []).map((i) => i.id));
  const cands = new Map(db.prepare('SELECT id, item_id, status FROM candidates WHERE layer=? AND pb_id IS ? AND item_id IS NOT NULL').all(layer, pbId).map((c) => [c.item_id, c]));
  return versions.map((v, idx) => {
    const known = new Map([...(versions[idx + 1]?.items || []), ...v.items].map((i) => [i.id, i]));
    return {
      ...v,
      kind: kindOf(v),
      current: idx === 0,
      changes: v.changes.map((c) => {
        const item = known.get(c.id);
        const cand = c.op === 'add' && cands.get(c.id);
        return { ...c, category: c.category || item?.category, auto: !!item?.rule, active: active.has(c.id), feedbackCount: c.evidence?.feedbackIds?.length || 0, candidateId: cand?.id, candidateStatus: cand?.status };
      }),
      restore: idx === 0 ? null : diffItems(cur.items, v.items),
    };
  });
}

export function initialRestore(db, pbId) {
  const cur = latest(db, 'pb', pbId);
  return cur?.items.length ? diffItems(cur.items, []) : null;
}

// 제안 생성에 쓰는 규칙 세트. PB 취향은 회사정책을 덮어쓰지 못하도록 뒤에 붙이고, 금지·한도 규칙은 회사정책 것만 인정한다.
export function effectiveRules(db, pbId = null) {
  const company = latest(db, 'company')?.items || [];
  const pb = pbId ? latest(db, 'pb', pbId)?.items || [] : [];
  const safePb = pb.filter((i) => !i.rule || ['traitBias', 'productPrefer', 'traitShift', 'proposalPatch'].includes(i.rule.type));
  return [...company, ...safePb];
}

export function traitBias(rules) {
  return rules.filter((r) => r.rule?.type === 'traitBias').reduce((acc, r) => ({ activity: acc.activity + (r.rule.activity || 0), boldness: acc.boldness + (r.rule.boldness || 0) }), { activity: 0, boldness: 0 });
}
