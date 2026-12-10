#!/usr/bin/env node
// 依据 Packages.gz 递归解析依赖并下载解包到本地树（无 root 环境）
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEBS = '/workspace/.local-libs/debs';
const ROOT = '/workspace/.local-libs/extract';
process.chdir(DEBS);

const txt = execSync('zcat Packages.gz', { maxBuffer: 1 << 28 }).toString();
const blocks = txt.split('\n\n');
const pkgs = new Map();
for (const b of blocks) {
  const get = (k) => {
    const m = b.match(new RegExp(`^${k}: (.+)$`, 'm'));
    return m ? m[1] : '';
  };
  const name = get('Package');
  if (!name) continue;
  pkgs.set(name, {
    name,
    filename: get('Filename'),
    depends: get('Depends'),
    preDepends: get('Pre-Depends'),
  });
}

function parseDeps(s) {
  if (!s) return [];
  return s.split(',').map((d) => {
    // 取 | 备选的第一个；去掉版本与架构限定
    const first = d.trim().split('|')[0].trim();
    return first.replace(/[: ].*$/, (m) => (m.startsWith(':') ? '' : m.split(' ')[0] === '' ? '' : '')).split(' ')[0].replace(/:any$/, '');
  }).filter(Boolean);
}

const wanted = process.argv.slice(2);
const resolved = new Set();
const queue = [...wanted];
const virtualProviders = new Map();
for (const [n, p] of pkgs) {
  // 虚拟包由 Provides 声明（简化处理）
}
while (queue.length) {
  const name = queue.shift();
  if (resolved.has(name)) continue;
  const p = pkgs.get(name);
  if (!p) {
    // 可能是虚拟包，扫描 Provides
    let provider = null;
    for (const [, pp] of pkgs) {
      const block = blocks.find((b) => b.startsWith(`Package: ${pp.name}\n`));
      const prov = block && block.match(/^Provides: (.+)$/m);
      if (prov && parseDeps(prov[1]).includes(name)) { provider = pp.name; break; }
    }
    if (provider && !resolved.has(provider)) { queue.push(provider); continue; }
    console.log(`跳过（系统应已提供或虚拟包）: ${name}`);
    resolved.add(name);
    continue;
  }
  resolved.add(name);
  for (const d of parseDeps(p.depends)) if (!resolved.has(d)) queue.push(d);
}

const need = [...resolved].filter((n) => pkgs.has(n)).map((n) => pkgs.get(n).filename);
console.log(`共 ${need.length} 个包`);
for (const rel of need) {
  const f = path.basename(rel);
  if (!fs.existsSync(f)) {
    console.log('下载', f);
    execSync(`curl -fsSL -o ${f} https://deb.debian.org/debian/${rel}`, { stdio: 'inherit' });
  }
  try {
    execSync(`dpkg-deb -x ${f} ${ROOT}`, { stdio: 'pipe' });
  } catch {
    // 含符号链接权限错误时改用 ar+tar 排除 etc
    execSync(`mkdir -p /tmp/dpkg-tmp && (cd /tmp/dpkg-tmp && ar p ${DEBS}/${f} data.tar.* | tar -x --exclude='./etc/*' 2>/dev/null); cp -a /tmp/dpkg-tmp/. ${ROOT}/ 2>/dev/null; rm -rf /tmp/dpkg-tmp`, { shell: '/bin/bash', stdio: 'pipe' });
  }
}
console.log('完成');
