#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

[[ $(id -u) -eq 0 ]] || { echo "FAIL: run as root" >&2; exit 1; }
ROOT=/opt/deliveryway
API_REPO="$ROOT/source/deliveryways"
ADMIN_REPO="$ROOT/source/deliveryway-restaurant-admin"
SUPER_REPO="$ROOT/source/deliveryway-superadmin"
BRANCH=fix/issues-1-7-prod-cumulative-20261211
API_SHA=9cd038ea3f5c12f5ee0f96a758eeb7603497d919
ADMIN_SHA=0c5fc57fe3353e6736f3685d57b777eead9c6886
SUPER_SHA=06e49cf36f406a51c8eff16f4ff47f5e1e4410e9
EXPECTED_MIGRATION=20261211090000_preserve_automatic_payout_anchor
fail() { echo "FAIL: $*" >&2; exit 1; }
section() { printf '\n==== %s ====\n' "$*"; }

for path in "$API_REPO" "$ADMIN_REPO" "$SUPER_REPO"; do
  [[ -d "$path/.git" || -f "$path/.git" ]] || fail "missing repository: $path"
done
for env_file in "$ROOT/env/.env.development" "$ROOT/env/.env.production"; do
  [[ -f "$env_file" ]] || fail "missing env: $env_file"
  owner=$(stat -c '%U:%G' "$env_file")
  mode=$(stat -c '%a' "$env_file")
  [[ "$owner" == root:* ]] || fail "$env_file is not root-owned ($owner)"
  printf 'env=%s owner=%s mode=%s sha256=%s\n' "$env_file" "$owner" "$mode" "$(sha256sum "$env_file" | awk '{print $1}')"
done

section "Candidate revisions"
verify_candidate() {
  local repo=$1 expected=$2 label=$3
  git -C "$repo" fetch --quiet --no-tags origin "refs/heads/$BRANCH"
  local actual
  actual=$(git -C "$repo" rev-parse FETCH_HEAD)
  [[ "$actual" == "$expected" ]] || fail "$label remote head $actual != $expected"
  printf '%s candidate=%s\n' "$label" "$actual"
}
git -C "$API_REPO" fetch --quiet --no-tags origin "refs/heads/$BRANCH"
API_BRANCH_HEAD=$(git -C "$API_REPO" rev-parse FETCH_HEAD)
git -C "$API_REPO" merge-base --is-ancestor "$API_SHA" "$API_BRANCH_HEAD" || fail "API branch no longer contains reviewed release $API_SHA"
unexpected_api_files=$(git -C "$API_REPO" diff --name-only "$API_SHA..$API_BRANCH_HEAD" | grep -Ev '^deploy/scripts/(release-preflight-issues-1-7-cumulative|deploy-development-issues-1-7-cumulative)(\.test)?\.sh$' || true)
[[ -z "$unexpected_api_files" ]] || fail "unreviewed API changes after $API_SHA: $unexpected_api_files"
printf 'API runtime=%s branch_head=%s\n' "$API_SHA" "$API_BRANCH_HEAD"
verify_candidate "$ADMIN_REPO" "$ADMIN_SHA" RESTAURANT_ADMIN
verify_candidate "$SUPER_REPO" "$SUPER_SHA" SUPERADMIN

section "Running container inventory"
container_report() {
  local name=$1
  docker inspect "$name" >/dev/null 2>&1 || fail "missing container $name"
  local cid image_id configured health restarts oom revision
  cid=$(docker inspect -f '{{.Id}}' "$name")
  image_id=$(docker inspect -f '{{.Image}}' "$name")
  configured=$(docker inspect -f '{{.Config.Image}}' "$name")
  health=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$name")
  restarts=$(docker inspect -f '{{.RestartCount}}' "$name")
  oom=$(docker inspect -f '{{.State.OOMKilled}}' "$name")
  revision=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id")
  if [[ ! "$revision" =~ ^[0-9a-f]{40}$ ]]; then
    tag_revision="${configured##*:}"
    if [[ "$tag_revision" =~ ^[0-9a-f]{40}$ ]]; then
      revision="$tag_revision"
    fi
  fi
  printf '%s cid=%s configured=%s image_id=%s health=%s restarts=%s oom=%s revision=%s\n' "$name" "${cid:0:12}" "$configured" "$image_id" "$health" "$restarts" "$oom" "$revision"
  [[ "$health" == healthy || "$health" == running ]] || fail "$name is not healthy/running"
  [[ "$oom" == false ]] || fail "$name was OOM-killed"
}
for env in development prod; do
  for service in postgres redis api realtime restaurant-admin superadmin customer landing; do
    container_report "deliveryway-$env-$service-1"
  done
done

section "Deployed revision ancestry"
prove_ancestor() {
  local container=$1 repo=$2 target=$3 label=$4
  local image_id configured live
  image_id=$(docker inspect -f '{{.Image}}' "$container")
  configured=$(docker inspect -f '{{.Config.Image}}' "$container")
  live=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id")
  if [[ ! "$live" =~ ^[0-9a-f]{40}$ ]]; then
    live="${configured##*:}"
  fi
  [[ "$live" =~ ^[0-9a-f]{40}$ ]] || fail "$container lacks a full source revision label"
  git -C "$repo" cat-file -e "$live^{commit}" 2>/dev/null || git -C "$repo" fetch --quiet --no-tags origin "$live"
  git -C "$repo" merge-base --is-ancestor "$live" "$target" || fail "$label candidate omits deployed $live"
  printf '%s live=%s candidate=%s OK\n' "$container" "$live" "$target"
}
for env in development prod; do
  prove_ancestor "deliveryway-$env-api-1" "$API_REPO" "$API_SHA" API
  prove_ancestor "deliveryway-$env-restaurant-admin-1" "$ADMIN_REPO" "$ADMIN_SHA" RESTAURANT_ADMIN
  prove_ancestor "deliveryway-$env-superadmin-1" "$SUPER_REPO" "$SUPER_SHA" SUPERADMIN
done

section "Previous image availability"
for env in development prod; do
  for service in api restaurant-admin superadmin; do
    image_id=$(docker inspect -f '{{.Image}}' "deliveryway-$env-$service-1")
    docker image inspect "$image_id" >/dev/null || fail "rollback image missing: $image_id"
    printf '%s/%s rollback_image=%s present\n' "$env" "$service" "$image_id"
  done
done

section "Production database read-only checks"
PG_CONTAINER=deliveryway-prod-postgres-1
docker exec "$PG_CONTAINER" sh -lc 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT current_database(), current_user;"'
docker exec "$PG_CONTAINER" sh -lc 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT COUNT(*), pg_total_relation_size('"'"'restaurant_payout_schedules'"'"') FROM restaurant_payout_schedules;"'
docker exec "$PG_CONTAINER" sh -lc 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND state <> '"'"'idle'"'"' AND pid <> pg_backend_pid();"'
docker exec "$PG_CONTAINER" sh -lc 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT migration_name, finished_at IS NOT NULL, rolled_back_at IS NOT NULL FROM _prisma_migrations ORDER BY started_at DESC LIMIT 10;"'

section "Candidate migration"
migration_path="prisma/migrations/$EXPECTED_MIGRATION/migration.sql"
git -C "$API_REPO" cat-file -e "$API_SHA:$migration_path" || fail "candidate migration missing at $API_SHA"
migration_hash=$(git -C "$API_REPO" show "$API_SHA:$migration_path" | sha256sum | awk '{print $1}')
printf 'migration=%s:%s sha256=%s\n' "$API_SHA" "$migration_path" "$migration_hash"

section "Release symlinks"
for env in development production; do
  current="$ROOT/releases/$env/current.env"
  [[ -L "$current" ]] || fail "missing release symlink $current"
  printf '%s -> %s\n' "$current" "$(readlink -f "$current")"
done

cat <<'EOF'

PREFLIGHT_OK
No runtime service, database row, image pin, env file, or release symlink was modified.
Git remote-tracking metadata was fetched only for ancestry verification.
EOF
