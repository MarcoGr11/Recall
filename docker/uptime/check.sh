#!/bin/sh
# Зовнішня перевірка доступності (SRS-NFR-OBS-03): cron хоста раз на 5 хвилин, наприклад
#   */5 * * * * cd /opt/recall && . ./uptime.env && sh docker/uptime/check.sh
# Невдача — контейнер api або worker не healthy, Reverse Proxy не відповідає за HTTPS або
# контейнер backup не healthy (архіви старші за 26 год).
# Після двох невдач поспіль — один лист оператору через SMTP-провайдер; до відновлення лист
# не повторюється. Лічильник backup окремий: застаріла копія не приховує відмову сервісу.
# Відмову самого хоста перевірка не виявляє (прийняте обмеження).
set -u
: "${RECALL_DOMAIN:?}" "${OPERATOR_EMAIL:?}" "${SMTP_HOST:?}" "${SMTP_FROM:?}"
SMTP_PORT=${SMTP_PORT:-587}
SMTP_USER=${SMTP_USER:-}
SMTP_PASSWORD_FILE=${SMTP_PASSWORD_FILE:-secrets/smtp_password}
PROJECT=${COMPOSE_PROJECT:-recall-prod}
STATE_FILE=${STATE_FILE:-/var/tmp/recall-uptime.state}

health() {
  # Для відсутнього контейнера docker inspect друкує порожній рядок, тому вивід — лише за успіху.
  status=$(docker inspect --format '{{.State.Health.Status}}' "$PROJECT-$1-1" 2>/dev/null) ||
    status=missing
  echo "$status"
}

# report <файл лічильника> <тема листа> <причини>: без причин — лічильник 0 і код 0, інакше 1.
# Тіло — підоболонка: trap і umask діють лише в межах одного листа.
report() (
  state=$1 subject=$2 reasons=$3
  failures=$(cat "$state" 2>/dev/null || echo 0)
  case $failures in '' | *[!0-9]*) failures=0 ;; esac
  if [ -z "$reasons" ]; then
    echo 0 > "$state"
    exit 0
  fi
  failures=$((failures + 1))
  echo "$failures" > "$state"
  echo "recall uptime: failure $failures:$reasons" >&2
  [ "$failures" -eq 2 ] || exit 1

  # Пароль SMTP — у тимчасовому файлі конфігурації curl (права 600), а не в аргументах процесу.
  umask 077
  config=$(mktemp)
  trap 'rm -f "$config"' EXIT
  {
    [ -z "$SMTP_USER" ] || printf 'user = "%s:%s"\n' "$SMTP_USER" "$(cat "$SMTP_PASSWORD_FILE")"
    printf 'url = "smtp://%s:%s"\nssl-reqd\nmail-from = "%s"\nmail-rcpt = "%s"\n' \
      "$SMTP_HOST" "$SMTP_PORT" "$(echo "$SMTP_FROM" | sed 's/.*<\(.*\)>.*/\1/')" "$OPERATOR_EMAIL"
  } > "$config"
  curl -sS --max-time 30 -K "$config" -T - <<MAIL
From: $SMTP_FROM
To: $OPERATOR_EMAIL
Subject: =?UTF-8?B?$(printf '%s' "$subject" | base64)?= ($RECALL_DOMAIN)
Content-Type: text/plain; charset=utf-8

Дві перевірки поспіль невдалі ($(date -u +%Y-%m-%dT%H:%M:%SZ)):$reasons
Дії оператора — docs/engineering/15-Регламент оператора.md.
MAIL
  exit 1
)

service=''
for name in api worker; do
  status=$(health "$name")
  [ "$status" = healthy ] || service="$service $name=$status;"
done
# Будь-яка HTTP-відповідь — успіх; помилка з'єднання, DNS або TLS — невдача.
curl -sS -o /dev/null --max-time 10 "https://$RECALL_DOMAIN/" 2>/dev/null ||
  service="$service https=unreachable;"

# starting — перша копія після перезапуску; триває не довше за start_period healthcheck (15 хв).
backup=$(health backup)
case $backup in healthy | starting) backup='' ;; *) backup=" backup=$backup;" ;; esac

result=0
report "$STATE_FILE" 'Recall: сервіс недоступний' "$service" || result=1
report "$STATE_FILE.backup" 'Recall: резервна копія застаріла' "$backup" || result=1
exit "$result"
