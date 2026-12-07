# Правила внеску

## Гілки і Pull Request

- Кожна задача — окрема гілка від `main`: `feature/…`, `fix/…`, `docs/…`, `chore/…`.
- Прямих комітів у `main` немає; зміни потрапляють через Pull Request після зеленого CI і рішення автора.
- `push --force` і `reset --hard` на спільних гілках не застосовуються.

## Повідомлення комітів

Формат — [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `ci:`, `chore:`, `refactor:`, `test:`; англійською, у наказовому способі, без крапки в кінці. Хук `commit-msg` (husky + commitlint, `commitlint.config.js`) відхиляє повідомлення з рядками співавторства і службовими підписами інструментів генерації.

## Перевірки перед Pull Request

Хук `pre-commit` запускає ESLint і Prettier для змінених файлів (lint-staged). Повний набір, що виконує CI:

```bash
npm run lint
npm run typecheck
npm run depcruise
npm run openapi:lint
npm run test:unit
npm run test:contract
npm run test:integration
```

Інтеграційні тести потребують PostgreSQL і Redis: `docker compose up -d postgres redis`. Тести не звертаються до зовнішньої мережі: nock блокує всі з'єднання, крім localhost, а Claude API замінено заглушкою.

Документація (`docs/`): `npx markdownlint-cli2@0.24.2 "docs/**/*.md"` і `vale docs/` — 0 помилок.

## Синхронізація документації

Зміна поведінки, API, схеми даних чи архітектури в тому ж Pull Request оновлює документи, де її описано: `docs/srs.md`, `docs/2_design.md`, `docs/api/openapi.yaml`, `docs/adr/`, `docs/engineering/`, `README.md`. Зміна ухваленого рішення — запис у `docs/engineering/13-TBD відкриті питання.md` і новий ADR.

## Секрети

Секрети передаються лише змінними середовища або Docker secrets. У репозиторії — тільки `.env.example` без робочих значень; `.env` і `secrets/` внесено до `.gitignore`. CI перевіряє історію комітів gitleaks.
