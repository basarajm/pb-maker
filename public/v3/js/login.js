// 로그인 화면 (로컬 이름/사번 + 비밀번호 + 선택적 정책/시스템관리자 코드 + SSO 안내)
import { html, S, app, modalRoot, store, api, guard, runRoute } from './core.js';

export function renderLogin() {
  modalRoot.innerHTML = '';
  app.innerHTML = html`<div class="login"><div class="card">
    <span class="logo">PB maker</span>
    <h1>AI PB의 제안을 평가하고 기준을 함께 만들어요</h1>
    <p id="login-hint">처음 입장할 때 정한 비밀번호로 다음부터 본인을 확인합니다.</p>
    <form id="login">
      <label class="lbl"><span>PB 이름 또는 사번</span><input class="input" name="name" required maxlength="40" autocomplete="username" placeholder="예: 홍길동 또는 E1001"></label>
      <label class="lbl"><span>비밀번호</span><input class="input" name="password" type="password" required minlength="4" maxlength="100" autocomplete="current-password"></label>
      <label class="lbl" id="access-field" hidden><span>입장 코드</span><input class="input" name="accessCode" type="password" autocomplete="off"></label>
      <label class="lbl"><span>지점 <span class="n">선택</span></span><input class="input" name="branch" maxlength="30" autocomplete="off"></label>
      <details><summary>관리자로 입장</summary>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
          <label class="lbl" id="policy-field" hidden><span>정책관리자 코드</span><input class="input" name="policyCode" type="password" autocomplete="off"></label>
          <label class="lbl"><span>관리자 코드</span><input class="input" name="adminCode" type="password" autocomplete="off"></label>
        </div>
      </details>
      <button class="submit" type="submit">입장</button>
    </form>
  </div></div>`.s;

  fetch('/api/meta').then((r) => r.json()).then((meta) => {
    document.getElementById('access-field')?.toggleAttribute('hidden', !meta.accessRequired);
    document.getElementById('policy-field')?.toggleAttribute('hidden', !meta.policyCodeAvailable);
    if (meta.registrationMode === 'invite') {
      const hint = document.getElementById('login-hint');
      if (hint) hint.textContent = '사전 등록된 계정(이름 또는 사번)으로 입장할 수 있습니다.';
    }
  }).catch(() => {});

  document.getElementById('login').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await api('/api/login', {
      name: f.get('name'),
      password: f.get('password'),
      accessCode: f.get('accessCode') || undefined,
      branch: f.get('branch'),
      policyCode: f.get('policyCode') || undefined,
      adminCode: f.get('adminCode') || undefined,
    });
    S.token = r.token;
    S.me = r.me;
    store.set('pb_token', r.token);
    if (!location.hash || location.hash === '#/') location.hash = '#/board';
    runRoute();
  }));
}
