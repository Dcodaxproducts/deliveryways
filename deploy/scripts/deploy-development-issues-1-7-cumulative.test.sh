#!/usr/bin/env bash
set -Eeuo pipefail
S="$(cd "$(dirname "$0")" && pwd)/deploy-development-issues-1-7-cumulative.sh"
bash -n "$S"
grep -Fq 'release-preflight-issues-1-7-cumulative.sh' "$S"
grep -Fq -- "--pull never --no-build --no-deps --wait" "$S"
grep -Fq "PGOPTIONS='-c lock_timeout=5s -c statement_timeout=10min'" "$S"
grep -Fq 'Database not restored automatically' "$S"
grep -Fq 'postgres redis realtime customer landing' "$S"
grep -Fq 'docker cp "$c:/app/.next"' "$S"
! grep -Fq 'docker export' "$S"
! grep -Eq 'run .*--no-build' "$S"
! grep -Eq 'docker (system )?prune|docker image prune|docker volume prune' "$S"
echo 'guarded Development release static tests passed'
