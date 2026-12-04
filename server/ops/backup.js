// 내부망 파일 기반 스냅샷 백업 및 복구 모듈
// - SQLite VACUUM INTO 로 온라인 상태에서도 안전한 일관성 있는 .db 파일 생성
// - 동반 JSON 스냅샷(.json) 생성으로 사람이 열람하거나 외부 저장소/학습 파이프라인으로 바로 이관 가능
import fs from 'node:fs';
import path from 'node:path';
import { now, parse } from '../db.js';

const SAFE_NAME = /^[a-zA-Z0-9._-]{1,120}$/;

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function sanitizeTag(tag) {
  return String(tag || 'manual').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'manual';
}

function tableExists(db, name) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);
}

export function buildJsonSnapshot(db, { reason = 'manual', actor = 'system' } = {}) {
  const dump = (table) => (tableExists(db, table) ? db.prepare(`SELECT * FROM ${table}`).all() : []);
  return {
    format: 'pb-maker-snapshot-v3',
    createdAt: now(),
    reason,
    actor,
    tables: {
      pbs: dump('pbs').map(({ pin_hash, ...rest }) => rest), // 비밀번호 해시 제외
      guideline_versions: dump('guideline_versions'),
      candidates: dump('candidates'),
      feedback: dump('feedback'),
      market_rules: dump('market_rules'),
      scenario_assets: dump('scenario_assets'),
      agent_memories: dump('agent_memories'),
      system_settings: dump('system_settings'),
      campaigns: dump('campaigns'),
      case_proposals: dump('case_proposals'),
      discussions: dump('discussions'),
      case_consensus: dump('case_consensus'),
    },
  };
}

export function createBackup(db, { backupDir, reason = 'manual', actor = 'system', includeDbFile = true } = {}) {
  if (!backupDir) throw new Error('백업 경로(backupDir)가 설정되지 않았습니다');
  fs.mkdirSync(backupDir, { recursive: true });
  const base = `pbmaker-${stamp()}-${sanitizeTag(reason)}`;
  const jsonName = `${base}.json`;
  const dbName = `${base}.db`;
  const jsonPath = path.join(backupDir, jsonName);
  const dbPath = path.join(backupDir, dbName);

  const snapshot = buildJsonSnapshot(db, { reason, actor });
  fs.writeFileSync(jsonPath, JSON.stringify(snapshot, null, 2), 'utf8');

  let dbCreated = false;
  let dbSize = 0;
  if (includeDbFile) {
    try {
      const escaped = dbPath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
      dbCreated = true;
      dbSize = fs.statSync(dbPath).size;
    } catch (e) {
      console.warn('[backup] SQLite VACUUM INTO 실패(JSON 스냅샷은 정상 저장):', e.message);
    }
  }

  return {
    base,
    reason,
    actor,
    createdAt: snapshot.createdAt,
    jsonFile: jsonName,
    jsonSize: fs.statSync(jsonPath).size,
    dbFile: dbCreated ? dbName : null,
    dbSize,
  };
}

export function listBackups(backupDir) {
  if (!backupDir || !fs.existsSync(backupDir)) return [];
  const files = fs.readdirSync(backupDir).filter((f) => SAFE_NAME.test(f) && (f.endsWith('.json') || f.endsWith('.db')));
  return files
    .map((name) => {
      const full = path.join(backupDir, name);
      const st = fs.statSync(full);
      return {
        name,
        kind: name.endsWith('.db') ? 'sqlite' : 'json',
        size: st.size,
        modifiedAt: st.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function readBackupFile(backupDir, filename) {
  if (!SAFE_NAME.test(filename) || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    throw new Error('올바르지 않은 백업 파일 이름입니다');
  }
  const full = path.resolve(backupDir, filename);
  const root = path.resolve(backupDir);
  if (!full.startsWith(root + path.sep) || !fs.existsSync(full)) {
    throw new Error('백업 파일을 찾을 수 없습니다');
  }
  return {
    full,
    buffer: fs.readFileSync(full),
    type: filename.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream',
  };
}

// JSON 스냅샷에서 시스템 설정 및 시나리오/정책 자산을 안전하게 복구 (복구 전 사전 백업 자동 생성)
export function restoreSettingsAndAssetsFromJson(db, { backupDir, filename, actor = 'system' }) {
  if (!filename.endsWith('.json')) throw new Error('JSON 스냅샷(.json)만 온라인 복구를 지원합니다. SQLite(.db) 파일은 서버 중지 후 교체해 주세요.');
  const { buffer } = readBackupFile(backupDir, filename);
  const snap = parse(buffer.toString('utf8'));
  const SUPPORTED_FORMATS = new Set(['pb-maker-snapshot-v3', 'pb-maker-snapshot-v2']);
  if (!snap || !SUPPORTED_FORMATS.has(snap.format) || !snap.tables) {
    throw new Error('PB Maker v3/v2 스냅샷 형식이 아닙니다');
  }
  // 복구 직전 안전 백업
  const preBackup = createBackup(db, { backupDir, reason: 'pre-restore', actor, includeDbFile: false });

  db.exec('BEGIN');
  try {
    if (Array.isArray(snap.tables.system_settings)) {
      const stmt = db.prepare('INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at) VALUES (?,?,?,?)');
      for (const r of snap.tables.system_settings) stmt.run(r.key, r.value, r.updated_by || actor, r.updated_at || now());
    }
    if (Array.isArray(snap.tables.scenario_assets)) {
      const stmt = db.prepare('INSERT OR REPLACE INTO scenario_assets (kind, id, data, updated_by, updated_at) VALUES (?,?,?,?,?)');
      for (const r of snap.tables.scenario_assets) stmt.run(r.kind, r.id, r.data, r.updated_by || actor, r.updated_at || now());
      db.exec('DELETE FROM case_baselines');
    }
    db.exec('COMMIT');
    return {
      ok: true,
      restoredFrom: filename,
      preBackup: preBackup.jsonFile,
      counts: {
        system_settings: (snap.tables.system_settings || []).length,
        scenario_assets: (snap.tables.scenario_assets || []).length,
      },
    };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
