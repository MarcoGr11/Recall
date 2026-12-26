# Backup Job (§2.2.2): pg_dump, tar, шифрування age. Версія pg_dump = версії сервера.
FROM postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6
RUN apk add --no-cache age
COPY backup.sh /usr/local/bin/backup.sh
USER postgres
ENTRYPOINT ["/usr/local/bin/backup.sh"]
