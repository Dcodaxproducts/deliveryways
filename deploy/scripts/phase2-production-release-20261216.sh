#!/usr/bin/env bash
set -Eeuo pipefail

[[ "${PHASE2_PRODUCTION_APPROVED:-}" == "yes" ]] || {
  echo "Set PHASE2_PRODUCTION_APPROVED=yes to run this reviewed Production release."
  exit 1
}

ROOT=/opt/deliveryway
DEPLOY="$ROOT/source/deliveryways/deploy"
DEV_ENV="$ROOT/env/.env.development"
PROD_ENV="$ROOT/env/.env.production"
API_REPO="$ROOT/source/deliveryways"
ADMIN_REPO="$ROOT/source/deliveryway-restaurant-admin"
CUSTOMER_REPO="$ROOT/source/deliveryway-customer-website"
API_BRANCH=feat/pos-reservation-unread-20261215
API_SHA=bf371fc4f544e247c4fe82ac4cec25818d227d3b
ADMIN_BRANCH=fix/phase2-printer-filtering-20261215
ADMIN_SHA=21207e913d5ba0cf21e260070cf16027e45bfdd8
CUSTOMER_BRANCH=fix/customer-order-type-switcher-20261215
CUSTOMER_SHA=4a68d3a4789561a1e058a2afc41b4a1ba8857726
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
LOG=/root/deliveryway-phase2-release-${STAMP}.log
BACKUP_DIR="$ROOT/backups/production/phase2-${STAMP}"
BACKUP="$BACKUP_DIR/production-${STAMP}.dump"
DEV_TMP=$(mktemp)
PROD_TMP=$(mktemp)
BEFORE_IDS=$(mktemp)
RESTORE_CONTAINER=deliveryway-phase2-restore-${STAMP}
RESTORE_NETWORK=deliveryway-phase2-restore-${STAMP}
RESTORE_VOLUME=deliveryway-phase2-restore-${STAMP}

cleanup() {
  rm -f "$DEV_TMP" "$PROD_TMP" "$BEFORE_IDS"
  docker rm -f "$RESTORE_CONTAINER" >/dev/null 2>&1 || true
  docker network rm "$RESTORE_NETWORK" >/dev/null 2>&1 || true
  docker volume rm "$RESTORE_VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT
exec > >(tee "$LOG") 2>&1

retag() {
  local file=$1 key=$2 sha=$3 current repository
  current=$(grep -m1 "^${key}=" "$file" | cut -d= -f2-)
  [[ -n "$current" ]]
  repository=${current%:*}
  sed -i "s|^${key}=.*|${key}=${repository}:${sha}|" "$file"
}

service_id() {
  docker ps \
    --filter "label=com.docker.compose.project=$1" \
    --filter "label=com.docker.compose.service=$2" \
    --format '{{.ID}}' | head -1
}

echo '=== Verify paths and current configuration ==='
for path in "$DEPLOY/scripts/deploy.sh" "$DEV_ENV" "$PROD_ENV" "$API_REPO/.git" "$ADMIN_REPO/.git" "$CUSTOMER_REPO/.git"; do
  [[ -e "$path" ]] || { echo "Missing required path: $path"; exit 1; }
done

CURRENT_API_IMAGE_TAG=$(grep '^API_IMAGE=' "$PROD_ENV" | cut -d= -f2-)
RUNNING_API_CONTAINER=$(docker ps --filter "ancestor=$CURRENT_API_IMAGE_TAG" --format '{{.ID}}' | head -1)
[[ -n "$RUNNING_API_CONTAINER" ]] || { echo "Running API container not found for $CURRENT_API_IMAGE_TAG"; exit 1; }
PROD_PROJECT=$(docker inspect "$RUNNING_API_CONTAINER" --format '{{index .Config.Labels "com.docker.compose.project"}}')
[[ -n "$PROD_PROJECT" ]] || { echo 'Running API container has no Compose project label'; exit 1; }
echo "Detected Production Compose project: $PROD_PROJECT"

echo '=== Fetch exact candidates ==='
git -C "$API_REPO" fetch origin "+refs/heads/${API_BRANCH}:refs/remotes/origin/${API_BRANCH}"
git -C "$ADMIN_REPO" fetch origin "+refs/heads/${ADMIN_BRANCH}:refs/remotes/origin/${ADMIN_BRANCH}"
git -C "$CUSTOMER_REPO" fetch origin "+refs/heads/${CUSTOMER_BRANCH}:refs/remotes/origin/${CUSTOMER_BRANCH}"
for repo in "$API_REPO" "$ADMIN_REPO" "$CUSTOMER_REPO"; do
  [[ -z "$(git -C "$repo" status --porcelain)" ]] || { echo "Dirty checkout: $repo"; exit 1; }
done

echo '=== Verify cumulative Production ancestry ==='
CURRENT_API=$(grep '^API_IMAGE=' "$PROD_ENV" | cut -d= -f2- | awk -F: '{print $NF}')
CURRENT_MIGRATION=$(grep '^MIGRATION_IMAGE=' "$PROD_ENV" | cut -d= -f2- | awk -F: '{print $NF}')
CURRENT_ADMIN=$(grep '^RESTAURANT_ADMIN_IMAGE=' "$PROD_ENV" | cut -d= -f2- | awk -F: '{print $NF}')
CURRENT_CUSTOMER=$(grep '^CUSTOMER_IMAGE=' "$PROD_ENV" | cut -d= -f2- | awk -F: '{print $NF}')
for current in "$CURRENT_API" "$CURRENT_MIGRATION"; do
  git -C "$API_REPO" cat-file -e "${current}^{commit}"
  git -C "$API_REPO" cat-file -e "${API_SHA}^{commit}"
  git -C "$API_REPO" merge-base --is-ancestor "$current" "$API_SHA"
done
git -C "$ADMIN_REPO" cat-file -e "${ADMIN_SHA}^{commit}"
git -C "$ADMIN_REPO" merge-base --is-ancestor "$CURRENT_ADMIN" "$ADMIN_SHA"
git -C "$CUSTOMER_REPO" cat-file -e "${CUSTOMER_SHA}^{commit}"
git -C "$CUSTOMER_REPO" merge-base --is-ancestor "$CURRENT_CUSTOMER" "$CUSTOMER_SHA"
git -C "$API_REPO" switch --detach "$API_SHA"
git -C "$ADMIN_REPO" switch --detach "$ADMIN_SHA"
git -C "$CUSTOMER_REPO" switch --detach "$CUSTOMER_SHA"

echo '=== Build and deploy Development proof ==='
cp "$DEV_ENV" "$DEV_TMP"
chmod 600 "$DEV_TMP"
retag "$DEV_TMP" API_IMAGE "$API_SHA"
retag "$DEV_TMP" MIGRATION_IMAGE "$API_SHA"
retag "$DEV_TMP" RESTAURANT_ADMIN_IMAGE "$ADMIN_SHA"
retag "$DEV_TMP" CUSTOMER_IMAGE "$CUSTOMER_SHA"
DELIVERYWAY_ENV_FILE="$DEV_TMP" docker compose \
  --project-name deliveryway-development --env-file "$DEV_TMP" \
  --file "$DEPLOY/compose.yml" --file "$DEPLOY/compose.development.yml" \
  --profile tools build migration api restaurant-admin customer
cp -a "$DEV_ENV" "${DEV_ENV}.before-phase2-${STAMP}"
install -o root -g deploy -m 0640 "$DEV_TMP" "$DEV_ENV"
SKIP_IMAGE_PULL=yes "$DEPLOY/scripts/deploy.sh" development "$DEV_ENV"
"$DEPLOY/scripts/smoke-test.sh" development "$DEV_ENV"
DEV_RELEASE=''
while IFS= read -r candidate; do
  if grep -qE "^API_IMAGE=.*:${API_SHA}$" "$candidate" && \
     grep -qE "^MIGRATION_IMAGE=.*:${API_SHA}$" "$candidate" && \
     grep -qE "^RESTAURANT_ADMIN_IMAGE=.*:${ADMIN_SHA}$" "$candidate" && \
     grep -qE "^CUSTOMER_IMAGE=.*:${CUSTOMER_SHA}$" "$candidate"; then
    DEV_RELEASE=$candidate
    break
  fi
done < <(find "$ROOT/releases/development" -maxdepth 1 -type f -name '*.env' -printf '%T@ %p\n' | sort -nr | cut -d' ' -f2-)
[[ -n "$DEV_RELEASE" ]] || { echo 'Matching Development manifest not found'; exit 1; }
echo "Development proof: $DEV_RELEASE"

echo '=== Build Production images ==='
cp "$PROD_ENV" "$PROD_TMP"
chmod 600 "$PROD_TMP"
retag "$PROD_TMP" API_IMAGE "$API_SHA"
retag "$PROD_TMP" MIGRATION_IMAGE "$API_SHA"
retag "$PROD_TMP" RESTAURANT_ADMIN_IMAGE "$ADMIN_SHA"
retag "$PROD_TMP" CUSTOMER_IMAGE "$CUSTOMER_SHA"
DELIVERYWAY_ENV_FILE="$PROD_TMP" docker compose \
  --project-name "$PROD_PROJECT" --env-file "$PROD_TMP" \
  --file "$DEPLOY/compose.yml" --file "$DEPLOY/compose.production.yml" \
  --profile tools build migration api restaurant-admin customer
TARGET_MIGRATION_IMAGE=$(grep '^MIGRATION_IMAGE=' "$PROD_TMP" | cut -d= -f2-)

echo '=== Capture rollback identities and verify database state ==='
for service in postgres redis realtime superadmin landing; do
  id=$(service_id "$PROD_PROJECT" "$service")
  [[ -n "$id" ]] || { echo "Unaffected service not running: $service"; exit 1; }
  echo "${service}=${id}" >> "$BEFORE_IDS"
done
PG_CONTAINER=$(docker ps --filter "label=com.docker.compose.project=$PROD_PROJECT" --filter 'label=com.docker.compose.service=postgres' --format '{{.Names}}' | head -1)
[[ -n "$PG_CONTAINER" ]]
BLOCKING_LOCKS=$(docker exec "$PG_CONTAINER" sh -lc 'psql -X -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE NOT l.granted OR (a.pid<>pg_backend_pid() AND a.state<>'"'"'idle'"'"' AND now()-a.query_start>interval '"'"'30 seconds'"'"');"')
[[ "$BLOCKING_LOCKS" == '0' ]] || { echo "Blocking DB activity: $BLOCKING_LOCKS"; exit 1; }

echo '=== Backup and restore-test Production database ==='
install -d -o root -g root -m 0700 "$BACKUP_DIR"
docker exec "$PG_CONTAINER" sh -lc 'pg_dump --format=custom --no-owner --no-acl --username="$POSTGRES_USER" "$POSTGRES_DB"' > "$BACKUP"
[[ -s "$BACKUP" ]]
chmod 0600 "$BACKUP"
sha256sum "$BACKUP" | tee "${BACKUP}.sha256"
docker exec -i "$PG_CONTAINER" sh -lc 'pg_restore --list >/dev/null' < "$BACKUP"
PG_IMAGE_ID=$(docker inspect "$PG_CONTAINER" --format '{{.Image}}')
docker network create "$RESTORE_NETWORK" >/dev/null
docker volume create "$RESTORE_VOLUME" >/dev/null
docker run -d --pull never --name "$RESTORE_CONTAINER" --network "$RESTORE_NETWORK" --network-alias restore-db \
  --volume "${RESTORE_VOLUME}:/var/lib/postgresql/data" \
  --env POSTGRES_USER=postgres --env POSTGRES_PASSWORD=restore-test --env POSTGRES_DB=restore_test "$PG_IMAGE_ID" >/dev/null
for attempt in $(seq 1 60); do
  docker exec "$RESTORE_CONTAINER" pg_isready -U postgres -d restore_test >/dev/null 2>&1 && break
  [[ "$attempt" -lt 60 ]] || { echo 'Restore PostgreSQL did not become ready'; exit 1; }
  sleep 1
done
docker exec -i "$RESTORE_CONTAINER" pg_restore --exit-on-error --no-owner --no-acl --username=postgres --dbname=restore_test < "$BACKUP"
docker run --rm --pull never --network "$RESTORE_NETWORK" \
  --env 'DATABASE_URL=postgresql://postgres:restore-test@restore-db:5432/restore_test?schema=public' \
  --env 'DIRECT_URL=postgresql://postgres:restore-test@restore-db:5432/restore_test?schema=public' \
  --env 'PGOPTIONS=-c lock_timeout=5000 -c statement_timeout=120000' \
  --entrypoint sh "$TARGET_MIGRATION_IMAGE" -lc 'npx prisma migrate deploy'
docker exec "$RESTORE_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d restore_test -c \
  "SELECT migration_name,finished_at,rolled_back_at FROM "_prisma_migrations" WHERE migration_name IN ('20261215140000_add_branch_menu_price_overrides','20261215162000_add_table_reservation_read_receipts') ORDER BY migration_name;"
docker rm -f "$RESTORE_CONTAINER" >/dev/null
docker network rm "$RESTORE_NETWORK" >/dev/null
docker volume rm "$RESTORE_VOLUME" >/dev/null

echo '=== Approve and deploy Production ==='
cp -a "$PROD_ENV" "${PROD_ENV}.before-phase2-${STAMP}"
install -o root -g deploy -m 0640 "$PROD_TMP" "$PROD_ENV"
APPROVAL_OUTPUT=$("$DEPLOY/scripts/approve-local-release.sh" production "$PROD_ENV" "$DEV_RELEASE" migration,api,restaurant-admin,customer)
echo "$APPROVAL_OUTPUT"
APPROVAL_FILE=${APPROVAL_OUTPUT##*: }
[[ -f "$APPROVAL_FILE" ]]
PRODUCTION_DEPLOY_APPROVED=yes PRODUCTION_LOCAL_IMAGES_APPROVED=yes USE_LOCAL_RELEASE_IMAGES=yes \
LOCAL_RELEASE_SERVICES=migration,api,restaurant-admin,customer LOCAL_RELEASE_APPROVAL_FILE="$APPROVAL_FILE" \
  "$DEPLOY/scripts/deploy.sh" production "$PROD_ENV"
"$DEPLOY/scripts/smoke-test.sh" production "$PROD_ENV"

echo '=== Verify exact release and unaffected services ==='
grep -E '^(API_IMAGE|MIGRATION_IMAGE|RESTAURANT_ADMIN_IMAGE|CUSTOMER_IMAGE)=' "$PROD_ENV"
while IFS='=' read -r service before; do
  after=$(service_id "$PROD_PROJECT" "$service")
  [[ "$before" == "$after" ]] || { echo "Unaffected service changed: $service $before -> $after"; exit 1; }
  echo "UNCHANGED $service $after"
done < "$BEFORE_IDS"
docker exec "$PG_CONTAINER" sh -lc 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT migration_name,finished_at,rolled_back_at FROM "_prisma_migrations" WHERE migration_name IN ('"'"'20261215140000_add_branch_menu_price_overrides'"'"','"'"'20261215162000_add_table_reservation_read_receipts'"'"') ORDER BY migration_name;"'
LATEST_PROD_RELEASE=$(find "$ROOT/releases/production" -maxdepth 1 -type f -name '*.env' -printf '%T@ %p\n' | sort -nr | head -1 | cut -d' ' -f2-)
echo "Production release: $LATEST_PROD_RELEASE"
grep -E '^(DEPLOYED_AT|API_IMAGE|MIGRATION_IMAGE|RESTAURANT_ADMIN_IMAGE|CUSTOMER_IMAGE)=' "$LATEST_PROD_RELEASE" || true
echo 'SUCCESS'
echo "Backup: $BACKUP"
echo "Log: $LOG"
