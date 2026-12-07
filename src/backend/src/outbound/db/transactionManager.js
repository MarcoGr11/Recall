// PgTransactionManager (Unit of Work, §2.1.2): поточна транзакція — в AsyncLocalStorage,
// репозиторії отримують виконавця запитів через executor().
/** @typedef {import('../../core/ports/index.js').ITransactionManager} ITransactionManager */
import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'kysely';

/** @implements {ITransactionManager} */
export class PgTransactionManager {
  #als = new AsyncLocalStorage();

  /** @param {import('kysely').Kysely<any>} db */
  constructor(db) {
    this.db = db;
  }

  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  run(fn) {
    if (this.#als.getStore()) return fn(); // вкладений виклик — та сама транзакція
    return this.db.transaction().execute((trx) => this.#als.run(trx, fn));
  }

  /** Поточна транзакція або пул. @returns {import('kysely').Kysely<any>} */
  executor() {
    return this.#als.getStore() ?? this.db;
  }

  async ping() {
    await sql`select 1`.execute(this.db);
  }
}
