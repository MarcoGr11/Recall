// Звірка схеми: БД (після міграцій) ↔ §2.7 docs/2_design.md ↔ enum-схеми docs/api/openapi.yaml.
// Перевіряє: ENUM-типи (табл. 2.29), таблиці, стовпці, типи, NULL/NOT NULL (рис. 2.6),
// довжини varchar/char і точність numeric (рис. 2.6, табл. 2.30), FK і ON DELETE (рис. 2.6,
// табл. 2.30), індекси (табл. 2.31). Будь-яка розбіжність → код виходу 1.
// Запуск: npm run db:verify (DATABASE_URL — БД з застосованими міграціями).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { parse } from 'yaml';
import { createDb } from '../src/outbound/db/kysely.js';

const root = (/** @type {string} */ p) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const design = readFileSync(root('docs/2_design.md'), 'utf8');
const openapi = parse(readFileSync(root('docs/api/openapi.yaml'), 'utf8'));

/** @type {string[]} */
const issues = [];
const fail = (/** @type {string} */ m) => issues.push(m);
const rows = (/** @type {string} */ caption) => {
  const start = design.indexOf(caption);
  if (start < 0) throw new Error(`Не знайдено «${caption}» у 2_design.md`);
  const lines = design.slice(start).split('\n').slice(2);
  const end = lines.findIndex((l) => !l.startsWith('|'));
  return lines.slice(2, end).map((l) =>
    l
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((c) => c.trim()),
  );
};
const list = (/** @type {string} */ s) => s.split(',').map((x) => x.trim());

// --- Документація ---
/** @type {Map<string, string[]>} */
const docEnums = new Map(rows('Таблиця 2.29 –').map(([t, v]) => [t, list(v)]));

const erd = design.slice(design.indexOf('erDiagram'), design.indexOf('Рисунок 2.6 –'));
/** @type {Map<string, Map<string, {type: string, nullable: boolean, note: string}>>} */
const docTables = new Map();
for (const [, table, body] of erd.matchAll(/^ {4}(\w+) \{\n([\s\S]*?)\n {4}\}/gm)) {
  const cols = new Map();
  for (const [, type, name, note = ''] of body.matchAll(
    /^\s+(\w+) (\w+)(?: [A-Z,]+)?(?: "([^"]*)")?$/gm,
  ))
    cols.set(name, { type, nullable: /^NULL\b/.test(note), note });
  docTables.set(table, cols);
}
const relations = [...erd.matchAll(/^ {4}(\w+) \S+ (\w+) :/gm)].map(([, parent, child]) => ({
  parent,
  child,
}));

// Розміри типів: коментарі ERD «VARCHAR(n)», «NUMERIC(p,s)» і типи табл. 2.30.
/** @type {Map<string, string>} */
const docSizes = new Map();
for (const [table, cols] of docTables)
  for (const [name, { note }] of cols) {
    const m = note.match(/\b(VARCHAR|CHAR|NUMERIC)\((\d+(?:,\d+)?)\)/);
    if (m) docSizes.set(`${table}.${name}`, `${m[1].toLowerCase()}(${m[2]})`);
  }
const spec = rows('Таблиця 2.30 –');
for (const [table, fields, types, rule] of spec) {
  const f = list(fields);
  const same = rule.match(/^Як у (\w+)$/)?.[1]; // рядок «Як у <таблиця>»
  if (same) {
    for (const name of f) {
      const size = docSizes.get(`${same}.${name}`);
      if (size) docSizes.set(`${table}.${name}`, size);
    }
    continue;
  }
  const t = types.split(/,\s(?=[a-z])/).map((x) => x.trim());
  f.forEach((name, i) => {
    const m = (t.length === f.length ? t[i] : t[0]).match(
      /^(varchar|char|numeric)\((\d+(?:,\d+)?)\)$/,
    );
    if (m) docSizes.set(`${table}.${name}`, `${m[1]}(${m[2]})`);
  });
}

// ON DELETE CASCADE з табл. 2.30: кінцеве «, CASCADE» стосується всіх FK клітинки,
// інакше — лише цілі, за якою безпосередньо йде CASCADE.
/** @type {Set<string>} */
const docCascade = new Set();
for (const [table, , , rule] of spec) {
  if (!rule.includes('→')) continue;
  const targets = /,\s*CASCADE$/.test(rule)
    ? [...rule.matchAll(/→\s*(\w+)/g)].map((m) => m[1])
    : [...rule.matchAll(/(\w+)(?:\s*\([^)]*\))?\s+CASCADE/g)].map((m) => m[1]);
  for (const target of targets) docCascade.add(`${table}→${target}`);
}

const normIndex = (/** @type {string} */ s) =>
  s
    .replace(/::[\w ]+/g, '')
    .replace(/[()"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
const docIndexes = rows('Таблиця 2.31 –').map(([name, target, kind]) => {
  const m = target.match(/^(\w+) (\(.*)$/);
  if (!m) throw new Error(`Не розібрано індекс ${name}: ${target}`);
  return { name, table: m[1], def: normIndex(m[2]), kind };
});

// --- БД ---
const db = createDb({ connectionString: process.env.DATABASE_URL ?? '', max: 1 });
try {
  const q = async (/** @type {import('kysely').RawBuilder<any>} */ s) => (await s.execute(db)).rows;

  const dbEnums = new Map(
    (
      await q(sql`SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
        FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
        JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' GROUP BY t.typname`)
    ).map((r) => [r.typname, r.labels]),
  );
  for (const name of new Set([...docEnums.keys(), ...dbEnums.keys()])) {
    const a = docEnums.get(name)?.join(',');
    const b = dbEnums.get(name)?.join(',');
    if (a !== b) fail(`ENUM ${name}: табл. 2.29 [${a ?? '—'}] ≠ БД [${b ?? '—'}]`);
  }
  const snake = (/** @type {string} */ s) =>
    s.replace(/(?<!^)[A-Z]/g, (c) => `_${c}`).toLowerCase();
  let openapiMatched = 0;
  for (const [schema, def] of Object.entries(openapi.components.schemas)) {
    if (!def.enum) continue;
    const type = snake(schema);
    if (!dbEnums.has(type)) continue; // напр. PlanEmptyReason — не тип БД
    openapiMatched++;
    if (def.enum.join(',') !== dbEnums.get(type).join(','))
      fail(`openapi ${schema} [${def.enum}] ≠ БД ${type} [${dbEnums.get(type)}]`);
  }

  const cols = await q(sql`SELECT table_name, column_name, data_type, udt_name, is_nullable,
      character_maximum_length, numeric_precision, numeric_scale
    FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name NOT LIKE 'kysely_%' ORDER BY table_name, ordinal_position`);
  /** @type {Map<string, Map<string, any>>} */
  const dbTables = new Map();
  for (const c of cols) {
    if (!dbTables.has(c.table_name)) dbTables.set(c.table_name, new Map());
    dbTables.get(c.table_name)?.set(c.column_name, c);
  }
  const TYPE = {
    timestamptz: 'timestamptz',
    varchar: 'varchar',
    char: 'bpchar',
    integer: 'int4',
    smallint: 'int2',
    boolean: 'bool',
    smallint_array: '_int2',
  };
  for (const table of new Set([...docTables.keys(), ...dbTables.keys()])) {
    const d = docTables.get(table);
    const b = dbTables.get(table);
    if (!d || !b) {
      fail(`Таблиця ${table}: ${d ? 'відсутня в БД' : 'відсутня на рис. 2.6'}`);
      continue;
    }
    for (const name of new Set([...d.keys(), ...b.keys()])) {
      const dc = d.get(name);
      const bc = b.get(name);
      const id = `${table}.${name}`;
      if (!dc || !bc) {
        fail(`Стовпець ${id}: ${dc ? 'відсутній у БД' : 'відсутній на рис. 2.6'}`);
        continue;
      }
      const want = TYPE[/** @type {keyof TYPE} */ (dc.type)] ?? dc.type;
      if (want !== bc.udt_name) fail(`Тип ${id}: рис. 2.6 ${dc.type} ≠ БД ${bc.udt_name}`);
      if (dc.nullable !== (bc.is_nullable === 'YES'))
        fail(`NULL ${id}: рис. 2.6 ${dc.nullable ? 'NULL' : 'NOT NULL'} ≠ БД ${bc.is_nullable}`);
      const size = docSizes.get(id);
      const dbSize =
        bc.udt_name === 'numeric'
          ? `numeric(${bc.numeric_precision},${bc.numeric_scale})`
          : bc.character_maximum_length && `${dc.type}(${bc.character_maximum_length})`;
      if (size ? size !== dbSize : dbSize && dc.type !== 'char')
        fail(`Розмір ${id}: документація ${size ?? 'не вказує'} ≠ БД ${dbSize ?? 'без обмеження'}`);
    }
  }

  const fks =
    await q(sql`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent,
      c.confdeltype AS action, c.conname FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public'`);
  const fkPairs = new Set(fks.map((f) => `${f.child}→${f.parent}`));
  for (const { parent, child } of relations)
    if (!fkPairs.has(`${child}→${parent}`))
      fail(`Зв'язок рис. 2.6 ${parent} → ${child}: FK відсутній`);
  for (const f of fks) {
    const cascade = docCascade.has(`${f.child}→${f.parent}`);
    if (cascade ? f.action !== 'c' : f.action !== 'r')
      fail(
        `FK ${f.conname}: очікується ON DELETE ${cascade ? 'CASCADE' : 'RESTRICT'}, у БД '${f.action}'`,
      );
  }
  for (const pair of docCascade)
    if (!fks.some((f) => `${f.child}→${f.parent}` === pair && f.action === 'c'))
      fail(`CASCADE ${pair} з табл. 2.30 відсутній у БД`);

  const idx = new Map(
    (
      await q(sql`SELECT i.indexname, i.tablename, i.indexdef, x.indisunique
        FROM pg_indexes i JOIN pg_class c ON c.relname = i.indexname
        JOIN pg_index x ON x.indexrelid = c.oid WHERE i.schemaname = 'public'`)
    ).map((r) => [r.indexname, r]),
  );
  for (const want of docIndexes) {
    const got = idx.get(want.name);
    if (!got) {
      fail(`Індекс ${want.name} відсутній у БД`);
      continue;
    }
    const m = got.indexdef.match(/ USING (\w+) (.*)$/);
    const def = normIndex(m[2]);
    if (got.tablename !== want.table || def !== want.def)
      fail(
        `Індекс ${want.name}: табл. 2.31 «${want.table} ${want.def}» ≠ БД «${got.tablename} ${def}»`,
      );
    if (/UNIQUE|Унікальний/i.test(want.kind) !== got.indisunique)
      fail(`Індекс ${want.name}: унікальність не збігається з табл. 2.31`);
    if ((want.kind === 'BRIN') !== (m[1] === 'brin')) fail(`Індекс ${want.name}: метод ${m[1]}`);
  }

  console.log(
    `ENUM: ${docEnums.size} (openapi: ${openapiMatched}); таблиць: ${docTables.size}; ` +
      `зв'язків: ${relations.length}; CASCADE: ${docCascade.size}; індексів: ${docIndexes.length}`,
  );
} finally {
  await db.destroy();
}
if (issues.length) {
  console.error(`Розбіжностей: ${issues.length}\n  ${issues.join('\n  ')}`);
  process.exit(1);
}
console.log('Розбіжностей: 0');
