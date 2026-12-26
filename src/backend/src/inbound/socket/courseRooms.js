// Кімнати курсів Socket.io (порт ICourseRooms): після видалення курсу або виключення учасника
// з'єднання залишають кімнату course:{courseId} (SRS-FUN-66, SRS-FUN-67); після анулювання сесій
// з'єднання користувача або сесії отримують auth.expired і розриваються (SRS-NFR-SEC-01).

/** @returns {import('../../core/ports/index.js').ICourseRooms & { bind: (io: import('socket.io').Server) => void }} */
export function createCourseRooms() {
  /** @type {import('socket.io').Server | null} */
  let io = null;
  const disconnect = (/** @type {string} */ room) => {
    io?.in(room).emit('auth.expired');
    io?.in(room).disconnectSockets(true);
  };
  return {
    bind(server) {
      io = server;
    },
    closeCourse(courseId) {
      io?.in(`course:${courseId}`).socketsLeave(`course:${courseId}`);
    },
    removeUser(courseId, userId) {
      io?.in(`user:${userId}`).socketsLeave(`course:${courseId}`);
    },
    disconnectUser: (userId) => disconnect(`user:${userId}`),
    disconnectSession: (sessionId) => disconnect(`session:${sessionId}`),
  };
}
