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
scratch=
ci_db=
worker=
cancelled=0
cancel() {
  cancelled=1
  if [ -n "$worker" ]; then
    kill -TERM "$worker" 2>/dev/null || true
  fi
}
trap cancel HUP INT TERM
check_cancelled() {
  [ "$cancelled" = 0 ] || exit 143
}
cleanup() {
  if [ -n "$ci_db" ]; then
    case "$ci_db" in ta_mem_[0-9a-f]*) ;; *) return 1 ;; esac
    PGPASSWORD=synthetic PGCONNECT_TIMEOUT=5 PGOPTIONS='-c statement_timeout=10000' dropdb --force --if-exists -h 127.0.0.1 -p 55444 -U postgres "$ci_db" || return 1
  fi
  if [ -n "$scratch" ] && test -f "$scratch/db/postmaster.pid"; then
    "$pg_bin/pg_ctl" -D "$scratch/db" -m immediate -t 15 -w stop >/dev/null || return 1
  fi
  if [ -n "$scratch" ]; then rm -rf "$scratch"; fi
}
trap 'cleanup || exit 1; check_cancelled' EXIT
scratch=$(mktemp -d /tmp/memory-rehearsal.XXXXXX)
check_cancelled
scratch=$(cd "$scratch" && pwd -P)
check_cancelled
wait_worker() {
  worker=$!
  if [ "$cancelled" = 1 ]; then cancel; fi
  result=0
  wait "$worker" || result=$?
  if [ "$cancelled" = 1 ]; then
    # A trapped signal interrupts wait before the worker has necessarily exited.
    trap '' HUP INT TERM
    wait "$worker" 2>/dev/null || true
    exit 143
  fi
  worker=
  return "$result"
}
if [ "${TA_MEM_CI_SERVICE:-}" = '1' ]; then
  [ "${CI:-}" = 'true' ] || exit 1
  ci_candidate=ta_mem_$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
  case "$ci_candidate" in ta_mem_[0-9a-f]*) ;; *) exit 1 ;; esac
  ci_db=$ci_candidate
  check_cancelled
  PGPASSWORD=synthetic PGCONNECT_TIMEOUT=5 PGOPTIONS='-c statement_timeout=10000' createdb -h 127.0.0.1 -p 55444 -U postgres "$ci_candidate"
  check_cancelled
  cd "$scratch"
  check_cancelled
  env -i PATH=/usr/bin:/bin NODE_ENV=development PAYLOAD_SECRET=disposable-fixture-key PAYLOAD_TELEMETRY_DISABLED=1 \
    TSX_TSCONFIG_PATH="$root/tsconfig.json" TA_MEM_CI_SERVICE=1 TA_MEM_CI_DB="$ci_db" \
    "$node_bin" --import "$root/node_modules/tsx/dist/loader.mjs" "$root/src/scripts/travel-memory-rehearsal-two-batch-fixture.mjs" "$scratch" &
  wait_worker
  exit 0
fi
"$pg_bin/initdb" -U fixture -A trust -D "$scratch/db" --encoding=UTF8 --no-locale > "$scratch/init.log"
check_cancelled
"$pg_bin/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k $scratch -p 59744" -t 15 -w start >/dev/null
check_cancelled
cd "$scratch"
check_cancelled
env -i PATH=/usr/bin:/bin NODE_ENV=development PAYLOAD_SECRET=disposable-fixture-key PAYLOAD_TELEMETRY_DISABLED=1 \
  TSX_TSCONFIG_PATH="$root/tsconfig.json" "$node_bin" --import "$root/node_modules/tsx/dist/loader.mjs" "$root/src/scripts/travel-memory-rehearsal-two-batch-fixture.mjs" "$scratch" &
wait_worker
