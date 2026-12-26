// Конфігурація процесу: одна zod-схема на роль процесу, fail-fast під час запуску
// (табл. 2.11 CompositionRoot, SRS-NFR-SEC-13). Секрети в production — Docker secrets:
// змінна NAME_FILE містить шлях до файлу секрету.
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { z } from 'zod';

/** Відоме значення середовища розробки: у production процес з ним не стартує. */
export const DEV_JWT_SECRET = 'recall-dev-only-jwt-secret-not-for-production';

/** База посилань у листах поза production (домен за замовчуванням контракту). */
export const DEV_PUBLIC_BASE_URL = 'https://recall.local';

const SECRETS = [
  'JWT_SECRET',
  'JWT_PREVIOUS_SECRET',
  'DATABASE_URL',
  'REDIS_URL',
  'SMTP_PASSWORD',
  'ANTHROPIC_API_KEY',
];

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');
const csv = z
  .string()
  .transform((s) =>
    s
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  )
  .refine((a) => a.length > 0, 'must contain at least one value');
/** IP-адреса або мережа CIDR; префікс 0 довіряв би будь-кому. @param {string} s */
const isProxyAddress = (s) => {
  const [ip, prefix, ...rest] = s.split('/');
  const bits = isIP(ip) === 6 ? 128 : 32;
  return (
    isIP(ip) !== 0 &&
    rest.length === 0 &&
    (prefix === undefined || (/^[1-9]\d{0,2}$/.test(prefix) && Number(prefix) <= bits))
  );
};
const proxies = csv.refine(
  (a) => a.every(isProxyAddress),
  'must be a comma-separated list of IP addresses or CIDR networks',
);
const secret32 = z.string().refine((s) => Buffer.byteLength(s) >= 32, 'must be at least 32 bytes');

const base = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url(),
});

const shared = base.extend({
  REDIS_URL: z.url(),
  ALLOWED_EMAIL_DOMAINS: csv,
  FILE_STORAGE_DIR: z.string().min(1),
  MAIL_TRANSPORT: z.enum(['smtp', 'console']),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().default('Recall <no-reply@recall.local>'),
  SMTP_TLS_INSECURE: bool,
  BUDGET_DAILY_USD: z.coerce.number().positive().default(2),
  BUDGET_COURSE_DAILY_USD: z.coerce.number().positive().default(0.5),
});

const schemas = {
  api: shared.extend({
    PORT: z.coerce.number().int().default(3000),
    JWT_SECRET: secret32,
    JWT_KID: z.string().min(1).default('k1'),
    JWT_PREVIOUS_SECRET: secret32.optional(),
    JWT_PREVIOUS_KID: z.string().min(1).optional(),
    JWT_ISSUER: z.string().min(1).default('recall'),
    JWT_AUDIENCE: z.string().min(1).default('recall-mobile'),
    MIN_APP_VERSION: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .default('0.0.0'),
    // Адреса Reverse Proxy, від якого приймається X-Forwarded-For; порожня — ні від кого.
    TRUST_PROXY: proxies.optional(),
    OPENAPI_PATH: z.string().default('../../docs/api/openapi.yaml'),
    // База посилань у листах: https://{host}/verify-email#token=…, /reset-password#token=…
    PUBLIC_BASE_URL: z
      .url()
      .transform((u) => u.replace(/\/+$/, ''))
      .optional(),
  }),
  worker: shared.extend({
    WORKER_HEALTH_PORT: z.coerce.number().int().default(3001),
    LLM_PROVIDER: z.enum(['stub', 'anthropic']).default('stub'),
    LLM_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    LLM_MAX_TOKENS: z.coerce.number().int().positive().default(8000),
    ANTHROPIC_API_KEY: z.string().optional(),
  }),
  migrate: base,
  seed: base.extend({
    ALLOWED_EMAIL_DOMAINS: csv,
    SEED_PASSWORD: z.string().min(10).max(128).optional(),
  }),
};

/**
 * Читає і перевіряє змінні середовища процесу. Помилка — виняток зі списком змінних
 * (без значень), процес не стартує.
 * @param {'api' | 'worker' | 'migrate' | 'seed'} role
 * @param {NodeJS.ProcessEnv} [source]
 */
export function loadEnv(role, source = process.env) {
  const raw = { ...source };
  for (const key of SECRETS) {
    const file = raw[`${key}_FILE`];
    if (file) raw[key] = readFileSync(file, 'utf8').trim();
  }
  for (const key of Object.keys(raw)) if (raw[key] === '') delete raw[key];
  // Розробка без .env-секретів: константа, яку перевірка нижче відхиляє в production.
  if (role === 'api' && raw.NODE_ENV === 'development') raw.JWT_SECRET ??= DEV_JWT_SECRET;

  const parsed = schemas[role].safeParse(raw);
  const issues = parsed.success
    ? []
    : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  const env = /** @type {Record<string, any>} */ (parsed.data ?? {});

  if (parsed.success) {
    const prod = env.NODE_ENV === 'production';
    if (role === 'seed' && prod) issues.push('NODE_ENV: seed and reset are development-only');
    if (env.JWT_SECRET === DEV_JWT_SECRET && prod)
      issues.push('JWT_SECRET: development value is not allowed in production');
    if (prod && (role === 'api' || role === 'worker') && env.MAIL_TRANSPORT !== 'smtp')
      issues.push('MAIL_TRANSPORT: only smtp is allowed in production');
    if (prod && env.SMTP_TLS_INSECURE) issues.push('SMTP_TLS_INSECURE: not allowed in production');
    if (env.MAIL_TRANSPORT === 'smtp' && !env.SMTP_HOST)
      issues.push('SMTP_HOST: required when MAIL_TRANSPORT=smtp');
    if (env.LLM_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY)
      issues.push('ANTHROPIC_API_KEY: required when LLM_PROVIDER=anthropic');
    if (role === 'api') {
      if (prod && !env.PUBLIC_BASE_URL?.startsWith('https://'))
        issues.push('PUBLIC_BASE_URL: https URL is required in production');
      env.PUBLIC_BASE_URL ??= DEV_PUBLIC_BASE_URL;
      // Без адреси проксі всі клієнти мали б одну IP-адресу і спільний ліміт.
      if (prod && !env.TRUST_PROXY)
        issues.push('TRUST_PROXY: Reverse Proxy address is required in production');
    }
    if (Boolean(env.JWT_PREVIOUS_SECRET) !== Boolean(env.JWT_PREVIOUS_KID))
      issues.push('JWT_PREVIOUS_SECRET, JWT_PREVIOUS_KID: set both or neither');
  }
  if (issues.length) throw new Error(`Invalid environment (${role}):\n  ${issues.join('\n  ')}`);
  return env;
}
