// LocalFileStorage (IFileStorage, табл. 2.11): PDF у Docker volume під серверним ім'ям UUID;
// тимчасовий файл multer видаляється за будь-якого результату; SHA-256 вмісту — версія джерела
// для idempotency_key (SRS-NFR-REL-02).
/** @typedef {import('../../core/ports/index.js').IFileStorage} IFileStorage */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** @implements {IFileStorage} */
export class LocalFileStorage {
  /** @param {string} dir */
  constructor(dir) {
    this.dir = dir;
  }

  /** @param {string} tempPath */
  async save(tempPath) {
    const key = randomUUID();
    try {
      await mkdir(this.dir, { recursive: true });
      const data = await readFile(tempPath); // ≤ 10 МБ; tmpfs → volume: rename між ФС не працює
      await writeFile(this.resolve(key), data, { flag: 'wx' });
      return { key, sha256: createHash('sha256').update(data).digest() };
    } finally {
      await rm(tempPath, { force: true });
    }
  }

  /** @param {string} key */
  async remove(key) {
    await rm(this.resolve(key), { force: true });
  }

  /** @param {string} key */
  resolve(key) {
    if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error('invalid storage key');
    return join(this.dir, key);
  }
}
