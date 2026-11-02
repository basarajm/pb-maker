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
  return latest(db, layer, pbId);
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

function nextItemId(items, prefix) {
  const nums = items.map((i) => Number(String(i.id).split('-')[1])).filter(Number.isFinite);
  return `${prefix}-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0')}`;
}

export function applyEdit(db, { layer, pbId = null, op, itemId, text, category, rule, note, author, evidence }) {
  const cur = latest(db, layer, pbId);
  const items = cur ? [...cur.items] : [];
  const prefix = layer === 'company' ? 'G' : 'P';
  const changes = [];
  if (op === 'add') {
    const item = { id: nextItemId(items, prefix), category: category || '기타', text, layer };
    if (rule) item.rule = rule;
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
    changes.push({ op, id: itemId, before: items[i].text });
    items.splice(i, 1);
  } else throw new Error('알 수 없는 변경 유형입니다');
  return addVersion(db, { layer, pbId, items, changes, note: note || changes.map((c) => `${c.op} ${c.id}`).join(', '), author });
}

export function rollback(db, { layer, pbId = null, version, author }) {
  const target = history(db, layer, pbId).find((v) => v.version === version);
  if (!target) throw new Error('해당 버전을 찾을 수 없습니다');
  return addVersion(db, {
    layer,
    pbId,
    items: target.items,
    changes: [{ op: 'rollback', id: `v${version}`, text: `v${version} 내용으로 복원` }],
    note: `v${version}으로 복원`,
    author,
    major: true,
  });
}

// 제안 생성에 쓰는 규칙 세트. PB 취향은 회사정책을 덮어쓰지 못하도록 뒤에 붙이고, 금지·한도 규칙은 회사정책 것만 인정한다.
export function effectiveRules(db, pbId = null) {
  const company = latest(db, 'company')?.items || [];
  const pb = pbId ? latest(db, 'pb', pbId)?.items || [] : [];
  const safePb = pb.filter((i) => !i.rule || ['traitBias', 'productPrefer', 'traitShift'].includes(i.rule.type));
  return [...company, ...safePb];
}

export function traitBias(rules) {
  return rules.filter((r) => r.rule?.type === 'traitBias').reduce((acc, r) => ({ activity: acc.activity + (r.rule.activity || 0), boldness: acc.boldness + (r.rule.boldness || 0) }), { activity: 0, boldness: 0 });
}
