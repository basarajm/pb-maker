// 내부망 리버스 프록시 SSO 헤더 인증 어댑터.
// PB_AUTH_PROVIDER=sso-header 로 활성화하며, 사내 게이트웨이가 주입한 사용자 헤더를 검증해 자동 로그인한다.
import { now } from '../../db.js';
import { normalizeRole } from '../index.js';

export function createSsoHeaderProvider({ db, HttpError, sameCode }) {
  const secret = process.env.PB_SSO_SECRET || '';
  const idHeader = (process.env.PB_SSO_HEADER_ID || 'x-sso-user-id').toLowerCase();
  const nameHeader = (process.env.PB_SSO_HEADER_NAME || 'x-sso-user-name').toLowerCase();
  const branchHeader = (process.env.PB_SSO_HEADER_BRANCH || 'x-sso-user-branch').toLowerCase();
  const roleHeader = (process.env.PB_SSO_HEADER_ROLE || 'x-sso-user-role').toLowerCase();

  return {
    name: 'sso-header',
    authenticateRequest(req) {
      if (secret) {
        const sent = String(req.headers['x-sso-secret'] || '');
        if (!sent || !sameCode(sent, secret)) throw new HttpError(401, 'SSO 프록시 검증에 실패했습니다');
      }
      const loginId = String(req.headers[idHeader] || '').trim().slice(0, 40);
      const rawName = String(req.headers[nameHeader] || '').trim();
      const name = (rawName ? decodeURIComponent(rawName) : loginId).normalize('NFC').slice(0, 30);
      const branch = String(req.headers[branchHeader] || '').trim().slice(0, 30);
      const headerRole = normalizeRole(String(req.headers[roleHeader] || '').toLowerCase(), 0);
      if (!loginId) throw new HttpError(401, '사내 SSO 인증 정보가 없습니다');

      const ts = now();
      let p = db.prepare('SELECT * FROM pbs WHERE login_id=?').get(loginId);
      if (!p) {
        db.prepare('INSERT INTO pbs (name, login_id, branch, role, active, created_at, last_login_at) VALUES (?,?,?,?,1,?,?)')
          .run(name || loginId, loginId, branch, headerRole, ts, ts);
        p = db.prepare('SELECT * FROM pbs WHERE login_id=?').get(loginId);
      } else {
        if (p.active === 0) throw new HttpError(403, '비활성화된 계정입니다');
        db.prepare('UPDATE pbs SET last_login_at=? WHERE id=?').run(ts, p.id);
      }
      const role = normalizeRole(p.role || headerRole, 0);
      return { ...p, role, is_admin: role === 'admin' ? 1 : 0, is_policy: role === 'policy' || role === 'admin' ? 1 : 0 };
    },
    login() {
      throw new HttpError(400, '내부망 SSO 모드에서는 별도 로그인 없이 사내 인증으로 자동 입장됩니다');
    },
  };
}
