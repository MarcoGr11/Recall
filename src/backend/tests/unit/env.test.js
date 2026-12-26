// Fail-fast конфігурації (табл. 2.11 CompositionRoot, SRS-NFR-SEC-13).
import { describe, expect, it } from 'vitest';
import { DEV_JWT_SECRET, loadEnv } from '../../src/config/env.js';

const API = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgres://u:p@localhost:5432/recall',
  REDIS_URL: 'redis://localhost:6379',
  ALLOWED_EMAIL_DOMAINS: 'chnu.edu.ua',
  FILE_STORAGE_DIR: '/tmp/recall',
  MAIL_TRANSPORT: 'console',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadEnv', () => {
  it('accepts a valid configuration and applies defaults', () => {
    const env = loadEnv('api', API);
    expect(env.ALLOWED_EMAIL_DOMAINS).toEqual(['chnu.edu.ua']);
    expect(env.BUDGET_DAILY_USD).toBe(2);
    expect(env.BUDGET_COURSE_DAILY_USD).toBe(0.5);
  });

  it('PUBLIC_BASE_URL: development default, https required in production', () => {
    expect(loadEnv('api', API).PUBLIC_BASE_URL).toBe('https://recall.local');
    expect(loadEnv('api', { ...API, PUBLIC_BASE_URL: 'https://r.example/' }).PUBLIC_BASE_URL).toBe(
      'https://r.example',
    );
    const prod = {
      ...API,
      NODE_ENV: 'production',
      MAIL_TRANSPORT: 'smtp',
      SMTP_HOST: 'h',
      TRUST_PROXY: '10.77.0.10',
    };
    expect(() => loadEnv('api', prod)).toThrow(/PUBLIC_BASE_URL/);
    expect(() => loadEnv('api', { ...prod, PUBLIC_BASE_URL: 'http://r.example' })).toThrow(
      /PUBLIC_BASE_URL/,
    );
    expect(loadEnv('api', { ...prod, PUBLIC_BASE_URL: 'https://r.example' }).PUBLIC_BASE_URL).toBe(
      'https://r.example',
    );
  });

  it('TRUST_PROXY: nobody in development, required in production, only addresses (BR-17)', () => {
    expect(loadEnv('api', API).TRUST_PROXY).toBeUndefined();
    expect(loadEnv('api', { ...API, TRUST_PROXY: '10.0.0.2, fd00::/8' }).TRUST_PROXY).toEqual([
      '10.0.0.2',
      'fd00::/8',
    ]);
    for (const bad of [
      '1',
      'true',
      'caddy',
      '0.0.0.0/0',
      '10.0.0.0/33',
      '10.0.0.0/8/8',
      '10.0.0.0/',
    ])
      expect(() => loadEnv('api', { ...API, TRUST_PROXY: bad }), bad).toThrow(/TRUST_PROXY/);
    const prod = {
      ...API,
      NODE_ENV: 'production',
      MAIL_TRANSPORT: 'smtp',
      SMTP_HOST: 'h',
      PUBLIC_BASE_URL: 'https://r.example',
    };
    expect(() => loadEnv('api', prod)).toThrow(/TRUST_PROXY/);
  });

  it.each([
    ['missing variable', { DATABASE_URL: undefined }, /DATABASE_URL/],
    ['JWT_SECRET shorter than 32 bytes', { JWT_SECRET: 'short' }, /JWT_SECRET/],
    ['empty ALLOWED_EMAIL_DOMAINS', { ALLOWED_EMAIL_DOMAINS: ' , ' }, /ALLOWED_EMAIL_DOMAINS/],
    [
      'dev JWT_SECRET in production',
      {
        NODE_ENV: 'production',
        MAIL_TRANSPORT: 'smtp',
        SMTP_HOST: 'h',
        JWT_SECRET: DEV_JWT_SECRET,
      },
      /development value/,
    ],
    ['console mail in production', { NODE_ENV: 'production' }, /MAIL_TRANSPORT/],
    [
      'insecure SMTP TLS in production',
      { NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp', SMTP_HOST: 'h', SMTP_TLS_INSECURE: 'true' },
      /SMTP_TLS_INSECURE/,
    ],
  ])('fails on %s', (_name, patch, message) => {
    expect(() => loadEnv('api', { ...API, ...patch })).toThrow(message);
  });

  it('worker requires ANTHROPIC_API_KEY only for LLM_PROVIDER=anthropic', () => {
    const { JWT_SECRET: _s, ...worker } = API;
    expect(loadEnv('worker', worker).LLM_PROVIDER).toBe('stub');
    expect(() => loadEnv('worker', { ...worker, LLM_PROVIDER: 'anthropic' })).toThrow(
      /ANTHROPIC_API_KEY/,
    );
  });
});

describe('loadEnv JWT_SECRET default', () => {
  it('falls back to the dev constant only in development', () => {
    const { JWT_SECRET: _s, ...noSecret } = API;
    expect(loadEnv('api', { ...noSecret, NODE_ENV: 'development' }).JWT_SECRET).toBe(
      DEV_JWT_SECRET,
    );
    expect(() => loadEnv('api', { ...noSecret, NODE_ENV: 'test' })).toThrow(/JWT_SECRET/);
    expect(() =>
      loadEnv('api', {
        ...noSecret,
        NODE_ENV: 'production',
        MAIL_TRANSPORT: 'smtp',
        SMTP_HOST: 'h',
      }),
    ).toThrow(/JWT_SECRET/);
  });
});

describe('loadEnv migrate role', () => {
  it('needs only the database settings in production', () => {
    const env = loadEnv('migrate', { NODE_ENV: 'production', DATABASE_URL: API.DATABASE_URL });
    expect(env.NODE_ENV).toBe('production');
  });
});
