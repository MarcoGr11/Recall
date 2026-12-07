// ConsoleMailSender (IMailSender, табл. 2.11): dev і test — лист записується в журнал
// замість надсилання; у production заборонено (MAIL_TRANSPORT=smtp).
/** @typedef {import('../../core/ports/index.js').IMailSender} IMailSender */

/** @implements {IMailSender} */
export class ConsoleMailSender {
  /** @param {import('pino').Logger} logger */
  constructor(logger) {
    this.logger = logger;
  }

  /** @type {import('../../core/ports/index.js').IMailSender['send']} */
  async send(mail) {
    this.logger.info({ mail }, 'mail (console transport)');
  }
}
