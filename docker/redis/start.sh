#!/bin/sh
# Redis з ACL-користувачем recall (14-DevOps): користувач default вимкнений, адміністративні
# команди заборонені. Пароль — Docker secret; файл ACL створюється в tmpfs, не в образі.
set -eu
umask 077
printf 'user default off\nuser recall on >%s ~* &* +@all -@admin -flushall -flushdb -keys\n' \
  "$(cat /run/secrets/redis_password)" > /tmp/users.acl
exec redis-server --aclfile /tmp/users.acl --appendonly yes --maxmemory-policy noeviction
