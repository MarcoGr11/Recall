// PdfjsTextExtractor (IPdfTextExtractor, табл. 2.11): не більше 2 потоків worker_threads
// одночасно, тайм-аут 30 с на документ, resourceLimits 256 МБ.
/** @typedef {import('../../core/ports/index.js').IPdfTextExtractor} IPdfTextExtractor */
import { Worker } from 'node:worker_threads';

const WORKER_URL = new URL('./pdfWorker.js', import.meta.url);

/** @implements {IPdfTextExtractor} */
export class PdfjsTextExtractor {
  #active = 0;
  /** @type {(() => void)[]} */
  #waiting = [];

  constructor({ concurrency = 2, timeoutMs = 30_000, memoryMb = 256 } = {}) {
    this.concurrency = concurrency;
    this.timeoutMs = timeoutMs;
    this.memoryMb = memoryMb;
  }

  /** @param {string} path @param {number} [maxPages] */
  async extract(path, maxPages) {
    if (this.#active >= this.concurrency)
      await new Promise((r) => this.#waiting.push(() => r(undefined)));
    this.#active += 1;
    try {
      return await this.#run(path, maxPages);
    } finally {
      this.#active -= 1;
      this.#waiting.shift()?.();
    }
  }

  /**
   * @param {string} path @param {number} [maxPages]
   * @returns {Promise<import('../../core/ports/index.js').PdfText>}
   */
  #run(path, maxPages) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(WORKER_URL, {
        workerData: { path, maxPages },
        resourceLimits: { maxOldGenerationSizeMb: this.memoryMb },
      });
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error('PDF text extraction timed out'));
      }, this.timeoutMs);
      worker.once('message', (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      worker.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      worker.once('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`PDF worker exited with code ${code}`));
      });
    });
  }
}
