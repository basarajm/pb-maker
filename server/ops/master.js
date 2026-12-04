// 전체 마스터 데이터 DB CRUD (case / product / threshold / market / client)
// 초기 seed JSON과 scenario_assets 테이블 오버라이드를 결합해 무중단 편집·복제·비활성화(archive)를 지원한다.
import { now, parse } from '../db.js';
import { CATEGORIES, NATURES, DETECTORS } from '../cases.js';
import { TYPE_LABELS } from '../engine.js';

const KINDS = new Set(['market', 'client', 'product', 'case', 'threshold']);

export function createMasterStore(db, { seedMarkets, seedClients, seedProducts, seedCases, seedThresholds }) {
  const seeds = {
    market: seedMarkets,
    client: seedClients,
    product: seedProducts,
    case: seedCases,
    threshold: seedThresholds,
  };

  function merged(kind, { includeArchived = false } = {}) {
    const seed = seeds[kind] || [];
    const rows = db.prepare('SELECT id, data FROM scenario_assets WHERE kind=?').all(kind);
    const custom = new Map(rows.map((r) => [r.id, parse(r.data)]));
    const all = [
      ...seed.map((s) => (custom.has(s.id) ? { ...s, ...custom.get(s.id) } : s)),
      ...[...custom.values()].filter((c) => c && !seed.some((s) => s.id === c.id)),
    ];
    return includeArchived ? all : all.filter((x) => !x.archived);
  }

  function validate(kind, d) {
    if (!KINDS.has(kind)) throw new Error('지원하지 않는 마스터 종류입니다');
    if (!d || typeof d !== 'object') throw new Error('데이터 객체가 필요합니다');
    if (!/^[a-zA-Z0-9_-]{1,30}$/.test(String(d.id || ''))) {
      throw new Error('id는 영문·숫자·하이픈·밑줄 30자 이내여야 합니다');
    }
    if (kind === 'market') {
      const miss = ['name', 'summary', 'regime', 'sections', 'aiView', 'tilts'].filter((k) => d[k] == null);
      if (miss.length) throw new Error(`필수 항목이 없습니다: ${miss.join(', ')}`);
    } else if (kind === 'client') {
      const miss = ['name', 'tagline', 'familiarityLabel', 'profile', 'holdings', 'events'].filter((k) => d[k] == null);
      if (miss.length) throw new Error(`필수 항목이 없습니다: ${miss.join(', ')}`);
    } else if (kind === 'product') {
      if (!String(d.name || '').trim()) throw new Error('상품명을 입력해 주세요');
      if (!TYPE_LABELS[d.type]) throw new Error('올바른 상품 유형(type)을 선택해 주세요');
      const risk = Number(d.risk);
      if (!Number.isInteger(risk) || risk < 1 || risk > 6) throw new Error('위험등급(risk)은 1~6 사이 정수여야 합니다');
      if (/(선물|옵션|암호화폐|코인|비트코인|가상자산)/i.test(`${d.name} ${d.desc || ''}`)) {
        throw new Error('회사정책 금지 자산(선물·옵션·암호화폐)은 상품 유니버스에 등록할 수 없습니다');
      }
      d.risk = risk;
    } else if (kind === 'threshold') {
      if (!String(d.label || '').trim()) throw new Error('기준 항목명을 입력해 주세요');
      const val = Number(d.value);
      if (!Number.isFinite(val)) throw new Error('기준값(value)은 숫자여야 합니다');
      d.value = val;
      d.unit = String(d.unit || '');
      d.basis = String(d.basis || '현업 운영 추가');
      d.rule = String(d.rule || '');
    } else if (kind === 'case') {
      if (!String(d.title || '').trim()) throw new Error('안건 제목을 입력해 주세요');
      if (!String(d.trigger || '').trim()) throw new Error('안건 감지 계기(설명)를 입력해 주세요');
      if (!CATEGORIES[d.category] || d.category === 'Z') throw new Error('대분류(A~L)를 선택해 주세요');
      if (!NATURES[d.nature]) d.nature = 'combined';
      if (!DETECTORS.includes(d.detector)) d.detector = 'custom';
      if (!Array.isArray(d.ruleIds)) d.ruleIds = [];
      if (!Array.isArray(d.situation)) d.situation = [d.trigger];
      if (!d.facts || typeof d.facts !== 'object') d.facts = {};
    }
  }

  function save(kind, d, actorName) {
    validate(kind, d);
    db.prepare(`INSERT OR REPLACE INTO scenario_assets (kind, id, data, updated_by, updated_at) VALUES (?,?,?,?,?)`)
      .run(kind, d.id, JSON.stringify(d), actorName, now());
    db.exec('DELETE FROM case_baselines');
    return d;
  }

  function archiveOrDelete(kind, id, actorName, { restore = false } = {}) {
    if (!KINDS.has(kind)) throw new Error('지원하지 않는 마스터 종류입니다');
    const all = merged(kind, { includeArchived: true });
    const item = all.find((x) => x.id === id);
    if (!item) throw new Error('항목을 찾을 수 없습니다');
    const next = { ...item, archived: !restore };
    db.prepare(`INSERT OR REPLACE INTO scenario_assets (kind, id, data, updated_by, updated_at) VALUES (?,?,?,?,?)`)
      .run(kind, id, JSON.stringify(next), actorName, now());
    db.exec('DELETE FROM case_baselines');
    return next;
  }

  return {
    markets: (opts) => merged('market', opts),
    clients: (opts) => merged('client', opts),
    products: (opts) => merged('product', opts),
    cases: (opts) => merged('case', opts),
    thresholds: (opts) => merged('threshold', opts),
    list: (kind, opts) => merged(kind, opts),
    save,
    archiveOrDelete,
  };
}
