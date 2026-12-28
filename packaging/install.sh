#!/usr/bin/env bash
# 司直 sizhi 本地安装脚本（无需用户预装 Node）
# 在解压后的发行包目录执行：bash install.sh [--prefix ~/.local] [--setup-agent [--scope user|project] [--agent <名字>]]
# 也可：bash install.sh --from /path/to/unpacked --prefix ~/.local

set -euo pipefail

PREFIX="${HOME}/.local"
FROM_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETUP_AGENT=0
SETUP_EXTRA=()
HAS_TARGET=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --from) FROM_DIR="$(cd "$2" && pwd)"; shift 2 ;;
    --setup-agent) SETUP_AGENT=1; shift ;;
    --scope) SETUP_EXTRA+=(--scope "$2"); HAS_TARGET=1; shift 2 ;;
    --project-dir) SETUP_EXTRA+=(--project-dir "$2"); shift 2 ;;
    --agent) SETUP_EXTRA+=(--agent "$2"); shift 2 ;;
    --config) SETUP_EXTRA+=(--config "$2"); HAS_TARGET=1; shift 2 ;;
    --skill-dir) SETUP_EXTRA+=(--skill-dir "$2"); shift 2 ;;
    --no-skill) SETUP_EXTRA+=(--no-skill); shift ;;
    --force) SETUP_EXTRA+=(--force); shift ;;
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
  if [[ "${HAS_TARGET}" != "1" ]]; then
    SETUP_EXTRA+=(--scope user)
    echo "说明：--setup-agent 未指定范围，本次明确使用全局用户级（--scope user）接入；如需项目级请传 --scope project [--project-dir <目录>]。"
  fi
  echo "开始为 Agent 写入 MCP 与 Skill 配置（带 --yes 非交互确认，先打印变更摘要）..."
  "${DEST_BIN_DIR}/sizhi" install --executable "${DEST_BIN_DIR}/sizhi" ${SETUP_EXTRA[@]+"${SETUP_EXTRA[@]}"} --yes
  echo "完成后请重启对应 Agent（或重开会话）使 MCP 配置生效。"
else
  echo "接入本机 Agent（推荐先看预览再确认执行）："
  echo "  \"${DEST_BIN_DIR}/sizhi\" install --scope user --dry-run        # 预览全局用户级配置计划（不写盘）"
  echo "  \"${DEST_BIN_DIR}/sizhi\" install --scope project --dry-run    # 预览安装到当前项目目录的配置计划"
  echo "  确认无误后在对应命令加 --yes 执行（交互式终端直接运行不带 --yes 会询问确认）。"
fi
