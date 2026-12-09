// V2 구성요소 자동 검사. docs/v2/component-map.md의 ID마다 실제 브라우저(Chrome headless)로 확인하고 회차별 로그를 남긴다.
// 사용법: node scripts/v2-inspect.mjs <회차번호> [--shots]
// 필요: Chrome 또는 Edge(CHROME_PATH로 지정 가능). 임시 DB를 쓰므로 실제 수집 DB는 건드리지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';

process.env.PB_LLM = 'off';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const round = String(process.argv[2] || '1').padStart(2, '0');
const wantShots = process.argv.includes('--shots');
const OUT = path.join(ROOT, 'docs', 'v2', 'inspection');
const SHOTS = path.join(OUT, 'shots', `round-${round}`);
fs.mkdirSync(OUT, { recursive: true });
if (wantShots) fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = Date.now();

// ---------- 결과 ----------
const MAP = fs.readFileSync(path.join(ROOT, 'docs', 'v2', 'component-map.md'), 'utf8');
const ALL_IDS = [...MAP.matchAll(/^\| ([A-Z]-\d\d) \| ([^|]+) \|/gm)].map((m) => ({ id: m[1], name: m[2].trim() }));
const results = new Map();
const check = (id, ok, detail = '') => {
  const prev = results.get(id);
  // 같은 ID를 여러 번 검사하면 하나라도 실패하면 실패로 남긴다.
  if (prev && !prev.ok) return;
  results.set(id, { ok: !!ok, detail: ok ? (prev?.detail || detail) : detail });
};

// ---------- 서버 ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pbv2-inspect-'));
const { server, db } = createApp({ dbFile: path.join(tmp, 'inspect.db'), adminCode: 'admin-code-1' });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const call = async (token, url, body) => {
  const res = await fetch(BASE + url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${url}: ${data.error}`);
  return data;
};
const login = async (name, extra = {}) => (await call(null, '/api/login', { name, password: 'pass1234', ...extra })).token;
// 다른 PB 두 명이 같은 안건을 다르게 평가해 의견이 갈린 안건, 공개/잠긴 안건을 만든다.
const thAll = (rv, dir = 0) => Object.fromEntries((rv.session.baseline.situation?.thresholds || []).map((t) => [t.id, { dir }]));
const seedSubmit = async (tok, caseId, patch = {}) => {
  const rv = await call(tok, '/api/v2/review', { caseId });
  return call(tok, `/api/v2/sessions/${rv.session.id}/submit`, { priority: '상', triggerView: 'right', thresholdViews: thAll(rv), scores: { client: 4, fit: 4, product: 3, risk: 4 }, comment: '시드 평가', ...patch });
};
const pa = await login('검사PB가');
const pb = await login('검사PB나');
await seedSubmit(pa, 'A01-1', { preferredAction: 'question', priority: '상', marketRules: [{ indicator: '코스피', threshold: '5%', direction: '내리면', product: '인버스 ETF', action: '비중 점검 제안', reason: '급락 대비' }] });
await seedSubmit(pb, 'A01-1', { preferredAction: 'no_action', priority: '하' });
await seedSubmit(pa, 'C07-1', { preferredAction: 'question' });
await seedSubmit(pb, 'B02-1', { preferredAction: 'compare' });

// ---------- 브라우저(CDP) ----------
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
if (!CHROME) throw new Error('Chrome/Edge를 찾을 수 없습니다. CHROME_PATH를 지정하십시오.');
const port = 9500 + Math.floor(Math.random() * 400);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* 기동 중 */ }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waits = new Map();
const consoleErrors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(`예외: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '') && !/status of 4\d\d/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text}`);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++seq; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });

// 페이지 안에서 쓰는 도우미
const H = `
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(s)=>document.querySelector(s); const qa=(s)=>[...document.querySelectorAll(s)];
const cs=(e)=>getComputedStyle(typeof e==='string'?q(e):e);
const rect=(e)=>{const b=(typeof e==='string'?q(e):e).getBoundingClientRect(); return {x:b.x,y:b.y,w:b.width,h:b.height};};
const click=async(s,ms=120)=>{const e=typeof s==='string'?q(s):s; if(!e) throw new Error('없음: '+s); e.click(); await sleep(ms);};
const type=async(s,v,ms=80)=>{const e=q(s); if(!e) throw new Error('없음: '+s); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); await sleep(ms);};
const pick=async(s,v,ms=120)=>{const e=q(s); e.value=v; e.dispatchEvent(new Event('change',{bubbles:true})); await sleep(ms);};
const txt=(s)=>(q(s)?.textContent||'').replace(/\\s+/g,' ').trim();
const go=async(h,ms=900)=>{location.hash=h; await sleep(ms);};
`;
async function ev(body) {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${H}\n${body}\n})()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
}
// 주소가 해시만 같으면 새로 읽지 않으므로 빈 페이지를 거쳐 매번 처음부터 연다.
async function nav(url, ms = 1300) {
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  await send('Page.navigate', { url });
  await sleep(ms);
}
async function shot(name) {
  if (!wantShots) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}
async function key(k, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text: k === ' ' || k === 'Enter' ? (k === ' ' ? ' ' : '\r') : undefined });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
const tab = () => key('Tab', 'Tab', 9);
// 실패해도 다음 검사를 계속한다.
async function step(ids, fn) {
  try {
    await fn();
  } catch (e) {
    for (const id of [].concat(ids)) check(id, false, `검사 중 오류: ${String(e.message).slice(0, 200)}`);
  }
}

// 화면별 공통 감사: 글자 크기, 금지 용어, 클릭 요소, 라벨, 아이콘 버튼, 클릭 영역, 대비
const AUDIT = `
const lum=(c)=>{const m=c.match(/[\\d.]+/g).map(Number); const f=(v)=>{v/=255; return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)}; return [0.2126*f(m[0])+0.7152*f(m[1])+0.0722*f(m[2]), m[3]??1];};
const bgOf=(el)=>{for(let e=el;e;e=e.parentElement){const b=getComputedStyle(e).backgroundColor; const a=(b.match(/[\\d.]+/g)||[]).map(Number); if(a.length&&(a[3]===undefined||a[3]>0.5)) return b;} return 'rgb(255,255,255)';};
const ratio=(a,b)=>{const [l1]=lum(a),[l2]=lum(b); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);};
const visible=(e)=>{const d=e.closest('details'); if(d&&!d.open&&!e.closest('summary')) return false; const r=e.getBoundingClientRect(); if(!r.width||!r.height) return false; const s=getComputedStyle(e); return s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[hidden],.sr-only');};
const out={small:[],terms:[],divClick:[],unlabeled:[],iconNoLabel:[],smallTarget:[],lowContrast:[],weakBorder:[]};
const w=document.createTreeWalker(document.getElementById('app'),NodeFilter.SHOW_TEXT);
const seen=new Set();
while(w.nextNode()){const n=w.currentNode; if(!n.nodeValue.trim()) continue; const el=n.parentElement; if(!el||seen.has(el)||!visible(el)||el.closest('[aria-hidden="true"]')) continue; seen.add(el); const s=getComputedStyle(el); const fs=parseFloat(s.fontSize);
  if(fs<13) out.small.push(el.tagName+':'+n.nodeValue.trim().slice(0,20)+'('+fs+')');
  if(el.closest('[disabled],[aria-disabled="true"],.logo')) continue; // 비활성 요소와 로고는 WCAG 대비 예외
  const big=fs>=24||(fs>=18.66&&Number(s.fontWeight)>=700); const r=ratio(s.color,bgOf(el)); if(r<(big?3:4.5)) out.lowContrast.push(n.nodeValue.trim().slice(0,18)+' '+s.color+' '+r.toFixed(2));}
const text=document.getElementById('app').innerText;
// '성향'은 고객 투자성향(업무 용어)으로 쓰이므로, 게임 요소였던 표현만 찾는다.
for(const re of [/수습 ?PB/,/새봄/,/능력치/,/성장치/,/이번 제안의 성향/,/(?:^|\\n)성향(?:\\n|$)/,/안건판/,/가이드라인/,/진행 중/,/선배/]){const m=text.match(re); if(m) out.terms.push(m[0]);}
qa('[data-act],[onclick]').forEach(e=>{if(!['BUTTON','A'].includes(e.tagName)) out.divClick.push(e.tagName+'.'+e.className);});
qa('input,select,textarea').filter(visible).forEach(e=>{if(e.type==='hidden') return; const ok=e.closest('label')||(e.id&&q('label[for="'+e.id+'"]'))||e.getAttribute('aria-label')||e.getAttribute('aria-labelledby'); if(!ok) out.unlabeled.push(e.tagName+'#'+e.id);});
qa('button,a').filter(visible).forEach(e=>{if(!e.innerText.trim()&&!e.getAttribute('aria-label')) out.iconNoLabel.push(e.tagName+'#'+e.id);});
qa('button,a.btn,a.item,.case-nav a,.gnb a,select:not(.tool select),input:not([type=checkbox]):not(.pv input):not(.tool input),.chk').filter(visible).forEach(e=>{const h=e.getBoundingClientRect().height; if(h<35.5) out.smallTarget.push((e.id||e.textContent.trim().slice(0,12))+':'+Math.round(h));});
qa('.input,.textarea,.select,.tool,.pv').filter(visible).forEach(e=>{if(e.closest('[disabled]')||e.disabled) return; const s=getComputedStyle(e); const r=ratio(s.borderTopColor,bgOf(e.parentElement)); if(r<3) out.weakBorder.push((e.id||e.className)+' '+r.toFixed(2));});
return out;`;
const auditAll = {};
async function audit(screen) {
  try {
    auditAll[screen] = await ev(AUDIT);
  } catch (e) {
    auditAll[screen] = { error: e.message };
  }
}

// ---------- 검사 시나리오 ----------
// C-09 기존 화면 보존
await step('C-09', async () => {
  const root = await fetch(`${BASE}/`, { redirect: 'manual' });
  const v1 = await (await fetch(`${BASE}/v1/`)).text();
  const red = await fetch(`${BASE}/v2`, { redirect: 'manual' });
  const v1js = await (await fetch(`${BASE}/js/app.js`)).text();
  check('C-09', root.headers.get('location') === '/v2/' && v1.includes('id="app"') && v1.includes('/js/app.js') && v1js.includes('수습 PB') && red.headers.get('location') === '/v2/',
    `/ → ${root.status} ${root.headers.get('location')}, V1 /v1/ ${v1.length}B, /v2 → ${red.status} ${red.headers.get('location')}`);
});

// C-08 로그인
await nav(`${BASE}/v2/`);
await audit('로그인');
await step('C-08', async () => {
  const bad = await ev(`const f=q('#login'); f.name.value='검사PB가'; f.password.value='wrong-pass'; f.requestSubmit(); await sleep(700); return {hash:location.hash, toast:txt('#toast'), stay:!!q('#login')};`);
  const ok = await ev(`const f=q('#login'); f.name.value='이나연'; f.password.value='demo1234'; f.requestSubmit(); await sleep(1200); return {hash:location.hash, h1:txt('h1')};`);
  check('C-08', bad.stay && /비밀번호/.test(bad.toast) && ok.hash === '#/board' && ok.h1.includes('이나연'), `잘못된 비밀번호: "${bad.toast}" / 입장 후 ${ok.hash}`);
});
const myToken = await ev('return localStorage.getItem("pb_token")');
// 작성 중 정렬 검사를 위해 우선 안건이 아닌 안건 하나에 임시 저장을 만든다.
await call(myToken, '/api/v2/drafts/A03-1', { data: { prio: '중' } });
await nav(`${BASE}/v2/#/board`);
await shot('01-board');

// T-01 디자인 선택: 기본은 v2(mp008). 이후 기존 기준(C·B·R·P 등)은 v1 디자인으로 검사한다.
await step('T-01', async () => {
  const r = await ev(`await sleep(600); const d0=document.documentElement.dataset.theme; const sel=q('[data-ch="theme"]'); const gnb=getComputedStyle(q('.gnb')).backgroundColor;
    const opts=sel?[...sel.options].map(o=>o.textContent):[]; sel.value='prev'; sel.dispatchEvent(new Event('change',{bubbles:true})); await sleep(200);
    return {d0, gnb, opts, d1:document.documentElement.dataset.theme, saved:localStorage.getItem('pb_theme'), gnb1:getComputedStyle(q('.gnb')).backgroundColor};`);
  await nav(`${BASE}/v2/#/board`);
  const after = await ev(`await sleep(600); return {d:document.documentElement.dataset.theme, v:q('[data-ch="theme"]').value};`);
  check('T-01', r.d0 === 'mp008' && r.gnb === 'rgb(44, 56, 48)' && r.opts.join() === 'v1,v2' && r.d1 === 'prev' && r.saved === 'prev' && r.gnb1 !== r.gnb && after.d === 'prev' && after.v === 'prev',
    `기본 ${r.d0}(헤더 ${r.gnb}) · 선택지 ${r.opts.join('/')} → ${r.d1}, 저장 ${r.saved}, 새로고침 후 ${after.d}`);
});
// C-01~C-05 공통 헤더·글꼴
await step(['C-01', 'C-02', 'C-03', 'C-04', 'C-05'], async () => {
  const r = await ev(`await document.fonts.ready; const logo=q('.logo'); const ls=cs(logo); const links=qa('.gnb nav a'); const b=cs(document.body);
    return {logo:{t:logo.textContent.trim(), f:ls.fontFamily, s:ls.fontSize, c:ls.color, h:logo.getAttribute('href'), loaded:document.fonts.check('24px "Bithumb Gothic"')},
      menu:links.map(a=>a.textContent.replace(' (관리자 전용)','').trim()), menuStyle:links.slice(0,4).map(a=>cs(a).color+'/'+cs(a).fontWeight), menuCur:links.map(a=>cs(a).color),
      data:{svg:links.slice(4).every(a=>a.querySelector('svg')), c:cs(links[5]).color},
      who:txt('.gnb .who b'), logout:{t:txt('.gnb .who button'), r:cs('.gnb .who button').borderRadius},
      body:{f:b.fontFamily, n:b.fontVariantNumeric, bg:b.backgroundColor, pre:document.fonts.check('16px Pretendard')}};`);
  check('C-01', r.logo.t === 'PB maker' && r.logo.f.includes('Bithumb Gothic') && r.logo.s === '24px' && r.logo.c === 'rgb(7, 187, 112)' && r.logo.h === '#/board' && r.logo.loaded, JSON.stringify(r.logo));
  check('C-02', JSON.stringify(r.menu) === JSON.stringify(['평가할 안건', 'PB 의견 비교', '제안 기준', '변경 이력', '제안 개선 관리', '데이터 관리']) && r.menuStyle.every((x) => x === 'rgb(58, 61, 78)/600'), `${r.menu.join(' · ')} / ${r.menuStyle[0]}`);
  check('C-03', r.data.svg && r.data.c === 'rgb(107, 114, 128)', JSON.stringify(r.data));
  check('C-05', r.body.f.startsWith('Pretendard') && r.body.n === 'tabular-nums' && r.body.bg === 'rgb(251, 252, 254)' && r.body.pre, JSON.stringify(r.body));
  check('C-04', r.who === '이나연 PB' && r.logout.t === '로그아웃' && r.logout.r === '999px', `${r.who} / ${r.logout.t} ${r.logout.r}`);
});

// B. 평가할 안건
await step(['B-01', 'B-02', 'B-06', 'B-07', 'B-09', 'B-11', 'B-12', 'B-15', 'B-16', 'B-17'], async () => {
  const r = await ev(`const cols=qa('.col'); const it=q('.col-list.c2 .item');
    return {h1:txt('h1'), h1s:cs('h1').fontSize, sub:txt('.board-head p'), w:cols.map(c=>rect(c).w), todoHead:{n:txt('.col .count'), p:txt('.col .col-head p')},
      grid:cs('.col-list.c2').gridTemplateColumns.split(' ').length, ovf:cs('.col-list.c2').overflowY, scroll:q('.col-list.c2').scrollHeight>q('.col-list.c2').clientHeight,
      item:{cl:cs(it.querySelector('.cl')).fontSize, h3:cs(it.querySelector('h3')).fontSize+'/'+cs(it.querySelector('h3')).fontWeight, d:cs(it.querySelector('.desc')).fontSize+'/'+cs(it.querySelector('.desc')).marginTop, m:cs(it.querySelector('.meta')).fontSize, r:txt('.col-list.c2 .item .meta .r'), cat:txt('.col-list.c2 .item .meta span')},
      multi:qa('.item .cl').some(e=>/^대상 고객 \\d+명$/.test(e.textContent)), foot:txt('.board-foot span'), arch:{t:txt('.board-foot a'), h:q('.board-foot a').getAttribute('href')},
      body:document.getElementById('app').innerText, sh:document.documentElement.scrollHeight, ih:innerHeight, total:qa('.item').length};`);
  check('B-01', r.h1 === '이나연 PB님, 평가할 안건입니다' && r.h1s === '26px', `${r.h1} (${r.h1s})`);
  check('B-02', r.sub === 'AI PB의 판단과 제안을 평가하십시오. 평가 결과는 관리자 검토 후 제안 기준에 반영됩니다.', r.sub);
  check('B-06', Math.abs(r.w[0] / r.w[1] - 2) < 0.08, `너비 ${r.w.map(Math.round).join(' : ')}`);
  check('B-07', /^\d+$/.test(r.todoHead.n) && r.todoHead.p === '평가 제출 전 안건. 미제출 평가서는 작성 중으로 표시.', JSON.stringify(r.todoHead));
  check('B-09', r.grid === 2 && r.ovf === 'auto', `열 ${r.grid}, overflow ${r.ovf}, 스크롤 ${r.scroll}`);
  check('B-11', r.item.cl === '14px' && r.item.h3 === '16px/700' && r.item.d === '14px/8px' && r.item.m === '13px' && /^PB 응답 \d+명$/.test(r.item.r) && /^[A-L]\. .+\|.+$/.test(r.item.cat), JSON.stringify(r.item));
  check('B-12', r.multi, '대상 고객 n명 표시');
  check('B-15', r.foot === '평가 제출 시 평가 완료로 이동. 열람만으로는 상태 변경 없음.' && /^보관함 열기 \(이전 종합 점검 \d+개\)$/.test(r.arch.t) && r.arch.h === '#/archive', `${r.arch.t}`);
  check('B-16', !/이번 ?달 안건|우선 안건만 보기|우선 안건 \d/.test(r.body), '금지 요소 없음');
  check('B-17', r.sh <= r.ih + 1, `scrollHeight ${r.sh} / 화면 ${r.ih}`);
});
await audit('평가할 안건');

await step('B-08', async () => {
  const r = await ev(`await click('[data-act="more"][data-col="todo"]'); const ranks=qa('.col-list.c2 .item').map(a=>a.querySelector('.badge.prio')?0:a.querySelector('.badge.draft')?1:2);
    return {ranks, sorted:ranks.every((v,i)=>!i||ranks[i-1]<=v), draft:qa('.col-list.c2 .item').filter(a=>a.querySelector('.badge.draft')).map(a=>a.getAttribute('href'))};`);
  check('B-08', r.sorted && r.ranks.includes(0) && r.ranks.includes(1) && r.ranks.includes(2), `순서 ${r.ranks.join('')}, 작성 중 ${r.draft.join(',')}`);
});
await step('B-10', async () => {
  await nav(`${BASE}/v2/#/board`);
  const r = await ev(`const b=q('[data-act="more"][data-col="todo"]'); const label=b?.textContent.trim(); const before=qa('.col-list.c2 .item').length; const n=Number(txt('.col .count')); await click(b); return {label, before, after:qa('.col-list.c2 .item').length, n, gone:!q('[data-act="more"][data-col="todo"]')};`);
  check('B-10', /^나머지 \d+건 더 보기$/.test(r.label) && r.before === 16 && r.after === r.n && r.gone, `${r.label}: ${r.before} → ${r.after}/${r.n}`);
});
await step('B-03', async () => {
  const r = await ev(`q('#q').focus(); await type('#q','A05'); const a=qa('.item').map(x=>x.getAttribute('href')); const focus=document.activeElement.id; await type('#q','한○○'); const b=qa('.item .cl').map(x=>x.textContent); await type('#q','C-07'); const c=qa('.item').map(x=>x.getAttribute('href')); await type('#q',''); return {a, focus, b, c};`);
  check('B-03', r.a.length === 2 && r.a.every((h) => h.includes('A05')) && r.focus === 'q' && r.b.length > 0 && r.b.every((t) => t.startsWith('한○○')) && r.c.some((h) => h.includes('C07-1')), `A05 → ${r.a.length}건, 한○○ → ${r.b.length}건, C-07 → ${r.c.join(',')}, 포커스 ${r.focus}`);
});
await step('B-04', async () => {
  const r = await ev(`const opts=qa('#cat option').map(o=>o.textContent); await pick('#cat','G'); const cats=qa('.item .meta > span:first-child').map(s=>s.textContent.slice(0,2)); await pick('#cat','all'); return {opts, cats};`);
  check('B-04', r.opts.length === 13 && r.opts[0] === '전체' && r.opts[1] === 'A. 유휴·만기 자금 운용' && r.opts[12] === 'L. 고객관리·내부통제' && r.cats.length > 0 && r.cats.every((c) => c === 'G.'), `옵션 ${r.opts.length}개, G 필터 ${r.cats.length}건`);
});
await step('B-05', async () => {
  const r = await ev(`const opts=qa('#sort option').map(o=>o.textContent); await pick('#sort','pb'); const n=qa('.col-list.c2 .item .meta .r').map(s=>Number(s.textContent.match(/\\d+/)[0])); await pick('#sort','default'); return {opts, n};`);
  check('B-05', JSON.stringify(r.opts) === '["기본순","PB 응답 많은 순"]' && r.n.every((v, i) => !i || r.n[i - 1] >= v), `${r.opts.join('/')}: ${r.n.slice(0, 8).join(',')}`);
});
await step(['B-14', 'R-02'], async () => {
  const r = await ev(`await click(q('a.item[href="#/review/A01-1"]'),1300); const h=location.hash; const t=txt('h1'); const st=txt('#rv-status'); await go('#/board',1000); const it=q('a.item[href="#/review/A01-1"]'); return {h, t, st, stillTodo:!!it, draft:!!it?.querySelector('.badge.draft')};`);
  const api = await call(myToken, '/api/v2/board');
  const k = api.cases.find((x) => x.id === 'A01-1');
  check('B-14', r.h === '#/review/A01-1' && r.t === '예수금 4,200만원이 45일째 그대로', `${r.h} ${r.t}`);
  check('R-02', r.st === '미평가' && r.stillTodo && !r.draft && k.status === 'todo' && !k.drafting, `열기 전후 상태: ${r.st}, 목록 ${k.status}/${k.drafting}`);
  check('S-01', api.cases.every((x) => ['todo', 'done'].includes(x.status)), `상태 종류 ${[...new Set(api.cases.map((x) => x.status))].join('/')}`);
});

// R. 안건 검토 (A01-1)
await nav(`${BASE}/v2/#/review/A01-1`, 1600);
await shot('02-review');
await audit('안건 검토');
await step(['R-01', 'R-04', 'R-05', 'R-06', 'R-07', 'R-08', 'R-10', 'R-11', 'R-12', 'R-14', 'R-27'], async () => {
  const r = await ev(`const sit=q('.doc[aria-label="고객 상황"]'); const pr=q('#prop-doc'); const docs=qa('.docs > .doc, #prop-doc');
    const rows=[...sit.querySelectorAll('table')[0].querySelectorAll('tbody tr')].map(t=>t.cells[0].textContent.trim()); const sitText=sit.innerText;
    const h3=[...pr.querySelectorAll('h3')].map(h=>h.textContent.trim()); const idx=(s)=>h3.findIndex(x=>x.startsWith(s));
    const basic=q('details[data-sec="basic"]'); const req=basic.querySelector('summary .req');
    return {h1:cs('h1').fontSize, desc:cs('.rv-head .desc').fontSize, cat:cs('.rv-head .cat span').fontSize, catT:txt('.rv-head .cat span'), st:txt('#rv-status'),
      strip:q('.strip').innerText.replace(/\\s+/g,' '), chip:txt('.doc .pill-label'), h2:txt('.doc h2'), facts:sit.querySelectorAll('.facts li').length, rows, fired:txt('.doc .badge.done'), temp:[...sit.querySelectorAll('tbody tr')].find(t=>t.cells[0].textContent.trim()==='P87')?.innerText.includes('임시값 · 의견 필요'), note:sitText.includes('임시값: 현업 원문에 수치가 없어 임시로 정한 값. 평가서에서 적정 여부를 평가하십시오.'),
      client:['한○○ 고객','AI PB의 고객 판단','기본 정보','금융 이벤트','우려 · 기대 · 관심','보유 상품','상담 메모'].filter(s=>!sitText.includes(s)), hold:sit.querySelectorAll('table')[1]?.querySelectorAll('tbody tr').length,
      prop:{chip:txt('#prop-doc .pill-label'), h2:txt('#prop-doc h2'), order:[idx('제안 이유'),idx('고객에게 먼저 여쭐 것'),idx('대상 상품'),idx('할 일'),idx('리스크 고지'),idx('고객 대화 예시')], inputs:pr.querySelectorAll('input,textarea').length, edit:[...pr.querySelectorAll('button')].filter(b=>b.textContent.includes('수정')).length, row2:cs('#prop-doc .row2').display},
      docsW:docs.map(d=>Math.round(rect(d).w)), docsO:docs.map(d=>cs(d).overflowY), panel:Math.round(rect('#eval-panel').w),
      basicOpen:basic.open, req:req?.textContent, reqC:req&&cs(req).color, reqN:(q('#eval-panel').innerText.match(/필수/g)||[]).length,
      prio:qa('[data-act="prio"]').map(b=>b.textContent+':'+Math.round(rect(b).w)), alerts:qa('[data-act="alert"]').map(b=>b.textContent), scores:qa('.score-row > span').map(s=>s.textContent), starsOn:qa('.star.on').length,
      sh:document.documentElement.scrollHeight, ih:innerHeight};`);
  check('R-01', r.h1 === '26px' && r.desc === '18px' && r.cat === '15px' && r.catT === 'A. 유휴·만기 자금 운용|보유·거래 데이터형' && r.st === '미평가', `${r.h1}/${r.desc}/${r.cat} ${r.catT} [${r.st}]`);
  check('R-04', r.strip.includes('한○○ 고객') && r.strip.includes('35세 회계사 · 위험중립형') && r.strip.includes('예수금 4,200만원') && r.strip.includes('방치 45일째'), r.strip);
  check('R-05', r.chip === '고객 상황' && r.h2 === '고객 현황' && r.facts === 4 && r.rows.join() === 'P01,P02,P87' && r.fired === '기준 충족' && r.temp && r.note, `불릿 ${r.facts}, 기준값 ${r.rows.join()}, ${r.fired}`);
  check('R-06', r.client.length === 0 && r.hold === 4, r.client.length ? `없음: ${r.client.join(', ')}` : `보유 상품 ${r.hold}행`);
  const o = r.prop.order;
  check('R-07', r.prop.chip === 'AI 제안서' && r.prop.h2 === 'AI PB 제안' && o.every((v) => v >= 0) && o.every((v, i) => !i || o[i - 1] < v) && r.prop.inputs === 0 && r.prop.edit === 0 && r.prop.row2 === 'flex', `섹션 순서 ${o.join(',')}, 입력창 ${r.prop.inputs}, 수정 버튼 ${r.prop.edit}`);
  check('R-08', Math.abs(r.docsW[0] - r.docsW[1]) <= 2 && r.docsO.every((x) => x === 'auto') && r.panel === 440, `문서 ${r.docsW.join('/')}, 평가서 ${r.panel}`);
  check('R-10', r.basicOpen && r.req === '필수' && r.reqC === 'rgb(180, 35, 24)' && r.reqN === 1, `펼침 ${r.basicOpen}, 필수 ${r.reqN}개`);
  check('R-11', r.prio.map((x) => x.split(':')[0]).join() === '상,중,하' && new Set(r.prio.map((x) => x.split(':')[1])).size === 1, r.prio.join(' '));
  check('R-12', r.alerts.join() === '적절한 시점,조기 알림 필요,알릴 필요 없음', r.alerts.join(' / '));
  check('R-14', r.scores.join() === '고객 판단,제안 적합성,상품 선정,리스크·고지' && r.starsOn === 0, `${r.scores.join('/')}, 채운 별 ${r.starsOn}`);
  check('R-27', r.sh <= r.ih + 1, `scrollHeight ${r.sh}`);
});
await step('R-03', async () => {
  const r = await ev(`const a=qa('.case-nav a'); const s=cs(a[1]); const info={h:Math.round(rect(a[1]).h), f:s.fontSize, r:s.borderRadius, prevDis:a[0].getAttribute('aria-disabled'), next:a[1].getAttribute('href')};
    await click(a[1],1300); info.after=location.hash; info.t=txt('h1'); await click(qa('.case-nav a')[0],1300); info.back=location.hash; return info;`);
  check('R-03', r.h === 44 && r.f === '15px' && r.r === '10px' && r.prevDis === 'true' && r.next === r.after && r.back === '#/review/A01-1', `${r.h}px/${r.f}/${r.r}, 다음 ${r.after}(${r.t}) → 이전 ${r.back}`);
});
await step('R-09', async () => {
  const r = await ev(`const w0=rect('#prop-doc').w; await click('#collapse',200); const rail=q('#rail'); const info={w:Math.round(rect(rail).w), grow:Math.round(rect('#prop-doc').w-w0), text:rail.innerText.trim(), label:rail.getAttribute('aria-label'), exp:rail.getAttribute('aria-expanded'), ctrl:rail.getAttribute('aria-controls'), icBg:cs(rail.querySelector('.ic')).backgroundColor, pg:cs(rail.querySelector('.pg')).backgroundColor+'/'+cs(rail.querySelector('.pg')).color, focus:document.activeElement.id};
    await click(rail,200); info.reopen=!!q('#eval-panel'); info.btn=q('#collapse').getAttribute('aria-expanded'); return info;`);
  check('R-09', r.w === 72 && r.grow > 150 && r.text === '0/5' && r.label === '평가서 펼치기, 기본 평가 0/5' && r.exp === 'false' && r.icBg === 'rgb(54, 129, 79)' && r.pg === 'rgb(230, 244, 235)/rgb(53, 105, 67)' && r.reopen && r.btn === 'true', `세로 바 ${r.w}px, 문서 +${r.grow}px, "${r.text}", ${r.label}`);
});
await step(['R-13', 'R-15', 'R-19', 'R-20', 'R-21'], async () => {
  const r = await ev(`const cnt=()=>txt('#submit-cnt'); const log={};
    log.segW=qa('[data-act="th"][data-id="P01"]').map(b=>Math.round(rect(b).w)); log.noInput=!q('#thv-P01');
    log.subDis0=q('#submit-btn').getAttribute('aria-disabled'); await click('#submit-btn',300); log.notSubmitted=!q('.done-box');
    log.chatDis0=q('#chat-btn').getAttribute('aria-disabled'); await click('#chat-btn',150); log.notChat=!q('.chat-head'); log.foot0=txt('.foot-note');
    await click('#prio-0'); log.c1=cnt(); await click('#alert-right'); log.c2=cnt();
    await click('#th-P01-0'); log.lowInput=!!q('#thv-P01'); log.focusVal=document.activeElement.id; await click('#th-P01-1'); log.sameNoInput=!q('#thv-P01'); await click('#th-P01-2'); log.highInput=!!q('#thv-P01');
    await click('#th-P02-1'); await click('#th-P87-1'); log.c3a=cnt(); await type('#thv-P01','1,500'); log.c3=cnt();
    for(const [k,n] of [['client',4],['fit',5],['product',3],['risk',4]]) await click('#star-'+k+'-'+n); log.stars=qa('.star.on').length; log.c4=cnt();
    await type('#reason','자금 계획부터 확인하는 질문이 먼저입니다'); log.c5=cnt(); log.subDis1=q('#submit-btn').getAttribute('aria-disabled'); log.status=txt('#rv-status'); return log;`);
  check('R-13', r.segW.every((w) => w === 76) && r.noInput && r.lowInput && r.sameNoInput && r.highInput && r.c3a === '(기본 평가 2/5)' && r.c3 === '(기본 평가 3/5)', `76px×3 ${r.segW.join()}, 낮게→칸 ${r.lowInput}, 적절→없음 ${r.sameNoInput}, 값 전 ${r.c3a} 후 ${r.c3}`);
  check('R-15', [r.c1, r.c2, r.c3, r.c4, r.c5].join() === '(기본 평가 1/5),(기본 평가 2/5),(기본 평가 3/5),(기본 평가 4/5),(기본 평가 5/5)' && r.stars === 16, `${[r.c1, r.c2, r.c3, r.c4, r.c5].join(' → ')}`);
  check('R-19', r.subDis0 === 'true' && r.notSubmitted && r.subDis1 === 'false', `제출 전 비활성 ${r.subDis0}, 5/5 후 ${r.subDis1}`);
  check('R-20', r.chatDis0 === 'true' && r.notChat, `제출 전 ${r.chatDis0}`);
  check('R-21', r.foot0 === '2~4번 선택 사항 · 평가 제출 후 AI와 제안서 수정 가능', r.foot0);
  check('R-24', r.status === '작성 중', `입력 후 상태 ${r.status}`);
});
await step('R-16', async () => {
  const r = await ev(`q('details[data-sec="rules"]').open=true; await sleep(80); const log={};
    log.ind=qa('[data-act="r-ind"]').map(b=>b.textContent); log.dir=qa('[data-act="r-dir"]').map(b=>b.textContent); log.act=qa('[data-act="r-act"]').map(b=>b.textContent);
    log.p0=txt('#rule-preview'); log.dis0=q('#add-rule').getAttribute('aria-disabled'); await click('#add-rule'); log.none0=qa('.rule-card').length;
    await click('#r-ind-3'); log.p1=txt('#rule-preview'); await type('#r-val','3%'); await click('#r-dir-0'); await type('#r-prod','미국 국채 ETF'); log.dis1=q('#add-rule').getAttribute('aria-disabled'); await click('#r-act-0');
    log.p2=txt('#rule-preview'); log.dis2=q('#add-rule').getAttribute('aria-disabled'); await type('#r-why','환차익 실현 타이밍을 놓치기 쉬워요'); await click('#add-rule');
    log.cards=qa('.rule-card').map(c=>c.innerText.replace(/\\n+/g,' | ')); log.count=txt('#rule-count'); log.reset=[q('#r-prod').value,q('#r-val').value,qa('[data-act^="r-"][aria-pressed="true"]').length];
    await click('#r-ind-0'); await click('#r-dir-1'); await type('#r-prod','금 ETF'); await click('#r-act-1'); await click('#add-rule'); log.two=qa('.rule-card').length; log.count2=txt('#rule-count');
    await click('#del-rule-1'); log.after=qa('.rule-card').length; return log;`);
  const expect = '원/달러 환율 3% 이상 오르면 → 미국 국채 ETF · 보유 고객에게 알림';
  check('R-16', r.ind.join() === '코스피,미국 증시,기준금리,원/달러 환율,유가,금 시세' && r.dir.join() === '오르면,내리면,급변하면' && r.act.join() === '보유 고객에게 알림,비중 점검 제안,신규 매수 검토,매도·축소 검토'
    && r.p0 === '[시황] [움직임] → [상품] · [할 일]' && r.p1 === '원/달러 환율 [움직임] → [상품] · [할 일]' && r.dis0 === 'true' && r.none0 === 0 && r.dis1 === 'true' && r.p2 === expect && r.dis2 === 'false'
    && r.cards.length === 1 && r.cards[0].includes(expect) && r.cards[0].includes('이유: 환차익') && r.cards[0].includes('공용 규칙 후보') && r.count === '규칙 1개' && r.reset.join() === ',,0' && r.two === 2 && r.count2 === '규칙 2개' && r.after === 1,
  `미리보기 "${r.p2}", 추가 후 ${r.cards.length}개(${r.count}), 2개 → 삭제 후 ${r.after}`);
});
await step(['R-17', 'R-18'], async () => {
  const r = await ev(`q('details[data-sec="mine"]').open=true; q('details[data-sec="polish"]').open=true; await sleep(80);
    const groups=qa('details[data-sec="mine"] .grp .gn').map(x=>x.textContent); const marks=qa('.ai-mark').map(m=>m.parentElement.dataset.v);
    await click('#action-question'); const a1=q('#action-question').getAttribute('aria-pressed'); await click('#action-question'); const a2=q('#action-question').getAttribute('aria-pressed'); await click('#action-question');
    await click('#exec-confirm'); await click('#timing-next');
    const comps=qa('[data-ch="reject"]').length; const cb=q('#rej-0'); cb.click(); await sleep(100);
    await type('#missing','육아휴직 기간 적립 계획 질문'); const tend=qa('[data-act="tend"][data-k="act"]').map(b=>b.textContent); await click('#act-3'); await click('#bold-1'); await type('#principle','생애 이벤트 6개월 전에는 먼저 연락');
    return {groups, marks, a1, a2, exec:qa('[data-act="exec"]').map(b=>b.textContent), timing:qa('[data-act="timing"]').map(b=>b.textContent), comps, checked:q('#rej-0').checked, tend, tendSel:q('#act-3').getAttribute('aria-pressed'), labels:qa('details[data-sec="polish"] legend, details[data-sec="polish"] .lbl > span:first-child').map(x=>x.textContent.trim().slice(0,10))};`);
  const sess = await call(myToken, '/api/v2/review', { caseId: 'A01-1' });
  check('R-17', r.groups.join() === '운용 제안,정보·상담,관리 업무,보류' && r.marks.length === 1 && r.marks[0] === sess.session.proposal.action && r.a1 === 'true' && r.a2 === 'false' && r.exec.join() === '에이전트가 바로 알림·기록,PB 확인 후 진행,PB가 직접 판단' && r.timing.join() === '오늘 바로,이번 주 안에,다음 정기 상담 때,연락하지 않음', `${r.groups.join('/')}, AI PB 표시 ${r.marks.join()}`);
  check('R-18', r.comps === (sess.session.baseline.components || []).length && r.checked && r.tend.join() === '훨씬 신중,신중,적절,적극,훨씬 적극' && r.tendSel === 'true', `요소 ${r.comps}개, 체크 ${r.checked}, ${r.tend.join('/')}`);
});
await step('R-24', async () => {
  await sleep(1300);
  await nav(`${BASE}/v2/#/review/A01-1`, 1600);
  const r = await ev(`return {cnt:txt('#submit-cnt'), rules:qa('.rule-card').length, rej:q('#rej-0')?.checked, st:txt('#rv-status'), val:q('#thv-P01')?.value, reason:q('#reason').value};`);
  const b = await ev(`await go('#/board',1200); const it=q('a.item[href="#/review/A01-1"]'); return {draft:!!it?.querySelector('.badge.draft'), inTodo:!!it?.closest('.col-list.c2')};`);
  check('R-24', r.cnt === '(기본 평가 5/5)' && r.rules === 1 && r.rej && r.st === '작성 중' && r.val === '1,500' && b.draft && b.inTodo, `복원: ${r.cnt}, 규칙 ${r.rules}, 제안값 ${r.val}, 목록 작성 중 ${b.draft}`);
  await ev(`await go('#/review/A01-1',1500); return 1;`);
});
await step(['R-19', 'R-20', 'R-21', 'R-22', 'R-23'], async () => {
  const r = await ev(`await click('#submit-btn',1500); const log={done:txt('.done-box'), st:txt('#rv-status'), chat:q('#chat-btn').getAttribute('aria-disabled'), foot:txt('.foot-note')};
    await click('#chat-btn',200); log.h2=txt('.chat-head h2'); log.sub=txt('.chat-head .t span'); log.first=txt('.bubble.first'); log.sugg=qa('.sugg').map(b=>b.textContent);
    await click(qa('.sugg')[0]); log.d1=q('#chat-draft').value; await click(qa('.sugg')[1]); log.d2=q('#chat-draft').value;
    await type('#chat-draft','SK텔레콤은 빼고 확인 질문부터 하자'); log.sendDis=q('#send-btn').getAttribute('aria-disabled'); await click('#send-btn',1800);
    log.bubbles=qa('.chat-log .bubble').length; log.last=qa('.chat-log .bubble').at(-1).textContent.slice(0,40); log.badge=txt('#prop-doc .badge'); log.cleared=q('#chat-draft').value;
    await click('#back-eval',200); log.back=!!q('.done-box'); return log;`);
  check('R-19', r.done === '평가 완료' && r.st === '평가 완료', `제출 후 ${r.done}, 상태 ${r.st}`);
  check('R-20', r.chat === 'false', `제출 후 ${r.chat}`);
  check('R-21', r.foot === '평가 완료. 제안서 수정은 선택 사항.', r.foot);
  check('R-22', r.h2 === 'AI와 제안서 고치기' && r.sub === '평가 완료 · 수정은 선택 사항' && r.first === '평가 제출 완료. 수정할 부분을 입력하면 왼쪽 AI 제안서에 바로 반영합니다. 수정한 제안은 정답 데이터로 저장됩니다.'
    && r.sugg.join() === '더 보수적으로,더 적극적으로,확인 질문부터,지금은 보류,No Action이 맞다,고객 상황을 놓쳤다' && r.d1 === '더 보수적으로' && r.d2 === '더 보수적으로 더 적극적으로' && r.sendDis === 'false' && r.bubbles >= 3 && /^수정본 v\d+$/.test(r.badge) && r.cleared === '',
  `말풍선 ${r.bubbles}, 제안서 "${r.badge}", 칩 입력 "${r.d2}"`);
  check('R-23', r.back, '평가서로 복귀');
});
// 대화 모드 화면도 글자·대비·클릭 영역을 감사한다.
await step('R-22', async () => {
  await ev(`await click('#chat-btn',300); return 1;`);
  await shot('04-chat');
  await audit('AI와 제안서 고치기');
  await ev(`await click('#back-eval',200); return 1;`);
});
await step('R-25', async () => {
  const r = await ev(`await go('#/board',1000); await go('#/review/A01-1',1500); return {prio:q('#prio-0').disabled, pressed:q('#prio-0').getAttribute('aria-pressed'), reason:q('#reason').disabled, val:q('#reason').value, done:txt('.done-box'), rules:qa('.rule-card').length, add:q('#add-rule')?.getAttribute('aria-disabled'), st:txt('#rv-status')};`);
  check('R-25', r.prio && r.pressed === 'true' && r.reason && r.val.length > 0 && r.done === '평가 완료' && r.rules === 1 && r.st === '평가 완료', JSON.stringify(r));
});
await step(['B-13'], async () => {
  const r = await ev(`await go('#/board',1200); const it=q('.col-list.c1 a.item[href="#/compare/A01-1"]'); return {exists:!!it, r:it&&it.querySelector('.meta .r').textContent, todo:!!q('.col-list.c2 a.item[href="#/review/A01-1"]')};`);
  check('B-13', r.exists && /^PB \d+명 · 일치 \d+%$/.test(r.r) && !r.todo, `평가 완료 열: ${r.r}`);
});
await step('R-26', async () => {
  const r = await ev(`await go('#/review/E01-1',1600); const a={h1:txt('h1'), strip:q('.strip').innerText.replace(/\\s+/g,' '), market:q('.doc').innerText.includes('시장 상황'), targets:q('.doc').innerText.includes('대상 고객'), panel:!!q('#eval-panel')};
    await go('#/review/'+encodeURIComponent('m1:c02'),1600); a.legacy=txt('h1'); a.legacyPanel=!!q('#eval-panel'); a.noTh=q('#eval-panel').innerText.includes('평가 대상 기준 수치 없음'); return a;`);
  check('R-26', r.h1 === 'AI 투자 붕괴, 하루 -4.8%' && r.strip.includes('대상 고객 5명') && r.market && r.targets && r.panel && r.legacy.length > 0 && r.legacyPanel && r.noTh, `E01-1 시장 ${r.market}/대상 ${r.targets}, 보관 안건 "${r.legacy}"`);
});
await audit('안건 검토(시장 안건)');

// A-07 키보드만으로 평가 제출 (A02-2)
await step(['A-07', 'A-08'], async () => {
  await nav(`${BASE}/v2/#/review/A02-2`, 1600);
  const targets = await ev(`return ['prio-1','alert-right',...qa('[data-act="th"]').filter(b=>b.textContent==='적절').map(b=>b.id),'star-client-3','star-fit-3','star-product-3','star-risk-3'];`);
  const tabTo = async (id) => {
    for (let i = 0; i < 400; i++) {
      if ((await ev('return document.activeElement?.id || ""')) === id) return true;
      await tab();
    }
    return false;
  };
  let reached = 0;
  for (const id of targets) {
    if (await tabTo(id)) {
      reached++;
      await key(' ', 'Space', 32);
      await sleep(150);
    }
  }
  const outline = await ev(`const e=document.activeElement; const s=getComputedStyle(e); return {id:e.id, style:s.outlineStyle, w:s.outlineWidth, c:s.outlineColor};`);
  const reasonOk = await tabTo('reason');
  if (reasonOk) await send('Input.insertText', { text: '키보드로 작성한 근거' });
  await sleep(300);
  const subOk = await tabTo('submit-btn');
  if (subOk) await key('Enter', 'Enter', 13);
  await sleep(1500);
  const done = await ev(`return {done:txt('.done-box'), cnt:txt('#submit-cnt')};`);
  check('A-07', reached === targets.length && reasonOk && subOk && done.done === '평가 완료', `Tab으로 도달 ${reached}/${targets.length}, 근거 ${reasonOk}, 제출 ${subOk} → ${done.done || done.cnt}`);
  check('A-08', outline.style !== 'none' && parseFloat(outline.w) >= 2, `${outline.id}: ${outline.style} ${outline.w} ${outline.c}`);
});

// A-02 상태 속성
await step('A-02', async () => {
  await nav(`${BASE}/v2/#/review/A07-1`, 1600);
  const r = await ev(`const tog=qa('.seg button,.chip,.star'); const miss=tog.filter(b=>!b.hasAttribute('aria-pressed')).length; const c=q('#collapse'); const det=qa('#eval-panel details > summary').length;
    await click('#collapse',150); const rail=q('#rail'); const r={miss, n:tog.length, exp:c.getAttribute('aria-expanded'), ctrl:c.getAttribute('aria-controls'), det, railExp:rail.getAttribute('aria-expanded'), railCtrl:rail.getAttribute('aria-controls')}; await click(rail,150); return r;`);
  check('A-02', r.miss === 0 && r.exp === 'true' && r.ctrl === 'eval-panel' && r.railExp === 'false' && r.railCtrl === 'eval-panel' && r.det >= 3, `토글 ${r.n}개 중 aria-pressed 없음 ${r.miss}, 접기 ${r.exp}/${r.ctrl}, 섹션 details ${r.det}`);
});

// P. PB 의견 비교
await nav(`${BASE}/v2/#/compare`, 1500);
await shot('03-compare');
await audit('PB 의견 비교');
await step(['P-01', 'P-02', 'P-03', 'P-04', 'P-06'], async () => {
  const r = await ev(`const stats=qa('.stat').map(s=>s.querySelector('.k').textContent+':'+s.querySelector('.v').textContent.replace(/\\s+/g,''));
    const rows=qa('.ctbl tbody tr').map(tr=>({t:tr.cells[0].innerText.replace(/\\n+/g,' | '), n:tr.cells[1].textContent, open:!!tr.querySelector('.agree'), pct:tr.querySelector('.agree span')?.textContent, bar:tr.querySelector('.bar > div')&&cs(tr.querySelector('.bar > div')).backgroundColor, lock:tr.cells[2].innerText.trim(), act:tr.querySelector('a').textContent, href:tr.querySelector('a').getAttribute('href'), border:cs(tr.querySelector('a')).borderTopColor, major:tr.cells[3].textContent}));
    return {h1:txt('h1'), p:txt('.page-head p'), stats, splitC:cs(qa('.stat .v')[3]).color, head:qa('.ctbl th').map(t=>t.textContent.trim()), rows, foot:txt('.sec-foot a'), footH:q('.sec-foot a').getAttribute('href')};`);
  const api = await call(myToken, '/api/v2/compare');
  check('P-01', r.h1 === 'PB 의견 비교' && r.p === '같은 안건에 대한 PB들의 판단을 비교합니다. 다른 PB의 의견은 내가 평가를 제출한 안건부터 공개됩니다.', r.h1);
  check('P-02', r.stats.length === 4 && r.stats[0] === `PB 응답이 있는 안건:${api.summary.withResponses}/${api.summary.total}` && r.stats[1] === `누적 평가:${api.summary.feedback}건` && r.stats[2] === `참여 PB:${api.summary.pbs}명` && r.stats[3] === `의견이 갈린 안건:${api.summary.split}건` && r.splitC === 'rgb(138, 75, 0)', r.stats.join(' / '));
  const open = r.rows.filter((x) => x.open);
  const locked = r.rows.filter((x) => !x.open);
  const colorOk = open.every((x) => (parseInt(x.pct, 10) >= 80 ? x.bar === 'rgb(54, 129, 79)' : x.bar === 'rgb(194, 98, 10)'));
  check('P-03', r.head.join('|') === '안건|응답|일치도|다수 의견|동작' && open.length >= 1 && colorOk && open.every((x) => /^[A-Z]\d\d-\d · [A-L]\. /.test(x.t.split(' | ')[1]) && x.act === '의견 보기'), `공개 ${open.length}행(색 ${colorOk}), ${open.map((x) => x.pct).join(',')}`);
  check('P-04', locked.length >= 1 && locked.every((x) => x.lock === '평가 후 공개' && x.act === '평가하고 보기' && x.href.startsWith('#/review/') && x.border === 'rgb(54, 129, 79)' && x.major === '—'), `잠긴 ${locked.length}행`);
  check('P-06', r.foot === `응답이 없는 안건 ${api.noResponse}개는 평가할 안건에서 볼 수 있습니다` && r.footH === '#/board', r.foot);
});
await step('P-05', async () => {
  const r = await ev(`await click(qa('.ctbl a').find(a=>a.getAttribute('href')==='#/compare/A01-1'),1500); const t=document.getElementById('app').innerText; return {h:location.hash, h1:txt('h1'), prio:t.includes('우선순위 투표'), rules:t.includes('시황별 상품 체크 규칙'), cards:qa('.pb-card').length, form:t.includes('바람직한 제안 형태')};`);
  check('P-05', r.h === '#/compare/A01-1' && r.h1 === '예수금 4,200만원이 45일째 그대로' && r.prio && r.rules && r.cards === 3 && r.form, `카드 ${r.cards}, 우선순위 ${r.prio}, 규칙 ${r.rules}`);
});
await audit('의견 보기');

// O. 기타 메뉴 (일반 PB)
await step('O-01', async () => {
  const r = await ev(`await go('#/guidelines',1500); const a={h1:txt('h1'), company:document.getElementById('app').innerText.includes('회사정책'), items:qa('.g-item').length};
    await click(q('[data-act="g-add"][data-layer="pb"]'),200); a.modal=txt('.modal h2'); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); await sleep(100); a.closed=!q('.modal'); return a;`);
  check('O-01', r.h1 === '제안 기준' && r.company && r.items > 0 && r.modal === '제안 기준 항목 추가' && r.closed, `회사정책 항목 ${r.items}, 추가 창 "${r.modal}"`);
});
await audit('제안 기준');
await step('O-02', async () => {
  const r = await ev(`await go('#/history',1500); const a={h1:txt('h1'), n:qa('.hist').length}; await click(qa('.tabs-row a')[1],1300); a.h=location.hash; a.cur=qa('.tabs-row a')[1].getAttribute('aria-current'); return a;`);
  check('O-02', r.h1 === '변경 이력' && r.n >= 1 && r.h.startsWith('#/history/pb/') && r.cur === 'page', `버전 ${r.n}개, 전환 ${r.h}`);
});
await audit('변경 이력');
await step('O-03', async () => {
  const before = consoleErrors.length;
  const r = await ev(`await go('#/data',1200); return {h1:txt('h1'), t:document.getElementById('app').innerText};`);
  const errs = consoleErrors.slice(before).filter((e) => /fixShell/.test(e));
  const v1 = await (await fetch(`${BASE}/js/app.js`)).text();
  check('O-03', r.h1 === '데이터 관리' && r.t.includes('관리자 전용') && !errs.length && !v1.includes('fixShell()'), `V2 오류 ${errs.length}, V1 fixShell 호출 ${v1.includes('fixShell()')}`);
});
await audit('데이터 관리(일반)');
await step('I-01', async () => {
  const r = await ev(`await go('#/improve',1200); const links=qa('.gnb nav a').map(a=>a.textContent.trim()); return {h1:txt('h1'), t:document.getElementById('app').innerText, menu:links.some(t=>t.startsWith('제안 개선 관리')), lock:!!q('.gnb a[href="#/improve"] svg')};`);
  const res = await fetch(`${BASE}/api/v2/admin/pipeline`, { headers: { authorization: `Bearer ${myToken}` } });
  check('I-01', r.h1 === '제안 개선 관리' && r.t.includes('관리자 전용') && r.menu && r.lock && res.status === 403, `PB 화면: 관리자 전용 안내, API ${res.status}`);
});
await audit('제안 개선 관리(일반)');
await step('O-05', async () => {
  const r = await ev(`await go('#/archive',1500); const a={h1:txt('h1'), cells:qa('.matrix a.cell').length}; await click(q('.matrix a.cell'),1500); a.h=location.hash; a.panel=!!q('#eval-panel'); return a;`);
  check('O-05', r.h1.startsWith('보관함') && r.cells === 40 && r.h.startsWith('#/review/m') && r.panel, `칸 ${r.cells}개 → ${decodeURIComponent(r.h)}`);
});
await audit('보관함');

// 로그아웃 → 관리자 입장
await step('C-04', async () => {
  const r = await ev(`await go('#/board',1000); await click('[data-act="logout"]',500); return {login:!!q('#login'), token:localStorage.getItem('pb_token')};`);
  check('C-04', r.login && !r.token, `로그인 화면 ${r.login}`);
});
await step('O-04', async () => {
  const r = await ev(`const f=q('#login'); f.name.value='관리자'; f.password.value='admin1234'; f.querySelector('details').open=true; f.adminCode.value='admin-code-1'; f.requestSubmit(); await sleep(1200);
    await go('#/data',1500); await sleep(300); let json=false; try{JSON.parse(q('#asset-json').value); json=true}catch{}
    const a={h1:txt('h1'), exports:qa('[data-act="export"]').map(b=>b.textContent), json, products:qa('.tbl tbody tr').length};
    await go('#/guidelines',1500); a.run=!!q('[data-act="run-analysis"]'); return a;`);
  check('O-04', r.h1 === '데이터 관리' && r.exports.length === 4 && r.json && r.products > 10 && r.run, `내보내기 ${r.exports.join('/')}, 상품 ${r.products}행, 분석 실행 ${r.run}`);
});
await ev(`await go('#/data',1300); return 1`);
await audit('데이터 관리(관리자)');

// 제안 개선 관리: 같은 의견을 낸 PB 3명을 더 만들어 AI 개선안이 생기게 한다.
for (const name of ['개선검사PB1', '개선검사PB2', '개선검사PB3']) {
  const tok = await login(name);
  const rv = await call(tok, '/api/v2/review', { caseId: 'A01-1' });
  const th = Object.fromEntries((rv.session.baseline.situation?.thresholds || []).map((x) => [x.id, { dir: 0 }]));
  await call(tok, `/api/v2/sessions/${rv.session.id}/submit`, { priority: '상', triggerView: 'right', thresholdViews: th, scores: { client: 3, fit: 3, product: 3, risk: 3 }, comment: '정보가 부족하면 제안보다 추가 확인을 먼저 해야 합니다', preferredAction: 'no_action' });
}
// 다른 안건에는 단순 거절과 서로 다른 대안을 남겨 재설계 요청·상충 피드백 점검이 생기게 한다.
for (const [name, preferredAction, comment] of [['개선검사PB1', 'question', '별로.'], ['개선검사PB2', 'no_action', '글쎄… 굳이 지금?']]) {
  const tok = await login(name);
  const rv = await call(tok, '/api/v2/review', { caseId: 'K05-1' });
  const th = Object.fromEntries((rv.session.baseline.situation?.thresholds || []).map((x) => [x.id, { dir: 0 }]));
  await call(tok, `/api/v2/sessions/${rv.session.id}/submit`, { priority: '하', triggerView: 'noise', thresholdViews: th, scores: { client: 2, fit: 1, product: 2, risk: 2 }, comment, preferredAction });
}
await step(['I-02', 'I-03'], async () => {
  const r = await ev(`await go('#/improve',1500); const a={run:txt('[data-act="imp-run"]'), last:txt('.imp-run .muted'), stages:qa('.flow .stage').map(b=>b.innerText.replace(/\\n+/g,' '))};
    await click('[data-act="imp-run"]',2500); a.toast=txt('#toast'); a.tab=txt('[role=tab][aria-selected=true]'); a.after=txt('[data-act="imp-run"]'); a.last2=txt('.imp-run .muted');
    await click('.flow .stage[data-tab="applied"]',400); a.stageTab=txt('[role=tab][aria-selected=true]'); a.pressed=q('.flow .stage[data-tab="applied"]').getAttribute('aria-pressed'); return a;`);
  check('I-02', /미분석 \d+건/.test(r.run) && /개선안 \d+건 확인/.test(r.toast) && r.tab === '개선안 검토' && !/미분석/.test(r.after) && r.last2 !== r.last, `${r.run} → ${r.toast} / ${r.last2}`);
  check('I-03', r.stages.length === 4 && /피드백( 미분석 \d+)? \d+건 PB \d+명/.test(r.stages[0]) && /대기 \d+건/.test(r.stages[1]) && /승인 \d+/.test(r.stages[2]) && /v\d/.test(r.stages[3]) && r.stageTab === '반영 이력' && r.pressed === 'true', r.stages.join(' | '));
});
await audit('제안 개선 관리(반영 이력)');
await step(['I-04', 'I-07'], async () => {
  const r = await ev(`await go('#/improve',1300); await click('[role=tab][data-tab="feedback"]',400); const a={rows:qa('.imp-fb tbody tr').length, head:qa('.imp-fb th').map(t=>t.textContent)};
    a.segs=qa('.seg [data-act="imp-fb"]').length; await pick('#imp-fb','diff',400); a.diff=qa('.imp-fb tbody tr').length; a.diffAll=qa('.imp-fb tbody tr').every(tr=>tr.innerText.includes('다름')); a.pressed=q('#imp-fb').value==='diff'&&document.activeElement?.id==='imp-fb'?'true':'false';
    await pick('#imp-fb','all',400); const b=q('[data-act="imp-goto"]'); a.badge=b?.textContent; const id=b?.dataset.id; await click(b,600);
    a.tab=txt('[role=tab][aria-selected=true]'); a.flash=q('#imp-c-'+id)?.classList.contains('flash');
    a.evItems=qa('#imp-c-'+id+' .ev-list li').length; a.caseHead=txt('#imp-c-'+id+' .ic-case-h'); a.aiBox=txt('#imp-c-'+id+' .ic-ai-box'); a.pts=qa('#imp-c-'+id+' .ic-zone > h4').map(h=>h.innerText.replace(/\\s+/g,' ').trim()); a.title=txt('#imp-c-'+id+' .ic-head h3'); const ev=q('#imp-c-'+id+' [data-act="imp-ev"]'); a.more=!!ev; if(ev){a.exp0=ev.getAttribute('aria-expanded'); await click(ev,400); a.exp1=q('#imp-c-'+id+' [data-act="imp-ev"]').getAttribute('aria-expanded'); a.evItems2=qa('#imp-c-'+id+' .ev-list li').length;} return a;`);
  check('I-04', r.segs === 0 && r.rows > 0 && r.head.length === 7 && r.diff > 0 && r.diff <= r.rows && r.diffAll && r.pressed === 'true', `전체 ${r.rows}건, AI 제안과 다름 ${r.diff}건`);
  check('I-07', !!r.badge && r.tab === '개선안 검토' && r.flash && [/안건 상황|시장 상황|나온 사례/, /현재 AI 제안|현재 AI 시장 판단|현재 기준 상태/, /피드백 반응/, /수용 시 변경사항|접수 시 처리 내용|반영된 내용/].every((re) => r.pts.some((t) => re.test(t))) && !!r.title && !!r.caseHead && !!r.aiBox && (r.more ? (r.exp0 === 'false' && r.exp1 === 'true' && r.evItems2 > r.evItems) : r.evItems > 0), `${r.badge} → ${r.tab}, ${r.title.slice(0, 36)} / 원문 ${r.evItems}→${r.evItems2 ?? r.evItems}건 (${r.caseHead})`);
});
await step(['I-11', 'I-12'], async () => {
  const r = await ev(`await go('#/improve',1500); await click('[role=tab][data-tab="review"]',300);
    const tg=()=>qa('.kb-toggle').map(b=>({col:b.dataset.col, exp:b.getAttribute('aria-expanded'), w:Math.round(b.closest('.kb-col').getBoundingClientRect().width)}));
    const a={init:tg(), labels:qa('.kb-toggle').map(b=>b.innerText.replace(/\\s+/g,' ').trim())};
    await click('[data-act="imp-col"][data-col="approved"]',300); a.opened=tg(); a.focus=document.activeElement?.dataset.col;
    await click('[data-act="imp-col"][data-col="approved"]',300); a.closed=tg();
    const pend=q('#kb-pending'); a.sec=qa('#kb-pending .kb-sec').map(x=>x.textContent); const fl=qa('#kb-pending .imp-cand.pri-high, #kb-pending .imp-cand.pri-mid');
    a.flagged=fl.length; a.flagChecks=fl.every(c=>c.querySelector('.checks li .badge')); a.checkLabels=[...new Set(qa('#kb-pending .checks li b').map(x=>x.textContent))];
    a.firstFlag=qa('#kb-pending .imp-cand')[0]?.classList.contains('pri-high'); a.gridCols=new Set(qa('#kb-pending .imp-cand').map(c=>Math.round(c.getBoundingClientRect().left))).size; a.segs=qa('.seg [data-act="imp-pf"]').length; a.zoom=getComputedStyle(q('.imp-page .main')).zoom;
    await pick('#imp-pf','flag',400); a.onlyFlag=qa('#kb-pending .imp-cand').every(c=>/pri-/.test(c.className)); a.pfPressed=q('#imp-pf').value==='flag'&&document.activeElement?.id==='imp-pf'?'true':'false'; a.opts=[...q('#imp-pf').options].map(o=>o.text);
    await pick('#imp-pf','redo',400); a.redo=qa('#kb-pending .ic-chg[data-kind=redo]').length; a.redoAll=qa('#kb-pending .imp-cand').every(c=>c.querySelector('.ic-chg[data-kind=redo]'));
    await pick('#imp-pf','all',400); return a;`);
  const init = Object.fromEntries(r.init.map((x) => [x.col, x]));
  const op = Object.fromEntries(r.opened.map((x) => [x.col, x]));
  check('I-11', r.init.length === 4 && init.pending.exp === 'true' && ['approved', 'rejected', 'reverted'].every((k) => init[k].exp === 'false' && init[k].w < 80) && init.pending.w > 800
    && op.approved.exp === 'true' && op.approved.w > 200 && r.focus === 'approved' && r.closed.find((x) => x.col === 'approved').exp === 'false' && r.labels.every((t) => /\d/.test(t)),
  `처음: 검토 대기 ${init.pending.w}px 열림, 나머지 ${['approved', 'rejected', 'reverted'].map((k) => init[k].w).join('/')}px 접힘 → 승인·반영 열기 ${op.approved.w}px`);
  check('I-12', r.flagged > 0 && r.flagChecks && r.firstFlag && /우선 검토 \d+건/.test(r.sec[0]) && r.onlyFlag && r.pfPressed === 'true' && r.gridCols === 1 && r.segs === 0 && r.opts.length === 5 && r.opts.every((o) => /\(\d+\)$/.test(o)) && r.zoom === '1.105' && r.redo > 0 && r.redoAll,
    `우선 검토 ${r.flagged}건 (${r.checkLabels.join(', ')}), 카드 ${r.gridCols}열, 보기 선택 상자 ${r.opts.join(' / ')}, 확대 ${r.zoom}, 재설계 요청 ${r.redo}건`);
});
await audit('제안 개선 관리(개선안 검토)');
await step(['I-09', 'I-10', 'I-13'], async () => {
  const r = await ev(`await go('#/improve',1500); await click('[role=tab][data-tab="review"]',300); const cards=qa('#kb-pending .imp-cand'); const a={rule:cards.filter(c=>c.querySelector('.ic-chg[data-kind=rule]')).length, text:cards.filter(c=>c.querySelector('.ic-chg[data-kind=text]')).length, was:cards.filter(c=>c.querySelector('.ic-diff .was p')?.textContent.trim()).length, n:cards.length};
    const pv=cards.filter(c=>c.querySelector('.ic-chg[data-kind=rule] [data-act="imp-preview"]')); const first=pv.find(c=>/근거 사례 [1-9]/.test(c.innerText) && /다른 사례 [1-9]/.test(c.innerText)) || pv.find(c=>/근거 사례 [1-9]/.test(c.innerText)) || pv[0];
    a.ruleMsg=first.querySelector('.ic-chg h4').textContent; a.rows=cards.filter(c=>c.querySelector('.ic-chg[data-kind=rule] .ic-tbl tbody tr')).length; a.withChanged=cards.filter(c=>c.querySelector('.ic-chg[data-kind=rule] [data-act="imp-preview"]')).length; a.notes=cards.map(c=>c.querySelector('.ic-chg[data-kind=rule] .ic-note')?.textContent).filter(Boolean); a.textMsg=txt('#kb-pending .ic-chg[data-kind=text] .ic-note');
    await click(first.querySelector('[data-act="imp-preview"]'),1500); a.modal=!!q('.overlay .modal.wide'); a.chips=qa('.cv-case').length; a.pressed=qa('.cv-case[aria-pressed="true"]').length;
    a.fields=qa('.cv-field').length; a.from=!!q('.cv-field .from'); a.cols=qa('.cv-h').map(x=>x.textContent); a.tags=qa('.cv-tag').length; a.decide=qa('.modal [data-act="imp-decide"]').length;
    a.sum=txt('.cv-sum'); a.groups=qa('.cv-group h3').map(x=>x.textContent); a.verdicts=qa('.cv-case .badge').map(x=>x.textContent); a.vline=txt('.cv-verdict');
    a.firstRole=!!qa('.cv-group')[0]?.querySelector('.cv-case[data-case]') && qa('.cv-group h3')[0]?.textContent.startsWith('근거');
    if(a.chips>1){const t=qa('.cv-case').at(-1); await click(t,1500); a.switched=qa('.cv-case').at(-1).getAttribute('aria-pressed')==='true'; a.vline2=txt('.cv-verdict');} else a.switched=true;
    await click('[data-act="close-modal"]',200); a.closed=!q('.overlay'); return a;`);
  check('I-09', r.rule > 0 && /수용 시 변경사항/.test(r.ruleMsg) && r.rows === r.withChanged && r.was === r.n && (!r.text || /참고 기준|제안서 변경 없음/.test(r.textMsg)), `제안서 변경 개선안 ${r.rule}건(변경 사례 있는 ${r.withChanged}건 중 표 ${r.rows}건; ${r.notes.join(' / ')}), 변경 없는 개선안 ${r.text}건, 현재 기준 표시 ${r.was}/${r.n}`);
  check('I-10', r.modal && r.chips > 0 && r.pressed === 1 && (r.fields > 0 ? r.from : r.tags > 0) && (r.cols.length === 0 || r.cols.join('/') === '현재/승인 후') && r.decide === 2 && r.switched && r.closed, `안건 ${r.chips}, 바뀐 항목 ${r.fields}, 추가·빠짐 ${r.tags}, 열 ${r.cols.join('/') || '-'}`);
  check('I-13', /근거 안건 \d+/.test(r.sum) && /다른 안건 \d+/.test(r.sum) && (/근거 안건 0/.test(r.sum) ? /^다른 안건/.test(r.groups[0]) : /^근거 안건/.test(r.groups[0]) && r.firstRole) && r.verdicts.length === r.chips && r.verdicts.every((v) => /근거|개선|회귀 위험|혼재|확인 필요|평가 없음/.test(v)) && /근거 안건|다른 안건/.test(r.vline),
    `${r.sum} | ${r.groups.join(' / ')} | ${r.vline2 || r.vline}`);
});
await step(['I-05', 'I-06', 'I-08'], async () => {
  const r = await ev(`await go('#/improve',1300); const cols=qa('.kb-toggle').map(b=>b.innerText.replace(/\\s+/g,' ').trim()); const first=q('#kb-pending .imp-cand'); const a={cols, firstCompany:first?.innerText.includes('회사정책'), src:!!first?.querySelector('.badge.xs')};
    await click('[data-act="imp-col"][data-col="approved"]',300); await click('[data-act="imp-col"][data-col="rejected"]',300);
    const card=qa('#kb-pending .imp-cand').find(c=>c.innerText.includes('회사정책') && c.querySelector('.ic-chg[data-kind=rule]')); const id=card.id.replace('imp-c-',''); const ta=q('#imp-text-'+id); ta.value=ta.value+' (검사 수정)';
    await click(card.querySelector('[data-d="approve"]'),1500); a.toast=txt('#toast'); a.approved=q('#kb-approved').innerText.includes('(검사 수정)');
    const rej=qa('#kb-pending .imp-cand')[0]; const rid=rej?.id; if(rej){await click(rej.querySelector('[data-d="reject"]'),1500); a.rejected=!!q('#kb-rejected #'+rid);}
    await click('[role=tab][data-tab="applied"]',400); a.bars=qa('.bar-row').length; a.tl=qa('.timeline > li').length; a.cur=txt('.timeline > li.cur .tl-head'); a.linked=!!q('.timeline > li.cur [data-act="imp-goto"]'); a.hist=!!q('a[href="#/history/company"]'); return a;`);
  check('I-05', r.cols.length === 4 && r.cols.map((c) => c.replace(/\s*\d+$/, '')).join('/') === '검토 대기/승인·반영/반려/되돌림' && r.firstCompany && r.src, r.cols.join(' / '));
  check('I-06', /승인 완료\. 회사정책 v[\d.]+ 반영/.test(r.toast) && r.approved && r.rejected, `${r.toast}, 수정 문구로 승인 ${r.approved}, 반려 이동 ${r.rejected}`);
  check('I-08', r.bars > 0 && r.tl >= 2 && /현재/.test(r.cur) && r.linked && r.hist, `수용률 막대 ${r.bars}, 버전 ${r.tl}개, ${r.cur}`);
});

await step(['F-01', 'F-02', 'F-03', 'F-04'], async () => {
  const adminTok = await ev('return localStorage.getItem("pb_token")');
  const pipe = await call(adminTok, '/api/v2/admin/pipeline');
  const appr = pipe.candidates.find((c) => c.status === 'approved' && c.layer === 'company' && c.rule);
  const pv = await call(adminTok, `/api/v2/admin/candidates/${appr.id}/preview`);
  const changedIds = new Set(pv.cases.map((k) => k.id));
  const quiet = ['A02-1', 'A03-1', 'B01-1', 'C01-1'].find((id) => !changedIds.has(id)) || 'A02-1';
  const r = await ev(`await go('#/review/${encodeURIComponent(quiet)}',2500); const a={none:txt('.fbc.none')};
    await go('#/review/${encodeURIComponent(pv.caseId)}',2500); a.head=txt('.fbc-head b'); const b=q('[data-act="fbc-toggle"]'); a.exp0=b?.getAttribute('aria-expanded'); a.hidden=q('#fbc-body')?.hidden;
    await click(b,300); a.exp1=q('[data-act="fbc-toggle"]').getAttribute('aria-expanded'); a.items=qa('.fbc-list > li').length; a.chg=qa('.fbc-chg li').map(x=>x.textContent); a.ev=txt('.fbc-ev');
    a.tags=qa('#prop-doc .fb-tag').length;
    await click('[data-act="fbc-compare"]',400); a.modal=txt('.overlay h2'); a.cv=!!q('.overlay .cv'); a.cols=qa('.overlay .cv-h').map(x=>x.textContent); a.fields=qa('.overlay .cv-field').length; await click('[data-act="close-modal"]',200); return a;`);
  check('F-01', /이 안건에 반영된 PB 피드백 없음/.test(r.none) && /PB 피드백으로 바뀐 제안 \d+건/.test(r.head), `${quiet}: 없음 안내 / ${pv.caseId}: ${r.head}`);
  check('F-02', r.exp0 === 'false' && r.hidden && r.exp1 === 'true' && r.items > 0 && r.chg.length > 0 && /근거/.test(r.ev), `항목 ${r.items}, 바뀐 내용 ${r.chg.slice(0, 2).join(' / ')}`);
  check('F-03', /반영 전후 제안 비교/.test(r.modal) && r.cv && (r.fields > 0 || r.cols.join('/') === '피드백 반영 전/현재 제안'), `${r.modal}, 바뀐 항목 ${r.fields}, 열 ${r.cols.join('/') || '-'}`);
  const listChanged = pv.compare.lists.some((l) => l.rows.some((x) => x.st === 'added'));
  check('F-04', listChanged ? r.tags > 0 : r.tags === 0, `추가된 목록 항목 ${listChanged ? '있음' : '없음'}, 피드백 반영 표시 ${r.tags}개`);
});
await audit('안건 검토(피드백으로 바뀐 제안)');

// ---------- 감사 결과 정리 ----------
const flat = (key) => Object.entries(auditAll).flatMap(([s, a]) => (a[key] || []).map((x) => `${s}: ${x}`));
const auditErr = Object.entries(auditAll).filter(([, a]) => a.error).map(([s, a]) => `${s}: ${a.error}`);
check('C-06', !flat('small').length && !auditErr.length, flat('small').slice(0, 8).join(' / ') || `${Object.keys(auditAll).length}개 화면 확인`);
check('C-07', !flat('terms').length, flat('terms').join(' / ') || '금지 용어 없음');
check('A-01', !flat('divClick').length, flat('divClick').join(' / ') || '모두 button/a');
check('A-03', !flat('unlabeled').length, flat('unlabeled').join(' / ') || '모든 입력창 라벨 있음');
check('A-04', !flat('iconNoLabel').length, flat('iconNoLabel').join(' / ') || '아이콘 버튼 aria-label 있음');
check('A-05', !flat('smallTarget').length, flat('smallTarget').slice(0, 10).join(' / ') || '36px 이상');
check('A-06', !flat('lowContrast').length && !flat('weakBorder').length, [...flat('lowContrast'), ...flat('weakBorder')].slice(0, 10).join(' / ') || '대비 기준 충족');
check('C-10', !consoleErrors.length, consoleErrors.slice(0, 5).join(' / ') || '오류 없음');

// ---------- 서버 검사(단위 테스트) ----------
const t = spawnSync(process.execPath, ['--test', '--test-force-exit', '--test-timeout=30000', 'test/engine.test.js', 'test/api.test.js', 'test/v2.test.js'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PB_LLM: 'off' } });
const tout = t.stdout || '';
const passed = (name) => new RegExp(`✔ ${name}`).test(tout);
const tp = (tout.match(/ℹ pass (\d+)/) || [])[1];
const tf = (tout.match(/ℹ fail (\d+)/) || [])[1];
check('S-02', passed('V2: 안건을 열기만 해서는'), '임시 저장·작성 중 단위 검사');
check('S-03', passed('V2: PB 의견 비교는 평가한 안건만 공개하고 우선순위 표를 집계한다'), '우선순위 집계 단위 검사');
check('S-04', passed('V2: 시황 규칙은'), '시황 규칙 저장 단위 검사');
check('S-05', passed('V2: 기본 평가 필수 항목을 검사하고'), '평가 제출 새 필드 단위 검사');
check('S-06', t.status === 0 && tf === '0', `단위 테스트 통과 ${tp} / 실패 ${tf}`);

// ---------- 정리·기록 ----------
ws.close();
chrome.kill();
server.close();
server.closeAllConnections();
db.close();
await sleep(800);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* Windows에서 Chrome이 프로필을 늦게 놓으면 임시 폴더가 남는다 */ }

const rows = ALL_IDS.map(({ id, name }) => ({ id, name, ...(results.get(id) || { ok: false, detail: '검사되지 않음' }) }));
const ok = rows.filter((r) => r.ok).length;
const rate = Math.round((ok / rows.length) * 1000) / 10;
const now = new Date();
const stamp = now.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false });
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const md = `# V2 검사 로그 · ${Number(round)}회차

- 실행 시각: ${stamp} (소요 ${Math.round((Date.now() - started) / 1000)}초)
- 환경: Chrome headless 1920×1080, 임시 DB(검사용 PB 2명이 안건 3개를 먼저 평가), 규칙 엔진 모드
- 결과: **${ok} / ${rows.length} 정상 (${rate}%)**${rate >= 95 ? ' · 목표(95%) 달성' : ' · 목표(95%) 미달'}
- 실패: ${rows.filter((r) => !r.ok).map((r) => r.id).join(', ') || '없음'}

| ID | 구성요소 | 결과 | 확인 내용 |
|---|---|---|---|
${rows.map((r) => `| ${r.id} | ${cell(r.name)} | ${r.ok ? '정상' : '**실패**'} | ${cell(r.detail).slice(0, 300)} |`).join('\n')}

## 화면별 접근성·글자 감사 원자료

${Object.entries(auditAll).map(([s, a]) => `- **${s}**: ${a.error ? `오류 ${a.error}` : Object.entries(a).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.length}건 (${cell(v.slice(0, 4).join('; '))})`).join(' / ') || '지적 없음'}`).join('\n')}

## 콘솔 오류

${consoleErrors.length ? consoleErrors.map((e) => `- ${cell(e).slice(0, 300)}`).join('\n') : '- 없음'}
`;
const file = path.join(OUT, `round-${round}.md`);
fs.writeFileSync(file, md);
console.log(`${Number(round)}회차: ${ok}/${rows.length} 정상 (${rate}%) → ${path.relative(ROOT, file)}`);
for (const r of rows.filter((x) => !x.ok)) console.log(`  실패 ${r.id} ${r.name}: ${r.detail}`);
process.exit(0);
