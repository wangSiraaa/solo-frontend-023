// 值守计时：绝对时间戳驱动；后台标签冻结期间不补 tick、不轮询；
// 恢复可见时先拉取最新到期安排，再按服务器真实 dueAt 只重排一次。
import { api, fmtTime, fmtDur, refreshPill } from '../app.js';

export async function mount(el) {
  let server = await api('/api/state');
  let batches = server.batches;
  let rechecks = server.rechecks;
  let shiftId = server.currentShiftId;
  let selectedId = null;            // 固定当前选中，重排不丢
  let lastServerSync = Date.now();
  let reconciling = false;
  let firstCorrectAt = null;        // 恢复后首次显示与服务器一致的时间
  const samples = { visible: 0, hidden: 0 };
  const eventLog = [];

  el.innerHTML = `
    <div class="row">
      <button id="start" class="primary" ${shiftId ? 'disabled' : ''}>进入值守</button>
      <button id="handover" ${shiftId ? '' : 'disabled'}>交班（下一班）</button>
      <span id="shift" class="muted"></span>
      <span class="muted">可见期 tick 采样：<b id="sv">0</b>；不可见期采样：<b id="sh">0</b></span>
    </div>
    <div class="card">
      <div class="row">
        <strong>计时条</strong>
        <span id="sync" class="muted"></span>
        <span id="correct" class="muted"></span>
      </div>
      <table><thead><tr>
        <th>批次</th><th>菌种/菌房</th><th>计时条</th><th>剩余/逾期</th>
        <th>状态</th><th>复查单（归属班次）</th><th>操作</th>
      </tr></thead><tbody id="rows"></tbody></table>
    </div>
    <div class="card"><strong>可见性与重排日志</strong><div id="log" class="log"></div></div>`;

  const rowsEl = el.querySelector('#rows');
  const logEl = el.querySelector('#log');

  function log(msg) {
    eventLog.push({ t: Date.now(), msg, vis: document.visibilityState });
    logEl.innerHTML = eventLog.slice(-80).map((e) =>
      `<div>[${fmtTime(e.t)}] vis=${e.vis} ${e.msg}</div>`).join('');
  }

  function rcOf(batchId) {
    return rechecks.find((r) => r.batchId === batchId) || null;
  }

  // 唯一的状态判定入口：只认真实 dueAt，且关闭巡查的批次永不待检
  function isDue(b, now) {
    return !b.closed && b.dueAt <= now;
  }

  function render() {
    const now = Date.now();
    document.getElementById('shift').textContent = shiftId ? `当前班次：${shiftId}` : '未进入值守';
    document.getElementById('sv').textContent = samples.visible;
    document.getElementById('sh').textContent = samples.hidden;
    document.getElementById('sync').textContent = `上次同步 ${fmtTime(lastServerSync)}`;
    document.getElementById('correct').textContent =
      firstCorrectAt ? `恢复后首次正确状态：${fmtTime(firstCorrectAt)}` : '';

    rowsEl.innerHTML = batches.map((b) => {
      const due = isDue(b, now);
      const remain = b.dueAt - now;
      const total = 6 * 3600_000;
      const pct = Math.max(0, Math.min(100, ((total - Math.max(0, remain)) / total) * 100));
      const rc = rcOf(b.id);
      const status = b.closed
        ? '<span class="tag closed">巡查已关闭</span>'
        : due ? '<span class="tag due">待检（真实到期）</span>'
          : '<span class="tag ok">培养中</span>';
      const rcCell = rc
        ? `${rc.id} · ${rc.shiftId} · ${rc.confirmedAt ? '已确认 ' + fmtTime(rc.confirmedAt) : '待确认'}`
        : '<span class="muted">无</span>';
      return `<tr data-id="${b.id}" class="${selectedId === b.id ? 'selected' : ''}">
        <td>${b.id}${b.extended ? ' <span class="tag ext">延期v' + b.version + '</span>' : ''}
            ${b.sameSecondGroup ? '<span class="tag ext">同秒' + b.sameSecondGroup + '</span>' : ''}</td>
        <td>${b.strain}<br><span class="muted">${b.room}</span></td>
        <td><div class="bar ${due ? 'due' : ''}"><i style="width:${pct}%"></i></div></td>
        <td>${fmtDur(remain)}</td>
        <td>${status}</td>
        <td>${rcCell}</td>
        <td>
          <button data-act="select" ${selectedId === b.id ? 'disabled' : ''}>选中</button>
          <button data-act="recheck" ${shiftId ? '' : 'disabled'}>登记复查</button>
          <button data-act="confirm" ${rc && rc.confirmedAt === null ? '' : 'disabled'}>确认</button>
          <button data-act="extend">延期20s</button>
          <button data-act="close" ${b.closed ? 'disabled' : ''}>关闭巡查</button>
        </td></tr>`;
    }).join('');
  }

  // 与服务器对账：以服务端安排为准重排；固定选中；复查单只增不改确认态
  async function reconcile(reason) {
    if (reconciling) return;
    reconciling = true;
    try {
      const fresh = await api('/api/state');
      batches = fresh.batches;
      rechecks = fresh.rechecks;
      shiftId = fresh.currentShiftId;
      refreshPill(shiftId);
      if (selectedId && !batches.some((b) => b.id === selectedId)) selectedId = null;
      lastServerSync = Date.now();
      render();
      // 校验 DOM 待检集合与服务器真实到期集合一致
      const now = Date.now();
      const serverDue = new Set(batches.filter((b) => isDue(b, now)).map((b) => b.id));
      const domDue = new Set([...rowsEl.querySelectorAll('tr')]
        .filter((tr) => tr.querySelector('.tag.due'))
        .map((tr) => tr.dataset.id));
      const ok = serverDue.size === domDue.size && [...serverDue].every((id) => domDue.has(id));
      if (ok && !firstCorrectAt) {
        firstCorrectAt = Date.now();
        log(`对账正确（${reason}），首次正确状态时间已记录`);
      } else if (!ok) {
        log(`对账不一致（${reason}），等待下一次同步`);
      } else {
        log(`对账完成（${reason}）`);
      }
    } finally {
      reconciling = false;
    }
  }

  // 可见性来源：真实 Page Visibility API 为主；
  // 仅当显式启用测试桥（localStorage.__visBridge==='1'，自动化环境注入）时，
  // 才允许 CDP 驱动的合成事件接管。生产环境无此标记，行为与标准完全一致。
  const bridgeEnabled = (() => {
    try { return localStorage.getItem('__visBridge') === '1'; } catch { return false; }
  })();
  function currentVisibility() {
    if (bridgeEnabled && typeof window.__testVisibility === 'string') return window.__testVisibility;
    return document.visibilityState;
  }
  function currentHidden() { return currentVisibility() === 'hidden'; }

  // 前台每秒一跳：基于绝对时间戳，不累积本地计时；隐藏即跳过（不计可见采样、不轮询）
  const timer = setInterval(() => {
    if (currentHidden()) return;
    samples.visible++;
    render();
  }, 1000);

  // 后台时不轮询；可见期每 5s 对账一次
  const poll = setInterval(() => { if (!currentHidden()) reconcile('可见期轮询'); }, 5000);

  function handleVisibilityChange(origin) {
    if (currentHidden()) {
      samples.hidden++;
      firstCorrectAt = null;   // 每次隐藏都重置；恢复后重新计时首次正确状态
    }
    log(`visibilitychange（${origin}）→ ${currentVisibility()}`);
    if (!currentHidden()) reconcile('恢复可见，立即拉取最新安排');
  }
  function onRealVis() { handleVisibilityChange('真实事件'); }
  document.addEventListener('visibilitychange', onRealVis);

  let bridgeState = document.visibilityState;
  function onBridgeTick() {
    const next = currentVisibility();
    if (next !== bridgeState) {
      bridgeState = next;
      handleVisibilityChange('测试桥合成事件');
    }
  }
  if (bridgeEnabled) {
    window.__visBridge = {
      set(state) { window.__testVisibility = state; onBridgeTick(); },
      get: currentVisibility,
    };
    log('测试可见性桥已启用（仅本标签自动化）');
  }

  rowsEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const id = e.target.closest('tr').dataset.id;
    const b = batches.find((x) => x.id === id);
    if (btn.dataset.act === 'select') {
      selectedId = id;                       // 固定选中，后续重排保持
      log(`固定选中 ${id}`);
      render();
    } else if (btn.dataset.act === 'recheck') {
      const r = await api(`/api/batches/${id}/recheck`, { method: 'POST', body: { tab: label } });
      log(`登记复查 ${id}：${r.created ? '新建 ' + r.recheck.id : '幂等命中 ' + r.recheck.id}（${r.recheck.shiftId}）`);
      await reconcile('登记复查');
    } else if (btn.dataset.act === 'confirm') {
      const rc = rcOf(id);
      await api(`/api/rechecks/${rc.id}/confirm`, { method: 'POST' });
      log(`确认复查 ${rc.id}`);
      await reconcile('确认复查');
    } else if (btn.dataset.act === 'extend') {
      // 仅改到期安排：服务端不触碰任何复查单确认状态
      const r = await api(`/api/batches/${id}`, {
        method: 'PATCH', body: { dueAt: b.dueAt + 20_000, extended: true, note: '值守台临时延期20s' },
      });
      log(`延期 ${id} → 到期 ${fmtTime(r.dueAt)}（复查单确认态不变）`);
      await reconcile('临时延期');
    } else if (btn.dataset.act === 'close') {
      await api(`/api/batches/${id}`, { method: 'PATCH', body: { closed: true, note: '巡查已关闭' } });
      log(`关闭巡查 ${id}`);
      await reconcile('关闭巡查');
    }
  });

  el.querySelector('#start').addEventListener('click', async () => {
    const r = await api('/api/duty/start', { method: 'POST' });
    shiftId = r.shiftId;
    refreshPill(shiftId);
    el.querySelector('#start').disabled = true;
    el.querySelector('#handover').disabled = false;
    log(`进入值守 ${shiftId}`);
    render();
  });
  el.querySelector('#handover').addEventListener('click', async () => {
    const r = await api('/api/duty/handover', { method: 'POST' });
    shiftId = r.shiftId;
    refreshPill(shiftId);
    log(`交班完成，新班次 ${shiftId}（历史复查单仍归原班次）`);
    render();
  });

  const label = `tab-${Math.random().toString(36).slice(2, 7)}`;
  log(`值守视图挂载，班次=${shiftId || '无'}，标签=${label}`);
  render();

  // 供自动化测试读取的可观测面
  window.__duty = {
    label,
    samples: () => ({ ...samples }),
    eventLog: () => eventLog.slice(),
    firstCorrectAt: () => firstCorrectAt,
    selectedId: () => selectedId,
    dueIds: () => {
      const now = Date.now();
      return batches.filter((b) => isDue(b, now)).map((b) => b.id);
    },
    rechecks: () => rechecks.slice(),
    shiftId: () => shiftId,
  };

  return () => {
    clearInterval(timer);
    clearInterval(poll);
    document.removeEventListener('visibilitychange', onRealVis);
    delete window.__duty;
    delete window.__visBridge;
    delete window.__testVisibility;
  };
}
