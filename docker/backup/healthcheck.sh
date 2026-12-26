#!/bin/sh
# Healthcheck Backup Job (BR-31): останні архіви бази даних і файлів — не старші за 26 год
# (доба між копіями + 2 год запасу на створення і повтор після збою).
set -eu
for kind in db files; do
  [ -n "$(find "${BACKUP_ROOT:-}/backup" -name "$kind-*.age" -mmin -1560)" ] || {
    echo "no $kind archive newer than 26 h"
    exit 1
  }
done
