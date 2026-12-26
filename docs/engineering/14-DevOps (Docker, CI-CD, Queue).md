# DevOps (Docker, CI/CD, Queue)

## Контейнеризація — Docker + docker-compose

Один образ `src/backend/Dockerfile` (multi-stage, `node:24-alpine`, користувач `node`, у фінальному шарі немає npm і corepack) запускає всі процеси backend; процес обирає команда контейнера. Образи backend і `backup` під час збирання виконують `apk upgrade --no-cache`: латки ОС не чекають нового digest базового образу (підрозділ 2.4 [2_design.md](../2_design.md)).

Сервіси `docker-compose.yml` (середовище розробки, реалізовано 07.12.2026):

- `postgres` (PostgreSQL 16) — ролі `recall_migrator`, `recall_app`, `recall_worker` і база `recall_test` створює скрипт `docker/postgres/initdb/10-roles.sh`
- `redis` (Redis 7, черга і лічильники лімітів)
- `mailpit` — перехоплення листів, STARTTLS із самопідписаним сертифікатом
- `migrate` — одноразовий: міграції Kysely і демонстраційні дані (seed)
- `api` (Backend API, Express) і `worker` (Generation Worker, BullMQ) — окремі контейнери з одного образу

Production-стек `docker/docker-compose.prod.yml` додає `caddy` (Reverse Proxy) і `backup` (Backup Job) і не містить Mailpit та seed. Запуск з кореня репозиторію: `docker compose -f docker/docker-compose.prod.yml --env-file .env.prod up -d --build`; відносні шляхи у файлі (контекст збірки `..`, `./caddy`, `./postgres`, `./redis`, `./backup`, `../secrets`) відлічуються від каталогу `docker/`, а файл `.env` розробки в корені на production-стек не впливає.

Конфігурації перевірок у корені: ESLint — `eslint.config.js`, Prettier і lint-staged — `package.json`, commitlint — `commitlint.config.js`, markdownlint (правила і межі перевірки) — `.markdownlint-cli2.jsonc`, Vale — `.vale.ini` ([ADR-003](../adr/0003-repository-structure-and-tooling.md), п. 1).

Навіщо: відтворюваність середовища, локальний запуск однією командою (`docker compose up`), та сама збірка образу для розробки, CI і розгортання.

## CI/CD — GitHub Actions

Конвеєр `.github/workflows/ci.yml` (реалізовано 07.12.2026) запускається на push і Pull Request у `main`; GitHub Actions закріплено за SHA, `GITHUB_TOKEN` має `permissions: contents: read`, мінорні й патч-оновлення залежностей, actions і образів пропонує Dependabot; мажорні — лише вручну ([ADR-003](../adr/0003-repository-structure-and-tooling.md), п. 6). Завдання:

1. `static` — `npm ci` за lock-файлом, ESLint, перевірка типів `tsc` (JSDoc), dependency-cruiser (правило залежностей шарів і межі модулів), Redocly lint для `docs/api/openapi.yaml`
2. `audit` — `npm audit --audit-level=high`
3. `unit` — модульні тести Vitest; зовнішня мережа заблокована nock, Claude API — заглушка
4. `contract` — кожна відповідь каркаса перевіряється ajv за схемою `docs/api/openapi.yaml`
5. `integration` — PostgreSQL 16 і Redis 7 як service-контейнери; автентифікація PostgreSQL за паролем (SCRAM-SHA-256, як у production), тести під ролями `recall_migrator`, `recall_app`, `recall_worker`; міграції вперед і назад, привілеї ролей, ідемпотентність і заборона seed у production
6. `gitleaks` — пошук секретів в історії комітів
7. `image` — збірка образу, Trivy (Critical/High блокують злиття), SBOM CycloneDX як артефакт збірки
8. `sonarqube` — Quality Gate SonarQube Cloud; виконується після додавання секрету `SONAR_TOKEN` ([[13-TBD відкриті питання]])

Навіщо: демонструє інженерну культуру (Conventional Commits + CI), пряма вимога рубрики ЛР№1 щодо "історії комітів, що демонструє культуру роботи з Git"; реалізує [SRS-NFR-SEC-09](../srs.md#srs-nfr-sec-09)…[SRS-NFR-SEC-11](../srs.md#srs-nfr-sec-11), [SRS-NFR-SEC-13](../srs.md#srs-nfr-sec-13) (підрозділ 2.4 [2_design.md](../2_design.md)).

## Черга повідомлень — Redis + BullMQ

Детальний опис використання — [[08-Сценарний тренажер#Конвеєр генерації та курації контенту]].

Коротко: у MVP черга обслуговує два типи асинхронних задач — генерацію тесту за лекційним матеріалом (`lecture_test`) і тренувальних питань за зразком тесту (`mock_questions`); генерація сценаріїв — поза MVP. Обидва типи йдуть через чергу, а не прямий синхронний виклик Claude API — це дає асинхронність, повторні спроби при збоях і контроль паралельних запитів до API.

Параметри (оновлено 24.11.2026, [ADR-001](../adr/0001-choice-of-technology.md), підрозділ 2.8 [2_design.md](../2_design.md)): 3 спроби загалом із затримками 5 с і 10 с, для HTTP 429 — не менше значення retry-after; SDK Anthropic з `maxRetries: 0`; неповторювані помилки (400, 401, 403, порожній текст джерела, вичерпаний добовий бюджет) і третя невдала спроба переводять задачу в стан dead (dead-letter queue); не більше 2 задач одночасно.

Черга `maintenance` (оновлено 24.11.2026, підрозділи 2.1.1 і 2.3.2 [2_design.md](../2_design.md)): щохвилини — завершення прострочених спроб (перелік `expiredAttemptIds` у результаті задачі для подій у Backend API) і узгодження незавершених generation_jobs з чергою (оновлено 26.12.2026, підрозділ 2.8.3): вичерпані чергою → dead `worker-lost`, решта ставиться повторно з тим самим jobId; щодоби — видалення подій антисписування пробних тестів за строком (для daily_plan і practice подій немає — лише агрегат у `attempts`, рішення 25.11.2026) і остаточне очищення курсів, видалених понад 30 днів тому: файли, потім рядки ([SRS-FUN-66](../srs.md#srs-fun-66)); том `files` у worker змонтовано із записом.

Витрати на межі доби (відоме обмеження, [SRS-NFR-COST-02](../srs.md#srs-nfr-cost-02)): вартість задачі зараховується до доби UTC її створення. Задачі, що перейшли через 00:00 UTC, показує запит:

```sql
SELECT (finished_at AT TIME ZONE 'UTC')::date AS day, count(*), sum(cost_usd)
  FROM generation_jobs
 WHERE (finished_at AT TIME ZONE 'UTC')::date > (created_at AT TIME ZONE 'UTC')::date
 GROUP BY 1 ORDER BY 1 DESC;
```

## Конфігурація docker-compose (цільова, [ADR-002](../adr/0002-modular-monolith.md))

- Обмеження ресурсів: Backend API 1,5 vCPU / 768 МБ, Generation Worker 1 vCPU / 512 МБ, PostgreSQL 1 vCPU / 2 ГБ, Redis 0,25 vCPU / 256 МБ, Reverse Proxy 0,25 vCPU / 128 МБ
- Одноразовий сервіс `migrate` (Kysely Migrator) запускається до backend і worker (`depends_on: condition: service_completed_successfully`); міграції сумісні з попередньою версією коду
- `UV_THREADPOOL_SIZE=4` для Backend API (Argon2id); вилучення тексту PDF — у `worker_threads`
- `stop_grace_period: 75s` для worker (26.12.2026): виклик Claude API триває до 60 с, а типові 10 с Docker обривали його — задача виконувалася вдруге з подвійною вартістю
- Healthcheck: backend — PostgreSQL (стан Redis у полі `queue`), worker — PostgreSQL і Redis; кожна залежність, що не відповіла за 1 с, вважається недоступною, тому 503 повертається в межах тайм-ауту healthcheck (3 с); контейнери зі статусом unhealthy автоматично не перезапускаються (поза MVP)
- Пул з'єднань PostgreSQL (оновлено 11.12.2026, підрозділ 2.5.1 [2_design.md](../2_design.md)): очікування з'єднання — 2 с, `statement_timeout` — 5 с, `query_timeout` — 6 с (найважчий запит — теплова карта, 29 мс на 540 тис. відповідей, вимірювання 26.12.2026); JIT вимкнено параметром з'єднання `jit=off`; розрив простою з'єднання з боку PostgreSQL (перезапуск, `pg_terminate_backend`) записується в журнал і не завершує процес backend і worker; тимчасові збої PostgreSQL — 503 з `Retry-After: 2`; сервіс `migrate` працює без тайм-аутів запитів
- Backup Job: щоденний pg_dump і архів тому File Storage, зашифровані утилітою `age`, на окремий фізичний носій, зберігання 7 днів; збій `pg_dump` або `tar` не створює архіву, повтор — через годину; healthcheck контейнера `backup` (26.12.2026) — архіви `db-*` і `files-*` не старші за 26 год
- Мережа (оновлено 24.11.2026, підрозділ 2.4 [2_design.md](../2_design.md)): назовні опубліковано лише порт 443 Reverse Proxy; backend, worker, PostgreSQL і Redis без `ports`; сертифікат — ACME TLS-ALPN-01; Redis з `requirepass` і ACL-користувачем
- Секрети (`JWT_SECRET`, паролі PostgreSQL і Redis, `ANTHROPIC_API_KEY`, облікові дані SMTP) — Docker secrets; значень за замовчуванням немає ([SRS-NFR-SEC-13](../srs.md#srs-nfr-sec-13))
- Ролі PostgreSQL: `recall_migrator` (DDL, сервіс `migrate`), `recall_app` (DML для backend; `audit_log` — лише INSERT і SELECT), `recall_worker` (SELECT вхідних даних; SELECT і UPDATE `generation_jobs` і `attempts`; SELECT і INSERT `questions` і `question_options`; SELECT, INSERT і UPDATE `review_states`; SELECT і DELETE `attempt_events`; DELETE рядків видаленого курсу для очищення за [SRS-FUN-66](../srs.md#srs-fun-66), без доступу до `users` і без зміни `audit_log`)
- Контейнери: непривілейований користувач, `read_only: true` з tmpfs для тимчасових файлів, `security_opt: no-new-privileges`, `cap_drop: ALL`, `pids_limit`; образи закріплено за digest; журнали — драйвер `json-file` з `max-size: 10m`, `max-file: 5`
- Реалізація (07.12.2026): `docker/docker-compose.prod.yml` — цільова конфігурація; `docker-compose.yml` — середовище розробки: порти лише на 127.0.0.1 (PostgreSQL — 5433 на хості), Mailpit із самопідписаним сертифікатом для STARTTLS, сервіс `migrate` додатково заповнює демонстраційні дані ([[13-TBD відкриті питання]])
- CI: dependency-cruiser перевіряє правило залежностей шарів і межі модулів
- Reverse Proxy (Caddy): `request_body max_size 11MB`, стиснення відповідей `encode gzip`, журнал доступу без query-рядка; шлях `/health` назовні не публікується (healthcheck docker-compose звертається до backend у внутрішній мережі); статичні сторінки universal link віддаються з `Referrer-Policy: no-referrer` (додаються разом із мобільним клієнтом)
- Backend API: `X-Forwarded-For` приймається лише від адрес змінної `TRUST_PROXY` (IP або CIDR через кому); у production — стала адреса Caddy `10.77.0.10` у мережі `edge` (`10.77.0.0/24`), без неї процес не запускається; у розробці порожня — заголовок ігнорується
- Перевірка доступності — скрипт `docker/uptime/check.sh` у cron хоста раз на 5 хв: контейнери `api`, `worker`, `backup` і Reverse Proxy; лист оператору після двох невдалих перевірок, для `backup` — окремий ([SRS-NFR-OBS-03](../srs.md#srs-nfr-obs-03)); ручні дії оператора і SQL-сценарії — [[15-Регламент оператора]]
- Демонстрація і юзабіліті-тестування — локальне розгортання на ноутбуці автора з Mailpit для листів (рішення автора 25.11.2026, GAP-52)

## Що свідомо НЕ додається (щоб не роздувати обсяг)

- Kubernetes — для одного backend-сервісу без масштабування це надмірно
- Мікросервісна архітектура — застосунок залишається монолітом (Node.js + Express), чергу використовуємо для асинхронності конкретних задач, а не як привід ділити на сервіси
- Observability-стек (Prometheus/Grafana) — можна згадати як "перспективу розвитку" в дипломній, не реалізовувати

## Пов'язано

- [[09-Технічний стек]]
- [[08-Сценарний тренажер]]
- [[00-Project Charter]]
