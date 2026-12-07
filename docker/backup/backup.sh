#!/bin/sh
# Щоденний дамп PostgreSQL і архів тому File Storage, зашифровані age (відкритий ключ
# AGE_RECIPIENT), на окремий носій /backup; зберігання 7 днів (SRS-NFR-REL-03).
set -eu
: "${AGE_RECIPIENT:?AGE_RECIPIENT is required}"
umask 077
while true; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  pg_dump --format=custom "$(cat /run/secrets/migrator_database_url)" \
    | age -r "$AGE_RECIPIENT" > "/backup/db-$stamp.dump.age.part"
  tar -C /data -cf - files | age -r "$AGE_RECIPIENT" > "/backup/files-$stamp.tar.age.part"
  for f in /backup/*-"$stamp".*.part; do mv "$f" "${f%.part}"; done
  find /backup -name '*.age' -mtime +6 -delete
  echo "backup $stamp done"
  sleep 86400
done
