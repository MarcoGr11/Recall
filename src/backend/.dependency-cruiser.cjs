// Правило залежностей Inbound → Core → Ports ← Outbound і межі модулів (§2.1.1, §2.3).
// Core не імпортує інфраструктурні бібліотеки; модулі Core звертаються один до одного
// лише через index.js модуля.
// Шляхи відносно кореня репозиторію (npm run depcruise).
const S = '^src/backend/src/';

const INFRA = [
  'express',
  'socket.io',
  'kysely',
  'pg',
  'bullmq',
  'ioredis',
  'nodemailer',
  '@anthropic-ai/sdk',
  'pino',
  'pino-http',
  'multer',
  'pdfjs-dist',
  'helmet',
  'express-rate-limit',
  'rate-limit-redis',
  'jsonwebtoken',
  'swagger-ui-express',
];

module.exports = {
  forbidden: [
    {
      name: 'core-no-infrastructure',
      comment:
        'Core не залежить від Express, Socket.io, Kysely, pg, BullMQ, nodemailer, SDK Anthropic',
      severity: 'error',
      from: { path: S + 'core/' },
      to: {
        dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer'],
        path: `node_modules/(${INFRA.join('|')})/`,
      },
    },
    {
      name: 'core-no-outer-layers',
      comment: 'Core не імпортує Inbound, Outbound, Composition і config',
      severity: 'error',
      from: { path: S + 'core/' },
      to: { path: S + '(inbound|outbound|composition|config)/' },
    },
    {
      name: 'domain-pure',
      comment: 'Чисті функції domain/ не імпортують нічого, крім errors/ і domain/',
      severity: 'error',
      from: { path: S + 'core/domain/' },
      to: { path: S + '', pathNot: S + 'core/(domain|errors)/' },
    },
    {
      name: 'module-boundaries',
      comment: 'Модуль Core звертається до іншого модуля лише через його index.js',
      severity: 'error',
      from: { path: S + 'core/modules/([^/]+)/' },
      to: {
        path: S + 'core/modules/([^/]+)/',
        pathNot: [S + 'core/modules/$1/', S + 'core/modules/[^/]+/index\\.js$'],
      },
    },
    {
      name: 'inbound-not-outbound',
      comment: 'Inbound не звертається до Outbound напряму — лише через Core (порти)',
      severity: 'error',
      from: { path: S + 'inbound/' },
      to: { path: S + 'outbound/' },
    },
    {
      name: 'outbound-not-inbound',
      severity: 'error',
      from: { path: S + 'outbound/' },
      to: { path: S + '(inbound|composition)/' },
    },
    {
      name: 'outbound-only-ports-and-errors',
      comment: 'Outbound реалізує порти: з Core бачить лише ports/ і errors/',
      severity: 'error',
      from: { path: S + 'outbound/' },
      to: { path: S + 'core/', pathNot: S + 'core/(ports|errors)/' },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'no-orphans',
      severity: 'warn',
      from: {
        orphan: true,
        pathNot: ['\\.d\\.ts$', '(^|/)\\.[^/]+\\.(js|cjs|mjs)$', 'core/ports/index\\.js$'],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: false,
    combinedDependencies: true,
    reporterOptions: { text: { highlightFocused: true } },
  },
};
