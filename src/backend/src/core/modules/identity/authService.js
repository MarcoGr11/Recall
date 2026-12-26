// AuthService (табл. 2.11). Таблиці: users, email_verification_tokens, password_reset_tokens,
// refresh_tokens. Правила — §2.4 «Автентифікація і сесії», DF-03, UC-03.
import { randomBytes, randomUUID } from 'node:crypto';
import { DomainError } from '../../errors/index.js';
import { hashPassword, isCommonPassword, verifyPassword } from './passwords.js';
import {
  domainOf,
  REFRESH_TTL,
  RESET_TTL,
  TERMS_VERSION,
  toProfile,
  VERIFICATION_TTL,
} from './rules.js';
import { newToken, sha256 } from './tokens.js';

const IGNORE = 'Якщо це були не ви — проігноруйте цей лист.';

/**
 * Реєстрація з перевіркою домену пошти, підтвердження пошти, вхід, ротація refresh-токенів
 * з reuse detection, відновлення пароля, умови використання (табл. 2.11).
 */
export class AuthService {
  /** Фіктивний хеш для входу з відсутньою адресою: час відповіді однаковий (§2.4). */
  #dummyHash = /** @type {Promise<string> | null} */ (null);

  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IUserRepository} deps.userRepository
   * @param {import('../../ports/index.js').IRefreshTokenRepository} deps.refreshTokenRepository
   * @param {import('../../ports/index.js').IEmailTokenRepository} deps.emailTokenRepository
   * @param {import('../../ports/index.js').IMailSender} deps.mailSender
   * @param {import('../../ports/index.js').IAuditLogRepository} deps.auditLogRepository
   * @param {import('../../ports/index.js').ILogger} deps.logger
   * @param {import('../../ports/index.js').IAccessTokenIssuer} [deps.accessTokenIssuer]
   * @param {import('../../ports/index.js').ISessionRevocations} [deps.sessionRevocations]
   * @param {import('../../ports/index.js').ICourseRooms} [deps.courseRooms]
   * @param {string[]} deps.allowedEmailDomains
   * @param {string} [deps.publicBaseUrl] база посилань у листах (https://{host})
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * SRS-FUN-01, SRS-FUN-82: завжди 202. Пароль хешується і для наявної адреси; лист —
   * після відповіді, тому ні код, ні час відповіді не розкривають існування облікового запису.
   * @param {{ email: string, password: string, displayName: string, termsVersion: string }} input
   */
  async register({ email, password, displayName, termsVersion }) {
    if (!this.deps.allowedEmailDomains.includes(domainOf(email)))
      throw new DomainError('email-domain-not-allowed');
    if (termsVersion !== TERMS_VERSION) throw new DomainError('terms-version-mismatch');
    if (isCommonPassword(password)) throw new DomainError('password-too-common');
    const passwordHash = await hashPassword(password);

    const users = this.deps.userRepository;
    const mail = await this.deps.transactionManager.run(async () => {
      const id = await users.insertIfAbsent({ email, displayName, passwordHash, termsVersion });
      if (id) return this.#verificationMail(id, email);
      const existing = await users.findByEmail(email);
      if (!existing) return null; // адресу займає видалений обліковий запис (псевдонім не збігається)
      // Наявна адреса: лист «обліковий запис уже існує» з посиланням відновлення пароля або,
      // якщо пошту не підтверджено, з новим посиланням підтвердження (рішення автора 07.12.2026).
      if (existing.email_verified_at === null) {
        const link = await this.#emailToken('verification', existing.id, VERIFICATION_TTL);
        return {
          to: email,
          subject: 'Recall: обліковий запис уже існує',
          text: `Для цієї адреси вже є обліковий запис Recall, але пошту ще не підтверджено.\nПідтвердьте її за посиланням (діє 24 год):\n${this.#link('verify-email', link)}\n\n${IGNORE}`,
        };
      }
      // Реєстрацію може надіслати будь-хто, тому видані раніше посилання власника діють (BR-18).
      const link = await this.#emailToken('reset', existing.id, RESET_TTL, { keepPrevious: true });
      return {
        to: email,
        subject: 'Recall: обліковий запис уже існує',
        text: `Для цієї адреси вже є обліковий запис Recall. Якщо ви забули пароль, встановіть новий за посиланням (діє 30 хв):\n${this.#link('reset-password', link)}\n\n${IGNORE}`,
      };
    });
    this.#sendLater(mail);
  }

  /** SRS-FUN-01: одноразовий токен з фрагмента посилання → 204 або 400 invalid-token. @param {string} token */
  async verifyEmail(token) {
    await this.deps.transactionManager.run(async () => {
      const row = await this.#consume('verification', token);
      await this.deps.userRepository.markEmailVerified(row.user_id);
    });
  }

  /** SRS-FUN-01: завжди 202; лист — лише для наявної непідтвердженої адреси. @param {string} email */
  async resendVerification(email) {
    const mail = await this.deps.transactionManager.run(async () => {
      const user = await this.deps.userRepository.findByEmail(email);
      if (!user || user.email_verified_at !== null) return null;
      return this.#verificationMail(user.id, user.email);
    });
    this.#sendLater(mail);
  }

  /**
   * SRS-FUN-02: невірна пошта і невірний пароль не розрізняються (401); 403 email-not-verified —
   * лише після правильного пароля; застарілі параметри хешу перераховуються.
   * @param {{ email: string, password: string }} input
   */
  async login({ email, password }) {
    const user = await this.deps.userRepository.findByEmail(email);
    if (!user) {
      this.#dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
      await verifyPassword(password, await this.#dummyHash);
      throw new DomainError('invalid-credentials');
    }
    const { ok, needsRehash } = await verifyPassword(password, user.password_hash);
    if (!ok) throw new DomainError('invalid-credentials');
    if (user.email_verified_at === null) throw new DomainError('email-not-verified');
    if (needsRehash)
      await this.deps.userRepository.setPasswordHash(user.id, await hashPassword(password));
    const pair = await this.deps.transactionManager.run(() =>
      this.#issue(user, randomUUID(), new Date(Date.now() + REFRESH_TTL)),
    );
    return pair.body;
  }

  /**
   * SRS-NFR-SEC-02: ротація під SELECT … FOR UPDATE; новий токен успадковує expires_at.
   * Повторне використання анульованого токена відкликає сімейство → 401; після COMMIT access-токени
   * цієї сесії і її з'єднання Socket.io перестають діяти.
   * @param {string} refreshToken
   */
  async refresh(refreshToken) {
    const result = await this.deps.transactionManager.run(async () => {
      const tokens = this.deps.refreshTokenRepository;
      const row = await tokens.findForUpdate(sha256(refreshToken));
      if (!row) return { error: /** @type {const} */ ('unauthorized') };
      if (row.revoked_at) {
        // Відкликаний виходом або зміною пароля — сімейство вже відкликано.
        if (!row.replaced_by) return { error: /** @type {const} */ ('unauthorized') };
        await tokens.revokeFamily(row.family_id);
        await this.deps.auditLogRepository.record({
          actorId: row.user_id,
          action: 'token_reuse',
          entity: 'user',
          entityId: row.user_id,
          meta: { familyId: row.family_id },
        });
        return {
          error: /** @type {const} */ ('refresh-token-reused'),
          reusedSession: row.family_id,
        };
      }
      if (row.expires_at.getTime() <= Date.now())
        return { error: /** @type {const} */ ('unauthorized') };
      const user = await this.deps.userRepository.findById(row.user_id);
      if (!user) return { error: /** @type {const} */ ('unauthorized') };
      const pair = await this.#issue(user, row.family_id, row.expires_at);
      await tokens.markRotated(row.id, pair.refreshTokenId);
      return { pair };
    });
    if (result.reusedSession) await this.#revokeSessionAccess(result.reusedSession);
    if (result.error) throw new DomainError(result.error);
    return /** @type {NonNullable<typeof result.pair>} */ (result.pair).body;
  }

  /**
   * SRS-FUN-53: завершує поточну сесію (claim sid) і сесію переданого refresh-токена: сімейство
   * відкликається, access-токен і з'єднання Socket.io перестають діяти одразу; інші сесії
   * користувача тривають. Чужий або невідомий refresh-токен — теж 204 (рішення автора 07.12.2026).
   * @param {{ id: string, sessionId: string }} user @param {string} refreshToken
   */
  async logout(user, refreshToken) {
    const tokens = this.deps.refreshTokenRepository;
    const familyId = await tokens.findFamily(user.id, sha256(refreshToken));
    for (const sessionId of new Set([user.sessionId, familyId])) {
      if (!sessionId) continue;
      await tokens.revokeFamily(sessionId);
      await this.#revokeSessionAccess(sessionId);
    }
  }

  /**
   * Анулювання всіх сесій користувача після COMMIT зміни пароля або видалення облікового запису:
   * access-токени, видані до цього моменту, → 401, з'єднання Socket.io розриваються.
   * @param {string} userId
   */
  async revokeAccess(userId) {
    await this.#revocations().revokeUser(userId);
    this.deps.courseRooms?.disconnectUser(userId);
  }

  /**
   * Access-токен анульованої сесії → 401 unauthorized (SRS-NFR-SEC-01).
   * @param {Pick<import('../../ports/index.js').TokenUser, 'id' | 'sessionId' | 'iat'>} user
   */
  async assertSessionActive(user) {
    if (await this.#revocations().isRevoked(user)) throw new DomainError('unauthorized');
  }

  /**
   * SRS-FUN-55, DF-03: завжди 202; лист — лише на наявну підтверджену адресу.
   * @param {string} email
   */
  async requestPasswordReset(email) {
    const mail = await this.deps.transactionManager.run(async () => {
      const user = await this.deps.userRepository.findByEmail(email);
      if (!user || user.email_verified_at === null) return null;
      const link = await this.#emailToken('reset', user.id, RESET_TTL);
      return {
        to: user.email,
        subject: 'Recall: відновлення пароля',
        text: `Щоб встановити новий пароль, відкрийте посилання (діє 30 хв):\n${this.#link('reset-password', link)}\n\n${IGNORE}`,
      };
    });
    this.#sendLater(mail);
  }

  /**
   * SRS-FUN-55, UC-03 крок 3: в одній транзакції — токен, новий хеш, used_at, відкликання всіх
   * refresh-токенів користувача, запис password_reset в audit_log. Після COMMIT анулюються
   * видані access-токени.
   * @param {{ token: string, newPassword: string }} input
   */
  async confirmPasswordReset({ token, newPassword }) {
    const userId = await this.deps.transactionManager.run(async () => {
      const row = await this.#consume('reset', token);
      if (isCommonPassword(newPassword)) throw new DomainError('password-too-common');
      await this.deps.userRepository.setPasswordHash(row.user_id, await hashPassword(newPassword));
      await this.deps.refreshTokenRepository.revokeAllForUser(row.user_id);
      await this.deps.auditLogRepository.record({
        actorId: row.user_id,
        action: 'password_reset',
        entity: 'user',
        entityId: row.user_id,
      });
      // Інші невикористані посилання (BR-18) не повинні змінити щойно встановлений пароль.
      await this.deps.emailTokenRepository.deleteUnused('reset', row.user_id);
      return row.user_id;
    });
    await this.revokeAccess(userId);
  }

  /** GET /me. Видалений обліковий запис → 401 (§2.4). @param {string} userId */
  async getProfile(userId) {
    return toProfile(await this.#currentUser(userId));
  }

  /**
   * SRS-FUN-82: лише поточна версія (інакше 422); повторне прийняття не змінює час.
   * @param {string} userId @param {string} termsVersion
   */
  async acceptTerms(userId, termsVersion) {
    if (termsVersion !== TERMS_VERSION) throw new DomainError('terms-version-mismatch');
    const user = await this.#currentUser(userId);
    if (user.terms_version === TERMS_VERSION) return toProfile(user);
    await this.deps.userRepository.acceptTerms(userId, TERMS_VERSION);
    return toProfile(await this.#currentUser(userId));
  }

  /**
   * Перевірка прийняття поточної версії умов використання (SRS-FUN-82) → terms-not-accepted;
   * видалений обліковий запис → 401. Поточна версія в claim `tv` токена — без запиту до БД
   * (BR-25); інакше — за БД, тому прийняття умов діє і для токена, виданого до нього.
   * @param {{ id: string, termsVersion?: string }} tokenUser
   * @returns {Promise<void>}
   */
  async assertTermsAccepted({ id, termsVersion }) {
    if (termsVersion === TERMS_VERSION) return;
    const user = await this.#currentUser(id);
    if (user.terms_version !== TERMS_VERSION) throw new DomainError('terms-not-accepted');
  }

  /**
   * Повторна автентифікація поточним паролем перед передачею власності курсу (SRS-FUN-65)
   * і видаленням облікового запису → 403 reauthentication-failed.
   * @param {string} userId @param {string} password
   */
  async reauthenticate(userId, password) {
    const user = await this.#currentUser(userId);
    const withHash = await this.deps.userRepository.findByEmail(user.email);
    if (!withHash) throw new DomainError('unauthorized');
    const { ok } = await verifyPassword(password, withHash.password_hash);
    if (!ok) throw new DomainError('reauthentication-failed');
  }

  // ---------- внутрішні кроки ----------

  #revocations() {
    if (!this.deps.sessionRevocations) throw new Error('sessionRevocations is not configured');
    return this.deps.sessionRevocations;
  }

  /** Access-токени однієї сесії → 401, її з'єднання Socket.io розриваються. @param {string} sessionId */
  async #revokeSessionAccess(sessionId) {
    await this.#revocations().revokeSession(sessionId);
    this.deps.courseRooms?.disconnectSession(sessionId);
  }

  /** @param {string} userId */
  async #currentUser(userId) {
    const user = await this.deps.userRepository.findById(userId);
    if (!user) throw new DomainError('unauthorized');
    return user;
  }

  /**
   * @param {{ id: string, terms_version: string }} user
   * @param {string} familyId @param {Date} expiresAt
   */
  async #issue(user, familyId, expiresAt) {
    const issuer = this.deps.accessTokenIssuer;
    if (!issuer) throw new Error('accessTokenIssuer is not configured');
    const { token, hash } = newToken();
    const refreshTokenId = await this.deps.refreshTokenRepository.insert({
      userId: user.id,
      familyId,
      tokenHash: hash,
      expiresAt,
    });
    return {
      refreshTokenId,
      body: {
        tokenType: /** @type {const} */ ('Bearer'),
        accessToken: issuer.issue(user.id, familyId, user.terms_version),
        expiresIn: 900,
        refreshToken: token,
        refreshExpiresIn: 2592000,
      },
    };
  }

  /**
   * Новий одноразовий токен; попередні невикористані того самого виду анулюються, крім keepPrevious.
   * @param {import('../../ports/index.js').EmailTokenKind} kind @param {string} userId @param {number} ttl
   * @param {{ keepPrevious?: boolean }} [options]
   */
  async #emailToken(kind, userId, ttl, { keepPrevious = false } = {}) {
    const { token, hash } = newToken();
    if (!keepPrevious) await this.deps.emailTokenRepository.deleteUnused(kind, userId);
    await this.deps.emailTokenRepository.insert(kind, {
      userId,
      tokenHash: hash,
      expiresAt: new Date(Date.now() + ttl),
    });
    return token;
  }

  /** @param {string} userId @param {string} email */
  async #verificationMail(userId, email) {
    const token = await this.#emailToken('verification', userId, VERIFICATION_TTL);
    return {
      to: email,
      subject: 'Recall: підтвердження пошти',
      text: `Щоб підтвердити пошту і завершити реєстрацію в Recall, відкрийте посилання (діє 24 год):\n${this.#link('verify-email', token)}\n\n${IGNORE}`,
    };
  }

  /**
   * Одноразовий токен: існує, не використаний, строк не минув → used_at; інакше 400.
   * Рядок блокується (SELECT … FOR UPDATE): паралельний запит отримає invalid-token (EF-03B).
   * @param {import('../../ports/index.js').EmailTokenKind} kind @param {string} token
   */
  async #consume(kind, token) {
    const tokens = this.deps.emailTokenRepository;
    const row = await tokens.findForUpdate(kind, sha256(token));
    if (!row || row.used_at || row.expires_at.getTime() <= Date.now())
      throw new DomainError('invalid-token');
    // Видалений обліковий запис: токен недійсний.
    if (!(await this.deps.userRepository.findById(row.user_id)))
      throw new DomainError('invalid-token');
    await tokens.markUsed(kind, row.id);
    return row;
  }

  /** Токен у фрагменті URL, який не надсилається на сервер. @param {string} path @param {string} token */
  #link(path, token) {
    return `${this.deps.publicBaseUrl}/${path}#token=${token}`;
  }

  /**
   * Лист після відповіді (SRS-FUN-01, SRS-FUN-55): збій журналюється без токена, без повтору (EF-03A).
   * @param {import('../../ports/index.js').MailMessage | null} mail
   */
  #sendLater(mail) {
    if (!mail) return;
    setImmediate(() =>
      this.deps.mailSender
        .send(mail)
        .catch((err) =>
          this.deps.logger.warn({ err: err?.message, subject: mail.subject }, 'mail failed'),
        ),
    );
  }
}
