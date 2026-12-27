#!/usr/bin/env bash
# 司直 sizhi 本地安装脚本（无需用户预装 Node）
# 在解压后的发行包目录执行：bash install.sh [--prefix ~/.local] [--setup-agent]
# 也可：bash install.sh --from /path/to/unpacked --prefix ~/.local

set -euo pipefail

PREFIX="${HOME}/.local"
FROM_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETUP_AGENT=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --from) FROM_DIR="$(cd "$2" && pwd)"; shift 2 ;;
    --setup-agent) SETUP_AGENT=1; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

SRC_BIN="${FROM_DIR}/bin/sizhi"
if [[ ! -f "${SRC_BIN}" ]]; then SRC_BIN="${FROM_DIR}/sizhi"; fi
if [[ ! -f "${SRC_BIN}" ]]; then
  echo "未找到 sizhi 可执行文件（查找 ${FROM_DIR}/bin/sizhi 或 ${FROM_DIR}/sizhi）" >&2
  exit 1
fi

if [[ -f "${FROM_DIR}/SHA256SUMS" ]] && command -v shasum >/dev/null 2>&1; then
  (cd "${FROM_DIR}" && shasum -a 256 -c SHA256SUMS --ignore-missing >/dev/null) || {
    echo "SHA-256 校验失败，拒绝安装" >&2
    exit 1
  }
fi

DEST_BIN_DIR="${PREFIX}/bin"
DEST_SHARE_RES="${PREFIX}/share/sizhi/resources"
mkdir -p "${DEST_BIN_DIR}" "${DEST_SHARE_RES}"

cp "${SRC_BIN}" "${DEST_BIN_DIR}/sizhi"
chmod +x "${DEST_BIN_DIR}/sizhi"

if [[ -d "${FROM_DIR}/resources" ]]; then
  TMP_RES="${DEST_SHARE_RES}.tmp.$$"
  rm -rf "${TMP_RES}"
  cp -R "${FROM_DIR}/resources" "${TMP_RES}"
  rm -rf "${DEST_SHARE_RES}"
  mv "${TMP_RES}" "${DEST_SHARE_RES}"
fi

echo "已安装二进制：${DEST_BIN_DIR}/sizhi"
echo "如未将 ${DEST_BIN_DIR} 加入 PATH，请手动加入（或直接使用绝对路径调用）。"
if [[ "${SETUP_AGENT}" == "1" ]]; then
  "${DEST_BIN_DIR}/sizhi" install --executable "${DEST_BIN_DIR}/sizhi"
else
  echo "接入本机 Agent 一键配置：\"${DEST_BIN_DIR}/sizhi\" install"
fi
