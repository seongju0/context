#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd -P)
exec "$SCRIPT_DIR/run-node.sh" "$SCRIPT_DIR/../../adapters/mcp/server.ts" "$@"
