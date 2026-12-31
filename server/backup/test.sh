#!/bin/bash
# Backs up the local demo, restores it to an empty database and store, and compares them. Run from server/ after `docker compose up -d --wait`.
set -euo pipefail
db() { docker compose exec -T db "$@"; }
s3="http://files:7070"; work=$(mktemp -d); id=$$
cleanup() { db dropdb -U fdk --if-exists "src$id"; db dropdb -U fdk --if-exists "dst$id"; docker compose exec -T files sh -c "rm -rf /data/src$id /data/dst$id /data/bak$id"; rm -rf "$work"; }
trap cleanup EXIT
db createdb -U fdk "src$id"; db createdb -U fdk "dst$id"
docker compose exec -T files mkdir "/data/src$id" "/data/dst$id" "/data/bak$id"
docker build -q -t nearmade-backup backup > /dev/null
docker run --rm --entrypoint age-keygen nearmade-backup > "$work/key" 2> /dev/null; chmod 644 "$work/key"
DATABASE_URL="postgres://fdk:fdk@localhost:5433/src$id" PHOTO_BUCKET_URL="http://localhost:7070/src$id" node backup/seed-test.ts
remote() { for p in "TYPE=s3" "PROVIDER=Other" "ENDPOINT=$s3" "ACCESS_KEY_ID=fdk" "SECRET_ACCESS_KEY=fdk-local" "REGION=us-east-1"; do printf -- '-e RCLONE_CONFIG_%s_%s ' "$1" "$p"; done; }
box() { docker run --rm --network "$(docker compose ps --format '{{.Networks}}' db)" $(remote PHOTOS) $(remote BACKUP) -e BACKUP_BUCKET="bak$id" "$@"; }
restore() { box -v "$work/key:/key:ro" -e BACKUP_KEY_FILE=/key -e PHOTO_BUCKET="dst$id" -e RESTORE_DATABASE_URL="postgres://fdk:fdk@db:5432/$1" --entrypoint restore.sh nearmade-backup; }
box -e DATABASE_URL="postgres://fdk:fdk@db:5432/src$id" -e PHOTO_BUCKET="src$id" -e BACKUP_PUBLIC_KEY="$(grep -o 'age1.*' "$work/key")" nearmade-backup
restore "dst$id"
dump() { db pg_dump -U fdk --no-owner --restrict-key=x "$1" | sha256sum | cut -d' ' -f1; }
photos() { docker compose exec -T files sh -c "cd /data/$1 && find . -type f | sort | xargs sha256sum"; }
[ "$(dump "src$id")" = "$(dump "dst$id")" ] || { echo "The restored database is different" >&2; exit 1; }
[ -n "$(photos "src$id")" ] && [ "$(photos "src$id")" = "$(photos "dst$id")" ] || { echo "The restored photos are different" >&2; exit 1; }
! docker compose exec -T files sh -c "grep -rqa 'example.com' /data/bak$id" || { echo "The backup is not encrypted" >&2; exit 1; }
if restore "dst$id" 2> /dev/null; then echo "Restore overwrote a database that was not empty" >&2; exit 1; fi
echo "Backup and restore match"
