// 批次目录：保持轻量，只拉取批次清单（计时/历史/交班代码均不在此页加载）
import { api } from '../app.js';

export async function mount(el) {
  el.innerHTML = `
    <div class="row">
      <strong>培养批次目录（48）</strong>
      <input id="q" placeholder="按编号 / 菌种 / 菌房查询" size="26" />
      <span class="muted">本页仅加载目录代码；值守、历史、交班模块进入对应页时才下载</span>
    </div>
    <div id="list"><p class="hint">加载中…</p></div>`;

  const state = await api('/api/state');
  const listEl = el.querySelector('#list');
  const qEl = el.querySelector('#q');

  function draw(keyword = '') {
    const kw = keyword.trim().toLowerCase();
    const rows = state.batches
      .filter((b) => !kw || [b.id, b.code, b.strain, b.room].some((x) => x.toLowerCase().includes(kw)))
      .map((b) => {
        const tags = [
          b.closed ? '<span class="tag closed">巡查已关闭</span>' : '',
          b.extended ? '<span class="tag ext">临时延期</span>' : '',
          b.sameSecondGroup ? `<span class="tag ext">同秒组${b.sameSecondGroup}</span>` : '',
        ].join(' ');
        return `<tr><td>${b.id}</td><td>${b.code}</td><td>${b.strain}</td><td>${b.room}</td>
          <td>${tags || '<span class="tag ok">常规</span>'}</td><td>v${b.version}</td></tr>`;
      }).join('');
    listEl.innerHTML = `<table><thead><tr>
      <th>批次</th><th>培养编号</th><th>菌种</th><th>菌房</th><th>标记</th><th>安排版本</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  draw();
  qEl.addEventListener('input', () => draw(qEl.value));
}
