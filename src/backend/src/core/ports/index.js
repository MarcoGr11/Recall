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
 * @property {(userId: string) => string} issue
 */

/**
 * Журнал процесу (pino): Core пише збої фонових дій, наприклад надсилання листа після відповіді.
 * @typedef {object} ILogger
 * @property {(obj: object, msg: string) => void} warn
 */

/**
 * @typedef {object} IFileStorage
 * @property {(tempPath: string) => Promise<string>} save Переносить тимчасовий файл, повертає storage_key (UUID).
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
 * @property {(path: string) => Promise<PdfText>} extract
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
 *   => Promise<void>} replace Видаляє невикористані токени користувача і додає новий.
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
 *   SELECT … FOR UPDATE невидаленого курсу: зміни складу курсу виконуються послідовно
 * @property {(c: { title: string, createdBy: string, topics: string[] }) => Promise<{ id: string, created_at: Date }>} insert
 * @property {(courseId: string, userId: string) => Promise<MyCourseRow | undefined>} findForUser
 * @property {(userId: string, page: PageRequest) => Promise<{ items: MyCourseRow[], total: number }>} listForUser
 * @property {(courseId: string, title: string) => Promise<void>} updateTitle
 * @property {(courseId: string) => Promise<void>} softDelete
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: MemberRow[], total: number }>} listMembers
 * @property {(courseId: string, userId: string) => Promise<CourseRole | undefined>} memberRole
 * @property {(m: { courseId: string, userId: string, role: CourseRole }) => Promise<Date>} addMember
 * @property {(courseId: string, userId: string) => Promise<void>} removeMember
 * @property {(courseId: string, userId: string, role: CourseRole) => Promise<void>} setRole
 * @property {(courseId: string, page: PageRequest) => Promise<{ items: InviteCodeRow[], total: number }>} listInviteCodes
 * @property {(c: { courseId: string, code: string, role: Exclude<CourseRole, 'owner'>, expiresAt: Date,
 *   createdAt: Date, createdBy: string }) => Promise<InviteCodeRow | undefined>} insertInviteCode undefined — код уже зайнятий
 * @property {(courseId: string, inviteCodeId: string) => Promise<boolean>} revokeInviteCode
 *   false — коду в цьому курсі немає
 * @property {(courseId: string) => Promise<void>} revokeAllInviteCodes
 * @property {(code: string) => Promise<(InviteCodeRow & { course_title: string }) | undefined>} findInviteCodeForUpdate
 *   лише для невидаленого курсу
 * @property {(inviteCodeId: string, userId: string) => Promise<void>} markInviteCodeUsed
 */

/**
 * @typedef {object} IAttemptRepository
 * @property {(f: { courseId: string, userId?: string }) => Promise<number>} expireInProgressForCourse
 *   незавершені спроби курсу або з його питаннями → expired без оновлення ReviewState (SRS-FUN-66, SRS-FUN-67)
 */
/** @typedef {object} IReviewStateRepository */
/** Не повертає ознаку правильної відповіді (ISP, SRS-FUN-14). @typedef {object} IQuestionReadRepository */
/** @typedef {object} IQuestionWriteRepository */
/** @typedef {object} IAntiCheatEventRepository */
/**
 * Журнал дій і подій безпеки (§2.4); `recall_app` має лише INSERT і SELECT.
 * @typedef {object} IAuditLogRepository
 * @property {(e: { actorId: string, action: string, entity: string, entityId: string,
 *   meta?: Record<string, unknown> }) => Promise<void>} record
 */
/** @typedef {object} IGenerationJobRepository */

/**
 * Кімнати курсів Socket.io (SRS-FUN-66, SRS-FUN-67): виклик — після COMMIT.
 * @typedef {object} ICourseRooms
 * @property {(courseId: string) => void} closeCourse усі з'єднання залишають кімнату курсу
 * @property {(courseId: string, userId: string) => void} removeUser з'єднання користувача залишають кімнату
 */

/**
 * Адаптери, які отримує createCore (Composition Root).
 * @typedef {object} Adapters
 * @property {ITransactionManager} transactionManager
 * @property {IJobQueue} jobQueue
 * @property {IMailSender} mailSender
 * @property {ILogger} logger
 * @property {IAccessTokenIssuer} [accessTokenIssuer] Лише в Backend API.
 * @property {IFileStorage} fileStorage
 * @property {IPdfTextExtractor} pdfTextExtractor
 * @property {ILlmClient} [llmClient] Лише в Generation Worker.
 * @property {IUserRepository} userRepository
 * @property {IRefreshTokenRepository} refreshTokenRepository
 * @property {IEmailTokenRepository} emailTokenRepository
 * @property {ICourseRepository} courseRepository
 * @property {IAttemptRepository} attemptRepository
 * @property {IReviewStateRepository} reviewStateRepository
 * @property {IQuestionReadRepository} questionReadRepository
 * @property {IQuestionWriteRepository} questionWriteRepository
 * @property {IAntiCheatEventRepository} antiCheatEventRepository
 * @property {IAuditLogRepository} auditLogRepository
 * @property {IGenerationJobRepository} generationJobRepository
 * @property {ICourseRooms} [courseRooms] Лише в Backend API (кімнати Socket.io).
 */

export {};
