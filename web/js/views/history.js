// 计时历史：进入值守后才允许读取；带 ETag，重开时若数据未变则 304、零字节
import { api, fmtTime } from '../app.js';

export async function mount(el) {
  el.innerHTML = `
    <div class="row">
      <strong>计时历史与复查单</strong>
      <button id="reload">重新拉取</button>
      <span id="dl" class="muted"></span>
    </div>
    <div id="box"><p class="hint">加载中…</p></div>`;

  const box = el.querySelector('#box');
  const dl = el.querySelector('#dl');
  let fetchCount = 0;

  async function load() {
    fetchCount++;
    try {
      const data = await api('/api/history');
      if (data.__notModified) {
        dl.textContent = `第 ${fetchCount} 次请求：304 未修改（0 字节）`;
        return;
      }
      const groups = new Map();
      for (const r of data.rechecks) {
        if (!groups.has(r.shiftId)) groups.set(r.shiftId, []);
        groups.get(r.shiftId).push(r);
      }
      box.innerHTML = data.shifts.map((s) => {
        const list = (groups.get(s.id) || []).map((r) => `
          <tr><td>${r.id}</td><td>${r.batchId}</td><td>${fmtTime(r.createdAt)}</td>
          <td>${r.confirmedAt ? fmtTime(r.confirmedAt) : '<span class="tag due">未确认</span>'}</td>
          <td>${r.createdInTab}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">本班无复查单</td></tr>';
        return `<div class="card"><strong>${s.label}（${s.id}）</strong>
          <div class="muted">${fmtTime(s.startedAt)} → ${s.endedAt ? fmtTime(s.endedAt) : '值守中'}</div>
          <table><thead><tr><th>复查单</th><th>批次</th><th>登记时间</th><th>确认时间</th><th>登记标签</th></tr></thead>
          <tbody>${list}</tbody></table></div>`;
      }).join('') || '<p class="hint">尚无班次</p>';
      dl.textContent = `第 ${fetchCount} 次请求：已返回完整数据`;
    } catch (err) {
      if (err.status === 409) {
        box.innerHTML = '<p class="hint">尚未进入值守，计时历史待进入值守后才可读。</p>';
        dl.textContent = `第 ${fetchCount} 次请求：被服务端拒绝（409）`;
      } else {
        box.innerHTML = `<p class="hint">加载失败：${err.message}</p>`;
      }
    }
  }
  el.querySelector('#reload').addEventListener('click', load);
  await load();
}
