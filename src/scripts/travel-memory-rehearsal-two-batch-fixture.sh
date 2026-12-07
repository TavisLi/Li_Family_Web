#!/bin/sh
# Disposable PostgreSQL rehearsal. All files live under the private socket directory.
set -eu
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd)
node_bin=$(command -v node)
case "$(uname -s)" in
  Darwin) pg_bin=${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin} ;;
  Linux) pg_bin=${PG_BIN:-/usr/lib/postgresql/17/bin} ;;
  *) exit 1 ;;
esac
scratch=$(mktemp -d /tmp/memory-rehearsal.XXXXXX)
scratch=$(cd "$scratch" && pwd -P)
ci_db=
worker=
stop_worker() {
  if [ -n "$worker" ]; then
    pkill -TERM -P "$worker" 2>/dev/null || true
    kill -TERM "$worker" 2>/dev/null || true
    wait "$worker" 2>/dev/null || true
    worker=
  fi
  exit 143
}
trap stop_worker HUP INT TERM
cleanup() {
  if [ -n "$ci_db" ]; then
    case "$ci_db" in ta_mem_[0-9a-f]*) ;; *) return 1 ;; esac
    PGPASSWORD=synthetic dropdb --if-exists -h 127.0.0.1 -p 55444 -U postgres "$ci_db" || return 1
  fi
  if test -f "$scratch/db/postmaster.pid"; then
    "$pg_bin/pg_ctl" -D "$scratch/db" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
if [ "${TA_MEM_CI_SERVICE:-}" = '1' ]; then
  [ "${CI:-}" = 'true' ] || exit 1
  ci_candidate=ta_mem_$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
  case "$ci_candidate" in ta_mem_[0-9a-f]*) ;; *) exit 1 ;; esac
  ci_db=$ci_candidate
  PGPASSWORD=synthetic createdb -h 127.0.0.1 -p 55444 -U postgres "$ci_candidate" &
  worker=$!
  wait "$worker"
  worker=
  cd "$scratch"
  env -i PATH=/usr/bin:/bin NODE_ENV=development PAYLOAD_SECRET=disposable-fixture-key PAYLOAD_TELEMETRY_DISABLED=1 \
    TSX_TSCONFIG_PATH="$root/tsconfig.json" TA_MEM_CI_SERVICE=1 TA_MEM_CI_DB="$ci_db" \
    "$node_bin" --import "$root/node_modules/tsx/dist/loader.mjs" "$root/src/scripts/travel-memory-rehearsal-two-batch-fixture.mjs" "$scratch" &
  worker=$!
  wait "$worker"
  worker=
  exit 0
fi
"$pg_bin/initdb" -U fixture -A trust -D "$scratch/db" --encoding=UTF8 --no-locale > "$scratch/init.log" &
worker=$!
wait "$worker"
worker=
"$pg_bin/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k $scratch -p 59744" -w start >/dev/null &
worker=$!
wait "$worker"
worker=
cd "$scratch"
env -i PATH=/usr/bin:/bin NODE_ENV=development PAYLOAD_SECRET=disposable-fixture-key PAYLOAD_TELEMETRY_DISABLED=1 \
  TSX_TSCONFIG_PATH="$root/tsconfig.json" "$node_bin" --import "$root/node_modules/tsx/dist/loader.mjs" "$root/src/scripts/travel-memory-rehearsal-two-batch-fixture.mjs" "$scratch" &
worker=$!
wait "$worker"
worker=
