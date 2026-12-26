// Демонстрація моніторингу групи (зріз 7) на dev-стенді docker compose: teacher1 отримує знімок
// GET live-attempts і входить у кімнату курсу «Бази даних (демо)», student1 через REST починає
// практику, відповідає і завершує спробу — у консолі з'являються події attempt.started,
// attempt.answered, attempt.finished. Лише облікові записи seed і константа розробки
// DEV_JWT_SECRET (діє за порожнього JWT_SECRET; production її відхиляє). npm run demo:monitor
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { io } from 'socket.io-client';
import { DEV_JWT_SECRET } from '../src/config/env.js';

const API = 'http://localhost:3000';
const db = new pg.Client('postgres://recall_migrator@127.0.0.1:5433/recall');
await db.connect();

/** @param {string} local */
const userId = async (local) =>
  (await db.query('SELECT id FROM users WHERE email LIKE $1', [`${local}@%`])).rows[0].id;
const [teacher, student] = [await userId('teacher1'), await userId('student1')];
const {
  rows: [course],
} = await db.query(
  `SELECT c.id, t.id AS topic FROM courses c JOIN topics t ON t.course_id = c.id
   WHERE c.title = 'Бази даних (демо)' AND t.archived_at IS NULL ORDER BY t.position LIMIT 1`,
);
await db.end();

/** Access-токен dev-стенда (ті самі параметри, що в createTokenIssuer). @param {string} sub */
const token = (sub) =>
  jwt.sign({ sid: randomUUID() }, DEV_JWT_SECRET, {
    algorithm: 'HS256',
    subject: sub,
    expiresIn: '15m',
    issuer: 'recall',
    audience: 'recall-mobile',
    keyid: 'k1',
  });
/** @param {string} sub @param {string} method @param {string} path @param {object} [body] */
const call = async (sub, method, path, body) => {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token(sub)}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};

// 1. Викладач: знімок активних спроб, далі кімната курсу.
const snapshot = await call(teacher, 'GET', `/courses/${course.id}/live-attempts`);
console.log(`live-attempts: ${snapshot.items.length} активних спроб`);
const socket = io(API, { auth: { token: token(teacher) }, transports: ['websocket'] });
for (const event of ['attempt.started', 'attempt.answered', 'attempt.finished'])
  socket.on(event, (body) => console.log(event, body));
console.log(
  'course.join:',
  await socket.timeout(5000).emitWithAck('course.join', { courseId: course.id }),
);

// 2. Студент: практика за темою, одна відповідь, завершення.
const attempt = await call(student, 'POST', '/attempts', {
  mode: 'practice',
  courseId: course.id,
  topicId: course.topic,
});
const [question] = attempt.questions;
await call(student, 'POST', `/attempts/${attempt.id}/answers`, {
  questionId: question.questionId,
  optionIds: [question.options[0].id],
});
await call(student, 'POST', `/attempts/${attempt.id}/completion`);
setTimeout(() => socket.close(), 1000); // події надходять після COMMIT через setImmediate
