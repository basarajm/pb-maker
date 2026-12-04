// 멀티 뷰포트 반응형(노트북 1366, 태블릿 768, 모바일 390) 및 신규 관리자 탭 무오류 자동 검증
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../server/app.js';

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const chromeBin = CHROME_PATHS.find((p) => fs.existsSync(p));
if (!chromeBin) {
  console.error('Chrome 실행 파일을 찾을 수 없습니다.');
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbmaker-resp-'));
const { server, db } = createApp({ dbFile: path.join(tmpDir, 'test.db'), dataDir: tmpDir, backupDir: path.join(tmpDir, 'backups'), adminCode: 'admin1234' });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;

const chromeProfile = path.join(tmpDir, 'chrome');
const debugPort = 9333 + Math.floor(Math.random() * 500);
const chrome = spawn(chromeBin, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${chromeProfile}`,
  'about:blank',
], { stdio: 'ignore' });

async function waitCdp() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Chrome CDP 연결 실패');
}

const wsUrl = await waitCdp();
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  }
  if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(m.params?.exceptionDetails?.text || 'Runtime exception');
  }
  if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') {
    consoleErrors.push(m.params.message.text);
  }
};

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
const setVp = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 640 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✔' : '✖'} ${name}: ${detail}`);
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Console.enable');
  await setVp(1366, 768);
  await send('Page.navigate', { url: `${BASE}/v3/` });
  await sleep(900);

  // 관리자 로그인
  await ev(`
    const f = document.getElementById('login');
    f.name.value = '김관리';
    f.password.value = 'admin1234';
    f.querySelector('details').open = true;
    f.adminCode.value = 'admin1234';
    f.requestSubmit();
  `);
  await sleep(1000);

  // 1) 노트북 1366x768: 안건 검토에서 문서 탭 토글 노출 및 전환 확인
  await ev(`location.hash = '#/review/A01-1';`);
  await sleep(900);
  const laptop = await ev(`
    const tabs = document.querySelector('.doc-tabs');
    const disp = getComputedStyle(tabs).display;
    document.querySelector('[data-act="doc-tab"][data-v="prop"]').click();
    const sitDisp = getComputedStyle(document.querySelector('.sit-doc')).display;
    const propDisp = getComputedStyle(document.getElementById('prop-doc')).display;
    return { disp, sitDisp, propDisp, overflow: document.documentElement.scrollWidth > window.innerWidth + 2 };
  `);
  check('노트북(1366×768) 문서 탭 전환', laptop.disp === 'flex' && laptop.sitDisp === 'none' && laptop.propDisp !== 'none' && !laptop.overflow, JSON.stringify(laptop));

  // 2) 태블릿 768x1024: 보드 및 안건 검토 가로 넘침 없음
  await setVp(768, 1024);
  await ev(`location.hash = '#/board';`);
  await sleep(700);
  const tabletBoard = await ev(`return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, notif: !!document.querySelector('.notif-btn') };`);
  check('태블릿(768×1024) 보드 반응형', tabletBoard.sw <= tabletBoard.iw + 2 && tabletBoard.notif, JSON.stringify(tabletBoard));

  // 3) 모바일 390x844: 보드 및 안건 검토 가로 넘침 없음
  await setVp(390, 844);
  await ev(`location.hash = '#/board';`);
  await sleep(700);
  const mobBoard = await ev(`return { sw: document.documentElement.scrollWidth, iw: window.innerWidth };`);
  check('모바일(390×844) 보드 반응형', mobBoard.sw <= mobBoard.iw + 2, JSON.stringify(mobBoard));

  await ev(`location.hash = '#/review/A01-1';`);
  await sleep(800);
  const mobReview = await ev(`return { sw: document.documentElement.scrollWidth, iw: window.innerWidth };`);
  check('모바일(390×844) 안건 검토 반응형', mobReview.sw <= mobReview.iw + 2, JSON.stringify(mobReview));

  // 4) 관리자 8개 탭 전체 렌더링 + 무오류 점검
  await setVp(1440, 900);
  const tabs = ['assets', 'dashboard', 'cases', 'campaigns', 'users', 'settings', 'backups', 'audit'];
  const tabResults = [];
  for (const t of tabs) {
    await ev(`location.hash = '#/data/${t}';`);
    await sleep(600);
    const h = await ev(`return { h1: document.querySelector('h1')?.textContent, cards: document.querySelectorAll('.card').length };`);
    tabResults.push(`${t}:${h.cards}`);
  }
  check('관리자 8개 운영 탭 전체 렌더링', tabResults.length === 8 && consoleErrors.length === 0, `${tabResults.join(', ')} (콘솔오류 ${consoleErrors.length}건)`);

  // 5) 알림함 모달 오픈 검증
  await ev(`document.querySelector('[data-act="open-notifs"]').click();`);
  await sleep(500);
  const notifTitle = await ev(`return document.getElementById('notif-title')?.textContent || '';`);
  check('인앱 알림함 모달', notifTitle.includes('알림함'), notifTitle);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n멀티 뷰포트/운영 탭 점검: ${results.length - failed.length}/${results.length} 통과`);
  if (failed.length || consoleErrors.length) {
    if (consoleErrors.length) console.error('콘솔 오류:', consoleErrors);
    process.exitCode = 1;
  }
} finally {
  ws.close();
  chrome.kill();
  server.close();
  db.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows Chrome 프로세스 종료 지연 무시 */ }
}
