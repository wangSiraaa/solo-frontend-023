#!/usr/bin/env bash
# 一键运行：启动本机服务并执行端到端测试（零外部依赖，仅需 Node 与本地 arm64 Chromium）
set -e
cd "$(dirname "$0")/.."

E=/workspace/.local-libs/extract
if [ -d "$E" ]; then
  export LD_LIBRARY_PATH="$(find "$E" -name '*.so*' -exec dirname {} \; | sort -u | tr '\n' ':')${LD_LIBRARY_PATH:-}"
fi
export CHROME="${CHROME:-/home/node/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome}"

# 服务若未运行则启动
if ! curl -s -o /dev/null http://127.0.0.1:8123/api/state; then
  node server/server.mjs > /tmp/junfang-server.log 2>&1 &
  for _ in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:8123/api/state && break; sleep 0.3; done
fi

node test/e2e.mjs
