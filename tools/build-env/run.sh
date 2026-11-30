#!/bin/sh
# Run a command inside the fanpico-build container with the repo mounted at /src.
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
exec podman run --rm -it --userns=keep-id -v "$ROOT:/src:Z" -w /src fanpico-build "$@"
