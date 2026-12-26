# Backup Job (§2.2.2): pg_dump, tar, шифрування age. Версія pg_dump = версії сервера.
FROM postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6
# Латки ОС поверх закріпленого digest: не чекати нового базового образу (§2.4).
RUN apk upgrade --no-cache && apk add --no-cache age
COPY backup.sh healthcheck.sh /usr/local/bin/
USER postgres
ENTRYPOINT ["/usr/local/bin/backup.sh"]
