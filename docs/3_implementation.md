# РОЗДІЛ 3. ПРОГРАМНА РЕАЛІЗАЦІЯ ТА ТЕСТУВАННЯ

Порядок реалізації (черги 1–3, [16-Календарний план](16-Календарний%20план.md)): спочатку мінімально захищуваний набір, далі решта вимог Must, вимоги Should — наприкінці. Склад черг наведено в табл. 3.1.

Таблиця 3.1 – Черги реалізації MVP

| Черга | Склад | Вимоги |
| --- | --- | --- |
| 1. Мінімально захищуваний набір | Цільовий `docker-compose.yml`, міграції, CI; автентифікація; курси і коди запрошення; теми і контрольні заходи; ручні питання (R1); генерація за лекцією з модерацією і масовим схваленням; спроби з SM-2 і планом на день (виправлення GAP-19…GAP-24); моніторинг зі знімком стану; теплова карта; пробний тест у спрощеній формі; антисписування Android для mock_test; список прогресу студента; базова верифікація | SRS-FUN-01…22, 24…47, 50…56, 60, 71, 72 (Must) |
| 2. Решта Must | Режим підтримки завершених курсів (R2); практика за темою; дерево знань (R4); перегляд відповідей після спроби; життєвий цикл питань, тем, заходів і курсу, передача власності, виключення учасника; агрегат антисписування для daily_plan і practice; результати пробного тесту групи; генерація за зразком партіями; перелік задач генерації; `X-App-Version`; прийняття умов; cron-перевірка доступності; доступність; повна верифікація VER-01…27 | SRS-FUN-58, 59, 61…68, 70, 73, 76, 81, 82; SRS-NFR-OBS-03 |
| 3. Should | Локальні нагадування; імпорт питань CSV/JSON; копіювання курсу на новий навчальний рік (GAP-16); SonarQube і SBOM; експорт теплової карти CSV; стан бюджету генерації; повідомлення про помилку в питанні; попередження про дублікати; самостійний вихід з курсу; видалення облікового запису і строк зберігання подій | SRS-FUN-48, 49, 57, 69, 74, 75, 77…80; SRS-NFR-SEC-10, SEC-11 |

## 3.1 Реалізація інтерфейсу користувача

## 3.2 Розгортання системи

Першим кроком черги 1 реалізовано каркас серверної частини: структуру репозиторію, схему даних, контейнери і конвеєр CI. Бізнес-логіки каркас не містить: усі 69 операцій `docs/api/openapi.yaml` змонтовано з перевіркою автентифікації, ролі і формату помилок, а обробники функцій повертають 501 `not-implemented` до реалізації відповідних вимог. Структура і вибір інструментів обґрунтовані в [ADR-003](adr/0003-repository-structure-and-tooling.md).

**Структура коду.** Каталоги `src/backend/src` повторюють шари рис. 2.3: `inbound` (маршрути Express, Socket.io, обробники черг), `core` (вісім модулів ADR-002 і порти), `outbound` (адаптери PostgreSQL, BullMQ, Claude API, SMTP, pdfjs-dist, файлового сховища), `composition` (корені композиції `api.js` і `worker.js`, фабрика `createCore()`). Правило залежностей шарів і межі модулів перевіряє dependency-cruiser.

**Схема даних.** Дві міграції Kysely створюють 26 таблиць і 14 ENUM підрозділу 2.7 та права ролей: `recall_migrator` — власник схеми, `recall_app` — DML для Backend API (`audit_log` — лише INSERT і SELECT), `recall_worker` — лише таблиці, які змінює Generation Worker. Скрипт `npm run db:verify` звіряє схему БД з таблицями 2.29–2.31 і ERD: 0 розбіжностей. Демонстраційні дані (seed) завантажуються лише поза production і не дублюються під час повторного запуску.

**Контейнери.** Один образ `node:24-alpine` (непривілейований користувач, без npm у фінальному шарі) запускає сервіси `migrate`, `api` і `worker`. Склад середовищ наведено в табл. 3.2.

Таблиця 3.2 – Середовища Docker Compose

| Параметр | Розробка (`docker-compose.yml`) | Production (`docker/docker-compose.prod.yml`) |
| --- | --- | --- |
| Сервіси | postgres, redis, mailpit, migrate, api, worker | caddy, postgres, redis, migrate, api, worker, backup |
| Опубліковані порти | лише 127.0.0.1: 3000, 5433, 6379, 8025 | лише 443 (Caddy, TLS 1.2+, ACME TLS-ALPN-01) |
| Автентифікація PostgreSQL | trust, ролі без паролів | SCRAM-SHA-256, паролі — Docker secrets |
| Пошта | Mailpit, STARTTLS із самопідписаним сертифікатом | SMTP-провайдер, `requireTLS` |
| Claude API | заглушка StubLlmClient | AnthropicLlmClient з BudgetGuard |
| Захист контейнерів | — | `read_only`, `cap_drop: ALL`, `no-new-privileges`, ліміти CPU, пам'яті і процесів, образи за digest |

**Тести.** Vitest виконує три рівні: модульні (Core, конфігурація, адаптер Claude API з nock), контрактні (відповідь кожної з 69 операцій перевіряється ajv за схемою OpenAPI) та інтеграційні (міграції вперед і назад, привілеї трьох ролей, ідемпотентність seed і заборона seed у production). Зовнішня мережа в тестах заблокована.

**CI.** Конвеєр GitHub Actions на кожен Pull Request виконує лінт, перевірку типів і залежностей, Redocly lint, `npm audit`, три рівні тестів (інтеграційні — з парольною автентифікацією PostgreSQL), gitleaks, збірку образу, Trivy і формування SBOM CycloneDX; Quality Gate SonarQube Cloud вмикається після додавання токена. Деталі — [14-DevOps](engineering/14-DevOps%20%28Docker,%20CI-CD,%20Queue%29.md).

### 3.2.1 Зріз 1: автентифікація і профіль

Реалізовано 10 операцій тегу Auth і профілю: `registerUser`, `verifyEmail`, `resendVerificationEmail`, `login`, `refreshTokens`, `logout`, `requestPasswordReset`, `confirmPasswordReset`, `getMyProfile`, `acceptTerms` ([SRS-FUN-01](srs.md#srs-fun-01), [SRS-FUN-02](srs.md#srs-fun-02), [SRS-FUN-53](srs.md#srs-fun-53), [SRS-FUN-55](srs.md#srs-fun-55), [SRS-FUN-82](srs.md#srs-fun-82), [SRS-NFR-SEC-01](srs.md#srs-nfr-sec-01)…[SRS-NFR-SEC-03](srs.md#srs-nfr-sec-03), [SRS-NFR-SEC-08](srs.md#srs-nfr-sec-08)). Видалення облікового запису ([SRS-FUN-48](srs.md#srs-fun-48)) до зрізу не входить. Склад реалізації за шарами наведено в табл. 3.3.

Таблиця 3.3 – Реалізація зрізу 1 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | AuthController (`routes/auth.js`) | Схеми zod `.strict()` за контрактом, довжина пароля в символах після NFKC, відповіді 200, 202, 204 і вихідні DTO |
| Inbound | IpRateLimiter | Ліміти за поштовою адресою (ключ — SHA-256 адреси) і невдалих входів (рахуються лише відповіді 401) |
| Inbound | JwtAuthMiddleware | Видача access-токена `createTokenIssuer` з тими самими секретом, `kid`, `iss` і `aud`, що й перевірка |
| Core | AuthService, `passwords.js` | Реєстрація без розкриття існування адреси, одноразові токени, ротація refresh-токенів з reuse detection, Argon2id `node:crypto` із семафором 4/50, перелік поширених паролів, умови використання |
| Outbound | PgUserRepository, PgRefreshTokenRepository, PgEmailTokenRepository, PgAuditLogRepository | Явний перелік полів, `SELECT … FOR UPDATE` для токенів, `ON CONFLICT DO NOTHING` для реєстрації, лише користувачі з `deleted_at IS NULL` |

Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 07.12.2026) і в підрозділі 2.4 [2_design.md](2_design.md).

**Перевірка зрізу.** Тести зрізу покривають три рівні:

- модульні: правила пароля, формат PHC і повторне хешування, семафор Argon2id, доменна логіка AuthService на підробках портів;
- контрактні: для кожної з 10 операцій — успішна відповідь і кожен оголошений у контракті код помилки (400, 401, 403, 413, 415, 422, 426, 429, 500, 503) з перевіркою тіла схемою OpenAPI; ліміти невдалих входів, реєстрації і листів за адресою;
- інтеграційні на PostgreSQL (роль `recall_app`) і Redis: повний сценарій «реєстрація → лист → підтвердження → вхід → профіль», ротація і повторне використання refresh-токена з відкликанням сімейства і записом `token_reuse`, два паралельні оновлення одним токеном (один успіх, одна відмова, без другої гілки), одноразовість і строк дії токенів, відкликання сесій після скидання пароля і запис `password_reset`, повторне хешування застарілих параметрів, видалений обліковий запис → 401.

Сценарій також перевірено вручну через Swagger UI і Mailpit на контейнерах `docker compose`: листи надходять у Mailpit, журнал api не містить поштових адрес і токенів.

### 3.2.2 Зріз 2: курси, коди запрошення і учасники

Реалізовано 13 операцій тегу Courses: `joinCourse`, `leaveCourse`, `listMyCourses`, `createCourse`, `getCourse`, `updateCourse`, `deleteCourse`, `transferOwnership`, `listMembers`, `removeMember`, `listInviteCodes`, `createInviteCode`, `revokeInviteCode` ([SRS-FUN-03](srs.md#srs-fun-03)…[SRS-FUN-07](srs.md#srs-fun-07), [SRS-FUN-12](srs.md#srs-fun-12), [SRS-FUN-58](srs.md#srs-fun-58), [SRS-FUN-65](srs.md#srs-fun-65)…[SRS-FUN-67](srs.md#srs-fun-67), [SRS-FUN-69](srs.md#srs-fun-69), [SRS-FUN-76](srs.md#srs-fun-76), [SRS-NFR-SEC-05](srs.md#srs-nfr-sec-05), [SRS-NFR-SEC-08](srs.md#srs-nfr-sec-08)). Копіювання курсу ([SRS-FUN-80](srs.md#srs-fun-80)) реалізується разом із питаннями. Перед зрізом модуль identity і репозиторії розділено на окремі файли без зміни поведінки. Склад реалізації за шарами наведено в табл. 3.4.

Таблиця 3.4 – Реалізація зрізу 2 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | CourseController (`routes/course.js`) | Схеми zod `.strict()` за контрактом, пагінація `page` і `limit`, `Location` створеного курсу |
| Inbound | CourseRoleGuard | Не учасник курсу → 403, курс не існує або видалений → 404 |
| Inbound | UserRateLimiter | Невдалі приєднання за кодом (422): 10/год на користувача і 50/год на IP |
| Inbound | `socket/courseRooms.js` | Порт ICourseRooms: після видалення курсу і виключення учасника з'єднання залишають кімнату курсу |
| Core | CourseService, InvitationService, AccessPolicyService, ContentAuditLog | Один owner на курс, 409 для виходу і виключення owner, передача власності після повторної автентифікації, коди запрошення (8 символів, строк дії, одноразовий код co_instructor), завершеність курсу за датою Europe/Kyiv, журнал дій |
| Outbound | PgCourseRepository, PgAttemptRepository | Блокування рядка курсу і коду (`SELECT … FOR UPDATE`), читання лише невидалених курсів, переведення незавершених спроб з питаннями курсу в expired |

Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 07.12.2026).

**Перевірка зрізу.** Тести зрізу покривають три рівні:

- модульні: правила кодів запрошення і завершеності курсу (межа доби за Europe/Kyiv), інваріанти одного owner, порядок кроків транзакцій видалення курсу і виключення учасника на підробках портів;
- контрактні: для кожної з 13 операцій — успішна відповідь і кожен оголошений у контракті код помилки (400, 401, 403, 404, 409, 413, 415, 422, 426, 429, 500, 503) з перевіркою тіла схемою OpenAPI; 403 для co_instructor в операціях owner; ліміти невдалих приєднань;
- інтеграційні на PostgreSQL (роль `recall_app`) і Redis: сценарій «викладач створює курс і код → студент приєднується», чотири паралельні приєднання за одноразовим кодом co_instructor (один успіх), передача власності, каскади видалення курсу і виключення учасника (спроби → expired, спроби інших курсів і користувачів без змін), завершеність курсу на даних фабрики контрольних заходів, записи журналу дій.

### 3.2.3 Зріз 3: теми, контрольні заходи і питання вручну

Реалізовано 7 операцій тегу Content — `listTopics`, `createTopic`, `updateTopic`, `listControlEvents`, `createControlEvent`, `updateControlEvent`, `deleteControlEvent` — і 4 операції тегу Moderation — `listQuestions`, `createQuestion`, `updateQuestion`, `retireQuestion` ([SRS-FUN-07](srs.md#srs-fun-07), [SRS-FUN-08](srs.md#srs-fun-08), [SRS-FUN-12](srs.md#srs-fun-12), [SRS-FUN-14](srs.md#srs-fun-14), [SRS-FUN-28](srs.md#srs-fun-28), [SRS-FUN-33](srs.md#srs-fun-33), [SRS-FUN-36](srs.md#srs-fun-36), [SRS-FUN-56](srs.md#srs-fun-56), [SRS-FUN-63](srs.md#srs-fun-63), [SRS-FUN-64](srs.md#srs-fun-64), [SRS-FUN-78](srs.md#srs-fun-78)). Лекційні матеріали, зразки тестів, генерація, модерація чернеток, імпорт і копіювання курсу до зрізу не входять. Склад реалізації за шарами наведено в табл. 3.5.

Таблиця 3.5 – Реалізація зрізу 3 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | CourseController, ModerationController (`routes/course.js`, `routes/moderation.js`) | Схеми zod за контрактом; правило «single — рівно один правильний варіант, multi — щонайменше один» у схемі DTO (400 з `errors[].pointer`); фільтри `includeArchived`, `status`, `topicId`, `generationJobId` |
| Core | CourseService | Теми з позиціями 1…n без пропусків і архівацією, контрольні заходи з темами M:N, видалення заходу лише без зразків, пробного тесту і спроб (409 `has-dependencies`), журнал дій |
| Core | ModerationService, JaccardFilter | Ручне питання одразу approved з автором як approved_by; редагування чернетки і текстових полів схваленого питання з version + 1; вилучення з `voidAnswers`; заміна через `replacesQuestionId`; попередження про дублікати (J ≥ 0,8); новий тип помилки `invalid-reference` (422) |
| Outbound | PgCourseRepository, PgQuestionWriteRepository, PgQuestionReadRepository | Переупорядкування тем двома запитами (UNIQUE (course_id, position) не відкладене); блокування питання `SELECT … FOR UPDATE`; читання для студента без `is_correct` з резервом питань зразка до дати заходу включно |

Репозиторії питань розділено на окремі файли (`questionsRead.js`, `questionsWrite.js`), спільний набір контрактних перевірок зрізу винесено в `tests/helpers/slice.js`. Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 08.12.2026).

**Перевірка зрізу.** Тести зрізу покривають три рівні:

- модульні: коефіцієнт Жаккара (нормалізація, тексти з менше ніж трьох слів, поріг 0,8), правило правильних варіантів, межі редагування схваленого питання, порядок тем; інваріанти CourseService і ModerationService на підробках портів (версія, статуси, `voidAnswers`, записи журналу);
- контрактні: для кожної з 11 операцій — успішна відповідь і кожен оголошений код помилки з перевіркою тіла схемою OpenAPI (409 у `createTopic`, `updateTopic` оголошено без умови і в зрізі не виникає); 403 для student у змінах контенту і переліку питань;
- інтеграційні на PostgreSQL (роль `recall_app`) і Redis: вставка і переміщення тем, архівація і її скасування, тема в кількох заходах, 422 для теми іншого курсу і архівної теми, 409 за наявності зразка тесту або спроби пробного тесту, ручне питання і дублікат, редагування з конфліктом версії, вилучення з позначкою `voided` відповідей, створених фабрикою даних, заміна вилученого питання; репозиторій читання не повертає `is_correct` і не видає питання зразка до дати заходу включно.

### 3.2.4 Зріз 4: спроби тесту і SM-2

Реалізовано 5 операцій тегу Learning — `startAttempt` (режим practice), `getAttempt`, `submitAnswer`, `finishAttempt`, `recordAttemptEvents` — і 2 операції тегу Progress — `listMyAttempts`, `listMyTopics` (дані дерева знань [SRS-FUN-61](srs.md#srs-fun-61); [SRS-FUN-13](srs.md#srs-fun-13)…[SRS-FUN-17](srs.md#srs-fun-17), [SRS-FUN-19](srs.md#srs-fun-19), [SRS-FUN-37](srs.md#srs-fun-37)…[SRS-FUN-39](srs.md#srs-fun-39), [SRS-FUN-41](srs.md#srs-fun-41), [SRS-FUN-46](srs.md#srs-fun-46), [SRS-FUN-54](srs.md#srs-fun-54), [SRS-FUN-59](srs.md#srs-fun-59), [SRS-FUN-60](srs.md#srs-fun-60), [SRS-FUN-62](srs.md#srs-fun-62), [SRS-FUN-66](srs.md#srs-fun-66), [SRS-FUN-67](srs.md#srs-fun-67), [SRS-NFR-REL-01](srs.md#srs-nfr-rel-01)). Старт спроб daily_plan і mock_test повертає 501 до зрізів плану на день і пробного тесту; спільна механіка цих режимів (ліміт часу, завершення з оновленням SM-2, окремі події антисписування) реалізована і перевірена на спробах, створених фабрикою даних. Розсилку подій прогресу в кімнати курсу додає зріз моніторингу. Склад реалізації за шарами наведено в табл. 3.6.

Таблиця 3.6 – Реалізація зрізу 4 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | AttemptController, ProgressController, AntiCheatController (`routes/attempt.js`, `routes/progress.js`, `routes/antiCheat.js`) | Тіло `AttemptCreate` з дискримінатором `mode`, `AnswerSubmit` без повторів варіантів, `AttemptEventBatch` з `events` або `totals`; 201 із заголовком `Location` |
| Inbound | MaintenanceJobHandler | Щохвилинна задача завершує прострочені спроби і повертає `expiredAttemptIds` для JobEventsListener |
| Core | QualityScorer, SM2Scheduler, mastery (`core/domain`) | Чисті функції: q за табл. А.1 і таблицею малих n з цілочисловими межами; SM-2 з ініціалізацією (2,50; 0; 0), EF лише при q ≥ 3, межами EF ≥ 1,30 та інтервалу ≤ 365; mastery за останніми 10 відповідями |
| Core | TestDeliveryService | Практика за темою: роль student (403), тема курсу (404), архівна тема (422 `invalid-reference`), до 10 питань у порядку [SRS-FUN-59](srs.md#srs-fun-59), рандомізація питань і варіантів, `deadlineAt` = старт + min(2 хв × N, 60 хв), 409 `attempt-in-progress` з `attemptId` |
| Core | AttemptService | Фіксація відповіді за DF-02; алгоритм 2.8.1 для причин `user`, `timer` і `removal` в одній транзакції; збережений результат для повторного завершення; 503 з `Retry-After` за збою транзакції; події `attempt.answered` і `attempt.finished` у ProgressPublisher після COMMIT |
| Core | AntiCheatEventService, MasteryService | Події mock_test з дедуплікацією за `clientEventId` і перерахунком агрегату; накопичувальні `totals` daily_plan і practice (більше значення); прогрес за темами для дерева знань |
| Outbound | PgAttemptRepository, PgReviewStateRepository, PgAntiCheatEventRepository, PgQuestionReadRepository | Читання спроби лише з `user_id`; `INSERT … ON CONFLICT` за частковим індексом `attempts_one_in_progress_uq`; `SELECT … FOR UPDATE` спроби і станів тем у порядку `topic_id`; добір питань практики; засвоєння віконною функцією `row_number()` |

Міграція `2026120801_attempt_result` додає колонку `attempts.result` (jsonb): знімок результату без розбору питань, який записує алгоритм завершення. Розбір питань (`review`) формується під час читання з відповідей і варіантів, тому задача maintenance під роллю `recall_worker` не потребує доступу до `answer_options`, і права ролей не змінено. Виключення учасника і видалення курсу завершують спроби тим самим алгоритмом з причиною `removal`: результат зберігається, ReviewState не змінюється. Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 08.12.2026).

**Перевірка зрізу.** Тести зрізу покривають три рівні:

- модульні: тест-кейси VER-11 у формі таблиць «вхід → q → EF → інтервал» — С-1 (інтервали 1, 6, 17, 48, 140, 365, EF 2,60…3,10), С-2 (послідовність q = 2, 3, 4, 5), С-3 і межі p табл. А.1; еталонні EF для q = 0…5; нижня межа EF; mastery за вікном 10 відповідей;
- контрактні: для кожної з 7 операцій — успішна відповідь і кожен оголошений код помилки з перевіркою тіла схемою OpenAPI (403 у `getAttempt`, `submitAnswer`, `finishAttempt`, `recordAttemptEvents` оголошено без умови і в зрізі не виникає); тіла з невідповідним режимом, `Location`, результат mock_test без `review`;
- інтеграційні на PostgreSQL (ролі `recall_app` і `recall_worker`) і Redis: практика без ознаки правильності до завершення і з `correctOptionIds` після; добір питань практики; помилки фіксації відповіді (404, 409, 422, 400); оновлення ReviewState один раз на тему за добу; відкат усієї транзакції за збою після запису ReviewState (503); паралельне і повторне завершення з однаковою відповіддю; задача maintenance під роллю `recall_worker`; одночасний старт двох спроб; агрегати й події антисписування; виключення учасника зі збереженим результатом без зміни SM-2; прогрес за темами й історія спроб.

### 3.2.5 Зріз 5: план на день

Реалізовано операцію `getDailyPlan` тегу Learning і старт спроби `startAttempt` у режимі daily_plan; завершення, ліміт часу й оновлення SM-2 використовують механіку зрізу 4 ([SRS-FUN-20](srs.md#srs-fun-20), [SRS-FUN-21](srs.md#srs-fun-21), [SRS-FUN-36](srs.md#srs-fun-36), [SRS-FUN-50](srs.md#srs-fun-50), [SRS-FUN-58](srs.md#srs-fun-58)). Склад реалізації наведено в табл. 3.7.

Таблиця 3.7 – Реалізація зрізу 5 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | PlanController (`routes/plan.js`) | `GET /me/daily-plan`: стан `ready`, `completed` або `empty` з `reason` |
| Core | PlanAllocator (`core/domain/planAllocator.js`) | Чиста функція алгоритму 2.8.2 без БД і поточного часу (дата — параметр): відбір кандидатів з доступними питаннями до сортування, P := min(d_overdue, 10) + 10 / max(1, d_event), детермінований порядок за рівних P, ≤ 3 нові теми, списки active і maintenance з окремими лімітами, розподіл 3…8 питань пропорційно P (рівномірно при ΣP = 0) з перенесенням залишку лише в межах списку |
| Core | DailyPlanPrioritizer | Дата «сьогодні» за Europe/Kyiv, причина `no-courses`, стан `completed` після завершеної сьогодні спроби daily_plan, завантаження тем, станів SM-2, засвоєння і доступних питань для PlanAllocator |
| Core | TestDeliveryService | Старт daily_plan за планом, сформованим повторно: 422 `plan-empty` з `reason`, питання з голови впорядкованого переліку `Avail` кожної теми, рандомізація питань і варіантів, ліміт часу і 409 `attempt-in-progress` — як для practice |
| Outbound | PgAttemptRepository, PgQuestionReadRepository, PgCourseRepository | Теми студентських курсів з датами заходів теми і датою створення курсу; остання завершена спроба daily_plan; доступні питання всіх студентських курсів без питань цієї спроби і зарезервованих питань зразка, у порядку [SRS-FUN-59](srs.md#srs-fun-59) |

Демонстраційні дані seed містять прострочені стани SM-2 активного курсу, контрольний захід через 3 дні і стани тем завершеного курсу, тому план студента містить теми обох списків. Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 08.12.2026).

**Перевірка зрізу.** Тести зрізу покривають три рівні:

- модульні: тест-кейси VER-11 П-1 (і варіант із питаннями лише в А5–А8), П-2, П-3, П-4, П-6 і R2 у формі таблиць «вхід → вибрані теми → кількість питань»; граничні випадки — 0 кандидатів, лише підтримка, 40 кандидатів, пул менший за мінімум, ΣP = 0; порядок нових тем і детермінований порядок за рівних P;
- контрактні: `getDailyPlan` у станах `ready`, `completed` і `empty` з кожною причиною, тема списку `maintenance`; `startAttempt` у режимі daily_plan і 422 `plan-empty` з `reason`;
- інтеграційні на PostgreSQL і Redis: повний цикл «план → старт → відповіді → завершення → ReviewState (EF, інтервал, `next_review`) → `GET /me/topics` → стан `completed` того самого дня → наступного дня тема з інтервалом 6 зникає, а тема з інтервалом 1 повертається без питань учорашньої спроби»; причини `no-courses`, `no-questions` (чернетки і зарезервовані питання зразка), `all-done`; пріоритет питань з неправильною відповіддю; список підтримки поряд з активними темами (≤ 2 теми по 3 питання) і без них (увесь ліміт); план студента за даними seed.

### 3.2.6 Зріз 6: лекції, генерація питань і модерація

Реалізовано операції лекційних матеріалів тегу Content (`uploadLectureMaterial`, `listLectureMaterials`, `deleteLectureMaterial`), тегу Generation (`createGenerationJob`, `getGenerationJob`, `listGenerationJobs`, `getGenerationBudget`) і модерації чернеток (`approveQuestion`, `rejectQuestion`, `approveQuestions`); перелік і редагування чернеток використовують операції зрізу 3 ([SRS-FUN-09](srs.md#srs-fun-09), [SRS-FUN-12](srs.md#srs-fun-12), [SRS-FUN-22](srs.md#srs-fun-22), [SRS-FUN-24](srs.md#srs-fun-24)…[SRS-FUN-30](srs.md#srs-fun-30), [SRS-FUN-33](srs.md#srs-fun-33), [SRS-FUN-51](srs.md#srs-fun-51), [SRS-FUN-52](srs.md#srs-fun-52), [SRS-FUN-64](srs.md#srs-fun-64), [SRS-FUN-72](srs.md#srs-fun-72), [SRS-FUN-73](srs.md#srs-fun-73), [SRS-FUN-75](srs.md#srs-fun-75), [SRS-FUN-78](srs.md#srs-fun-78), [SRS-NFR-ASYNC-03](srs.md#srs-nfr-async-03), [SRS-NFR-COST-02](srs.md#srs-nfr-cost-02), [SRS-NFR-REL-02](srs.md#srs-nfr-rel-02)). Генерація за зразком (`type = mock_questions`) повертає 501 до зрізу 8. Склад реалізації наведено в табл. 3.8.

Таблиця 3.8 – Реалізація зрізу 6 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | CourseController, GenerationController, ModerationController | Multipart-завантаження PDF (ім'я файлу UTF-8), 202 з `Location` і обов'язковим заголовком `Idempotency-Key` (UUID), фільтр задач за статусом, масове схвалення ≤ 100 без повторів питань |
| Inbound | GenerationJobHandler, MaintenanceJobHandler, ProgressGateway | Результат обробки → повтор BullMQ із затримкою обробника або `UnrecoverableError` (dead); щохвилинна повторна постановка задач `queued`; події `generation.done` і `generation.dead` з `{ job }` у кімнату автора задачі |
| Core | GenerationJobService | Ключ клієнта, правило generation_no, серверний `idempotency_key`, запис `queued` до постановки в чергу; алгоритм 2.8.3: бюджет, вилучення тексту, промпт з розмежованим блоком і формулюваннями попередніх генерацій, класифікація помилок retry/dead, облік токенів і вартості кожного виклику, чернетки і стан `done` в одній транзакції |
| Core | BudgetGuard, ModerationService, CourseService | Резерв 0,024 USD на задачу під `pg_advisory_xact_lock`, стан бюджету; схвалення і відхилення лише чернетки (409 `question-not-draft`), масове схвалення атомарно, `duplicateOfId` у черзі модерації; перевірка PDF (текстовий шар, ≤ 60 сторінок, ≤ 40 000 токенів), архівна тема → 422 |
| Outbound | AnthropicLlmClient, StubLlmClient, RedisIdempotencyStore, BullMqJobQueue, LocalFileStorage | `LlmError` з `kind` і `retry-after`; заглушка з валідною відповіддю потрібного обсягу; ключ клієнта в Redis 24 год; стратегія backoff `generation`; SHA-256 вмісту файлу |
| Outbound | PgGenerationJobRepository, PgCourseRepository, PgQuestionWriteRepository | Сума вартості і резерву за добу одним запитом, блокування задачі для обробки, формулювання попередніх генерацій; лекційні матеріали; вставка чернеток з `ON CONFLICT (generation_job_id, position) DO NOTHING`, схвалення і відхилення з `version + 1` |

Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 11.12.2026).

**Перевірка зрізу.** Тести зрізу покривають три рівні; справжній Claude API не викликається:

- модульні: валідація відповіді моделі за JSON-схемою (обрізаний і невалідний JSON, порушення правил варіантів), промпт з розмежованим блоком, який неможливо закрити зсередини тексту лекції; BudgetGuard з резервом задач і квотою курсу; класифікація retry/dead для 400, 401, 403, 429 з `retry-after`, 5xx, тайм-ауту, мережевої помилки, порожнього джерела, вичерпаного бюджету і збою PostgreSQL; AnthropicLlmClient через nock (успіх, 429 з `retry-after`, 5xx, тайм-аут, обрізаний JSON);
- контрактні: кожна операція зрізу — успіх і кожен оголошений код помилки, multipart-завантаження (413, 415, 429), заголовок `Idempotency-Key`, 429 `budget-exceeded` з `Retry-After`;
- інтеграційні на PostgreSQL (ролі `recall_app` і `recall_worker`) і Redis: повний цикл «PDF → задача → Worker BullMQ зі StubLlmClient → чернетки → відхилення, схвалення, масове схвалення»; повторна генерація з формулюваннями попередньої; ідемпотентність, зокрема паралельні запити з одним ключем; конкурентний BudgetGuard (з 6 паралельних задач у черзі лише 2, покриті квотою); dead letter після трьох спроб, dead без повторів для 401, успіх другої спроби після невалідного JSON з обліком обох викликів.

### 3.2.7 Зріз 7: моніторинг групи і теплова карта

Реалізовано операції тегу Monitoring, крім результатів пробного тесту (зріз 8): теплову карту (`getHeatmap`), її експорт CSV (`exportHeatmap`, Should), знімок активних спроб (`listLiveAttempts`), підтвердження і відкликання засвоєння (`confirmMastery`, `revokeMastery`), а також події прогресу Socket.io в кімнатах курсів ([SRS-FUN-12](srs.md#srs-fun-12), [SRS-FUN-39](srs.md#srs-fun-39), [SRS-FUN-43](srs.md#srs-fun-43), [SRS-FUN-44](srs.md#srs-fun-44), [SRS-FUN-46](srs.md#srs-fun-46), [SRS-FUN-47](srs.md#srs-fun-47), [SRS-FUN-58](srs.md#srs-fun-58), [SRS-FUN-66](srs.md#srs-fun-66), [SRS-FUN-67](srs.md#srs-fun-67), [SRS-FUN-68](srs.md#srs-fun-68), [SRS-FUN-71](srs.md#srs-fun-71), [SRS-FUN-74](srs.md#srs-fun-74), [SRS-FUN-76](srs.md#srs-fun-76), [SRS-NFR-PERF-01](srs.md#srs-nfr-perf-01), [SRS-NFR-RT-01](srs.md#srs-nfr-rt-01)). Склад реалізації наведено в табл. 3.9.

Таблиця 3.9 – Реалізація зрізу 7 за шарами

| Шар | Компонент | Що реалізовано |
| --- | --- | --- |
| Inbound | MonitoringController | Теплова карта з пагінацією за студентами, CSV з BOM і захистом від CSV injection, знімок активних спроб, PUT підтвердження (201 — створено, 200 — уже було), DELETE відкликання (204) |
| Inbound | ProgressGateway | Події `attempt.started`, `attempt.answered`, `attempt.events`, `attempt.finished` у кімнати курсів після COMMIT через `setImmediate`; завершення за лімітом часу — з результату задачі maintenance; таймер до `exp` з `auth.expired`; ліміт 60 подій/хв і схема `course.join` |
| Core | MasteryService | Рядки теплової карти тією самою функцією засвоєння, що й `GET /me/topics`; підтвердження лише студента курсу і теми курсу, завершений курс → 409; записи `confirm` і `revoke` у журналі дій лише за зміни |
| Core | AntiCheatEventService, TestDeliveryService | Знімок активних спроб і стан спроби з курсами її питань для подій; подія `attempt.started` після COMMIT |
| Outbound | PgAttemptRepository | Теплова карта одним SQL-запитом (сторінка студентів, віконна функція останніх 10 відповідей, усі теми курсу, підтвердження); знімок активних спроб з відповідями лише на питання курсу; підтвердження з `ON CONFLICT DO NOTHING` |

Рішення, прийняті під час реалізації, зафіксовано в [13-TBD](engineering/13-TBD%20відкриті%20питання.md) (записи від 11.12.2026).

**Продуктивність теплової карти.** Кількість SQL-запитів операції не залежить від кількості студентів: доступ, стан курсу, теми і сама карта. Замір через повний HTTP-стек (JWT, CourseRoleGuard, лімітери) після 50 запитів прогріву, 200 вимірюваних запитів на курс, зі статистикою планувальника після `ANALYZE` (Apple M1 Pro, PostgreSQL 16 і Redis 7 у Docker, три прогони) наведено в табл. 3.10; межа — p95 ≤ 300 мс ([SRS-NFR-PERF-01](srs.md#srs-nfr-perf-01)). Без статистики щойно вставлені рядки оцінюються як один, і план з вкладеними циклами дає p95 ≈ 60 мс на курсі 30 × 10 × 10: у робочій БД статистику оновлює autovacuum.

Таблиця 3.10 – Час відповіді `GET /courses/{courseId}/heatmap`

| Дані | p50, мс | p95, мс | max, мс |
| --- | --- | --- | --- |
| 30 студентів × 10 тем × 10 відповідей | 12,7–13,6 | 19,7–20,7 | 26,7–27,8 |
| Демонстраційний seed, курс «Бази даних (демо)» | 6,5–6,9 | 13,0–14,4 | 16,1–18,6 |

Замір запускається вручну (`npm run perf`), бо час на спільних раннерах CI нестабільний; у CI перевіряється однакова кількість запитів для 2 і 30 студентів.

**Перевірка зрізу.** Тести зрізу покривають чотири рівні:

- модульні: групування рядків теплової карти, засвоєння NULL без відповідей, архівні теми з `archivedAt`, фільтри ролі цілі й теми курсу, 409 для завершеного курсу, журнал лише для нового підтвердження, CSV з BOM, екрануванням і захистом від CSV injection;
- контрактні: кожна операція зрізу — успіх і кожен оголошений код помилки, 201 для нового підтвердження, заголовки CSV;
- інтеграційні на PostgreSQL (роль `recall_app`) і Redis: теплова карта (лише студенти, пошта, засвоєння без voided, `lastActivityAt` з voided, архівні теми, підтвердження), відсутність N+1, знімок активних спроб з відповідями лише на питання курсу, подія після COMMIT і її відсутність при ROLLBACK, цикл PUT 201 → PUT 200 → `GET /me/topics` → DELETE 204 → DELETE 404 з журналом дій;
- Socket.io через socket.io-client: handshake без токена, із простроченим і чужим токеном відхиляється; `auth.expired` за строком токена; студент і сторонній користувач не приєднуються до кімнати курсу; `validation-error` і `rate-limited`; викладач отримує `attempt.started`, `attempt.answered`, `attempt.events`, `attempt.finished`, а студент — ні; виключений співвикладач і учасники видаленого курсу залишають кімнату.

## 3.3 Тестування та інструментальний аудит якості
