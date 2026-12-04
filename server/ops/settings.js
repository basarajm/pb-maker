// 시스템 운영 설정 저장소 (SQLite system_settings 테이블 + 안전한 기본값)
import { now } from '../db.js';

export const DEFAULT_SETTINGS = {
  two_person_approval: '0',       // '1'이면 회사정책 승인 시 2인의 서로 다른 정책/시스템관리자 확인 필요
  anonymous_compare: '0',         // '1'이면 일반 PB 비교·토론 화면에서 동료 이름을 익명(PB #1 등)으로 표시
  registration_mode: 'open',      // 'open' | 'invite' (사전 등록 계정만 허용)
  auto_backup_on_policy: '1',     // '1'이면 회사정책 승인·롤백 시 자동 파일 스냅샷 백업
  market_rules_scope: 'all',      // 'all' | 'market'
  llm_provider: '',               // 비어 있으면 환경변수 자동 감지 (anthropic / litellm / none)
  llm_base_url: '',               // LiteLLM 등 내부망 게이트웨이 URL
  llm_model: '',                  // 모델명 오버라이드
};

const ALLOWED_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));

export function getSettings(db) {
  const rows = db.prepare('SELECT key, value, updated_by, updated_at FROM system_settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (ALLOWED_KEYS.has(r.key)) out[r.key] = r.value;
  }
  return out;
}

export function getSetting(db, key) {
  if (!ALLOWED_KEYS.has(key)) return undefined;
  const row = db.prepare('SELECT value FROM system_settings WHERE key=?').get(key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}

export function saveSettings(db, patch, actor = 'system') {
  const ts = now();
  const stmt = db.prepare('INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at) VALUES (?,?,?,?)');
  const changed = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (!ALLOWED_KEYS.has(k)) continue;
    const val = String(v ?? '').trim().slice(0, 300);
    if (k === 'two_person_approval' || k === 'anonymous_compare' || k === 'auto_backup_on_policy') {
      const boolVal = val === '1' || val === 'true' ? '1' : '0';
      stmt.run(k, boolVal, actor, ts);
      changed[k] = boolVal;
      continue;
    }
    if (k === 'registration_mode') {
      const mode = val === 'invite' ? 'invite' : 'open';
      stmt.run(k, mode, actor, ts);
      changed[k] = mode;
      continue;
    }
    if (k === 'market_rules_scope') {
      const scope = val === 'market' ? 'market' : 'all';
      stmt.run(k, scope, actor, ts);
      changed[k] = scope;
      continue;
    }
    stmt.run(k, val, actor, ts);
    changed[k] = val;
  }
  return { settings: getSettings(db), changed };
}
