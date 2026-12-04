// PB 메이커 V3 · 모듈형 엔트리포인트 (Native ESM, 무빌드)
import { T, S, modalRoot, api, guard, actions, inputHandlers, changeHandlers, setLogoutHandler, setRouter } from './js/core.js';
import { renderLogin } from './js/login.js';
import { viewBoard, viewArchive } from './js/board.js';
import { viewReview, flushDraft, sendChat, cleanupReviewUi, handleClientInput } from './js/review.js';
import { viewCompare } from './js/compare.js';
import { viewGuidelines, viewHistory } from './js/guidelines.js';
import { viewData } from './js/admin.js';

export { T };

setLogoutHandler(renderLogin);

document.addEventListener('click', guard(async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (fn) await fn(el, e);
}));

// 글자 입력은 입력창을 다시 그리지 않는다(한글 조합·커서 유지).
document.addEventListener('input', (e) => {
  const cinput = e.target.closest('[data-client-input]');
  if (cinput && handleClientInput(cinput)) return;
  const el = e.target.closest('[data-in]');
  if (!el) return;
  const key = el.dataset.in;
  for (const h of inputHandlers) {
    if (h(key, el, e)) return;
  }
});

document.addEventListener('change', guard(async (e) => {
  const el = e.target.closest('[data-ch]');
  if (!el) return;
  const key = el.dataset.ch;
  for (const h of changeHandlers) {
    if (await h(key, el, e)) return;
  }
}));

document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (d.tagName === 'DETAILS' && d.dataset.sec && S.R) S.R.open[d.dataset.sec] = d.open;
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalRoot.innerHTML) modalRoot.innerHTML = '';
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.id === 'chat-draft') {
    e.preventDefault();
    sendChat();
  }
});

const route = guard(async () => {
  if (!S.token) return renderLogin();
  if (!S.meta) S.meta = await api('/api/meta');
  if (!S.me) S.me = await api('/api/me');
  modalRoot.innerHTML = '';
  cleanupReviewUi();
  const [, pageName = 'board', arg, arg2] = location.hash.split('/');
  const id = arg && decodeURIComponent(arg);
  if (pageName !== 'review') await flushDraft();
  if (pageName === 'review' && id) return viewReview(id);
  S.R = pageName === 'review' ? S.R : null;
  window.scrollTo(0, 0);
  if (pageName === 'compare') return viewCompare(id);
  if (pageName === 'guidelines') return viewGuidelines();
  if (pageName === 'history') return viewHistory(arg === 'pb' ? 'pb' : 'company', arg2);
  if (pageName === 'data') return viewData(arg || undefined);
  if (pageName === 'archive') return viewArchive();
  return viewBoard();
});

setRouter(route);
window.addEventListener('hashchange', route);
route();
