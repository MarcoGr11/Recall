// SmtpMailSender (IMailSender, табл. 2.11): nodemailer, лише STARTTLS (requireTLS),
// тайм-аут з'єднання 10 с; збій журналюється викликачем без повтору.
/** @typedef {import('../../core/ports/index.js').IMailSender} IMailSender */
import nodemailer from 'nodemailer';

/** @implements {IMailSender} */
export class SmtpMailSender {
  /**
   * @param {{ host: string, port: number, user?: string, password?: string, from: string,
   *   tlsInsecure?: boolean }} options tlsInsecure — лише dev (Mailpit із самопідписаним
   *   сертифікатом); у production заборонено схемою env
   */
  constructor({ host, port, user, password, from, tlsInsecure = false }) {
    this.from = from;
    this.transport = nodemailer.createTransport({
      host,
      port,
      secure: false,
      requireTLS: true,
      connectionTimeout: 10_000,
      auth: user ? { user, pass: password } : undefined,
      tls: { rejectUnauthorized: !tlsInsecure },
    });
  }

  /** @type {import('../../core/ports/index.js').IMailSender['send']} */
  async send({ to, subject, text }) {
    await this.transport.sendMail({ from: this.from, to, subject, text });
  }
}
