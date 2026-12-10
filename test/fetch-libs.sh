#!/usr/bin/env bash
# 无 root 环境下为 arm64 Chromium 补齐共享库：从 Packages 索引解析精确 .deb 路径
set -e
ROOT=/workspace/.local-libs
mkdir -p "$ROOT/debs" "$ROOT/extract"
cd "$ROOT/debs"

MIRROR=https://deb.debian.org/debian
if [ ! -f Packages.gz ]; then
  curl -fsSL -o Packages.gz "$MIRROR/dists/bookworm/main/binary-arm64/Packages.gz"
fi

WANT=(libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 libdbus-1-3
  libcups2 libxkbcommon0 libasound2 libgbm1 libxcomposite1 libxdamage1 libxfixes3 libxrandr2
  libavahi-common3 libavahi-client3 libdrm2 libwayland-server0 libxi6)

# 输出每个包的 Filename
zcat Packages.gz | awk -v want="$(IFS=' '; echo "${WANT[*]}")" '
  BEGIN { n = split(want, w, " "); for (i in w) need[w[i]] = 1 }
  /^Package: / { pkg = $2; have = (pkg in need) }
  /^Filename: / && have { print $2 }
' > files.txt
wc -l files.txt

while read -r rel; do
  f=$(basename "$rel")
  if [ ! -f "$f" ]; then
    echo "下载 $f"
    curl -fsSL -o "$f" "$MIRROR/$rel"
  fi
  dpkg-deb -x "$f" "$ROOT/extract"
done < files.txt
echo "OK -> $ROOT/extract"
find "$ROOT/extract" -name '*.so*' | wc -l
