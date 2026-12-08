# Recall

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-24_LTS-339933?logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white" alt="Express" />
  <img src="https://img.shields.io/badge/React_Native-Expo-61DAFB?logo=react&logoColor=black" alt="React Native" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white" alt="Redis" />
  <img src="https://img.shields.io/badge/Socket.IO-4-010101?logo=socketdotio&logoColor=white" alt="Socket.IO" />
  <img src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/CI-GitHub_Actions-2088FF?logo=githubactions&logoColor=white" alt="GitHub Actions" />
</p>

<p align="center">
  <b>Платформа адаптивної підготовки студентів ІТ-спеціальностей до екзаменаційної сесії</b><br/>
  з пріоритизацією повторення за датами контрольних заходів
</p>

---

Кваліфікаційний проєкт, спеціальність F2 — Інженерія програмного забезпечення.

## Документація

- [docs/README.md](docs/README.md) — навігація пояснювальною запискою і відповідність лабораторних робіт підрозділам
- [docs/srs.md](docs/srs.md) — специфікація вимог за ISO/IEC/IEEE 29148 (Додаток А)
- [docs/2_design.md](docs/2_design.md) — Розділ 2. Обґрунтування архітектурних рішень та проєктування системи
- [docs/api/openapi.yaml](docs/api/openapi.yaml) — контракт REST API (OpenAPI 3.0.3, підрозділ 2.5)
- [docs/5_references.md](docs/5_references.md) — список використаних джерел (ДСТУ 8302:2015)
- Зведений документ Розділів 1–2 (Google Docs): [F2_Diploma_Chapters1-2_Бабин](https://docs.google.com/document/d/1kLpzdrHnIufA5V_VBXau9-CJ9mRlKUySJoB9tkEq4zQ/edit?tab=t.0#heading=h.uani66ddjo0l)

Документацію на кожному Pull Request перевіряє Docs Quality Gate ([.github/workflows/docs-linter.yml](.github/workflows/docs-linter.yml)): markdownlint і Vale. Локальна перевірка:

```bash
npx markdownlint-cli2@0.24.2
vale docs README.md
```

## Призначення

Recall — кросплатформна клієнт-серверна система адаптивної підготовки студентів ІТ-спеціальностей до екзаменаційної сесії з кількох дисциплін. Система поєднує тестування, серверне планування інтервального повторення за алгоритмом SM-2, асинхронну генерацію тестових завдань великою мовною моделлю з модерацією викладачем, пробні тести до контрольних заходів і моніторинг засвоєння групою в реальному часі.

## Функції MVP

| Функція | Опис |
| --- | --- |
| Рольова модель | Ролі owner, co-instructor і student окремо в кожному курсі; приєднання за кодом запрошення |
| Курси і контрольні заходи | Теми курсу; контрольні заходи типів current, module, credit, exam з датою і переліком тем |
| Тестування | Рандомізований порядок питань і варіантів, серверний таймер, оцінка лише на сервері |
| Планування повторень | SM-2 на сервері; персональний план на день до 30 питань з пріоритизацією за найближчим контрольним заходом |
| Генерація контенту | Генерація тестів за лекційним PDF через Claude API у черзі BullMQ; обов'язкова модерація викладачем |
| Пробний тест | Тренувальні питання за закритим зразком тесту контрольного заходу без копіювання оригіналів |
| Антисписування | Фіксація виходів із застосунку і знімків екрана, блокування копіювання тексту під час тесту |
| Моніторинг | Панель моніторингу групи в реальному часі (Socket.io) і теплова карта засвоєння «студент × тема» |
| Питання вручну | Створення питань викладачем без генерації, одразу схвалених; імпорт CSV/JSON — Should |
| Режим підтримки | Повторення тем завершених курсів окремою квотою плану на день |
| Прогрес студента | Власний прогрес за темами, практика за темою і дерево знань (гілки — активні курси, стовбур — завершені) |

Поза межами MVP: сценарний тренажер прийняття рішень, модуль базових інженерних навичок із серією днів практики (замінено рішенням автора 25.11.2026 режимом підтримки завершених курсів), review-зарахування, кільця семестрів у дереві знань, серверні push-сповіщення, офлайн-режим, інтеграція LTI 1.3, ручна верифікація на iOS (повний перелік — [srs.md](docs/srs.md), розділ 1.2).

## Стек

| Категорія | Технології |
| --- | --- |
| **Backend** | Node.js 24 LTS (ESM, JSDoc + `tsc`) · Express 5 · Socket.IO · JWT · zod · pino |
| **БД / черги** | PostgreSQL 16 (Kysely) · Redis 7 · BullMQ |
| **Frontend** | React Native (Expo) |
| **Інтеграції** | Claude API (Claude Haiku 5.5) — генерація тестів за лекціями і тренувальних питань за зразками |
| **Тестування** | Vitest · supertest · nock (заглушка Claude API) · ajv (контракт OpenAPI) |
| **Інфраструктура** | Docker · Docker Compose · Caddy · GitHub Actions (CI: лінт, тести, npm audit, gitleaks, Trivy, SBOM) |

## Структура репозиторію

```text
Recall/
├── src/
│   ├── backend/            # Backend API і Generation Worker (npm workspace)
│   │   ├── src/
│   │   │   ├── inbound/    # HTTP (Express), Socket.io, обробники черг
│   │   │   ├── core/       # модулі предметної області, порти, доменна логіка
│   │   │   ├── outbound/   # адаптери: PostgreSQL, Redis/BullMQ, Claude API, SMTP, PDF, файли
│   │   │   ├── composition/ # корені композиції api.js і worker.js, міграції, seed
│   │   │   └── config/     # змінні середовища, журнал
│   │   ├── scripts/        # звірка схеми БД з документацією
│   │   ├── tests/          # unit, contract, integration
│   │   └── Dockerfile
│   └── frontend/           # мобільний застосунок (React Native, Expo)
├── docker/                 # init-скрипт PostgreSQL, Caddy, Redis, Backup Job
├── docker-compose.yml      # середовище розробки
├── docker-compose.prod.yml # production-стек
└── docs/                   # пояснювальна записка, srs.md, adr/, api/
```

Обґрунтування структури — [ADR-003](docs/adr/0003-repository-structure-and-tooling.md); правила внеску — [CONTRIBUTING.md](CONTRIBUTING.md).

## Запуск локально

Потрібні Node.js 24 і Docker. Змінні `.env.example` мають значення за замовчуванням для середовища розробки; Claude API замінено заглушкою.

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

Тести і перевірки:

```bash
npm run lint && npm run typecheck && npm run depcruise
npm test
```

Інтеграційні тести використовують PostgreSQL і Redis із запущеного `docker compose`.

## Статус проєкту

Етап проєктування завершено (Розділ 2, підрозділи 2.1–2.9): архітектурний стиль, модель C4, контур безпеки, контракт API, сценарії використання, модель даних і алгоритми; розробка MVP — грудень 2026 – лютий 2027. Реалізовано каркас backend: схема БД, ролі PostgreSQL, контейнери, CI і тести; реалізовано зріз 1 «Автентифікація і профіль» (реєстрація, підтвердження пошти, вхід, оновлення токенів, вихід, відновлення пароля, профіль і прийняття умов) і зріз 2 «Курси, коди запрошення і учасники» (курси, коди запрошення, приєднання, учасники, виключення і вихід, передача власності — [3_implementation.md](docs/3_implementation.md)); решта endpoint повертають 501 до реалізації відповідних функцій. Пропозиція теми — [docs/proposal.md](docs/proposal.md).
