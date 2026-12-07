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

/** @typedef {object} IUserRepository */
/** @typedef {object} IRefreshTokenRepository */
/** Таблиці email_verification_tokens і password_reset_tokens. @typedef {object} IEmailTokenRepository */
/** Спільний для п'яти сервісів (табл. 2.4). @typedef {object} ICourseRepository */
/** @typedef {object} IAttemptRepository */
/** @typedef {object} IReviewStateRepository */
/** Не повертає ознаку правильної відповіді (ISP, SRS-FUN-14). @typedef {object} IQuestionReadRepository */
/** @typedef {object} IQuestionWriteRepository */
/** @typedef {object} IAntiCheatEventRepository */
/** @typedef {object} IAuditLogRepository */
/** @typedef {object} IGenerationJobRepository */

/**
 * Адаптери, які отримує createCore (Composition Root).
 * @typedef {object} Adapters
 * @property {ITransactionManager} transactionManager
 * @property {IJobQueue} jobQueue
 * @property {IMailSender} mailSender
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
 */

export {};
