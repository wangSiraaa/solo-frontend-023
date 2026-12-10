# 菌房巡查 —— 本机批次计时、交班与复查

一个零运行时依赖的 Node HTTP 服务 + 原生 ES Module 前端，配合 Playwright/CDP 端到端测试，
验证「页面藏到后台再打开时，只结算真实到期的批次」。

## 目录

```
server/server.mjs        零依赖服务端：48 批次、班次、复查单权威数据 + 实收字节计量
web/index.html           极简骨架（哈希路由）
web/js/app.js            路由与动态 import（值守/历史/交班进入对应页才下载）
web/js/views/catalog.js  批次目录（轻量页）
web/js/views/duty.js     值守计时条（绝对时间戳、后台不补 tick、恢复即对账重排）
web/js/views/history.js  计时历史（值守后才可读，ETag 304）
web/js/views/handover.js 交班详情
test/e2e.mjs             端到端：两标签六趟前后台交替，60 项断言
test/fetch-libs.sh       无 root 环境下载 arm64 Chromium 系统库
test/fetch-deps.mjs      Debian 包递归依赖解析（weston 等）
test/shim/               LD_PRELOAD 垫片（weston 硬编码路径重定向，仅环境搭建用）
run-e2e.sh               一键运行
```

## 运行

```bash
npm start                 # http://127.0.0.1:8123
npm run test:e2e          # 启动服务并跑 60 项端到端断言
```

## 关键设计如何对应需求

### 1. 后台回来只结算真实到期，不给未到期样本打待检
- 计时完全基于服务端绝对时间戳 `dueAt` 与 `Date.now()`，本地不累积秒数；
  后台标签冻结期间不补 tick、不轮询。
- `visibilitychange` 恢复可见时**先拉取 `/api/state` 最新安排，再只重排一次**。
- 待检唯一判定：`!closed && dueAt <= now`。已关闭巡查的批次永不待检。
- 页面用 DOM 待检集合与服务器真实到期集合逐项比对，记录「首次正确状态时间」。

### 2. 复查单只归所在班次，切换不多记
- 幂等键 `batchId + shiftId`：同班同批次重复登记返回已有单，不新增。
- 交班只切换 `currentShiftId`；旧单 `shiftId` 不变，新班次登记产生独立新单。

### 3. 固定选中、仅延期时原复查不被提前确认
- 选中 ID 独立保存，重排不丢。
- PATCH 批次只改 `dueAt/closed/extended` 并自增 `version`，服务端不触碰任何复查单；
  确认只能由显式 `/api/rechecks/:id/confirm` 落时间。

### 4. 代码下载预算
- 目录页只加载骨架 + `catalog.js`；值守/历史/交班全部动态 `import()`。
- 实测目录绘制后 3 秒实收代码 **6187 字节 ≪ 110592** 上限。

### 5. 历史与交班进入值守后才读
- 无当前班次时 `/api/history` 返回 409 且不含任何班次/复查内容。
- 历史带 ETag：离开到目录再重开，数据未变即 304、**0 字节**，下载量 ≤ 首次。

### 6. 六趟可见性观察与采样计量
- 两个 Chromium 标签交替隐藏/恢复，每趟隐藏期间由另一通道改到期安排。
- 记录两个时期的采样次数（可见期 tick 数、进入不可见次数）与每趟恢复后的首次正确状态时间。
- 六趟隐藏窗口期间可见 tick 增量恒为 0。

## 关于可见性的测试桥（重要）

本容器为无特权 arm64 环境，实测该 Chromium 构建（159 与 127 均验证）中：

- headless 下页面恒 `visible`；
- `Page.setWebLifecycleState: frozen` 不映射到 Page Visibility，也不节流定时器；
- `Emulation.setPageVisibility` 在这些构建中不存在；
- X11/Wayland 下最小化、窗口遮挡、标签切换均不产生 `visibilitychange`
  （无 foreign-toplevel 协议、用户命名空间与 proot 被禁）。

因此 `duty.js` 内置一个**默认休眠**的测试桥：仅当 `localStorage.__visBridge === '1'`
（由测试通过 `addInitScript` 预置，生产无此标记）时才注册 `window.__visBridge`，
由 CDP `Runtime.evaluate` 下发 hidden/visible，驱动与生产完全相同的
`handleVisibilityChange → reconcile` 流程。`test/prod-check.mjs` 验证无标记时桥不存在、
页面只监听标准 `visibilitychange`。测试同时仍下发真实 CDP 生命周期指令并如实记录其是否生效。

## 数据

48 个虚构批次每次 `/api/reset` 确定性重建，含：
- `B007/B008` 同秒处理的两笔（`dueAt` 对齐同一整秒，同秒组 G1）；
- `B012/B031/B040` 已关闭巡查；
- `B005/B019/B027/B036/B044` 临时延期。
