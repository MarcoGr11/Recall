// ProgressGateway (табл. 2.11, §2.4 «Канал WebSocket»): персональна кімната user:{sub}
// призначається сервером; кімнати курсів course:{courseId} — лише owner і co_instructor
// через AccessPolicyService. Каркас: трансляцію подій ProgressPublisher, ліміт 60 подій/хв
// і auth.expired буде додано разом із модулем monitoring.
import { Server } from 'socket.io';
import { UUID_RE } from '../http/middleware/courseRoleGuard.js';
import { socketAuth } from './socketAuth.js';

/**
 * @param {import('node:http').Server} httpServer
 * @param {{ core: import('../../composition/createCore.js').Core,
 *   verifyToken: ReturnType<typeof import('../http/middleware/jwtAuth.js').createTokenVerifier>,
 *   logger: import('pino').Logger }} deps
 */
export function attachProgressGateway(httpServer, { core, verifyToken, logger }) {
  const io = new Server(httpServer, { serveClient: false }); // CORS не вмикається (§2.4)
  io.use(socketAuth(verifyToken));

  io.on('connection', (socket) => {
    socket.join(`user:${socket.data.user.id}`);

    socket.on('course.join', async (/** @type {any} */ payload, /** @type {Function} */ ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const courseId = String(payload?.courseId ?? '');
      if (!UUID_RE.test(courseId)) return reply({ ok: false, error: 'validation-error' });
      try {
        const role = await core.courses.accessPolicyService.roleInCourse(
          socket.data.user.id,
          courseId,
        );
        if (role !== 'owner' && role !== 'co_instructor')
          return reply({ ok: false, error: 'forbidden' });
        await socket.join(`course:${courseId}`);
        reply({ ok: true });
      } catch (err) {
        logger.warn({ err: /** @type {Error} */ (err).message }, 'course.join failed');
        reply({ ok: false, error: /** @type {any} */ (err).type ?? 'internal-error' });
      }
    });
  });
  return io;
}
