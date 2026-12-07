// Усі маршрути REST API /api/v1 (69 операцій docs/api/openapi.yaml), згруповані за контролерами.
import antiCheat from './antiCheat.js';
import attempt from './attempt.js';
import auth from './auth.js';
import course from './course.js';
import generation from './generation.js';
import mockTest from './mockTest.js';
import moderation from './moderation.js';
import monitoring from './monitoring.js';
import plan from './plan.js';
import privacy from './privacy.js';
import progress from './progress.js';

export const routes = [
  ...auth,
  ...privacy,
  ...plan,
  ...progress,
  ...course,
  ...generation,
  ...moderation,
  ...attempt,
  ...antiCheat,
  ...mockTest,
  ...monitoring,
];
