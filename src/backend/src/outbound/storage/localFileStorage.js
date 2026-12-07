// LocalFileStorage (IFileStorage, табл. 2.11): PDF у Docker volume під серверним ім'ям UUID;
// тимчасовий файл multer видаляється за будь-якого результату.
/** @typedef {import('../../core/ports/index.js').IFileStorage} IFileStorage */
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rm } from 'node:fs/promises';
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
      await copyFile(tempPath, this.resolve(key)); // tmpfs → volume: rename між ФС не працює
      return key;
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
