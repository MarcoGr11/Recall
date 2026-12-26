// SocketAuthMiddleware (табл. 2.11): access-токен лише з поля auth handshake Socket.io;
// токен у query-рядку не приймається; токен анульованої сесії відхиляється.

/**
 * @param {ReturnType<typeof import('../http/middleware/jwtAuth.js').createTokenVerifier>} verifyToken
 * @param {Pick<import('../../core/modules/identity/index.js').AuthService, 'assertSessionActive'>} authService
 * @returns {(socket: import('socket.io').Socket, next: (err?: Error) => void) => Promise<void>}
 */
export const socketAuth = (verifyToken, authService) => async (socket, next) => {
  try {
    socket.data.user = verifyToken(socket.handshake.auth?.token);
    await authService.assertSessionActive(socket.data.user);
    next();
  } catch {
    next(new Error('unauthorized'));
  }
};
