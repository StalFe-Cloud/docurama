#!/usr/bin/env bash
# Docurama nightly backup — cloud (docurama.eu) and enterprise (docurama.stalfe.com).
# Installed on nexa-vps as /usr/local/bin/docurama-backup.sh (docurama-backup.timer,
# 03:15 UTC). This file (scripts/vps/docurama-backup.sh) is the source: edit
# here, then copy it over.
#
# Both instances run SQLite (db/custom.db) with bind-mounted db/ and storage/.
# The previous script dumped PostgreSQL containers that do not exist; it failed
# every night ("No such container: docurama-cloud-postgres") after writing an
# empty dump, so nothing was actually backed up. Replaced 2026-10-10.
#
# Per instance: a consistent online copy of the live database (VACUUM INTO,
# taken inside the app container on a read-only connection, so the live db/
# directory is never written), checked with integrity_check, plus a tarball of
# storage/ (documents, signed PDFs). Enterprise also keeps its certificate
# archive. Secrets (.env, DOCURAMA_KEY_ENCRYPTION_KEY) are NOT copied here:
# keep them in a password manager — encrypted seal keys in the database cannot
# be opened without that key. These copies stay on this host: add an off-site
# copy for real disaster recovery.
set -uo pipefail

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RETENTION_DAYS=14
SNAPSHOT_MAX_DAYS=29   # -mtime +29 = older than 30 days
STATUS=0

echo "== Docurama nightly backup $STAMP"

backup_instance() {
  local name="$1" container="$2" root="$3"
  local out="$root/backups" tmp="/tmp/backup-$STAMP.db" file="db-$STAMP.db"
  mkdir -p "$out"

  if docker exec "$container" bun -e "
      const { Database } = require('bun:sqlite');
      new Database('/app/db/custom.db', { readonly: true }).run(\"VACUUM INTO '$tmp'\");
      const copy = new Database('$tmp', { readonly: true });
      const check = copy.query('pragma integrity_check').get().integrity_check;
      if (check !== 'ok') { console.error('integrity_check: ' + check); process.exit(1); }" \
    && docker cp "$container:$tmp" "$out/$file" \
    && gzip -f "$out/$file"; then
    echo "[$name] database -> $out/$file.gz ($(du -h "$out/$file.gz" | cut -f1))"
  else
    echo "[$name] ERROR: database backup failed" >&2
    rm -f "$out/$file"
    STATUS=1
  fi
  docker exec "$container" rm -f "$tmp" >/dev/null 2>&1 || true

  if tar -czf "$out/storage-$STAMP.tar.gz" -C "$root" storage; then
    echo "[$name] storage  -> $out/storage-$STAMP.tar.gz ($(du -h "$out/storage-$STAMP.tar.gz" | cut -f1))"
  else
    echo "[$name] ERROR: storage archive failed" >&2
    STATUS=1
  fi
}

backup_instance cloud docurama-cloud /opt/docurama-cloud
backup_instance enterprise docurama-enterprise /opt/docurama-enterprise

if [ -d /opt/docurama-enterprise/backend/certs ]; then
  if tar -czf "/opt/docurama-enterprise/backups/certs-$STAMP.tar.gz" -C /opt/docurama-enterprise/backend/certs .; then
    echo "[enterprise] certs  -> /opt/docurama-enterprise/backups/certs-$STAMP.tar.gz"
  else
    echo "[enterprise] ERROR: certificate archive failed" >&2; STATUS=1
  fi
fi

# Retention. Nightly artifacts: RETENTION_DAYS. Every other copy in backups/
# (pre-deploy-*.db from scripts/deploy-over-ssh.sh, manual pre-*/live-* copies):
# SNAPSHOT_MAX_DAYS. Nothing in backups/ outlives SNAPSHOT_MAX_DAYS, which is
# what /privacy promises ("Deleted data leaves our backups within 30 days").
# Shorten freely; never lengthen past 30 without changing /privacy first.
for dir in /opt/docurama-cloud/backups /opt/docurama-enterprise/backups; do
  find "$dir" -maxdepth 1 -type f \( -name 'db-*.gz' -o -name 'storage-*.tar.gz' -o -name 'certs-*.tar.gz' \) \
    -mtime +"$RETENTION_DAYS" -print -delete | sed 's/^/[retention] removed /'
  find "$dir" -maxdepth 1 -type f -mtime +"$SNAPSHOT_MAX_DAYS" -print -delete | sed 's/^/[retention] removed /'
done

if [ "$STATUS" -eq 0 ]; then echo "[SUCCESS] backup $STAMP complete"; else echo "[FAILED] backup $STAMP had errors" >&2; fi
exit "$STATUS"
