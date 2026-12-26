#!/bin/sh
# Щоденний дамп PostgreSQL і архів тому File Storage, зашифровані age (відкритий ключ
# AGE_RECIPIENT), на окремий носій /backup; зберігання 7 днів (SRS-NFR-REL-03).
# pipefail: збій pg_dump або tar не створює архіву (інакше age шифрує порожній потік, і
# healthcheck.sh бачить свіжу копію); після збою — повтор через годину.
set -eu -o pipefail
: "${AGE_RECIPIENT:?AGE_RECIPIENT is required}"
root=${BACKUP_ROOT:-} # префікс шляхів для тесту
umask 077
while true; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  db="$root/backup/db-$stamp.dump.age"
  files="$root/backup/files-$stamp.tar.age"
  if pg_dump --format=custom "$(cat "$root/run/secrets/migrator_database_url")" \
    | age -r "$AGE_RECIPIENT" > "$db.part" &&
    tar -C "$root/data" -cf - files | age -r "$AGE_RECIPIENT" > "$files.part"; then
    mv "$db.part" "$db"
    mv "$files.part" "$files"
    find "$root/backup" -name '*.age' -mtime +6 -delete
    echo "backup $stamp done"
    sleep 86400
  else
    rm -f "$db.part" "$files.part"
    echo "backup $stamp failed, retry in 1 h" >&2
    sleep 3600
  fi
done
