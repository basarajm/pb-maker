// 로컬 인증 어댑터: 이름 또는 사번(loginId) + 비밀번호, 선택적 입장코드/관리자코드/정책관리자코드 지원
import { now, newToken, hashPassword, verifyPassword } from '../../db.js';
import { normalizeRole } from '../index.js';

const TOKEN_DAYS = 30;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_LIMIT = { name: 10, ip: 30 };

export function createLocalAuthProvider({ db, HttpError, adminCode, policyCode, accessCode, getSetting, sameCode }) {
  const loginFails = new Map();
  const tooMany = (key, limit) => {
    const r = loginFails.get(key);
    return !!r && r.until > Date.now() && r.n >= limit;
  };
  const noteFail = (key) => {
    if (loginFails.size > 10000) loginFails.clear();
    const r = loginFails.get(key);
    loginFails.set(key, r && r.until > Date.now() ? { ...r, n: r.n + 1 } : { n: 1, until: Date.now() + LOGIN_WINDOW_MS });
  };

  return {
    name: 'local',
    authenticateRequest(req) {
      const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const row = tok && db.prepare(`
        SELECT t.is_admin, t.role AS token_role, p.*
        FROM tokens t
        JOIN pbs p ON p.id=t.pb_id
        WHERE t.token=? AND t.created_at>?
      `).get(tok, new Date(Date.now() - TOKEN_DAYS * 864e5).toISOString());
      if (!row) throw new HttpError(401, '먼저 입장해 주세요');
      if (row.active === 0) throw new HttpError(403, '비활성화된 계정입니다. 시스템관리자에게 문의해 주세요.');
      const role = normalizeRole(row.token_role || row.role, row.is_admin);
      return { ...row, role, is_admin: role === 'admin' ? 1 : 0, is_policy: role === 'policy' || role === 'admin' ? 1 : 0 };
    },
    login({ body, ip }) {
      const loginId = String(body.loginId || '').trim().slice(0, 40);
      const name = String(body.name || '').normalize('NFC').trim().slice(0, 30);
      const keyIdent = loginId || name;
      const ipKey = `ip:${ip}`;
      const nameKey = `name:${keyIdent}`;
      if (tooMany(ipKey, LOGIN_LIMIT.ip) || tooMany(nameKey, LOGIN_LIMIT.name)) {
        throw new HttpError(429, '입장 시도가 너무 많습니다. 10분 뒤에 다시 시도해 주세요.');
      }
      const reject = (message) => {
        noteFail(ipKey);
        return new HttpError(403, message);
      };
      if (accessCode && !sameCode(body.accessCode ?? '', accessCode)) throw reject('입장 코드가 맞지 않습니다');
      if (!name && !loginId) throw new HttpError(400, '이름 또는 사번을 입력해 주세요');
      const password = String(body.password || '');
      if (password.length < 4 || password.length > 100) throw new HttpError(400, '비밀번호는 4자 이상으로 입력해 주세요');

      const wantsAdmin = !!body.adminCode;
      const wantsPolicy = !!body.policyCode;
      if (wantsAdmin && !sameCode(body.adminCode, adminCode)) throw reject('관리자 코드가 맞지 않습니다');
      if (wantsPolicy && (!policyCode || !sameCode(body.policyCode, policyCode))) throw reject('정책관리자 코드가 맞지 않습니다');

      let p = loginId
        ? db.prepare('SELECT * FROM pbs WHERE login_id=?').get(loginId)
        : db.prepare('SELECT * FROM pbs WHERE name=?').get(name);
      if (!p && name && !loginId) {
        p = db.prepare('SELECT * FROM pbs WHERE login_id=?').get(name);
      }

      if (p && p.active === 0) throw reject('비활성화된 계정입니다. 시스템관리자에게 문의해 주세요.');

      const regMode = getSetting?.('registration_mode') || process.env.PB_REGISTRATION_MODE || 'open';
      if (!p && regMode === 'invite' && !wantsAdmin) {
        throw reject('사전 등록된 계정만 입장할 수 있습니다. 시스템관리자에게 계정 등록을 요청해 주세요.');
      }

      if (p?.pin_hash && !verifyPassword(password, p.pin_hash)) {
        noteFail(nameKey);
        throw reject('이미 등록된 이름이고 비밀번호가 다릅니다. 동명이인이면 이름 뒤에 지점을 붙여 주세요.');
      }

      const ts = now();
      if (!p) {
        const initRole = wantsAdmin ? 'admin' : wantsPolicy ? 'policy' : 'pb';
        db.prepare('INSERT INTO pbs (name, login_id, branch, role, active, created_at, last_login_at) VALUES (?,?,?,?,1,?,?)')
          .run(name || loginId, loginId || null, String(body.branch || '').slice(0, 30), initRole, ts, ts);
        p = loginId
          ? db.prepare('SELECT * FROM pbs WHERE login_id=?').get(loginId)
          : db.prepare('SELECT * FROM pbs WHERE name=?').get(name);
      }
      if (!p?.pin_hash) {
        db.prepare('UPDATE pbs SET pin_hash=?, last_login_at=? WHERE id=?').run(hashPassword(password), ts, p.id);
      } else {
        db.prepare('UPDATE pbs SET last_login_at=? WHERE id=?').run(ts, p.id);
      }
      p = db.prepare('SELECT * FROM pbs WHERE id=?').get(p.id);
      loginFails.delete(nameKey);

      const persistedRole = normalizeRole(p.role, 0);
      const effectiveRole = wantsAdmin ? 'admin' : wantsPolicy && persistedRole === 'pb' ? 'policy' : persistedRole;
      const token = newToken();
      db.prepare('INSERT INTO tokens (token, pb_id, is_admin, role, created_at) VALUES (?,?,?,?,?)')
        .run(token, p.id, effectiveRole === 'admin' ? 1 : 0, effectiveRole, ts);
      return {
        token,
        user: { ...p, role: effectiveRole, is_admin: effectiveRole === 'admin' ? 1 : 0, is_policy: effectiveRole === 'policy' || effectiveRole === 'admin' ? 1 : 0 },
      };
    },
  };
}
