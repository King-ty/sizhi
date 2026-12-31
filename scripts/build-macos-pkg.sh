#!/usr/bin/env bash
# macOS .pkg 安装器构建脚本（可选发行包装配置，非本地硬验收）
# 用法：bash scripts/build-macos-pkg.sh [release-dist/pkg-stage-dir]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE="${1:-${ROOT}/release-dist/pkg-stage}"
VERSION="$(cd "$ROOT" && node -p "require('./package.json').version")"

mkdir -p "${STAGE}/payload/usr/local/bin" "${STAGE}/out"
if [[ -f "${ROOT}/release-dist/sizhi" ]]; then
  cp "${ROOT}/release-dist/sizhi" "${STAGE}/payload/usr/local/bin/sizhi"
  chmod 755 "${STAGE}/payload/usr/local/bin/sizhi"
else
  echo "缺少 ${ROOT}/release-dist/sizhi，请先运行 node scripts/build-exe.mjs --target sea" >&2
  exit 1
fi

if command -v pkgbuild >/dev/null 2>&1; then
  pkgbuild --root "${STAGE}/payload" --identifier com.kingty.sizhi --version "${VERSION}" --install-location / "${STAGE}/out/sizhi-${VERSION}.pkg"
  echo "已生成：${STAGE}/out/sizhi-${VERSION}.pkg"
else
  echo "当前环境无 pkgbuild，仅完成 stage 目录准备。"
fi
