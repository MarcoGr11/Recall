// Порти Core (Dependency Inversion, рис. 2.4, табл. 2.11): інтерфейси, описані JSDoc.
// Реалізації — у outbound/. Методи репозиторіїв додаються разом з бізнес-логікою операцій;
// до того репозиторії мають лише конструктор (каркас).

// ---------- Інфраструктурні порти ----------

/**
 * Unit of Work: поточна транзакція зберігається в AsyncLocalStorage, репозиторії беруть її
 * з контексту (§2.1.2).
 * @typedef {object} ITransactionManager
 * @property {<T>(fn: () => Promise<T>) => Promise<T>} run Виконати fn в одній транзакції.
 * @property {() => Promise<void>} ping Перевірка доступності PostgreSQL (HealthService).
 */

/**
 * @typedef {object} EnqueueOptions
 * @property {string} jobId idempotency_key (hex) — дедуплікація BullMQ (ADR-001).
 * @property {string} [requestId] Передається в дані задачі (SRS-NFR-OBS-01).
 */

/**
 * @typedef {object} IJobQueue
 * @property {(name: 'generation', data: Record<string, unknown>, options: EnqueueOptions) => Promise<void>} enqueue
 *   повторна постановка з тим самим jobId не створює нової задачі
 * @property {(jobId: string) => Promise<boolean>} isFailed задача в dead-letter queue: повторів не буде
 * @property {() => Promise<void>} ping Перевірка доступності Redis (HealthService).
 */

/**
 * @typedef {object} MailMessage
 * @property {string} to
 * @property {string} subject
 * @property {string} text
 */

/**
 * @typedef {object} IMailSender
 * @property {(message: MailMessage) => Promise<void>} send
 */

/**
 * Видача access-токена (JWT HS256, §2.4); реалізація — поруч із JwtAuthMiddleware, яка його
 * перевіряє (спільні секрет, kid, iss, aud).
 * @typedef {object} IAccessTokenIssuer
 * @property {(userId: string, sessionId: string, termsVersion?: string) => string} issue
 *   sessionId — family_id сімейства refresh-токенів (claim `sid`), termsVersion — прийнята
 *   версія умов використання (claim `tv`)
 */

/**
 * Користувач перевіреного access-токена; iat — секунди з дробовою частиною.
 * @typedef {{ id: string, sessionId: string, termsVersion?: string, iat: number,
 *   exp: number }} TokenUser
 */

/**
 * Мітки анульованих сесій (SRS-NFR-SEC-01): access-токен не діє після виходу, скидання пароля і
 * видалення облікового запису. Збій сховища не відхиляє запити і не є винятком (§2.4).
 * @typedef {object} ISessionRevocations
 * @property {(userId: string) => Promise<void>} revokeUser усі видані досі токени користувача
 * @property {(sessionId: string) => Promise<void>} revokeSession одна сесія
 * @property {(user: Pick<TokenUser, 'id' | 'sessionId' | 'iat'>) => Promise<boolean>} isRevoked
 */

/**
 * Журнал процесу (pino): Core пише збої фонових дій, наприклад надсилання листа після відповіді.
 * @typedef {object} ILogger
 * @property {(obj: object, msg: string) => void} warn
 * @property {(obj: object, msg: string) => void} error
 */

/**
 * Ключ ідемпотентності клієнта (заголовок Idempotency-Key, §2.5.2): Redis, 24 год.
 * @typedef {object} IIdempotencyStore
 * @property {(key: string, bodyHash: string) => Promise<{ state: 'new' | 'in-progress' | 'mismatch' }
 *   | { state: 'done', result: string[] }>} begin
 *   new — ключ зайнято для цього запиту (стан pending); інакше — стан наявного ключа
 * @property {(key: string, bodyHash: string, result: string[]) => Promise<void>} complete
 * @property {(key: string) => Promise<void>} release запит завершився помилкою — ключ звільнено

/**
 * @typedef {object} IFileStorage
 * @property {(tempPath: string) => Promise<{ key: string, sha256: Buffer }>} save
 *   Переносить тимчасовий файл; storage_key (UUID) і SHA-256 вмісту (версія джерела, SRS-NFR-REL-02).
 * @property {(key: string) => Promise<void>} remove
 * @property {(key: string) => string} resolve Абсолютний шлях файлу за ключем.
 */

/**
 * @typedef {object} PdfText
 * @property {string} text
 * @property {number} pageCount
 */

/**
 * @typedef {object} IPdfTextExtractor
 * @property {(path: string, maxPages?: number) => Promise<PdfText>} extract
 *   сторінок понад maxPages → text порожній, сторінки не розбираються
 */

/**
 * @typedef {object} LlmRequest
 * @property {string} system Системні інструкції.
 * @property {string} prompt Повідомлення користувача з розмежованим текстом документа.
 * @property {number} maxTokens
 */

/**
 * @typedef {object} LlmResponse
 * @property {string} content Текст відповіді (JSON за схемою типу задачі).
 * @property {string} model
 * @property {string | null} stopReason
 * @property {{ inputTokens: number, outputTokens: number }} usage
 */

/**
 * Клієнт LLM; використовує лише Generation Worker (ADR-001). Повторні спроби виконує BullMQ.
 * Помилку провайдера адаптер повертає як LlmError (core/errors) з kind.
 * @typedef {object} ILlmClient
 * @property {(request: LlmRequest) => Promise<LlmResponse>} generate
 */

// ---------- Репозиторії (Pg*Repository) ----------

/**
 * Рядок users без пароля і без видалених (deleted_at IS NULL, §2.4).
 * @typedef {object} UserRow
 * @property {string} id
 * @property {string} email
 * @property {string} display_name
 * @property {Date | null} email_verified_at
 * @property {string} terms_version
 * @property {Date} terms_accepted_at
 * @property {Date} created_at
 */

/**
 * @typedef {object} IUserRepository
 * @property {(email: string) => Promise<(UserRow & { password_hash: string }) | undefined>} findByEmail
 * @property {(id: string) => Promise<UserRow | undefined>} findById
 * @property {(u: { email: string, displayName: string, passwordHash: string,
 *   termsVersion: string }) => Promise<string | undefined>} insertIfAbsent
 *   id нового користувача; undefined — адреса вже зареєстрована (ON CONFLICT DO NOTHING).
 * @property {(id: string) => Promise<void>} markEmailVerified
 * @property {(id: string, passwordHash: string) => Promise<void>} setPasswordHash
 * @property {(id: string, termsVersion: string) => Promise<void>} acceptTerms
 * @property {(id: string) => Promise<boolean>} ownsCourses
 * @property {(id: string, mode: 'share' | 'update') => Promise<{ id: string } | undefined>} lockActive
 *   SELECT … FOR SHARE | FOR UPDATE невидаленого користувача: членство і власність курсу
 *   не створюються паралельно з видаленням облікового запису (BR-10)
 *   користувач — owner щонайменше одного невидаленого курсу (SRS-FUN-48 → 409)
 * @property {(id: string) => Promise<string[]>} pseudonymize
 *   SRS-FUN-48: видаляє членство, ReviewState, підтвердження засвоєння, події антисписування
 *   і токени пошти; email := deleted-<id>@invalid, display_name := «Видалений користувач»,
 *   deleted_at := now(); повертає курси видаленого членства
 */

/**
 * @typedef {object} RefreshTokenRow
 * @property {string} id
 * @property {string} user_id
 * @property {string} family_id
 * @property {Date} expires_at
 * @property {Date | null} revoked_at
 * @property {string | null} replaced_by
 */

/**
 * @typedef {object} IRefreshTokenRepository
 * @property {(t: { userId: string, familyId: string, tokenHash: Buffer, expiresAt: Date })
 *   => Promise<string>} insert
 * @property {(tokenHash: Buffer) => Promise<RefreshTokenRow | undefined>} findForUpdate
 *   SELECT … FOR UPDATE за хешем (SRS-NFR-SEC-02).
 * @property {(id: string, replacedBy: string) => Promise<void>} markRotated
 * @property {(familyId: string) => Promise<void>} revokeFamily
 * @property {(userId: string) => Promise<void>} revokeAllForUser
 * @property {(userId: string, tokenHash: Buffer) => Promise<string | undefined>} findFamily
 */

/** @typedef {'verification' | 'reset'} EmailTokenKind */

/**
 * @typedef {object} EmailTokenRow
 * @property {string} id
 * @property {string} user_id
 * @property {Date} expires_at
 * @property {Date | null} used_at
 */

/**
 * Таблиці email_verification_tokens і password_reset_tokens.
 * @typedef {object} IEmailTokenRepository
 * @property {(kind: EmailTokenKind, t: { userId: string, tokenHash: Buffer, expiresAt: Date })
 *   => Promise<void>} insert
 * @property {(kind: EmailTokenKind, userId: string) => Promise<void>} deleteUnused
 * @property {(kind: EmailTokenKind, tokenHash: Buffer) => Promise<EmailTokenRow | undefined>} findForUpdate
 * @property {(kind: EmailTokenKind, id: string) => Promise<void>} markUsed
 */
/** @typedef {'owner' | 'co_instructor' | 'student'} CourseRole */
/** @typedef {{ page: number, limit: number }} PageRequest */

/**
 * Курс користувача; дати контрольних заходів — для правила завершеності (SRS-FUN-58).
 * @typedef {object} MyCourseRow
 * @property {string} id
 * @property {string} title
 * @property {CourseRole} role
 * @property {Date} created_at
 * @property {number} event_count
 * @property {string | null} last_event_date YYYY-MM-DD
 */

/**
 * @typedef {object} MemberRow
 * @property {string} user_id
 * @property {string} display_name
 * @property {string} email
 * @property {CourseRole} role
 * @property {Date} joined_at
 */

/**
 * @typedef {object} InviteCodeRow
 * @property {string} id
 * @property {string} course_id
 * @property {string} code
 * @property {Exclude<CourseRole, 'owner'>} role
 * @property {Date} expires_at
 * @property {Date | null} revoked_at
 * @property {Date | null} used_at
 * @property {Date} created_at
 */

/**
 * Спільний для п'яти сервісів (табл. 2.4). Видалені курси (deleted_at) не повертаються.
 * @typedef {object} ICourseRepository
 * @property {(courseId: string, userId: string) => Promise<{ role: CourseRole | null } | undefined>} access
 *   undefined — курсу немає або його видалено; role null — користувач не є учасником
 * @property {(courseId: string) => Promise<{ id: string, title: string } | undefined>} lock
 *   SELECT … FOR NO KEY UPDATE невидаленого курсу: зміни складу курсу виконуються послідовно;
 *   не конфліктує з KEY SHARE зовнішніх ключів (вставка учасника, спроби) — без deadlock (BR-09)
 * @property {(c: { title: string, createdBy: string, topics: string[] }) => Promise<{ id: string, created_at: Date }>} insert
 * @property {(courseId: string, userId: string) => Promise<MyCourseRow | undefined>} findForUser
 * @property {(userId: string, page: PageRequest) => Promise<{ items: MyCourseRow[], total: number }>} listForUser
 * @property {(courseId: string, title: string) => Promise<void>} updateTitle
 * @property {(courseId: string) => Promise<void>} softDelete
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: MemberRow[], total: number }>} listMembers
 * @property {(courseId: string, userId: string) => Promise<CourseRole | undefined>} memberRole
 * @property {(userId: string) => Promise<boolean>} hasStudentCourse невидалений курс з роллю student
 * @property {(m: { courseId: string, userId: string, role: CourseRole }) => Promise<Date>} addMember
 * @property {(courseId: string, userId: string) => Promise<void>} removeMember
 * @property {(courseId: string, userId: string, role: CourseRole) => Promise<void>} setRole
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: InviteCodeRow[], total: number }>} listInviteCodes
 * @property {(c: { courseId: string, code: string, role: Exclude<CourseRole, 'owner'>, expiresAt: Date,
 *   createdAt: Date, createdBy: string }) => Promise<InviteCodeRow | undefined>} insertInviteCode undefined — код уже зайнятий
 * @property {(courseId: string, inviteCodeId: string) => Promise<boolean>} revokeInviteCode
 *   false — коду в цьому курсі немає
 * @property {(courseId: string) => Promise<void>} revokeAllInviteCodes
 * @property {(code: string) => Promise<string | undefined>} courseIdByInviteCode курс коду без
 *   блокування: приєднання спершу блокує курс (порядок «курс → код → користувач»)
 * @property {(code: string) => Promise<(InviteCodeRow & { course_title: string }) | undefined>} findInviteCodeForUpdate
 *   лише для невидаленого курсу
 * @property {(inviteCodeId: string, userId: string) => Promise<void>} markInviteCodeUsed
 * @property {(courseId: string, includeArchived: boolean) => Promise<TopicRow[]>} listTopics
 *   за зростанням position
 * @property {(courseId: string, ids: string[]) => Promise<TopicRow[]>} findTopics
 *   лише теми цього курсу; чужі ідентифікатори не повертаються
 * @property {(t: { courseId: string, title: string, position: number }) => Promise<TopicRow>} insertTopic
 * @property {(topicId: string, t: { title?: string, archived?: boolean }) => Promise<TopicRow>} updateTopic
 *   archived: true — archived_at := COALESCE(archived_at, now()), false — NULL
 * @property {(courseId: string, orderedIds: string[]) => Promise<void>} reorderTopics
 *   position := індекс + 1 для всіх тем курсу (UNIQUE (course_id, position) не відкладене)
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: ControlEventRow[], total: number }>} listControlEvents
 *   за зростанням event_date
 * @property {(courseId: string, eventId: string) => Promise<ControlEventRow | undefined>} findControlEvent
 * @property {(e: { courseId: string, type: ControlEventType, title: string, eventDate: string })
 *   => Promise<string>} insertControlEvent
 * @property {(eventId: string, e: { type?: ControlEventType, title?: string, eventDate?: string })
 *   => Promise<void>} updateControlEvent
 * @property {(courseId: string, eventId: string, topicIds: string[]) => Promise<void>} setControlEventTopics
 *   замінює перелік тем заходу (M:N control_event_topics)
 * @property {(eventId: string) => Promise<boolean>} controlEventHasDependencies
 *   зразки тестів, пробний тест або спроби (SRS-FUN-64)
 * @property {(eventId: string) => Promise<void>} deleteControlEvent
 * @property {(m: { courseId: string, topicId: string, storageKey: string, originalName: string,
 *   sizeBytes: number, pageCount: number, textTokens: number, contentSha256: Buffer,
 *   uploadedBy: string }) => Promise<LectureMaterialRow>} insertLectureMaterial
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: LectureMaterialRow[], total: number }>} listLectureMaterials
 *   за спаданням часу завантаження
 * @property {(courseId: string, id: string) => Promise<LectureMaterialRow | undefined>} findLectureMaterial
 *   матеріал невидаленого курсу
 * @property {(id: string) => Promise<boolean>} lectureMaterialHasJobs задачі генерації (SRS-FUN-64)
 * @property {(id: string) => Promise<void>} deleteLectureMaterial
 * @property {(t: { courseId: string, controlEventId: string, storageKey: string,
 *   originalName: string, sizeBytes: number, pageCount: number, textTokens: number,
 *   contentSha256: Buffer, timeLimitMinutes: number, uploadedBy: string,
 *   structure: { topicId: string, questionType: QuestionType, questionCount: number }[] })
 *   => Promise<SourceTestRow>} insertSourceTest зразок і його структура (SRS-FUN-10, SRS-FUN-34)
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: SourceTestRow[], total: number }>} listSourceTests
 *   за спаданням часу завантаження
 * @property {(courseId: string, id: string) => Promise<SourceTestRow | undefined>} findSourceTest
 *   зразок невидаленого курсу
 */

/**
 * Метадані зразка тесту зі структурою; вміст файлу не повертається (SRS-FUN-11).
 * @typedef {object} SourceTestRow
 * @property {string} id
 * @property {string} control_event_id
 * @property {string} storage_key
 * @property {number} page_count
 * @property {number} text_tokens
 * @property {Buffer} content_sha256
 * @property {number} time_limit_minutes
 * @property {Date} created_at
 * @property {{ topic_id: string, title: string, question_type: QuestionType,
 *   question_count: number }[]} structure за позицією теми, далі тип
 */

/**
 * @typedef {object} LectureMaterialRow
 * @property {string} id
 * @property {string} topic_id
 * @property {Date | null} topic_archived_at
 * @property {string} storage_key
 * @property {string} original_name
 * @property {number} size_bytes
 * @property {number} page_count
 * @property {number} text_tokens
 * @property {Buffer} content_sha256
 * @property {Date} created_at
 */

/**
 * @typedef {object} TopicRow
 * @property {string} id
 * @property {string} title
 * @property {number} position
 * @property {Date | null} archived_at
 */

/** @typedef {'current' | 'module' | 'credit' | 'exam'} ControlEventType */

/**
 * @typedef {object} ControlEventRow
 * @property {string} id
 * @property {ControlEventType} type
 * @property {string} title
 * @property {string} event_date YYYY-MM-DD
 * @property {string[]} topic_ids за position теми
 */

/** @typedef {'daily_plan' | 'practice' | 'mock_test'} AttemptMode */
/** @typedef {'in_progress' | 'finished' | 'expired'} AttemptStatus */

/**
 * @typedef {object} AttemptRow
 * @property {string} id
 * @property {string} user_id
 * @property {string | null} course_id
 * @property {AttemptMode} mode
 * @property {string | null} control_event_id
 * @property {AttemptStatus} status
 * @property {Date} started_at
 * @property {Date} deadline_at
 * @property {Date | null} finished_at
 * @property {StoredAttemptResult | null} result знімок результату (§2.8.1 крок 3)
 */

/**
 * Результат спроби без розбору питань; формат — AttemptResult контракту.
 * @typedef {object} StoredAttemptResult
 * @property {number} correctCount
 * @property {number} totalQuestions
 * @property {{ topicId: string, correct: number, total: number, quality: number,
 *   scheduleUpdated: boolean, ef: number | null, intervalDays: number | null,
 *   repetitions: number | null, nextReview: string | null }[]} topics
 */

/**
 * Питання спроби з варіантами в порядку видачі (option_order) і відповіддю студента.
 * @typedef {object} AttemptQuestionRow
 * @property {string} id
 * @property {string} course_id
 * @property {string} topic_id
 * @property {QuestionType} type
 * @property {boolean} answers_voided вилучене з voidAnswers (SRS-FUN-63)
 * @property {string} stem
 * @property {string | null} explanation
 * @property {number} position
 * @property {{ id: string, text: string, position: number, is_correct: boolean }[]} options
 * @property {{ is_correct: boolean, answered_at: Date, option_ids: string[] } | null} answer
 */

/**
 * @typedef {object} StudentTopicRow
 * @property {string} course_id
 * @property {string} course_title
 * @property {string} topic_id
 * @property {string} topic_title
 * @property {number} position
 * @property {Date} course_created_at
 * @property {string[]} event_dates дати заходів, що охоплюють тему (YYYY-MM-DD)
 * @property {number} answered відповіді без voided
 * @property {boolean[]} recent is_correct останніх 10 відповідей, від найновішої
 * @property {string | null} next_review
 * @property {Date | null} confirmed_at
 * @property {number} event_count
 * @property {string | null} last_event_date
 */

/**
 * Методи читання спроби приймають userId (§2.3.3): чужа спроба не повертається.
 * @typedef {object} IAttemptRepository
 * @property {(f: { courseId?: string, userId?: string }) => Promise<{ id: string, user_id: string }[]>} listInProgressForCourse
 *   незавершені спроби курсу або з його питаннями (SRS-FUN-66, SRS-FUN-67)
 * @property {(now: Date, limit: number) => Promise<{ id: string, user_id: string }[]>} listOverdue
 *   in_progress з deadline_at < now (SRS-FUN-15)
 * @property {(userId: string) => Promise<{ id: string, started_at: Date } | undefined>} findLastPlan
 *   остання за started_at спроба daily_plan у статусі finished або expired
 * @property {(userId: string, mode: AttemptMode) => Promise<{ id: string, deadline_at: Date } | undefined>} findInProgress
 * @property {(a: { userId: string, mode: AttemptMode, courseId: string | null,
 *   controlEventId: string | null, startedAt: Date, deadlineAt: Date,
 *   questions: { questionId: string, optionOrder: number[] }[] }) => Promise<string | undefined>} insert
 *   undefined — у користувача вже є незавершена спроба цього режиму
 * @property {(attemptId: string, userId: string) => Promise<AttemptRow | undefined>} findOwned
 * @property {(attemptId: string, userId: string) => Promise<AttemptRow | undefined>} lockOwned
 *   SELECT … FOR UPDATE
 * @property {(attemptId: string) => Promise<AttemptQuestionRow[]>} listQuestions за position
 * @property {(attemptId: string) => Promise<{ topic_id: string, course_id: string,
 *   is_correct: boolean | null }[]>} listGrading за position; is_correct null — без відповіді
 * @property {(a: { attemptId: string, questionId: string, isCorrect: boolean, voided: boolean,
 *   optionIds: string[], answeredAt: Date }) => Promise<void>} upsertAnswer
 * @property {(attemptId: string, f: { status: Exclude<AttemptStatus, 'in_progress'>,
 *   finishedAt: Date, result: StoredAttemptResult }) => Promise<void>} finish
 * @property {(userId: string, page: PageRequest) => Promise<{ items: { id: string, mode: AttemptMode,
 *   status: AttemptStatus, course_id: string | null, control_event_id: string | null,
 *   started_at: Date, finished_at: Date | null, correct_count: number,
 *   total_questions: number }[], total: number }>} listForUser
 * @property {(userId: string) => Promise<StudentTopicRow[]>} listStudentTopics
 * @property {(courseId: string, page: PageRequest) => Promise<{ total: number,
 *   rows: HeatmapCellRow[] }>} heatmap сторінка студентів курсу × теми одним запитом
 * @property {(courseId: string, now: Date) => Promise<LiveAttemptRow[]>} listLive
 * @property {(attemptId: string) => Promise<LiveStateRow | undefined>} liveState
 * @property {(userId: string, topicId: string) => Promise<MasteryConfirmationRow | undefined>} findConfirmation
 * @property {(c: { userId: string, topicId: string, confirmedBy: string }) =>
 *   Promise<MasteryConfirmationRow | undefined>} insertConfirmation undefined — запис уже є
 * @property {(userId: string, topicId: string) => Promise<boolean>} deleteConfirmation
 */

/**
 * Рядок теплової карти: студент × тема; topic_id NULL — у курсі немає тем.
 * @typedef {{ user_id: string, display_name: string, email: string,
 *   last_activity_at: Date | null, topic_id: string | null, answered: number,
 *   recent: boolean[], confirmed: boolean }} HeatmapCellRow
 */

/**
 * @typedef {{ attempt_id: string, user_id: string, display_name: string, email: string,
 *   mode: string, started_at: Date, deadline_at: Date, answered: number, correct: number,
 *   exit_count: number, away_ms: number, event_count: number }} LiveAttemptRow
 */

/**
 * Стан спроби для подій моніторингу після COMMIT: курси питань спроби і агрегат виходів.
 * @typedef {{ attempt_id: string, user_id: string, mode: string, status: string,
 *   started_at: Date, deadline_at: Date, exit_count: number, away_ms: number, event_count: number,
 *   course_ids: string[] }} LiveStateRow
 */

/**
 * @typedef {{ user_id: string, topic_id: string, confirmed_by: string,
 *   confirmed_at: Date }} MasteryConfirmationRow
 */

/**
 * @typedef {object} ReviewStateRow
 * @property {string} topicId
 * @property {number} ef
 * @property {number} intervalDays
 * @property {number} repetitions
 * @property {string} nextReview
 * @property {string} reviewedOn
 */

/**
 * @typedef {object} IReviewStateRepository
 * @property {(userId: string, topicIds: string[], forUpdate?: boolean) => Promise<ReviewStateRow[]>} lock
 *   SELECT … FOR UPDATE (§2.8.1 крок 6.3); forUpdate = false — читання без блокування для
 *   завершення з причиною removal, яке ReviewState не змінює
 * @property {(userId: string, topicId: string, s: Omit<ReviewStateRow, 'topicId'> & { lastQuality: number })
 *   => Promise<void>} upsert
 */
/** @typedef {'single' | 'multi'} QuestionType */
/** @typedef {'draft' | 'approved' | 'rejected' | 'retired'} QuestionStatus */

/**
 * Питання для owner і co_instructor: з ознакою правильності варіантів.
 * @typedef {object} QuestionRow
 * @property {string} id
 * @property {string} topic_id
 * @property {QuestionType} type
 * @property {QuestionStatus} status
 * @property {'lecture' | 'source_test' | 'manual'} source
 * @property {string} stem
 * @property {string | null} explanation
 * @property {number} version
 * @property {string | null} generation_job_id
 * @property {string | null} reject_reason
 * @property {string | null} replaces_question_id
 * @property {Date} created_at
 * @property {{ id: string, text: string, is_correct: boolean, position: number }[]} options
 */

/**
 * Питання для видачі студенту: без ознаки правильності (SRS-FUN-14).
 * @typedef {object} QuestionView
 * @property {string} id
 * @property {string} topic_id
 * @property {QuestionType} type
 * @property {string} stem
 * @property {{ id: string, text: string, position: number }[]} options
 */

/**
 * Не повертає ознаку правильної відповіді (ISP, SRS-FUN-14).
 * @typedef {object} IQuestionReadRepository
 * @property {(f: { courseId: string, topicIds?: string[], today: string }) => Promise<QuestionView[]>} listAvailable
 *   approved питання неархівних тем невидаленого курсу; питання source_test — лише після дати
 *   контрольного заходу зразка (резерв пробного тесту, SRS-FUN-36, GAP-43)
 * @property {(f: { userId: string, courseId: string, topicId: string, today: string,
 *   limit: number }) => Promise<QuestionView[]>} listForPractice
 *   доступні питання теми в порядку SRS-FUN-59
 * @property {(f: { userId: string, today: string, excludeAttemptId: string | null }) =>
 *   Promise<{ id: string, topic_id: string, positions: number[] }[]>} listForPlan
 *   доступні питання студентських курсів без питань excludeAttemptId, у порядку SRS-FUN-59
 * @property {(f: { userId: string, sourceTestId: string }) => Promise<{ id: string,
 *   topic_id: string, type: QuestionType, positions: number[], last_issued_at: Date | null }[]>} listForMockTest
 *   пул пробного тесту: approved питання зразка неархівних тем; last_issued_at — остання
 *   видача студенту (SRS-FUN-36)
 */

/**
 * @typedef {object} IQuestionWriteRepository
 * @property {(courseId: string, f: { status: QuestionStatus, topicId?: string,
 *   generationJobId?: string }, page: PageRequest) => Promise<{ items: QuestionRow[], total: number }>} list
 * @property {(courseId: string, questionId: string) => Promise<QuestionRow | undefined>} findForUpdate
 *   SELECT … FOR UPDATE питання курсу
 * @property {(courseId: string, topicId: string) => Promise<{ id: string, stem: string }[]>} listStems
 *   draft і approved питання теми — для попередження про дублікати (SRS-FUN-78)
 * @property {(q: { courseId: string, topicId: string, type: QuestionType, stem: string,
 *   explanation: string | null, options: { text: string, isCorrect: boolean }[], authorId: string,
 *   replacesQuestionId: string | null }) => Promise<string>} insertManual
 *   approved, source manual, created_by = approved_by = автор (SRS-FUN-56)
 * @property {(questionId: string, q: { topicId?: string, type?: QuestionType, stem?: string,
 *   explanation?: string | null, options?: { text: string, isCorrect: boolean }[] }) => Promise<void>} update
 *   version := version + 1; options — заміна всіх варіантів чернетки
 * @property {(questionId: string, texts: string[]) => Promise<void>} updateOptionTexts
 *   тексти варіантів за position схваленого питання
 * @property {(questionId: string, answersVoided: boolean) => Promise<void>} retire status retired,
 *   version + 1; answersVoided — і наступні відповіді в спробах, що тривають, стають voided
 * @property {(questionId: string) => Promise<number>} voidAnswers answers.voided := true
 * @property {(courseId: string, ids: string[]) => Promise<{ id: string, status: QuestionStatus,
 *   version: number }[]>} lockMany SELECT … FOR UPDATE питань курсу в порядку id
 * @property {(ids: string[], userId: string) => Promise<void>} approve
 *   draft → approved, approved_by, approved_at, version + 1
 * @property {(questionId: string, reason: string) => Promise<void>} reject
 *   draft → rejected, reject_reason, version + 1
 * @property {(d: { courseId: string, topicId: string | null, jobId: string,
 *   sourceTestId?: string, items: { type: QuestionType, stem: string, explanation: string | null,
 *   topicId?: string, options: { text: string, isCorrect: boolean }[] }[] }) => Promise<number>} insertDrafts
 *   чернетки source lecture (тема задачі) або source_test (тема варіанта) з position := i + 1; ON CONFLICT (generation_job_id, position)
 *   DO NOTHING — повторна доставка задачі не створює дублікатів (§2.8.3, крок 10)
 */
/**
 * @typedef {object} IAntiCheatEventRepository
 * @property {(attemptId: string, events: { clientEventId: string, type: string, occurredAt: string,
 *   durationMs?: number | null }[]) => Promise<{ type: string, occurred_at: Date,
 *   duration_ms: number | null }[]>} insertEvents
 *   лише нові події (після findKnown) під блокуванням рядка спроби
 * @property {(attemptId: string, ids: string[]) => Promise<{ stored: number, known: string[] }>} findKnown
 *   кількість збережених подій спроби; known — ті з ids, що вже збережені
 * @property {(attemptId: string, t: { exitCount: number, awayMs: number }) => Promise<void>} addTotals
 *   приріст агрегату mock_test
 * @property {(attemptId: string, t: { exitCount: number, awayMs: number }) => Promise<void>} raiseTotals
 * @property {(today: string) => Promise<number>} purgeExpired
 *   події спроб mock_test курсів, де дата останнього заходу + 90 днів < today (SRS-FUN-49)
 */

/**
 * Пробні тести (табл. 2.2, модуль testing; SRS-FUN-34, SRS-FUN-35, SRS-FUN-70).
 * @typedef {object} IMockTestRepository
 * @property {(courseId: string, controlEventId: string) => Promise<MockTestRow | undefined>} findByEvent
 *   опублікований пробний тест заходу невидаленого курсу
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: MockTestRow[], total: number }>} list
 *   за датою заходу
 * @property {(m: { controlEventId: string, sourceTestId: string, publishedBy: string }) =>
 *   Promise<boolean>} upsert true — опубліковано вперше, false — замінено зразок
 * @property {(controlEventId: string) => Promise<boolean>} hasAttempts
 * @property {(controlEventId: string) => Promise<void>} delete
 * @property {(sourceTestId: string) => Promise<{ topic_id: string, type: QuestionType, n: number }[]>} approvedPool
 *   кількість approved питань зразка неархівних тем за «тема × тип»
 * @property {(courseId: string, controlEventId: string, page: PageRequest) => Promise<{
 *   total: number, items: MockTestResultRow[] }>} results студенти курсу за displayName
 */

/**
 * @typedef {object} MockTestRow
 * @property {string} id
 * @property {string} control_event_id
 * @property {string} source_test_id
 * @property {ControlEventType} event_type
 * @property {string} event_title
 * @property {string} event_date YYYY-MM-DD
 * @property {number} time_limit_minutes
 * @property {number} question_count сума структури зразка
 * @property {Date} published_at
 */

/**
 * Спроби finished і expired; last — остання за started_at (SRS-FUN-70).
 * @typedef {object} MockTestResultRow
 * @property {string} user_id
 * @property {string} display_name
 * @property {string} email
 * @property {number} attempts
 * @property {number | null} best_score
 * @property {number | null} last_score
 * @property {number | null} last_exit_count
 * @property {{ topicId: string, correct: number, total: number }[] | null} last_topics
 */
/**
 * Журнал дій і подій безпеки (§2.4); `recall_app` має лише INSERT і SELECT.
 * @typedef {object} IAuditLogRepository
 * @property {(e: { actorId: string, action: string, entity: string, entityId: string,
 *   meta?: Record<string, unknown> }) => Promise<void>} record
 */
/** @typedef {'lecture_test' | 'mock_questions'} GenerationJobType */
/** @typedef {'queued' | 'processing' | 'done' | 'failed' | 'dead'} GenerationJobStatus */

/**
 * @typedef {object} GenerationJobRow
 * @property {string} id
 * @property {string} course_id
 * @property {GenerationJobType} type
 * @property {GenerationJobStatus} status
 * @property {number} generation_no
 * @property {number | null} question_count
 * @property {number | null} batch_no
 * @property {number} attempts_made
 * @property {string | null} error
 * @property {number} drafts_count
 * @property {string} requested_by
 * @property {Buffer} idempotency_key
 * @property {Date} created_at
 * @property {Date | null} started_at
 * @property {Date | null} finished_at
 */

/**
 * Задача під блокуванням worker-процесу з даними джерела (§2.8.3, кроки 1–4).
 * @typedef {GenerationJobRow & { lecture_material_id: string | null, source_test_id: string | null,
 *   topic_id: string | null, storage_key: string, text_tokens: number,
 *   course_deleted_at: Date | null, topic_archived_at: Date | null }} GenerationWorkRow
 */

/**
 * @typedef {object} IGenerationJobRepository
 * @property {() => Promise<void>} lockBudget pg_advisory_xact_lock: постановки серіалізовано
 * @property {(courseId: string, since: Date) => Promise<{ dailyCost: number, dailyActive: number,
 *   courseCost: number, courseActive: number }>} budgetUsage
 *   cost — Σ cost_usd задач з created_at ≥ since; active — незавершені задачі: queued, processing, failed
 * @property {(lectureMaterialId: string) => Promise<(GenerationJobRow & { live_questions: number })
 *   | undefined>} latestForMaterial
 *   задача з найбільшим generation_no; live_questions — її питання draft і approved
 * @property {(sourceTestId: string) => Promise<{ generation_no: number, all_final: boolean,
 *   live_questions: number } | undefined>} latestForSourceTest
 *   останнє покоління задач-партій зразка: усі в done або dead; питання draft і approved
 * @property {(j: { courseId: string, type: GenerationJobType, lectureMaterialId?: string,
 *   sourceTestId?: string, generationNo: number, questionCount?: number, batchNo?: number,
 *   idempotencyKey: Buffer, requestedBy: string })
 *   => Promise<GenerationJobRow | undefined>} insert undefined — idempotency_key уже зайнятий
 * @property {(key: Buffer) => Promise<GenerationJobRow | undefined>} findByKey
 * @property {(courseId: string, jobId: string) => Promise<GenerationJobRow | undefined>} find
 * @property {(courseId: string, ids: string[]) => Promise<GenerationJobRow[]>} findMany
 * @property {(courseId: string, f: { status?: GenerationJobStatus }, page: PageRequest)
 *   => Promise<{ items: GenerationJobRow[], total: number }>} list за спаданням created_at
 * @property {(jobId: string) => Promise<GenerationWorkRow | undefined>} lockForProcessing
 *   SELECT … FOR UPDATE OF generation_jobs
 * @property {(courseId: string, reason: string) => Promise<number>} killQueuedForCourse
 *   задачі курсу в стані queued → dead з причиною (видалення курсу, §2.8.3)
 * @property {(jobId: string, patch: { status?: GenerationJobStatus, attemptsMade?: number,
 *   started?: boolean, error?: string | null, finished?: boolean, draftsCount?: number })
 *   => Promise<void>} update started/finished — started_at := COALESCE(started_at, now()), finished_at := now()
 * @property {(jobId: string, u: { model: string, tokensIn: number, tokensOut: number,
 *   costUsd: number }) => Promise<void>} addUsage накопичувальний облік виклику (SRS-NFR-COST-01)
 * @property {(lectureMaterialId: string, generationNo: number) => Promise<string[]>} previousStems
 *   формулювання draft і approved задач матеріалу з меншим generation_no, найновіші першими
 * @property {(createdBefore: Date, startedBefore: Date, limit: number)
 *   => Promise<{ id: string, idempotency_key: Buffer }[]>} listStale узгодження PostgreSQL і Redis
 *   (ADR-001): queued, створені раніше createdBefore; processing і failed, розпочаті раніше startedBefore
 * @property {(jobId: string, reason: string) => Promise<boolean>} killUnfinished
 *   незавершена задача → dead; false — стан уже done або dead
 */

/**
 * Остаточне очищення видалених курсів (SRS-FUN-66, BR-12).
 * @typedef {object} ICoursePurgeRepository
 * @property {(before: Date, limit: number) => Promise<string[]>} listDeletedBefore
 *   курси, видалені раніше before, найдавніші першими
 * @property {(courseId: string) => Promise<string[]>} storageKeys файли лекцій і зразків курсу
 * @property {(courseId: string) => Promise<void>} purge
 *   усі рядки курсу порціями; безпечно повторити; audit_log і users не змінюються
 */

/**
 * Кімнати курсів Socket.io (SRS-FUN-66, SRS-FUN-67): виклик — після COMMIT.
 * @typedef {object} ICourseRooms
 * @property {(courseId: string) => void} closeCourse усі з'єднання залишають кімнату курсу
 * @property {(courseId: string, userId: string) => void} removeUser з'єднання користувача залишають кімнату
 * @property {(userId: string) => void} disconnectUser auth.expired і розрив усіх з'єднань користувача
 * @property {(sessionId: string) => void} disconnectSession те саме для з'єднань однієї сесії
 */

/**
 * Адаптери, які отримує createCore (Composition Root).
 * @typedef {object} Adapters
 * @property {ITransactionManager} transactionManager
 * @property {IJobQueue} jobQueue
 * @property {IIdempotencyStore} [idempotencyStore] Лише в Backend API.
 * @property {IMailSender} mailSender
 * @property {ILogger} logger
 * @property {IAccessTokenIssuer} [accessTokenIssuer] Лише в Backend API.
 * @property {ISessionRevocations} [sessionRevocations] Лише в Backend API.
 * @property {IFileStorage} fileStorage
 * @property {IPdfTextExtractor} pdfTextExtractor
 * @property {ILlmClient} [llmClient] Лише в Generation Worker.
 * @property {IUserRepository} userRepository
 * @property {IRefreshTokenRepository} refreshTokenRepository
 * @property {IEmailTokenRepository} emailTokenRepository
 * @property {ICourseRepository} courseRepository
 * @property {ICoursePurgeRepository} coursePurgeRepository
 * @property {IAttemptRepository} attemptRepository
 * @property {IReviewStateRepository} reviewStateRepository
 * @property {IQuestionReadRepository} questionReadRepository
 * @property {IQuestionWriteRepository} questionWriteRepository
 * @property {IAntiCheatEventRepository} antiCheatEventRepository
 * @property {IMockTestRepository} mockTestRepository
 * @property {IAuditLogRepository} auditLogRepository
 * @property {IGenerationJobRepository} generationJobRepository
 * @property {ICourseRooms} [courseRooms] Лише в Backend API (кімнати Socket.io).
 */

export {};
