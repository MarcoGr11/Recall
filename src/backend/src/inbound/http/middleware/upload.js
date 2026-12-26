// UploadMiddleware (табл. 2.11, SRS-NFR-SEC-07): multipart у тимчасовий файл на диску.
// pdf: ≤ 10 МБ, application/pdf і сигнатура %PDF, ≤ 3 частин, поле structure ≤ 64 КБ —
// текстове або частина application/json з ім'ям файлу (так її надсилає FormData з Blob);
// import: CSV або JSON ≤ 1 МБ (SRS-FUN-57).
import { open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import multer from 'multer';
import { DomainError } from '../../../core/errors/index.js';

const FIELD_SIZE = 64 * 1024;
/** @type {Record<'pdf' | 'import', { fileSize: number, parts: number, types: string[], json: string[] }>} */
const KINDS = {
  pdf: { fileSize: 10 * 1024 * 1024, parts: 3, types: ['application/pdf'], json: ['structure'] },
  import: { fileSize: 1024 * 1024, parts: 1, types: ['text/csv', 'application/json'], json: [] },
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

/** @param {string} field @param {string} detail */
const invalid = (field, detail) =>
  new DomainError('validation-error', { errors: [{ pointer: field && `/${field}`, detail }] });

/** @param {keyof typeof KINDS} kind @returns {import('express').RequestHandler} */
export function upload(kind) {
  const { fileSize, parts, types, json } = KINDS[kind];
  const parse = multer({
    dest: tmpdir(),
    limits: { fileSize, files: 1 + json.length, parts, fieldSize: FIELD_SIZE },
    fileFilter: (_req, file, cb) => {
      if (json.includes(file.fieldname))
        return file.mimetype === 'application/json'
          ? cb(null, true)
          : cb(invalid(file.fieldname, 'Очікується частина application/json'));
      return types.includes(file.mimetype)
        ? cb(null, true)
        : cb(new DomainError('unsupported-media-type'));
    },
  }).fields([{ name: 'file', maxCount: 1 }, ...json.map((name) => ({ name, maxCount: 1 }))]);

  return (req, res, next) => {
    const files = () =>
      Object.values(/** @type {Record<string, Express.Multer.File[]>} */ (req.files ?? {})).flat();
    // Тимчасові файли видаляються за будь-якого результату (§2.4, «Файли»).
    res.on('close', () => {
      for (const f of files()) rm(f.path, { force: true }).catch(() => {});
    });
    parse(req, res, async (err) => {
      if (err instanceof multer.MulterError)
        return next(
          err.code === 'LIMIT_FILE_SIZE'
            ? new DomainError('payload-too-large')
            : err.field
              ? invalid(err.field, 'Неочікувана частина multipart')
              : new DomainError('validation-error'),
        );
      // Помилки розбору busboy не мають коду, збої диска (ENOSPC тощо) — мають і лишаються 500.
      if (err)
        return next(
          err instanceof DomainError || err.code ? err : invalid('', 'Пошкоджене тіло multipart'),
        );
      try {
        const byName = /** @type {Record<string, Express.Multer.File[]>} */ (req.files ?? {});
        // JSON-частина з ім'ям файлу → те саме поле тіла, що й текстова частина.
        for (const name of json) {
          const [part] = byName[name] ?? [];
          if (!part) continue;
          if (part.size > FIELD_SIZE || name in req.body)
            return next(invalid(name, 'Частина structure — одна, не більше 64 КБ'));
          req.body[name] = await readFile(part.path, 'utf8');
        }
        req.file = byName.file?.[0];
        if (req.file?.originalname.includes('\0'))
          return next(invalid('file', "Ім'я файлу містить символ U+0000"));
        if (kind === 'pdf' && req.file && !(await hasPdfSignature(req.file.path)))
          return next(new DomainError('unsupported-media-type'));
        next();
      } catch (e) {
        next(e);
      }
    });
  };
}
