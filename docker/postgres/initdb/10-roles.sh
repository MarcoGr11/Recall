#!/bin/sh
# Ролі PostgreSQL з мінімальними правами (§2.4): виконується один раз під час ініціалізації
# порожнього тому від імені суперкористувача. Паролі — зі змінних середовища або Docker
# secrets (*_FILE). Права на таблиці видає міграція 2026120702_role_grants.
set -eu

secret() {
  file_var="$1_FILE"
  eval file="\${$file_var:-}"
  if [ -n "$file" ]; then cat "$file"; else eval printf '%s' "\${$1:?$1 or $1_FILE is required}"; fi
}

MIGRATOR_PASSWORD=$(secret RECALL_MIGRATOR_PASSWORD)
APP_PASSWORD=$(secret RECALL_APP_PASSWORD)
WORKER_PASSWORD=$(secret RECALL_WORKER_PASSWORD)

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v migrator_pw="$MIGRATOR_PASSWORD" -v app_pw="$APP_PASSWORD" -v worker_pw="$WORKER_PASSWORD" \
  -v db="$POSTGRES_DB" <<'SQL'
CREATE ROLE recall_migrator LOGIN PASSWORD :'migrator_pw';
CREATE ROLE recall_app LOGIN PASSWORD :'app_pw';
CREATE ROLE recall_worker LOGIN PASSWORD :'worker_pw';

ALTER DATABASE :"db" OWNER TO recall_migrator;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO recall_app, recall_worker;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
