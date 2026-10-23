#!/usr/bin/env bash
# Applies every migration to a throwaway local PostgreSQL and runs the SQL tests
# (same approach as Zyra). Needs PostgreSQL 15+ server binaries (initdb, pg_ctl)
# on PATH or in /usr/lib/postgresql/*/bin. Usage: bash supabase/tests/run.sh
set -euo pipefail
shopt -s nullglob

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
export PATH="$PGBIN:$PATH"
DATA="$(mktemp -d)"
PORT="${PGPORT_TEST:-54329}"
RUNAS=()
if [ "$(id -u)" = "0" ]; then
  chown postgres:postgres "$DATA"
  RUNAS=(runuser -u postgres --)
fi

cleanup() { "${RUNAS[@]}" pg_ctl -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT

"${RUNAS[@]}" initdb -D "$DATA" -U postgres -A trust >/dev/null
"${RUNAS[@]}" pg_ctl -D "$DATA" -o "-p $PORT -k /tmp -c listen_addresses=''" -l "$DATA/log" -w start >/dev/null

PSQL=(psql -h /tmp -p "$PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1)
"${PSQL[@]}" -f "$HERE/supabase_stub.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  echo "migrate  $(basename "$f")"
  "${PSQL[@]}" -f "$f"
done
passed=0
for t in "$HERE"/[0-9]*_*.sql; do
  echo "test     $(basename "$t")"
  out=$("${PSQL[@]}" -f "$t" 2>&1) || { echo "$out"; exit 1; }
  n=$(grep -c 'NOTICE:  ok' <<<"$out" || true)
  passed=$((passed + n))
  echo "         $n checks passed"
done
echo "All database tests passed ($passed checks)."
