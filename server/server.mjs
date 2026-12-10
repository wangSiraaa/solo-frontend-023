// 菌房巡查 —— 本机零依赖服务端：静态文件 + 批次/班次/复查单权威数据 + 字节计量
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, '..', 'web');
const DATA_FILE = path.join(__dirname, 'data.json');
const PORT = Number(process.env.PORT || 8123);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// ---------- 48 个虚构培养批次 ----------
const STRAINS = ['平菇-雪玉', '香菇-花菇9号', '金针菇-白金', '杏鲍菇-雪茸', '茶树菇-古茶', '猴头菇-云冠'];
const ROOMS = ['1号菌房', '2号菌房', '3号菌房', '恒温舱A', '恒温舱B'];

function generateBatches(now) {
  const batches = [];
  // 特殊批次：同秒两笔、已关闭巡查、临时延期
  const closed = new Set(['B012', 'B031', 'B040']);
  const extended = new Set(['B005', 'B019', 'B027', 'B036', 'B044']);
  const sameSecond = new Map([['B007', 'G1'], ['B008', 'G1']]);
  for (let i = 1; i <= 48; i++) {
    const id = `B${String(i).padStart(3, '0')}`;
    // 到期偏移：从 -28s（已到期）到 +150s，确定性散布
    let offsetSec = -28 + ((i * 37) % 178);
    let dueAt = now + offsetSec * 1000;
    const isExtended = extended.has(id);
    if (isExtended) dueAt += 45_000; // 临时延期 45 秒
    if (sameSecond.has(id)) {
      // 同秒组对齐到同一整秒
      dueAt = now + 62_000;
      dueAt = Math.floor(dueAt / 1000) * 1000;
    }
    batches.push({
      id,
      code: `JC-2612-${String(i).padStart(3, '0')}`,
      strain: STRAINS[i % STRAINS.length],
      room: ROOMS[i % ROOMS.length],
      startedAt: now - 4 * 3600_000 + i * 61_000,
      dueAt,
      closed: closed.has(id),
      extended: isExtended,
      sameSecondGroup: sameSecond.get(id) || null,
      note: closed.has(id) ? '巡查已关闭' : isExtended ? '临时延期 45s' : '',
      version: 1,
    });
  }
  return batches;
}

function freshState() {
  const now = Date.now();
  return {
    resetAt: now,
    batches: generateBatches(now),
    shifts: [],
    currentShiftId: null,
    rechecks: [],
  };
}

let state = freshState();
function persist() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(state));
}
// 每次启动重置，保证测试可重复
persist();

// ---------- 字节计量 ----------
const metrics = {
  startedAt: Date.now(),
  requests: [],
  bytesByPath: {},
  bytesByKind: { static: 0, api: 0 },
};
function recordRequest(entry) {
  metrics.requests.push(entry);
  if (metrics.requests.length > 500) metrics.requests.shift();
  metrics.bytesByPath[entry.path] = (metrics.bytesByPath[entry.path] || 0) + entry.bytes;
  metrics.bytesByKind[entry.kind] += entry.bytes;
}

function sendJson(res, code, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
  return body.length;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(text ? JSON.parse(text) : {});
    });
    req.on('error', reject);
  });
}

// ---------- HTTP 服务 ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  const started = Date.now();
  let bodyBytes = 0;
  let status = 200;
  const kind = p.startsWith('/api/') ? 'api' : 'static';

  res.on('finish', () => {
    recordRequest({
      ts: started,
      method: req.method,
      path: p,
      status: res.statusCode,
      bytes: bodyBytes,
      kind,
    });
  });

  try {
    // ---------- API ----------
    if (p === '/api/reset' && req.method === 'POST') {
      state = freshState();
      persist();
      metrics.requests.length = 0;
      metrics.bytesByPath = {};
      metrics.bytesByKind = { static: 0, api: 0 };
      metrics.startedAt = Date.now();
      bodyBytes = sendJson(res, 200, { ok: true, resetAt: state.resetAt });
      return;
    }

    if (p === '/api/state' && req.method === 'GET') {
      bodyBytes = sendJson(res, 200, state);
      return;
    }

    if (p === '/api/duty/start' && req.method === 'POST') {
      if (!state.currentShiftId) {
        const shift = {
          id: `S${state.shifts.length + 1}`,
          label: `第 ${state.shifts.length + 1} 班`,
          startedAt: Date.now(),
          endedAt: null,
        };
        state.shifts.push(shift);
        state.currentShiftId = shift.id;
        persist();
      }
      bodyBytes = sendJson(res, 200, { shiftId: state.currentShiftId, shifts: state.shifts });
      return;
    }

    if (p === '/api/duty/handover' && req.method === 'POST') {
      const cur = state.shifts.find((s) => s.id === state.currentShiftId);
      if (cur) cur.endedAt = Date.now();
      const shift = {
        id: `S${state.shifts.length + 1}`,
        label: `第 ${state.shifts.length + 1} 班`,
        startedAt: Date.now(),
        endedAt: null,
      };
      state.shifts.push(shift);
      state.currentShiftId = shift.id;
      persist();
      bodyBytes = sendJson(res, 200, { shiftId: shift.id, shifts: state.shifts });
      return;
    }

    if (p === '/api/history' && req.method === 'GET') {
      // 计时历史与交班详情：未进入值守前不提供
      if (!state.currentShiftId) {
        bodyBytes = sendJson(res, 409, { error: '尚未进入值守，历史暂不可读' });
        return;
      }
      const payload = {
        shifts: state.shifts,
        rechecks: state.rechecks,
        batchDigest: state.batches.map((b) => ({
          id: b.id,
          dueAt: b.dueAt,
          closed: b.closed,
          extended: b.extended,
          version: b.version,
        })),
      };
      const etag = `W/"${crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex')}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
        res.end();
        return;
      }
      bodyBytes = sendJson(res, 200, payload, { ETag: etag, 'Cache-Control': 'no-cache' });
      return;
    }

    if (p === '/api/metrics' && req.method === 'GET') {
      bodyBytes = sendJson(res, 200, { ...metrics, recheckCount: state.rechecks.length });
      return;
    }

    let m = p.match(/^\/api\/batches\/([\w-]+)$/);
    if (m && req.method === 'PATCH') {
      const batch = state.batches.find((b) => b.id === m[1]);
      if (!batch) {
        bodyBytes = sendJson(res, 404, { error: '批次不存在' });
        return;
      }
      const patch = await readBody(req);
      // 仅改到期安排；延期/关闭绝不触碰复查单的确认状态
      if (Number.isFinite(patch.dueAt)) batch.dueAt = patch.dueAt;
      if (typeof patch.closed === 'boolean') batch.closed = patch.closed;
      if (typeof patch.extended === 'boolean') batch.extended = patch.extended;
      if (typeof patch.note === 'string') batch.note = patch.note;
      batch.version += 1;
      persist();
      bodyBytes = sendJson(res, 200, batch);
      return;
    }

    m = p.match(/^\/api\/batches\/([\w-]+)\/recheck$/);
    if (m && req.method === 'POST') {
      if (!state.currentShiftId) {
        bodyBytes = sendJson(res, 409, { error: '尚未进入值守' });
        return;
      }
      const batch = state.batches.find((b) => b.id === m[1]);
      if (!batch) {
        bodyBytes = sendJson(res, 404, { error: '批次不存在' });
        return;
      }
      const body = await readBody(req);
      // 幂等键：同一班次同批次至多一单 —— 切换前后台不会多记
      let rc = state.rechecks.find(
        (r) => r.batchId === batch.id && r.shiftId === state.currentShiftId,
      );
      let created = false;
      if (!rc) {
        rc = {
          id: `RC-${state.rechecks.length + 1}`,
          batchId: batch.id,
          shiftId: state.currentShiftId,
          dueAtSnapshot: batch.dueAt,
          createdAt: Date.now(),
          confirmedAt: null,
          createdInTab: body.tab || 'unknown',
        };
        state.rechecks.push(rc);
        created = true;
        persist();
      }
      bodyBytes = sendJson(res, created ? 201 : 200, { created, recheck: rc });
      return;
    }

    m = p.match(/^\/api\/rechecks\/([\w-]+)\/confirm$/);
    if (m && req.method === 'POST') {
      const rc = state.rechecks.find((r) => r.id === m[1]);
      if (!rc) {
        bodyBytes = sendJson(res, 404, { error: '复查单不存在' });
        return;
      }
      // 确认只能由值守员显式触发；延期等安排变更不会走到这里
      if (rc.confirmedAt === null) {
        rc.confirmedAt = Date.now();
        persist();
      }
      bodyBytes = sendJson(res, 200, rc);
      return;
    }

    // ---------- 静态文件 ----------
    let filePath = p === '/' ? '/index.html' : p;
    filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const abs = path.join(WEB_DIR, filePath);
    if (!abs.startsWith(WEB_DIR) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      status = 404;
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const ext = path.extname(abs);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.html') headers['Cache-Control'] = 'no-cache';
    else headers['Cache-Control'] = 'public, max-age=60';
    const data = fs.readFileSync(abs);
    res.writeHead(200, headers);
    res.end(data);
    bodyBytes = data.length;
  } catch (err) {
    status = 500;
    bodyBytes = sendJson(res, 500, { error: String(err && err.message) });
  }
});

server.listen(PORT, () => {
  console.log(`菌房巡查服务已启动: http://127.0.0.1:${PORT}`);
});
