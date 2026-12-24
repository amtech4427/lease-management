#!/bin/sh
# Nightly backup of the databases and uploaded files.
#   sh /scripts/backup.sh once              makes one immediately
#   sh /scripts/backup.sh restore <file>    replaces the current data, with the app stopped
# In a shared installation (DIRECTORY is set) every client has a folder of its own below /backups:
#   sh /scripts/backup.sh restore <file> <client code>       one client; the others keep running
#   sh /scripts/backup.sh restore <file> directory           the list of clients
set -eu
# The copies hold everything, so on the server only root may read them.
umask 077
chmod 700 /backups 2> /dev/null || true

# Copies files the target lacks. Uploaded files never change, so a copy once made stays good.
# Under a temporary name first, so an interrupted copy is never mistaken for a good one.
copy_missing() {
  mkdir -p "$2"
  for file in "$1"/*; do
    copy="$2/$(basename "$file")"
    case "$file" in *.part) continue ;; esac
    if [ ! -f "$file" ] || [ -e "$copy" ]; then continue; fi
    cp "$file" "$copy.part" && mv "$copy.part" "$copy" || return 1
  done
}

# backup_one <database> <folder of its files, or nothing> <folder for the copies>
backup_one() {
  mkdir -p "$3"
  dump="$3/lease-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # The database goes first, so every document it mentions is already in the file store.
  if pg_dump --format=custom --file="$dump.part" "$1" && pg_restore --list "$dump.part" > /dev/null \
    && { [ -z "$2" ] || copy_missing "$2" "$3/files"; } && mv "$dump.part" "$dump"; then
    echo "Saved $dump"
    find "$3" -maxdepth 1 -name 'lease-*.dump' -mtime "+${BACKUP_DAYS:-14}" -delete
  else
    rm -f "$dump.part"
    echo "BACKUP FAILED for $1 at $(date -u)" >&2
    return 1
  fi
}

# Blocked clients too: their data stays theirs.
list_clients() {
  psql -d "$DIRECTORY" -At -F ' ' -v ON_ERROR_STOP=1 -c "select code, database_name, files_folder from client order by code"
}

backup() {
  if [ -z "${DIRECTORY:-}" ]; then backup_one "$PGDATABASE" /files /backups; return; fi
  result=0
  backup_one "$DIRECTORY" "" /backups/directory || result=1
  # One client that fails does not stop the others.
  if clients=$(list_clients); then
    while read -r code database folder; do
      [ -n "$code" ] || continue
      backup_one "$database" "/files/$folder" "/backups/clients/$code" < /dev/null || result=1
    done <<LIST
$clients
LIST
  else
    echo "BACKUP FAILED: the list of clients cannot be read, at $(date -u)" >&2
    result=1
  fi
  return $result
}

# Restores into a new database and swaps it in only when that worked, so a damaged file cannot harm the current data.
# The old database goes as a whole: a backup of an earlier version must not meet tables of a later one.
# restore_one <backup file> <database> <its owner> <folder of copied files, or nothing> <folder for them>
restore_one() {
  # No client can have this name, because their codes have small letters only.
  new="${2}_RESTORE"
  if ! pg_restore --list "$1" > /dev/null; then
    echo "RESTORE FAILED. This backup cannot be read. The current data is unchanged." >&2
    return 1
  fi
  if [ -z "$(psql -d postgres -At -c "select 1 from pg_roles where rolname = '$3'")" ]; then
    echo "RESTORE FAILED. The login $3 does not exist on this server. Run the service \"migrate\" first, which makes it, then restore again." >&2
    return 1
  fi
  psql -q -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists \"$new\"" -c "create database \"$new\" owner \"$3\""
  if ! pg_restore --no-owner --no-privileges --role="$3" --exit-on-error -d "$new" "$1"; then
    psql -q -d postgres -c "drop database if exists \"$new\""
    echo "RESTORE FAILED. The current data is unchanged." >&2
    return 1
  fi
  # In a shared installation no other login may open it.
  if [ -n "${DIRECTORY:-}" ]; then psql -q -d postgres -v ON_ERROR_STOP=1 -c "revoke all on database \"$new\" from public"; fi
  psql -q -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists \"$2\" with (force)" -c "alter database \"$new\" rename to \"$2\""
  if [ -n "$4" ] && [ -d "$4" ]; then
    copy_missing "$4" "$5"
    # The app runs as this user.
    chown -R 1000:1000 "$5"
  fi
  echo "Restored $1. If it was made by an earlier version, run the service \"migrate\" now."
}

restore() {
  file=$(basename "$1")
  if [ -z "${DIRECTORY:-}" ]; then restore_one "/backups/$file" "$PGDATABASE" "$PGUSER" /backups/files /files; return; fi
  code="${2:?Name the client, or directory}"
  if [ "$code" = directory ]; then restore_one "/backups/directory/$file" "$DIRECTORY" "$DIRECTORY" "" ""; return; fi
  line=$(list_clients | grep "^$code ") || { echo "There is no client $code. The current data is unchanged." >&2; return 1; }
  read -r code database folder <<LINE
$line
LINE
  restore_one "/backups/clients/$code/$file" "$database" "$database" "/backups/clients/$code/files" "/files/$folder"
}

case "${1:-}" in
  once) backup; exit ;;
  restore) restore "${2:?Name the backup file}" "${3:-}"; exit ;;
esac

while true; do
  backup || true
  sleep 86400
done
