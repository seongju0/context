#!/bin/sh
# Locate Node.js 26+ reliably even in macOS GUI/Electron apps with minimal PATH.
set -eu

is_node26() {
  [ -x "$1" ] || return 1
  major=$("$1" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)
  [ "$major" -ge 26 ] 2>/dev/null
}

if [ -n "${CONTEXT_NODE_BIN:-}" ] && is_node26 "$CONTEXT_NODE_BIN"; then
  exec "$CONTEXT_NODE_BIN" "$@"
fi

if command -v node >/dev/null 2>&1; then
  candidate=$(command -v node)
  if is_node26 "$candidate"; then
    exec "$candidate" "$@"
  fi
fi

for candidate in \
  /opt/homebrew/bin/node \
  /usr/local/bin/node \
  "$HOME/.volta/bin/node" \
  "$HOME"/.nvm/versions/node/v2[6-9]*/bin/node \
  "$HOME"/.fnm/node-versions/v2[6-9]*/installation/bin/node \
  "$HOME"/.local/share/mise/installs/node/2[6-9]*/bin/node
do
  if is_node26 "$candidate"; then
    exec "$candidate" "$@"
  fi
done

echo "Context plugin requires Node.js 26+ (set CONTEXT_NODE_BIN if installed in a custom location)." >&2
exit 1
