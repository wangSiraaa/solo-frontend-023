// 交班详情：同样在进入值守后才读取；交班动作只影响班次，不改动复查单归属
import { api, fmtTime, refreshPill } from '../app.js';

export async function mount(el) {
  el.innerHTML = `
    <div class="row">
      <strong>交班详情</strong>
      <button id="do" class="primary">立即交班（开启下一班）</button>
    </div>
    <div id="box"><p class="hint">加载中…</p></div>`;
  const box = el.querySelector('#box');

  async function load() {
    try {
      const data = await api('/api/history');
      box.innerHTML = data.shifts.map((s, i) => `
        <div class="card">
          <strong>${s.label}（${s.id}）${i === data.shifts.length - 1 && !s.endedAt ? ' · 当前班' : ''}</strong>
          <div class="muted">起：${fmtTime(s.startedAt)} ｜ 止：${s.endedAt ? fmtTime(s.endedAt) : '—'}</div>
          <div class="muted">本班复查单数：${data.rechecks.filter((r) => r.shiftId === s.id).length}</div>
        </div>`).join('');
    } catch (err) {
      if (err.status === 409) {
        box.innerHTML = '<p class="hint">尚未进入值守，交班详情待进入值守后才可读。</p>';
      } else {
        box.innerHTML = `<p class="hint">加载失败：${err.message}</p>`;
      }
    }
  }

  el.querySelector('#do').addEventListener('click', async () => {
    const r = await api('/api/duty/handover', { method: 'POST' });
    refreshPill(r.shiftId);
    await load();
  });
  await load();
}
