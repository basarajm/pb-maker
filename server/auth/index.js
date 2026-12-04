// 인증 어댑터 및 3단계 RBAC (pb / policy / admin) 계층.
// 현재 기본: 로컬 계정(이름 또는 사번/로그인ID + 비밀번호), 내부망 반입 후 PB_AUTH_PROVIDER=sso-header 또는 커스텀 어댑터로 교체.
import { sameCode } from '../db.js';
import { createLocalAuthProvider } from './providers/local.js';
import { createSsoHeaderProvider } from './providers/sso_header.js';

export const ROLES = {
  pb: '일반 PB',
  policy: '정책관리자',
  admin: '시스템관리자',
};

export const ROLE_RANK = { pb: 1, policy: 2, admin: 3 };

export function normalizeRole(role, isAdminLegacy = 0) {
  if (role === 'admin' || isAdminLegacy === 1 || isAdminLegacy === true) return 'admin';
  if (role === 'policy') return 'policy';
  return 'pb';
}

export function isPolicyManager(me) {
  const r = normalizeRole(me?.role, me?.is_admin);
  return r === 'policy' || r === 'admin';
}

export function isSystemAdmin(me) {
  return normalizeRole(me?.role, me?.is_admin) === 'admin';
}

const authProviders = new Map([
  ['local', createLocalAuthProvider],
  ['sso-header', createSsoHeaderProvider],
]);

export function registerAuthProvider(name, factory) {
  authProviders.set(String(name).toLowerCase(), factory);
}

export function createAuthService({ db, HttpError, adminCode, policyCode = process.env.POLICY_CODE || '', accessCode = '', getSetting }) {
  const providerName = String(process.env.PB_AUTH_PROVIDER || 'local').toLowerCase();
  const factory = authProviders.get(providerName) || createLocalAuthProvider;
  const provider = factory({ db, HttpError, adminCode, policyCode, accessCode, getSetting, sameCode });

  return {
    providerName: provider.name,
    authenticateRequest(req) {
      return provider.authenticateRequest(req);
    },
    login(ctx) {
      return provider.login(ctx);
    },
    requireRole(me, minRole, message) {
      const myRank = ROLE_RANK[normalizeRole(me?.role, me?.is_admin)] || 0;
      const needRank = ROLE_RANK[minRole] || 99;
      if (myRank < needRank) {
        throw new HttpError(403, message || (minRole === 'admin'
          ? '시스템관리자만 할 수 있습니다. 관리자 권한으로 입장해 주세요.'
          : '정책관리자 이상만 할 수 있습니다.'));
      }
    },
  };
}
