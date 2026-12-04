import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS pbs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      branch TEXT DEFAULT '',
      activity REAL NOT NULL DEFAULT 50,
      boldness REAL NOT NULL DEFAULT 50,
      stats TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY,
      pb_id INTEGER NOT NULL REFERENCES pbs(id),
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pb_id INTEGER NOT NULL REFERENCES pbs(id),
      market_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      company_version TEXT NOT NULL,
      pb_version TEXT,
      baseline TEXT NOT NULL,
      current TEXT NOT NULL,
      overrides TEXT NOT NULL DEFAULT '{}',
      live_scores TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      submitted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions ON sessions(pb_id, market_id, client_id);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id),
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL UNIQUE REFERENCES sessions(id),
      pb_id INTEGER NOT NULL REFERENCES pbs(id),
      market_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      company_version TEXT NOT NULL,
      baseline_action TEXT NOT NULL,
      final_action TEXT NOT NULL,
      preferred_action TEXT NOT NULL,
      scores TEXT NOT NULL,
      activity_delta INTEGER NOT NULL,
      boldness_delta INTEGER NOT NULL,
      removed TEXT NOT NULL,
      added TEXT NOT NULL,
      comment TEXT NOT NULL,
      principle TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feedback ON feedback(market_id, client_id);
    CREATE TABLE IF NOT EXISTS guideline_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      layer TEXT NOT NULL,
      pb_id INTEGER,
      version TEXT NOT NULL,
      items TEXT NOT NULL,
      changes TEXT NOT NULL,
      note TEXT NOT NULL,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gv ON guideline_versions(layer, pb_id, id);
    CREATE TABLE IF NOT EXISTS candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      layer TEXT NOT NULL,
      pb_id INTEGER,
      fingerprint TEXT NOT NULL,
      category TEXT NOT NULL,
      text TEXT NOT NULL,
      rule TEXT,
      evidence TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      decided_by TEXT,
      decided_at TEXT,
      applied_version TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cand ON candidates(fingerprint);
    CREATE TABLE IF NOT EXISTS scenario_assets (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE TABLE IF NOT EXISTS baselines (
      market_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      company_version TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (market_id, client_id, company_version)
    );
  `);
  // 이전 버전 DB에는 비밀번호 칸이 없다.
  if (!db.prepare('PRAGMA table_info(pbs)').all().some((c) => c.name === 'pin_hash')) db.exec('ALTER TABLE pbs ADD COLUMN pin_hash TEXT');
  // 시장 판단 의견 칸이 없던 DB의 평가는 빈 값으로 남겨 집계에서 뺀다.
  if (!db.prepare('PRAGMA table_info(feedback)').all().some((c) => c.name === 'market_view')) db.exec(`ALTER TABLE feedback ADD COLUMN market_view TEXT NOT NULL DEFAULT '{}'`);
  // 안건 단위 전환: 시장×고객 평가는 'm1:c02' 형태의 안건 id로 이어 쓴다.
  const addCol = (table, col, def) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCol('sessions', 'case_id', 'TEXT');
  addCol('feedback', 'case_id', 'TEXT');
  db.exec(`UPDATE sessions SET case_id = market_id || ':' || client_id WHERE case_id IS NULL`);
  db.exec(`UPDATE feedback SET case_id = market_id || ':' || client_id WHERE case_id IS NULL`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_case ON sessions(pb_id, case_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_feedback_case ON feedback(case_id)');
  db.exec(`CREATE TABLE IF NOT EXISTS case_baselines (case_id TEXT NOT NULL, company_version TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (case_id, company_version))`);
  // 기준집에 맞춘 평가 항목. 이전 평가는 빈 값으로 남아 해당 집계에서 빠진다.
  addCol('feedback', 'trigger_view', `TEXT NOT NULL DEFAULT ''`);
  addCol('feedback', 'threshold_views', `TEXT NOT NULL DEFAULT '{}'`);
  addCol('feedback', 'components', `TEXT NOT NULL DEFAULT '{}'`);
  addCol('feedback', 'conflict_choice', `TEXT NOT NULL DEFAULT '{}'`);
  addCol('feedback', 'execution', `TEXT NOT NULL DEFAULT ''`);
  addCol('feedback', 'timing', `TEXT NOT NULL DEFAULT ''`);
  addCol('feedback', 'baseline_meta', `TEXT NOT NULL DEFAULT '{}'`);
  // 승인한 후보가 만든 항목을 이어 두어야 복원 때 후보 상태를 맞출 수 있다.
  if (!db.prepare('PRAGMA table_info(candidates)').all().some((c) => c.name === 'item_id')) db.exec('ALTER TABLE candidates ADD COLUMN item_id TEXT');
  addCol('candidates', 'impact', `TEXT NOT NULL DEFAULT '{}'`);
  addCol('candidates', 'source', `TEXT NOT NULL DEFAULT 'stat'`);
  // 자기개선 에이전트: 교정 사례 메모리, 실행 로그, PB 자동 반영 철회 기억
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      layer TEXT NOT NULL,
      pb_id INTEGER,
      item_id TEXT,
      fingerprint TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL DEFAULT '{}',
      lesson TEXT NOT NULL,
      patch TEXT,
      example TEXT NOT NULL DEFAULT '{}',
      source_feedback_ids TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memories_active ON agent_memories(layer, pb_id, active);
    CREATE TABLE IF NOT EXISTS agent_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      pb_id INTEGER,
      session_id INTEGER,
      status TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS suppressed_lessons (
      pb_id INTEGER NOT NULL REFERENCES pbs(id),
      fingerprint TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (pb_id, fingerprint)
    );
  `);
  return db;
}

export function inTx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const now = () => new Date().toISOString();
export const newToken = () => randomBytes(24).toString('hex');
export const hashPassword = (pw) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pw, salt, 32).toString('hex')}`;
};
export const verifyPassword = (pw, stored) => {
  const [salt, hash] = String(stored).split(':');
  return timingSafeEqual(scryptSync(pw, salt, 32), Buffer.from(hash, 'hex'));
};
const digest = (s) => createHash('sha256').update(String(s)).digest();
export const sameCode = (a, b) => timingSafeEqual(digest(a), digest(b));
export const parse = (s, d = null) => {
  try {
    return s == null ? d : JSON.parse(s);
  } catch {
    return d;
  }
};
