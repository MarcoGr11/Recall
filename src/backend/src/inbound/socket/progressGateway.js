// ProgressGateway (табл. 2.11, §2.4 «Канал WebSocket»): персональна кімната user:{sub}
// призначається сервером (session:{sid} — для розриву однієї сесії); кімнати курсів course:{courseId} — лише owner і co_instructor через
// AccessPolicyService (роль перевіряється під час приєднання, виключення — порт ICourseRooms;
// рішення A-23, A-25). Строк дії токена — на кожній події клієнта і таймером до exp, після
// закінчення або анулювання сесії — подія auth.expired і розрив (SRS-FUN-44). Ліміт 60 подій клієнта за хвилину на
// з'єднання, події поза схемою відхиляються (VER-09). Події ProgressPublisher транслюються після
// COMMIT через setImmediate, винятки слухача перехоплюються (Observer, §2.1.2).
import { Server } from 'socket.io';
import { z } from 'zod';
import { socketAuth } from './socketAuth.js';

export const EVENTS_PER_MINUTE = 60;
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Схеми подій клієнта; інші назви подій відхиляються. */
const CLIENT_EVENTS = {
  'course.join': z.object({ courseId: z.uuid() }).strict(),
};

/**
 * @typedef {{ core: import('../../composition/createCore.js').Core,
 *   logger: import('pino').Logger }} Deps
 */

/**
 * @param {import('node:http').Server} httpServer
 * @param {Deps & { verifyToken: ReturnType<typeof import('../http/middleware/jwtAuth.js').createTokenVerifier> }} deps
 */
export function attachProgressGateway(httpServer, { core, verifyToken, logger }) {
  // CORS не вмикається, токен — лише з auth handshake, не з cookie: CSWSH неможливий (§2.4).
  const io = new Server(httpServer, { serveClient: false });
  const { authService } = core.identity;
  io.use(socketAuth(verifyToken, authService));
  forwardGenerationEvents(io, { core, logger });
  forwardProgressEvents(io, { core, logger });

  io.on('connection', (socket) => {
    const { id: userId, sessionId, exp } = socket.data.user;
    socket.join([`user:${userId}`, `session:${sessionId}`]);

    const expire = () => {
      socket.emit('auth.expired');
      socket.disconnect(true);
    };
    // Таймер гарантує, що після exp з'єднання не отримає жодної події кімнати.
    const timer = setTimeout(expire, Math.min(Math.max(0, exp * 1000 - Date.now()), MAX_TIMER_MS));
    socket.on('disconnect', () => clearTimeout(timer));
    // Анулювання між handshake і входом у кімнати не застало б з'єднання — перевірка після входу.
    const assertActive = () => authService.assertSessionActive(socket.data.user);
    assertActive().catch(expire);

    let windowStart = Date.now();
    let count = 0;
    socket.use(async ([event, payload, ack], next) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (Date.now() >= exp * 1000) return expire();
      if (Date.now() - windowStart >= 60_000) [windowStart, count] = [Date.now(), 0];
      if (++count > EVENTS_PER_MINUTE) return reply({ ok: false, error: 'rate-limited' });
      const schema = CLIENT_EVENTS[/** @type {keyof typeof CLIENT_EVENTS} */ (event)];
      if (!schema?.safeParse(payload).success)
        return reply({ ok: false, error: 'validation-error' });
      try {
        await assertActive();
      } catch {
        return expire();
      }
      next();
    });

    socket.on('course.join', async (/** @type {{ courseId: string }} */ { courseId }, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const role = await core.courses.accessPolicyService.roleInCourse(userId, courseId);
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

/**
 * Надсилання після відповіді слухача: збій доставки не впливає на операцію (best-effort).
 * @param {import('pino').Logger} logger @param {() => Promise<void> | void} send
 */
const later = (logger, send) =>
  setImmediate(async () => {
    try {
      await send();
    } catch (err) {
      logger.warn({ err: /** @type {Error} */ (err).message }, 'socket event not delivered');
    }
  });

/**
 * Події прогресу (SRS-FUN-43) і стану спроб у кімнати курсів. Відповідь — лише в курс питання;
 * початок, виходи і завершення — у курси всіх питань спроби (daily_plan охоплює кілька курсів).
 * Стан для attempt.started і attempt.events читається після COMMIT.
 * @param {import('socket.io').Server} io @param {Deps} deps
 */
export function forwardProgressEvents(io, { core, logger }) {
  const publisher = core.monitoring.progressPublisher;
  const toCourses = (
    /** @type {string[]} */ ids,
    /** @type {string} */ event,
    /** @type {object} */ body,
  ) => ids.length && io.to(ids.map((id) => `course:${id}`)).emit(event, body);
  /** @param {string} attemptId */
  const state = (attemptId) => core.monitoring.antiCheatEventService.liveState(attemptId);

  publisher.on(
    'attempt.answered',
    ({ courseId, studentId, topicId, attemptId, correct, q, timestamp }) =>
      later(logger, () => {
        io.to(`course:${courseId}`).emit('attempt.answered', {
          studentId,
          topicId,
          attemptId,
          correct,
          q,
          timestamp,
        });
      }),
  );

  publisher.on('attempt.started', ({ attemptId }) =>
    later(logger, async () => {
      const s = await state(attemptId);
      if (s)
        toCourses(s.course_ids, 'attempt.started', {
          attemptId,
          studentId: s.user_id,
          mode: s.mode,
          startedAt: s.started_at.toISOString(),
          deadlineAt: s.deadline_at.toISOString(),
        });
    }),
  );

  publisher.on('attempt.events', ({ attemptId, events }) =>
    later(logger, async () => {
      const s = await state(attemptId);
      if (s)
        toCourses(s.course_ids, 'attempt.events', {
          attemptId,
          studentId: s.user_id,
          exitCount: s.exit_count,
          awayMs: s.away_ms,
          eventLimitReached: s.event_limit_reached,
          ...(events && { events }),
          timestamp: new Date().toISOString(),
        });
    }),
  );

  publisher.on('attempt.finished', ({ attemptId, studentId, status, courseIds }) =>
    later(logger, () => {
      toCourses(courseIds, 'attempt.finished', {
        attemptId,
        studentId,
        status,
        timestamp: new Date().toISOString(),
      });
    }),
  );

  // Спроби, завершені за лімітом часу в Generation Worker (результат задачі maintenance).
  publisher.on('maintenance.completed', ({ result }) =>
    later(logger, async () => {
      for (const attemptId of result?.expiredAttemptIds ?? []) {
        const s = await state(attemptId);
        if (s)
          toCourses(s.course_ids, 'attempt.finished', {
            attemptId,
            studentId: s.user_id,
            status: s.status,
            timestamp: new Date().toISOString(),
          });
      }
    }),
  );
}

/**
 * QueueEvents completed / failed черги generation (через JobEventsListener) → подія автору
 * задачі. Доставка best-effort після відповіді слухача: збій не впливає на інші події.
 * @param {import('socket.io').Server} io @param {Deps} deps
 */
export function forwardGenerationEvents(io, { core, logger }) {
  const forward = (/** @type {{ jobId: string }} */ { jobId }) =>
    later(logger, async () => {
      const finished = await core.generation.generationJobService.findFinished(jobId);
      if (finished)
        io.to(`user:${finished.requestedBy}`).emit(`generation.${finished.job.status}`, {
          job: finished.job,
        });
    });
  core.monitoring.progressPublisher.on('generation.completed', forward);
  core.monitoring.progressPublisher.on('generation.failed', forward);
  // Задачі, які узгодження з чергою перевело в dead (BR-19).
  core.monitoring.progressPublisher.on('maintenance.completed', ({ result }) =>
    (result?.deadGenerationJobs ?? []).forEach((/** @type {string} */ jobId) => forward({ jobId })),
  );
}
