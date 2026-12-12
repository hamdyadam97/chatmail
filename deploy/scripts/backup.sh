#!/usr/bin/env bash
# Nightly backup (run by correspondence-backup.timer as root).
#
# Local: /var/backups/correspondence/<stamp>/{db.dump, blobs/, SHA256SUMS}.
#   The database dump is taken FIRST, then the blobs: any blob referenced by
#   the dump already exists on disk, so a restore is always consistent
#   (verify_integrity checks exactly this).
#   Blobs are write-once (random key, never rewritten), so each night's blobs/
#   is an rsync --link-dest snapshot: unchanged files are hard links to the
#   previous night's copy. Every snapshot is complete on its own, but the disk
#   holds each file once plus that night's new files.
#   Keeps the newest BACKUP_KEEP snapshots (default 7).
#
# Off-site (optional): when /etc/correspondence/rclone.conf exists, the
#   snapshot is pushed to the rclone remote BACKUP_REMOTE (default
#   "corrbackup:", an rclone crypt remote over Dropbox):
#     db/daily/<stamp>.dump   newest 7
#     db/weekly/<ISO week>    newest 4  (last night of each week)
#     db/monthly/<YYYY-MM>    newest 6  (last night of each month)
#     blobs/current/          mirror of the snapshot (only new files upload)
#     blobs/deleted/<stamp>/  files removed from the server, kept 30 days
#   An off-site failure never stops the local backup; it makes the unit
#   fail afterwards so `systemctl --failed` shows it.
#
# What the backup contains: files and message content are sealed with
# CONTENT_ENCRYPTION_KEY, which is NOT in the backup; account metadata and
# TOTP secrets wrapped with AUTH_FERNET_KEY (also not in the backup). Keep
# /etc/correspondence (the keys) in a different place from the backups.
set -euo pipefail

ROOT=/var/backups/correspondence
KEEP="${BACKUP_KEEP:-7}"
RCLONE_CONF="${BACKUP_RCLONE_CONFIG:-/etc/correspondence/rclone.conf}"
REMOTE="${BACKUP_REMOTE:-corrbackup:}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DIR="$ROOT/$STAMP"
umask 077
mkdir -p "$DIR"

# Newest earlier snapshot in the directory format (old ones held blobs.tar).
PREV=$(find "$ROOT" -mindepth 2 -maxdepth 2 -type d -name blobs ! -path "$DIR/*" | sort | tail -1)

pg_dump --format=custom --no-owner --no-privileges --dbname="$MIGRATE_DATABASE_URL" --file="$DIR/db.dump"
rsync -a --delete ${PREV:+--link-dest="$PREV"} "$ENCRYPTED_BLOB_ROOT"/ "$DIR/blobs/"

( cd "$DIR" && sha256sum db.dump > SHA256SUMS )   # of the plain dump, as restore-test checks it
DUMP=db.dump
if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
    gpg --batch --yes --trust-model always --recipient "$BACKUP_GPG_RECIPIENT" --encrypt "$DIR/db.dump"
    rm -f "$DIR/db.dump"
    DUMP=db.dump.gpg
fi
echo "backup written: $DIR ($(find "$DIR/blobs" -type f | wc -l) blobs${PREV:+, unchanged ones linked to $PREV})"

# Local retention: newest $KEEP snapshots (old and new format alike).
find "$ROOT" -mindepth 1 -maxdepth 1 -type d -name '20*T*Z' | sort | head -n -"$KEEP" | xargs -r rm -rf

offsite() {
    rc() { rclone --config "$RCLONE_CONF" "$@"; }
    keep_newest() {  # keep_newest <dir> <n>: delete all but the newest n files
        rc lsf --files-only "$REMOTE$1" | sort | head -n -"$2" | while read -r f; do
            rc deletefile "$REMOTE$1/$f"
        done
    }
    local ext="${DUMP#db}"   # .dump or .dump.gpg
    rc copyto "$DIR/$DUMP" "${REMOTE}db/daily/$STAMP$ext"
    rc copyto "${REMOTE}db/daily/$STAMP$ext" "${REMOTE}db/weekly/$(date -u +%G-W%V)$ext"
    rc copyto "${REMOTE}db/daily/$STAMP$ext" "${REMOTE}db/monthly/$(date -u +%Y-%m)$ext"
    keep_newest db/daily 7
    keep_newest db/weekly 4
    keep_newest db/monthly 6

    rc sync "$DIR/blobs" "${REMOTE}blobs/current" --backup-dir "${REMOTE}blobs/deleted/$STAMP" --transfers 8
    # Folders are named by stamp, so their age is in the name (a moved file
    # keeps its own old modification time, which says nothing here).
    local cutoff
    cutoff=$(date -u -d '30 days ago' +%Y%m%dT%H%M%SZ)
    { rc lsf --dirs-only "${REMOTE}blobs/deleted" 2>/dev/null || true; } | tr -d / | while read -r d; do
        [[ "$d" < "$cutoff" ]] && rc purge "${REMOTE}blobs/deleted/$d"
        true
    done
    echo "off-site copy written: ${REMOTE} ($STAMP)"
}

if [ ! -f "$RCLONE_CONF" ] || ! command -v rclone >/dev/null; then
    echo "off-site copy: not configured ($RCLONE_CONF) - local backup only"
    exit 0
fi
set +e
( set -e; offsite )
status=$?
set -e
if [ "$status" -ne 0 ]; then
    echo "OFF-SITE COPY FAILED (exit $status) - the local backup above is complete" >&2
    exit 1
fi
