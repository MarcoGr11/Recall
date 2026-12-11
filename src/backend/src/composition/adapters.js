// Створення адаптерів Outbound (спільне для api.js і worker.js).
import { createDb } from '../outbound/db/kysely.js';
import { GENERATION_DEFAULTS } from './createCore.js';
import { createRepositories } from '../outbound/db/repositories/index.js';
import { PgTransactionManager } from '../outbound/db/transactionManager.js';
import { ConsoleMailSender } from '../outbound/mail/consoleMailSender.js';
import { SmtpMailSender } from '../outbound/mail/smtpMailSender.js';
import { PdfjsTextExtractor } from '../outbound/pdf/pdfjsTextExtractor.js';
import { BullMqJobQueue } from '../outbound/queue/bullmqJobQueue.js';
import { LocalFileStorage } from '../outbound/storage/localFileStorage.js';

/**
 * @param {{ env: Record<string, any>, logger: import('pino').Logger, poolMax: number,
 *   redis: import('ioredis').Redis }} options
 */
export function buildAdapters({ env, logger, poolMax, redis }) {
  const db = createDb({
    connectionString: env.DATABASE_URL,
    max: poolMax,
    onError: (err) => logger.warn({ err }, 'idle PostgreSQL connection lost'),
  });
  const transactionManager = new PgTransactionManager(db);
  const mailSender =
    env.MAIL_TRANSPORT === 'smtp'
      ? new SmtpMailSender({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          user: env.SMTP_USER,
          password: env.SMTP_PASSWORD,
          from: env.SMTP_FROM,
          tlsInsecure: env.SMTP_TLS_INSECURE,
        })
      : new ConsoleMailSender(logger);
  const jobQueue = new BullMqJobQueue(redis);
  return {
    db,
    adapters: {
      transactionManager,
      jobQueue,
      mailSender,
      fileStorage: new LocalFileStorage(env.FILE_STORAGE_DIR),
      pdfTextExtractor: new PdfjsTextExtractor(),
      logger,
      ...createRepositories(transactionManager),
    },
  };
}

/** @param {Record<string, any>} env */
export const coreConfig = (env) => ({
  allowedEmailDomains: env.ALLOWED_EMAIL_DOMAINS,
  publicBaseUrl: env.PUBLIC_BASE_URL,
  budget: { dailyUsd: env.BUDGET_DAILY_USD, courseDailyUsd: env.BUDGET_COURSE_DAILY_USD },
  generation: {
    ...GENERATION_DEFAULTS,
    maxTokens: env.LLM_MAX_TOKENS ?? GENERATION_DEFAULTS.maxTokens,
  },
});

/**
 * Завершення процесу за SIGTERM / SIGINT (docker stop).
 * @param {import('pino').Logger} logger
 * @param {() => Promise<unknown>} close
 */
export function onShutdown(logger, close) {
  const stop = (/** @type {string} */ signal) => {
    logger.info({ signal }, 'shutting down');
    close().then(
      () => process.exit(0),
      (err) => {
        logger.error({ err }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
