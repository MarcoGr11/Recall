#!/bin/sh
# Ролі PostgreSQL з мінімальними правами (§2.4): виконується один раз під час ініціалізації
# порожнього тому від імені суперкористувача. Паролі — зі змінних середовища або Docker
# secrets (*_FILE). Права на таблиці видає міграція 2026120702_role_grants.
# Середовище розробки (POSTGRES_HOST_AUTH_METHOD=trust, порт лише на 127.0.0.1) — ролі без
# паролів, щоб у .env і прикладах не було жодного пароля.
set -eu

secret() {
  file_var="$1_FILE"
  eval file="\${$file_var:-}"
  if [ -n "$file" ]; then cat "$file"; else eval printf '%s' "\${$1:?$1 or $1_FILE is required}"; fi
}

if [ "${POSTGRES_HOST_AUTH_METHOD:-}" = trust ]; then
  MIGRATOR_PASSWORD='' APP_PASSWORD='' WORKER_PASSWORD=''
else
  MIGRATOR_PASSWORD=$(secret RECALL_MIGRATOR_PASSWORD)
  APP_PASSWORD=$(secret RECALL_APP_PASSWORD)
  WORKER_PASSWORD=$(secret RECALL_WORKER_PASSWORD)
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v migrator_pw="$MIGRATOR_PASSWORD" -v app_pw="$APP_PASSWORD" -v worker_pw="$WORKER_PASSWORD" <<'SQL'
CREATE ROLE recall_migrator LOGIN;
CREATE ROLE recall_app LOGIN;
CREATE ROLE recall_worker LOGIN;
SELECT format('ALTER ROLE %I PASSWORD %L', r, p) FROM (VALUES
  ('recall_migrator', :'migrator_pw'), ('recall_app', :'app_pw'), ('recall_worker', :'worker_pw')
) AS v(r, p) WHERE p <> '' \gexec
SQL

# Власник БД — recall_migrator; підключення — лише ролям застосунку.
setup_db() {
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$1" -v db="$1" <<'SQL'
ALTER DATABASE :"db" OWNER TO recall_migrator;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO recall_app, recall_worker;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
}

setup_db "$POSTGRES_DB"
# Розробка: окрема БД інтеграційних тестів, щоб тести не стирали демонстраційні дані.
if [ "${POSTGRES_HOST_AUTH_METHOD:-}" = trust ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -c "CREATE DATABASE \"${POSTGRES_DB}_test\""
  setup_db "${POSTGRES_DB}_test"
fi
