#!/usr/bin/env bash
# 定位仓库根目录（相对脚本自身位置推导，仓库移动后脚本本身不用改）和可用的 node，然后 exec MCP stdio 服务。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 脚本位于 <repo>/dsh-bundle/bin/ 下，向上退两级才是仓库根
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for candidate in \
    /usr/local/bin/node \
    /opt/homebrew/bin/node \
    $(ls -1 "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V -r | head -5) ; do
    if [[ -x "$candidate" ]]; then NODE_BIN="$candidate"; break; fi
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "[nsh-dev-guide-mcp] 找不到 node 可执行文件，请确认 Node >= 20 已安装" >&2
  exit 1
fi

cd "$REPO_ROOT"
exec "$NODE_BIN" "$REPO_ROOT/src/mcp-server.mjs"
