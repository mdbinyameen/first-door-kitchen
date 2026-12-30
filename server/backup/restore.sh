#!/bin/bash
# Restores a backup into an EMPTY database: restore.sh [database/<name>.dump.age], or the newest when no name is given.
# Needs RESTORE_DATABASE_URL, BACKUP_BUCKET, the backup rclone remote, and the age private key in the file BACKUP_KEY_FILE.
# Set PHOTO_BUCKET and the photos remote as well to copy the photos back.
set -euo pipefail
: "${RESTORE_DATABASE_URL:?}" "${BACKUP_BUCKET:?}" "${BACKUP_KEY_FILE:?}"
export RCLONE_CONFIG=/tmp/rclone.conf; touch "$RCLONE_CONFIG"
tables=$(psql "$RESTORE_DATABASE_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
[ "$tables" = 0 ] || { echo "That database is not empty. Nothing was changed." >&2; exit 1; }
name=${1:-database/$(rclone lsf "backup:$BACKUP_BUCKET/database" | sort | tail -1)}
file=$(mktemp); trap 'rm -f "$file"' EXIT
rclone cat "backup:$BACKUP_BUCKET/$name" | age --decrypt --identity "$BACKUP_KEY_FILE" > "$file"
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction --dbname="$RESTORE_DATABASE_URL" "$file"
[ -z "${PHOTO_BUCKET:-}" ] || rclone copy --s3-no-check-bucket "backup:$BACKUP_BUCKET/photos" "photos:$PHOTO_BUCKET"
echo "Restored $name"
