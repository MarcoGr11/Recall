// UploadMiddleware (табл. 2.11, SRS-NFR-SEC-07): multipart у тимчасовий файл на диску.
// pdf: ≤ 10 МБ, application/pdf і сигнатура %PDF, ≤ 3 частин, поле structure ≤ 64 КБ;
// import: CSV або JSON ≤ 1 МБ (SRS-FUN-57).
import { open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import multer from 'multer';
import { DomainError } from '../../../core/errors/index.js';

const KINDS = {
  pdf: { fileSize: 10 * 1024 * 1024, parts: 3, types: ['application/pdf'] },
  import: { fileSize: 1024 * 1024, parts: 1, types: ['text/csv', 'application/json'] },
};

/** @param {string} path */
async function hasPdfSignature(path) {
  const fh = await open(path, 'r');
  try {
    const { buffer } = await fh.read(Buffer.alloc(4), 0, 4, 0);
    return buffer.toString('latin1') === '%PDF';
  } finally {
    await fh.close();
  }
}

/** @param {keyof typeof KINDS} kind @returns {import('express').RequestHandler} */
export function upload(kind) {
  const { fileSize, parts, types } = KINDS[kind];
  const single = multer({
    dest: tmpdir(),
    limits: { fileSize, files: 1, parts, fieldSize: 64 * 1024 },
    fileFilter: (_req, file, cb) =>
      types.includes(file.mimetype)
        ? cb(null, true)
        : cb(new DomainError('unsupported-media-type')),
  }).single('file');

  return (req, res, next) => {
    // Тимчасовий файл видаляється за будь-якого результату (§2.4, «Файли»).
    res.on('close', () => req.file && rm(req.file.path, { force: true }).catch(() => {}));
    single(req, res, async (err) => {
      if (err instanceof multer.MulterError)
        return next(
          new DomainError(
            err.code === 'LIMIT_FILE_SIZE' ? 'payload-too-large' : 'validation-error',
          ),
        );
      if (err) return next(err);
      if (kind === 'pdf' && req.file && !(await hasPdfSignature(req.file.path)))
        return next(new DomainError('unsupported-media-type'));
      next();
    });
  };
}
