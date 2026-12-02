#!/usr/bin/env bash
# Opens Prisma Studio for the Docker database at http://127.0.0.1:5555 (bound to localhost only).
# Use an SSH tunnel (ssh -L 5555:127.0.0.1:5555 <host>) to reach it from another machine.
set -euo pipefail
project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"
exec docker compose run --rm --no-deps \
  -p 127.0.0.1:5555:5555 \
  api ./node_modules/.bin/prisma studio --hostname 0.0.0.0 --port 5555 --browser none
