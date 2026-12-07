// Спільне налаштування всіх проєктів Vitest: мережеві виклики лише до локальних сервісів
// (PostgreSQL, Redis, supertest). Справжній Claude API у тестах заборонено (CLAUDE.md §7).
import nock from 'nock';

nock.disableNetConnect();
nock.enableNetConnect((host) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host));
