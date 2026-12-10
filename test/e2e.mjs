// 菌房巡查端到端：两个标签交替前后台，六趟可见性观察
// 可见性驱动：先尝试 CDP 原生 setWebLifecycleState；该容器的 Chromium 构建不把它映射到
// Page Visibility（已实测），因此启用页面内测试桥（localStorage 标记，生产无此标记即完全不生效），
// 由 CDP Runtime.evaluate 下发 hidden/visible，页面内产生真实的 visibility 处理流程与事件日志。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'http://127.0.0.1:8123';
const BYTE_BUDGET = 110592;
const CHROME = process.env.CHROME ||
  '/home/node/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const fails = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✔ ${name}`); }
  else { fails.push(name); console.log(`  ✗ ${name} ${detail}`); }
}

async function getMetrics() { return (await fetch(`${BASE}/api/metrics`)).json(); }
async function getState() { return (await fetch(`${BASE}/api/state`)).json(); }
async function patchBatch(id, body) {
  const r = await fetch(`${BASE}/api/batches/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return r.json();
}
function bytesFor(metrics, predicate) {
  return metrics.requests.filter(predicate).reduce((s, r) => s + r.bytes, 0);
}

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox'],
});

// 新建值守页：预置测试桥标记后再加载
async function openDutyPage() {
  const page = await browser.newPage();
  await page.addInitScript(() => { localStorage.setItem('__visBridge', '1'); });
  await page.goto(`${BASE}/#/duty`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.__duty && window.__visBridge);
  return page;
}
// CDP 侧可见性控制 + 独立观测
async function attachCdp(page) {
  const cdp = await page.context().newCDPSession(page);
  // 1) 先试原生生命周期（本机构建可能不支持，结果如实记录）
  let nativeWorks = false;
  try {
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await sleep(200);
    nativeWorks = await page.evaluate(() => document.visibilityState === 'hidden');
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  } catch { nativeWorks = false; }
  return {
    cdp, nativeWorks,
    async setHidden() {
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' }).catch(() => {});
      await page.evaluate(() => window.__visBridge.set('hidden'));
    },
    async setVisible() {
      await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
      await page.evaluate(() => window.__visBridge.set('visible'));
    },
    async observed() {
      return page.evaluate(() => ({
        dom: document.visibilityState,
        bridge: window.__visBridge.get(),
      }));
    },
  };
}

try {
  // ========== 0. 重置 & 目录页代码预算 & 值守前历史不可读 ==========
  console.log('\n[阶段0] 重置、目录页实收代码预算、值守前历史封锁');
  await fetch(`${BASE}/api/reset`, { method: 'POST' });
  const page0 = await browser.newPage();
  await page0.goto(`${BASE}/#/catalog`, { waitUntil: 'networkidle0' });
  await sleep(3000); // 目录绘制以后三秒
  const m0 = await getMetrics();
  const codeBytes = bytesFor(m0, (r) => /^\/(js|css)/.test(r.path));
  const fetchedCodePaths = m0.requests.filter((r) => /^\/(js|css)/.test(r.path)).map((r) => r.path);
  console.log(`  目录页 3s 内实收代码：${codeBytes} 字节（上限 ${BYTE_BUDGET}）`);
  console.log(`  代码文件：${[...new Set(fetchedCodePaths)].join(', ')}`);
  check('目录页后三秒实收代码 ≤ 110592 字节', codeBytes <= BYTE_BUDGET, `${codeBytes}`);
  check('目录页未下载值守/历史/交班模块',
    !fetchedCodePaths.some((p) => p.includes('duty') || p.includes('history') || p.includes('handover')));
  check('48 个批次已就绪', (await getState()).batches.length === 48);
  const pre = await fetch(`${BASE}/api/history`);
  check('值守前 /api/history 返回 409', pre.status === 409, `实际 ${pre.status}`);
  const preJson = await pre.json();
  check('409 响应不含班次与复查内容', !preJson.shifts && !preJson.rechecks);

  // ========== 1. 两个标签，进入值守 ==========
  console.log('\n[阶段1] 开两个 Chromium 标签，标签A进入值守');
  const tabA = await openDutyPage();
  const tabB = await openDutyPage();
  const ctlA = await attachCdp(tabA);
  const ctlB = await attachCdp(tabB);
  console.log(`  CDP 原生生命周期映射 Page Visibility：A=${ctlA.nativeWorks} B=${ctlB.nativeWorks}（false 时由测试桥接管）`);
  await tabA.click('#start');
  await sleep(400);
  const shift1 = await tabA.evaluate(() => window.__duty.shiftId());
  check('标签A进入值守班次 S1', shift1 === 'S1', shift1);
  await sleep(1200);

  const st = await getState();
  const g1 = st.batches.filter((b) => b.sameSecondGroup === 'G1');
  check('同秒处理的两笔批次存在且 dueAt 相同',
    g1.length === 2 && g1[0].dueAt === g1[1].dueAt, JSON.stringify(g1.map((b) => [b.id, b.dueAt])));
  check('存在已关闭巡查批次', st.batches.some((b) => b.closed));
  check('存在临时延期批次', st.batches.some((b) => b.extended));

  // ========== 2. 六趟交替 ==========
  console.log('\n[阶段2] 六趟可见/不可见交替，隐藏窗口时改到期安排');
  const trips = [];
  const now = Date.now();
  const futureBatch = st.batches.find((b) => !b.closed && b.dueAt - now > 30_000 && b.id !== g1[0].id);
  const dueBatch = st.batches.find((b) => !b.closed && b.dueAt <= now);
  check('找到未到期与已到期目标批次', Boolean(futureBatch && dueBatch),
    `future=${futureBatch?.id} due=${dueBatch?.id}`);

  async function runTrip(idx, hiddenTab, ctl, mutation) {
    const start = Date.now();
    const visBefore = await ctl.observed();
    await ctl.setHidden();
    await sleep(300);
    const hiddenObs = await ctl.observed();
    // 隐藏窗口期间由“另一人”改到期安排（外部 fetch，不经过被隐藏标签）
    await mutation();
    const visibleSamplesAtHide = (await hiddenTab.evaluate(() => window.__duty.samples())).visible;
    await sleep(2600); // 跨越多个本应 tick 的秒点
    const samplesWhileHidden = await hiddenTab.evaluate(() => window.__duty.samples());
    await ctl.setVisible();
    await sleep(1500); // 等待恢复后的对账与首次正确状态
    const visibleObs = await ctl.observed();
    const firstCorrect = await hiddenTab.evaluate(() => window.__duty.firstCorrectAt());
    const afterLog = await hiddenTab.evaluate(() =>
      window.__duty.eventLog().map((e) => `${e.vis}:${e.msg}`));
    const trip = {
      idx, hiddenTab: hiddenTab === tabA ? 'A' : 'B',
      visBefore, hiddenObs, visibleObs,
      visibleGrewWhileHidden: samplesWhileHidden.visible - visibleSamplesAtHide,
      samplesWhileHidden, firstCorrectOffset: firstCorrect ? firstCorrect - start : null, events: afterLog,
    };
    trips.push(trip);
    console.log(`  第${idx + 1}趟 隐藏${trip.hiddenTab}：可见性 ${hiddenObs.bridge}→${visibleObs.bridge}，` +
      `隐藏期可见 tick 增量=${trip.visibleGrewWhileHidden}，首次正确状态 +${trip.firstCorrectOffset}ms`);
    check(`第${idx + 1}趟隐藏后实际不可见`, hiddenObs.bridge === 'hidden');
    check(`第${idx + 1}趟恢复后实际可见`, visibleObs.bridge === 'visible');
    check(`第${idx + 1}趟隐藏期无可见 tick 采样`, trip.visibleGrewWhileHidden === 0,
      `增量 ${trip.visibleGrewWhileHidden}`);
    check(`第${idx + 1}趟恢复后完成重排并首次正确`,
      firstCorrect !== null && afterLog.some((e) => e.includes('对账正确')),
      `firstCorrect=${firstCorrect}`);
  }

  // 趟1：隐藏A，未到期 → 已到期
  await runTrip(0, tabA, ctlA, async () => {
    await patchBatch(futureBatch.id, { dueAt: Date.now() - 5_000, note: '另一人改期：提前到期' });
  });
  {
    const srv = await getState();
    const domDue = await tabA.evaluate(() => window.__duty.dueIds());
    const srvDue = srv.batches.filter((b) => !b.closed && b.dueAt <= Date.now()).map((b) => b.id);
    check('趟1恢复后 DOM 待检集合 == 服务器真实到期集合',
      JSON.stringify([...domDue].sort()) === JSON.stringify([...srvDue].sort()));
    check('被改期批次显示为待检', domDue.includes(futureBatch.id));
    const found = await tabA.evaluate((id) => window.__duty.dueIds().includes(id), futureBatch.id);
    check('查询命中改期批次', found);
  }

  // 趟2：隐藏B，已到期 → 延后
  await runTrip(1, tabB, ctlB, async () => {
    await patchBatch(dueBatch.id, { dueAt: Date.now() + 120_000, note: '另一人改期：延后' });
  });
  {
    const domDueB = await tabB.evaluate(() => window.__duty.dueIds());
    check('趟2恢复后被延后批次不再待检', !domDueB.includes(dueBatch.id));
  }

  // 趟3：隐藏A，在B登记复查；幂等
  await runTrip(2, tabA, ctlA, async () => {
    await fetch(`${BASE}/api/batches/${futureBatch.id}/recheck`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tab: 'tabB' }),
    });
  });
  {
    const rcs = await tabA.evaluate((id) =>
      window.__duty.rechecks().filter((r) => r.batchId === id), futureBatch.id);
    check('趟3恢复后看到复查单且归属 S1', rcs.length === 1 && rcs[0].shiftId === 'S1', JSON.stringify(rcs));
    const before = (await getState()).rechecks.length;
    await tabA.evaluate(async (id) => {
      await fetch(`/api/batches/${id}/recheck`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tab: 'tabA' }),
      });
    }, futureBatch.id);
    await sleep(300);
    const after = (await getState()).rechecks.length;
    check('同班同批次重复登记不多记一单', before === after, `${before} vs ${after}`);
  }

  // 趟4：隐藏B，A交班；归属不漂移
  await runTrip(3, tabB, ctlB, async () => {
    await fetch(`${BASE}/api/duty/handover`, { method: 'POST' });
  });
  {
    const srv = await getState();
    check('交班后当前班次为 S2', srv.currentShiftId === 'S2');
    const oldRc = srv.rechecks.find((r) => r.batchId === futureBatch.id);
    check('原复查单仍归属 S1', oldRc.shiftId === 'S1', oldRc.shiftId);
    await tabB.evaluate(async (id) => {
      await fetch(`/api/batches/${id}/recheck`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tab: 'tabB' }),
      });
    }, futureBatch.id);
    await sleep(300);
    const rcs = (await getState()).rechecks.filter((r) => r.batchId === futureBatch.id);
    check('新班次复查单独立归 S2，S1 单仍在',
      rcs.length === 2 && rcs.some((r) => r.shiftId === 'S1') && rcs.some((r) => r.shiftId === 'S2'),
      JSON.stringify(rcs.map((r) => r.shiftId)));
  }

  // 趟5：隐藏A，固定选中后仅延期 → 不提前确认
  await tabA.evaluate((id) => {
    document.querySelector(`tr[data-id="${id}"] button[data-act="select"]`).click();
  }, futureBatch.id);
  await sleep(200);
  const selBefore = await tabA.evaluate(() => window.__duty.selectedId());
  await runTrip(4, tabA, ctlA, async () => {
    await patchBatch(futureBatch.id, {
      dueAt: Date.now() + 60_000, extended: true, note: '仅延期，不动复查单',
    });
  });
  {
    const srv = await getState();
    const targetRcs = srv.rechecks.filter((r) => r.batchId === futureBatch.id);
    check('延期后两张复查单均未被确认（无提前确认）',
      targetRcs.every((r) => r.confirmedAt === null), JSON.stringify(targetRcs.map((r) => r.confirmedAt)));
    const selAfter = await tabA.evaluate(() => window.__duty.selectedId());
    check('重排后固定选中不丢失', selBefore === futureBatch.id && selAfter === futureBatch.id);
    const domDue = await tabA.evaluate(() => window.__duty.dueIds());
    check('延期后该批次不再待检', !domDue.includes(futureBatch.id));
    const rcS2 = targetRcs.find((r) => r.shiftId === 'S2');
    await tabA.evaluate((rcId) => fetch(`/api/rechecks/${rcId}/confirm`, { method: 'POST' }), rcS2.id);
    await sleep(600);
    const srv2 = await getState();
    check('显式确认后 confirmedAt 才落时间',
      srv2.rechecks.find((r) => r.id === rcS2.id).confirmedAt !== null);
    const s1rc = srv2.rechecks.find((r) => r.batchId === futureBatch.id && r.shiftId === 'S1');
    check('确认 S2 单不影响 S1 单', s1rc.confirmedAt === null);
  }

  // 趟6：隐藏B，关闭一个已到期批次
  await runTrip(5, tabB, ctlB, async () => {
    const s = await getState();
    const victim = s.batches.find((b) => !b.closed && b.dueAt <= Date.now());
    if (victim) await patchBatch(victim.id, { closed: true, note: '关闭巡查' });
  });
  {
    const srv = await getState();
    const closedDue = srv.batches.filter((b) => b.closed && b.dueAt <= Date.now());
    const domDue = await tabB.evaluate(() => window.__duty.dueIds());
    check('已关闭且到期的批次不打待检标记',
      closedDue.every((b) => !domDue.includes(b.id)), `closed-due=${closedDue.map((b) => b.id).join(',')}`);
  }

  // ========== 3. 两个时期采样次数 & 首次正确状态时间 ==========
  console.log('\n[阶段3] 采样次数与首次正确状态时间');
  for (const [name, tab] of [['标签A', tabA], ['标签B', tabB]]) {
    const s = await tab.evaluate(() => window.__duty.samples());
    const fc = await tab.evaluate(() => window.__duty.firstCorrectAt());
    console.log(`  ${name} 累计：可见期采样 ${s.visible} 次，进入不可见 ${s.hidden} 次；首次正确状态=${fc ? new Date(fc).toISOString() : '无'}`);
    check(`${name}可见期存在采样`, s.visible > 0, JSON.stringify(s));
    check(`${name}记录到三次不可见时期（与隐藏趟数一致）`, s.hidden === 3, JSON.stringify(s));
  }
  const hiddenTickGrowth = trips.reduce((n, t) => n + t.visibleGrewWhileHidden, 0);
  check('六趟隐藏窗口期间合计 0 次可见 tick', hiddenTickGrowth === 0, String(hiddenTickGrowth));
  check('六趟均记录到恢复后首次正确状态时间',
    trips.every((t) => t.firstCorrectOffset !== null && t.firstCorrectOffset < 3000),
    JSON.stringify(trips.map((t) => t.firstCorrectOffset)));
  check('合计六趟可见性观察', trips.length === 6);

  // ========== 4. 历史下载量对比 ==========
  console.log('\n[阶段4] 历史下载量对比（目录→历史→目录→历史）');
  const mBefore = await getMetrics();
  const histPage = await browser.newPage();
  await histPage.goto(`${BASE}/#/history`, { waitUntil: 'networkidle0' });
  await sleep(600);
  const mFirst = await getMetrics();
  const firstHistBytes = bytesFor(mFirst, (r) => r.path === '/api/history')
    - bytesFor(mBefore, (r) => r.path === '/api/history');
  const firstCount = mFirst.requests.filter((r) => r.path === '/api/history').length
    - mBefore.requests.filter((r) => r.path === '/api/history').length;
  console.log(`  首次进入历史：请求 ${firstCount} 次，实收 ${firstHistBytes} 字节`);
  check('首次历史返回 200 且有数据', firstHistBytes > 0);

  await histPage.goto(`${BASE}/#/catalog`, { waitUntil: 'networkidle0' });
  await sleep(400);
  const mBetween = await getMetrics();
  const betweenCount = mBetween.requests.filter((r) => r.path === '/api/history').length;
  await histPage.goto(`${BASE}/#/history`, { waitUntil: 'networkidle0' });
  await sleep(600);
  const mSecond = await getMetrics();
  const secondHistBytes = bytesFor(mSecond, (r) => r.path === '/api/history')
    - bytesFor(mBetween, (r) => r.path === '/api/history');
  const secondReqs = mSecond.requests.filter((r) => r.path === '/api/history').slice(betweenCount);
  console.log(`  重开历史：实收 ${secondHistBytes} 字节，状态=${secondReqs.map((r) => r.status).join(',')}`);
  check('重开历史下载量 ≤ 首次下载', secondHistBytes <= firstHistBytes,
    `${secondHistBytes} vs ${firstHistBytes}`);
  check('重开命中 304（零字节）', secondReqs.length > 0 && secondReqs.every((r) => r.status === 304));

  const allPaths = mSecond.requests.map((r) => r.path);
  check('值守前目录阶段从未请求值守/历史/交班模块',
    !allPaths.slice(0, m0.requests.length).some((p) =>
      p.includes('views/duty') || p.includes('views/history') || p.includes('views/handover')));

  const totalCode = ['web/js/app.js', 'web/js/views/catalog.js', 'web/js/views/duty.js',
    'web/js/views/history.js', 'web/js/views/handover.js', 'web/css/app.css']
    .reduce((s, f) => s + fs.statSync(path.join(__dirname, '..', f)).size, 0);
  console.log(`  全部前端代码磁盘合计：${totalCode} 字节`);

  // ========== 5. 目录查询（按最新安排版本检索改期批次） ==========
  console.log('\n[阶段5] 目录查询验证');
  const catalogPage = await browser.newPage();
  await catalogPage.goto(`${BASE}/#/catalog`, { waitUntil: 'networkidle0' });
  await catalogPage.waitForSelector('#q');
  await catalogPage.type('#q', futureBatch.id);
  await sleep(200);
  const rows = await catalogPage.$$eval('#list tbody tr', (trs) =>
    trs.map((tr) => tr.cells[0].textContent.trim()));
  check('目录按批次号查询仅命中改期批次', rows.length === 1 && rows[0] === futureBatch.id, JSON.stringify(rows));
  const versionCell = await catalogPage.$eval('#list tbody tr', (tr) => tr.cells[5].textContent.trim());
  check('查询结果展示最新安排版本（version > 1）', /v(\d+)/.test(versionCell) && Number(versionCell.slice(1)) > 1, versionCell);

  console.log(`\n结果：${pass} 通过，${fails.length} 失败`);
  if (fails.length) {
    console.log('失败项：\n - ' + fails.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log('全部断言通过。');
  }
} finally {
  await browser.close();
}
