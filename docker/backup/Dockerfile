# Backup Job (§2.2.2): pg_dump, tar, шифрування age. Версія pg_dump = версії сервера.
FROM postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
# Латки ОС поверх закріпленого digest: не чекати нового базового образу (§2.4).
RUN apk upgrade --no-cache && apk add --no-cache age
COPY backup.sh healthcheck.sh /usr/local/bin/
USER postgres
ENTRYPOINT ["/usr/local/bin/backup.sh"]
