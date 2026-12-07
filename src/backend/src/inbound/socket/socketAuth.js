// SocketAuthMiddleware (табл. 2.11): access-токен лише з поля auth handshake Socket.io;
// токен у query-рядку не приймається.

/**
 * @param {ReturnType<typeof import('../http/middleware/jwtAuth.js').createTokenVerifier>} verifyToken
 * @returns {(socket: import('socket.io').Socket, next: (err?: Error) => void) => void}
 */
export const socketAuth = (verifyToken) => (socket, next) => {
  try {
    socket.data.user = verifyToken(socket.handshake.auth?.token);
    next();
  } catch {
    next(new Error('unauthorized'));
  }
};
