# ADR-003. Структура репозиторію та інструменти розробки backend

**Status:** Approved
**Date:** 07.12.2026
**Автор рішення:** MarcoGr11
**Пов'язані артефакти:** [ADR-002](0002-modular-monolith.md), [2_design.md](../2_design.md) — підрозділи 2.3, 2.4; [3_implementation.md](../3_implementation.md) — підрозділ 3.2; [14-DevOps](../engineering/14-DevOps%20%28Docker,%20CI-CD,%20Queue%29.md)

## Context

ADR-002 визначив модульний моноліт за Ports and Adapters з двома процесами з однієї кодової бази. Перед реалізацією функцій потрібен каркас, у якому розміщення файлів відтворює шари і модулі з рис. 2.3 і 2.4, а правила ADR-002 перевіряються автоматично. Обмеження: один розробник; сервер на JavaScript (ADR-001); мобільний застосунок розробляється окремо і на каркас backend не впливає; справжній Claude API у розробці й тестах не викликається.

## Alternatives

### 1. TypeScript з етапом збірки

Статичні типи для контрактів портів. Недолік: етап транспіляції в розробці, тестах і образі контейнера; код, що виконується, відрізняється від коду в репозиторії.

### 2. JavaScript (ESM) з JSDoc і перевіркою `tsc --checkJs`

Код виконується без збірки; JSDoc-типи портів і адаптерів перевіряє компілятор TypeScript у режимі `noEmit`. Недолік: синтаксис типів JSDoc багатослівніший за TypeScript.

### 3. JavaScript без перевірки типів

Найменше інструментів. Недолік: невідповідність адаптера контракту порту виявляють лише тести (ADR-002, наслідок «Відсутність статичних типів»).

## Decision

1. **Структура.** npm workspaces: корінь репозиторію містить спільні інструменти (ESLint, Prettier, commitlint, Vitest, dependency-cruiser), backend — робочий простір `src/backend`. Каталоги `src/backend/src` відповідають шарам ADR-002: `inbound` (http, socket, queue), `core` (`modules/<модуль>`, `ports`, `domain`, `errors`), `outbound` (db, llm, mail, pdf, queue, storage), `composition` (корені композиції `api.js` і `worker.js`, фабрика `createCore()`, скрипти міграцій і демонстраційних даних), `config` (змінні середовища і журнал).
2. **Мова і середовище.** Node.js 24 LTS, ESM, JavaScript з JSDoc; TypeScript 6.0.3 лише для перевірки типів (`checkJs`, `noEmit`); ESLint 10.16.0 і Prettier.
3. **Тести.** Vitest з трьома проєктами: `unit` (Core і адаптери з підробками портів), `contract` (кожна відповідь перевіряється ajv за `docs/api/openapi.yaml`), `integration` (PostgreSQL і Redis, ролі `recall_migrator`, `recall_app`, `recall_worker`). HTTP — supertest; Claude API — nock або StubLlmClient; файл налаштувань тестів забороняє мережеві з'єднання, крім localhost.
4. **Контроль правил ADR-002.** dependency-cruiser перевіряє правило залежностей шарів і межі модулів; commitlint — формат Conventional Commits і відсутність рядків співавторства.
5. **Контейнер.** Один образ `src/backend/Dockerfile` для Backend API, Generation Worker і сервісу `migrate`; процес обирає команда контейнера.

## Consequences

### Позитивні

- Код у репозиторії й образі однаковий, етапу збірки немає.
- Контракти портів перевіряє компілятор, а межі модулів — dependency-cruiser.
- Розбіжність реалізації з `openapi.yaml` виявляють контрактні тести до злиття.

### Негативні

- Типи JSDoc багатослівніші за синтаксис TypeScript.
- Для React Native лишається Jest, тому в репозиторії два фреймворки тестів.
