#!/bin/bash
# Copies the database, encrypted, and the photos to a second provider.
# Needs DATABASE_URL, BACKUP_PUBLIC_KEY (from age-keygen) and two rclone remotes set with RCLONE_CONFIG_PHOTOS_* and RCLONE_CONFIG_BACKUP_*.
# The private key must never be on a server: with only the public key, a stolen server cannot read old backups.
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PUBLIC_KEY:?}" "${PHOTO_BUCKET:?}" "${BACKUP_BUCKET:?}"
export RCLONE_CONFIG=/tmp/rclone.conf; touch "$RCLONE_CONFIG"
name="database/$(date -u +%Y-%m-%dT%H%M%SZ).dump.age"
file=$(mktemp); trap 'rm -f "$file"' EXIT
# Encrypted before it touches the disk, and uploaded only when the whole dump worked.
pg_dump --format=custom --no-owner --no-privileges --dbname="$DATABASE_URL" | age --encrypt --recipient "$BACKUP_PUBLIC_KEY" > "$file"
rclone copyto --s3-no-check-bucket "$file" "backup:$BACKUP_BUCKET/$name"
[ "$(rclone size --json "backup:$BACKUP_BUCKET/$name" | grep -o '"bytes":[0-9]*' | cut -d: -f2)" = "$(stat -c %s "$file")" ] || { echo "Upload is incomplete: $name" >&2; exit 1; }
# A photo a seller deletes leaves the backup too. The bucket's versioning keeps it for its 30 days. Many deletions at once stop the copy.
rclone sync --s3-no-check-bucket --max-delete "${MAX_PHOTO_DELETES:-500}" "photos:$PHOTO_BUCKET" "backup:$BACKUP_BUCKET/photos"
echo "Backed up $name"
