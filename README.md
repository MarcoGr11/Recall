# Recall

Recall — мобільна клієнт-серверна платформа адаптивної підготовки студентів ІТ-спеціальностей до контрольних заходів з кількох дисциплін: сервер планує інтервальне повторення за алгоритмом SM-2 з пріоритетом найближчого контрольного заходу, генерує тестові питання за лекційними PDF через Claude API з обов'язковою модерацією викладачем і показує викладачу засвоєння групи в реальному часі. Кваліфікаційний проєкт (ЧНУ, спеціальність F2 — Інженерія програмного забезпечення); етап проєктування завершено, триває реалізація MVP: готові автентифікація і профіль, курси, коди запрошення і учасники, теми, контрольні заходи і питання вручну, спроби практики з оновленням SM-2, план на день зі спробою daily_plan і прогрес студента, лекційні PDF, генерація питань за лекцією з модерацією чернеток, моніторинг групи в реальному часі і теплова карта, пробний тест за зразком контрольного заходу з антисписуванням, видалення облікового запису з псевдонімізацією і зовнішня перевірка доступності ([3_implementation.md](docs/3_implementation.md)); 501 повертають лише копіювання курсу, імпорт питань і повідомлення про помилки в питаннях (вимоги Should).

[![CI](https://github.com/MarcoGr11/Recall/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MarcoGr11/Recall/actions/workflows/ci.yml)
[![Docs Quality Gate](https://github.com/MarcoGr11/Recall/actions/workflows/docs-linter.yml/badge.svg?branch=main)](https://github.com/MarcoGr11/Recall/actions/workflows/docs-linter.yml)

## Архітектура (C4 Level 2)

Модульний моноліт ([ADR-002](docs/adr/0002-modular-monolith.md)): Backend API і Generation Worker — одна кодова база з двома точками входу. Спрощена схема; повна з протоколами і мережами — рис. 2.2 у [2_design.md](docs/2_design.md), п. 2.2.2.

```mermaid
flowchart LR
    users["<b>Студент, викладач</b><br/>[Person]"]
    mobile["<b>Mobile App</b><br/>[React Native, Expo]"]
    proxy["<b>Reverse Proxy</b><br/>[Caddy, лише 443]"]
    api["<b>Backend API</b><br/>[Node.js 24, Express, Socket.io]"]
    worker["<b>Generation Worker</b><br/>[Node.js 24, BullMQ]"]
    db[("<b>PostgreSQL 16</b>")]
    redis[("<b>Redis 7</b><br/>черга, ліміти")]
    files[("<b>File Storage</b><br/>PDF")]
    claude["<b>Claude API</b><br/>[External]"]
    smtp["<b>SMTP</b><br/>[External]"]

    users --> mobile
    mobile -- "REST, WSS" --> proxy --> api
    api --> db
    api --> redis
    api --> files
    api -- "листи" --> smtp
    worker --> redis
    worker --> db
    worker --> files
    worker -- "генерація питань" --> claude
```

## Швидкий старт

Потрібні Node.js 24 і Docker. Значення `.env.example` придатні для розробки; Claude API замінено заглушкою.

```bash
npm ci
cp .env.example .env
docker compose up --build
```

Сервіс `migrate` застосовує міграції і заповнює демонстраційні дані; повторний запуск даних не дублює.

| Сервіс | Адреса |
| --- | --- |
| Backend API | `http://localhost:3000/api/v1`, перевірка — `GET /health` |
| Документація API (Swagger UI) | `http://localhost:3000/api/docs` |
| Mailpit (листи) | `http://localhost:8025` |
| PostgreSQL | `localhost:5433` |
| Redis | `localhost:6379` |

Моніторинг групи наживо на запущеному стенді: `npm run demo:monitor` — teacher1 із seed входить у кімнату курсу «Бази даних (демо)» через Socket.io, student1 відповідає через REST.
У консолі з'являються події `attempt.started`, `attempt.answered` і `attempt.finished`, тобто те, що бачить панель викладача.
Скрипт використовує лише облікові записи seed і константу розробки JWT, яка діє, коли `JWT_SECRET` у `.env` порожній; у production Backend API її відхиляє.

Перевірки (інтеграційні тести використовують PostgreSQL і Redis із запущеного `docker compose`):

```bash
npm run lint && npm run typecheck && npm run depcruise
npm test
npx markdownlint-cli2@0.24.2 && vale docs README.md
```

Production-стек: `docker compose -f docker/docker-compose.prod.yml --env-file .env.prod up -d --build` ([14-DevOps](docs/engineering/14-DevOps%20%28Docker,%20CI-CD,%20Queue%29.md)).

## Структура репозиторію

```text
Recall/
├── .github/            # CI (ci.yml), Docs Quality Gate (docs-linter.yml), Dependabot
├── .husky/             # git-хуки: lint-staged, commitlint
├── .vale/              # стильові правила Vale для української документації
├── docker/             # production-стек docker-compose.prod.yml, конфігурації Caddy, PostgreSQL, Redis, Backup Job
├── docs/               # пояснювальна записка, srs.md, adr/, api/openapi.yaml, нотатки engineering/
├── src/                # backend/ — Backend API і Generation Worker (npm workspace); frontend/ — мобільний застосунок
├── docker-compose.yml  # середовище розробки
├── package.json        # скрипти, workspaces, конфігурації Prettier і lint-staged
└── CLAUDE.md, CONTRIBUTING.md  # правила роботи з репозиторієм і внеску
```

Обґрунтування структури — [ADR-003](docs/adr/0003-repository-structure-and-tooling.md); конфігурації лінтерів у корені: `eslint.config.js`, `commitlint.config.js`, `.markdownlint-cli2.jsonc`, `.vale.ini`, `.editorconfig`.

## Документація

- [docs/README.md](docs/README.md) — навігація пояснювальною запискою і відповідність лабораторних робіт підрозділам
- [docs/srs.md](docs/srs.md) — специфікація вимог за ISO/IEC/IEEE 29148 (Додаток А)
- [docs/2_design.md](docs/2_design.md) — Розділ 2. Обґрунтування архітектурних рішень та проєктування системи
- [docs/3_implementation.md](docs/3_implementation.md) — Розділ 3. Програмна реалізація та тестування
- [docs/api/openapi.yaml](docs/api/openapi.yaml) — контракт REST API (OpenAPI 3.0.3, підрозділ 2.5)
- [docs/adr/](docs/adr/) — архітектурні рішення
- [docs/proposal.md](docs/proposal.md) — пропозиція теми
- [docs/5_references.md](docs/5_references.md) — список використаних джерел (ДСТУ 8302:2015)
- [CONTRIBUTING.md](CONTRIBUTING.md) — гілки, повідомлення комітів, перевірки перед Pull Request
- Зведений документ Розділів 1–2 (Google Docs): [F2_Diploma_Chapters1-2_Бабин](https://docs.google.com/document/d/1kLpzdrHnIufA5V_VBXau9-CJ9mRlKUySJoB9tkEq4zQ/edit?tab=t.0#heading=h.uani66ddjo0l)
