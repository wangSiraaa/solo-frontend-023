// 应用骨架：哈希路由 + 动态 import 视图（目录页本身不加载值守/历史/交班代码）
const viewEl = document.getElementById('view');
const pillEl = document.getElementById('shift-pill');

export async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 304) return { __notModified: true };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

export function fmtTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('zh-CN', { hour12: false }) +
    '.' + String(d.getMilliseconds()).padStart(3, '0');
}

export function fmtDur(ms) {
  const sign = ms < 0 ? '-' : '';
  ms = Math.abs(ms);
  const s = Math.floor(ms / 1000);
  return `${sign}${Math.floor(s / 60)}分${String(s % 60).padStart(2, '0')}秒`;
}

let currentCleanup = null;
const ROUTES = {
  '/catalog': () => import('./views/catalog.js'),
  '/duty': () => import('./views/duty.js'),
  '/history': () => import('./views/history.js'),
  '/handover': () => import('./views/handover.js'),
};

async function render() {
  const route = location.hash.replace('#', '') || '/catalog';
  document.querySelectorAll('nav a').forEach((a) =>
    a.classList.toggle('active', a.dataset.route === route.slice(1)));
  if (currentCleanup) { try { currentCleanup(); } catch { /* 忽略卸载异常 */ } currentCleanup = null; }
  const loader = ROUTES[route] || ROUTES['/catalog'];
  try {
    const mod = await loader();
    currentCleanup = await mod.mount(viewEl) || null;
  } catch (err) {
    viewEl.innerHTML = `<p class="hint">视图加载失败：${err.message}</p>`;
  }
}

export function refreshPill(shiftId) {
  pillEl.textContent = shiftId ? `值守中 · ${shiftId}` : '未值守';
  pillEl.classList.toggle('on', Boolean(shiftId));
}

addEventListener('hashchange', render);
addEventListener('DOMContentLoaded', render);
addEventListener('DOMContentLoaded', async () => {
  try {
    const s = await api('/api/state');
    refreshPill(s.currentShiftId);
  } catch { /* 服务未就绪时保持未值守 */ }
});
