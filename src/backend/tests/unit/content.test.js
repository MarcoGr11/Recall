// Зріз 3 «Теми, контрольні заходи і питання вручну»: чисті правила (Жаккар SRS-FUN-32 і
// SRS-FUN-78, правильні варіанти за типом, межі редагування схваленого питання, порядок тем) і
// інваріанти CourseService та ModerationService на підробках портів (SRS-FUN-07, SRS-FUN-08,
// SRS-FUN-12, SRS-FUN-56, SRS-FUN-63, SRS-FUN-64).
import { describe, expect, it } from 'vitest';
import {
  DUPLICATE_THRESHOLD,
  findDuplicate,
  jaccard,
  jaccardFilter,
} from '../../src/core/domain/jaccard.js';
import { CourseService } from '../../src/core/modules/courses/index.js';
import { placeTopic } from '../../src/core/modules/courses/rules.js';
import { ModerationService } from '../../src/core/modules/generation/index.js';
import { isTextOnlyChange, optionsError } from '../../src/core/modules/generation/rules.js';

const C = 'course-1';
const U = 'user-1';
const AT = new Date('2026-12-08T10:00:00.000Z');

describe('Jaccard on word trigrams (SRS-FUN-32, SRS-FUN-78)', () => {
  it('identical texts → 1, case and punctuation are ignored', () => {
    expect(jaccard('Що таке третя нормальна форма?', 'що ТАКЕ третя, нормальна форма')).toBe(1);
  });

  it('|∩| / |∪| of word trigrams', () => {
    // a: {a b c, b c d}; b: {a b c, b c e} → 1 / 3
    expect(jaccard('a b c d', 'a b c e')).toBeCloseTo(1 / 3);
    expect(jaccard('a b c', 'd e f')).toBe(0);
  });

  it('fewer than three words: 1 only for equal normalized texts', () => {
    expect(jaccard('Індекс дерева', 'Індекс графа')).toBe(0);
    expect(jaccard('B-дерево', 'b дерево')).toBe(1);
    expect(jaccard('Нормалізація!', 'нормалізація')).toBe(1);
    expect(jaccard('два слова', 'два слова і ще')).toBe(0);
  });

  it('jaccardFilter keeps items with J ≤ threshold', () => {
    const items = [{ stem: 'a b c d' }, { stem: 'x y z w' }];
    expect(jaccardFilter(items, ['a b c e'], 0.3)).toEqual([{ stem: 'x y z w' }]);
  });

  it('findDuplicate: the most similar question with J ≥ 0.8, otherwise null', () => {
    const stem = 'a b c d e f g h i j k l';
    const close = { id: 'q1', stem: 'a b c d e f g h i j k l m' }; // 10 / 11 ≈ 0,91
    const same = { id: 'q2', stem };
    const far = { id: 'q3', stem: 'a b c d e f z z z z z z' };
    expect(jaccard(stem, close.stem)).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD);
    expect(findDuplicate(stem, [far, close, same])).toBe('q2');
    expect(findDuplicate(stem, [far, close])).toBe('q1');
    expect(findDuplicate(stem, [far])).toBeNull();
  });
});

describe('question rules (SRS-FUN-56, SRS-FUN-63)', () => {
  const yes = { isCorrect: true };
  const no = { isCorrect: false };

  it('single — exactly one correct option, multi — at least one', () => {
    expect(optionsError('single', [yes, no])).toBeNull();
    expect(optionsError('single', [yes, yes])).toMatch(/рівно один/);
    expect(optionsError('single', [no, no])).toMatch(/рівно один/);
    expect(optionsError('multi', [yes, yes, no])).toBeNull();
    expect(optionsError('multi', [no, no])).toMatch(/щонайменше один/);
  });

  const approved = /** @type {any} */ ({
    topic_id: 't1',
    type: 'single',
    options: [{ is_correct: true }, { is_correct: false }],
  });

  it.each([
    [{ stem: 'Новий текст' }, true],
    [{ options: [yes, no] }, true],
    [{ topicId: 't1', type: 'single' }, true],
    [{ topicId: 't2' }, false],
    [{ type: 'multi' }, false],
    [{ options: [no, yes] }, false],
    [{ options: [yes, no, no] }, false],
  ])('approved question: %j → text-only %s', (patch, expected) => {
    expect(isTextOnlyChange(approved, /** @type {any} */ (patch))).toBe(expected);
  });
});

describe('topic order (SRS-FUN-07)', () => {
  const ids = ['a', 'b', 'c', 'd'];
  it('moves a topic and shifts the others; beyond n → the end', () => {
    expect(placeTopic(ids, 'd', 1)).toEqual(['d', 'a', 'b', 'c']);
    expect(placeTopic(ids, 'a', 3)).toEqual(['b', 'c', 'a', 'd']);
    expect(placeTopic(ids, 'b', 500)).toEqual(['a', 'c', 'd', 'b']);
    expect(placeTopic(ids, 'c', undefined)).toEqual(['a', 'b', 'd', 'c']);
  });
});

/** Журнал викликів портів. */
function recorder() {
  /** @type {any[]} */ const calls = [];
  /** @type {any[]} */ const audit = [];
  return {
    calls,
    audit,
    transactionManager: { run: async (/** @type {() => any} */ fn) => fn() },
    contentAuditLog: { record: async (/** @type {any} */ e) => void audit.push(e) },
    /** @param {Record<string, any>} impl */
    repo: (impl) =>
      new Proxy(impl, {
        get: (target, name) => {
          const fn = target[/** @type {string} */ (name)];
          return async (/** @type {any[]} */ ...args) => {
            calls.push([name, ...args]);
            return fn?.(...args);
          };
        },
      }),
  };
}

/** @param {Partial<import('../../src/core/ports/index.js').QuestionRow>} q */
const question = (q = {}) =>
  /** @type {import('../../src/core/ports/index.js').QuestionRow} */ ({
    id: 'q1',
    topic_id: 't1',
    type: 'single',
    status: 'approved',
    source: 'manual',
    stem: 'Що таке третя нормальна форма?',
    explanation: null,
    version: 3,
    generation_job_id: null,
    reject_reason: null,
    replaces_question_id: null,
    created_at: AT,
    options: [
      { id: 'o1', text: 'Так', is_correct: true, position: 1 },
      { id: 'o2', text: 'Ні', is_correct: false, position: 2 },
    ],
    ...q,
  });

describe('ModerationService', () => {
  /** @param {Record<string, any>} [questions] @param {Record<string, any>} [topics] */
  function setup(questions = {}, topics = {}) {
    const r = recorder();
    const service = new ModerationService(
      /** @type {any} */ ({
        ...r,
        courseRepository: r.repo({
          lock: () => ({ id: C }),
          findTopics: (/** @type {string} */ _c, /** @type {string[]} */ [id]) =>
            topics[id] ? [topics[id]] : [],
        }),
        questionWriteRepository: r.repo({
          findForUpdate: (/** @type {string} */ _c, /** @type {string} */ id) => questions[id],
          listStems: () => [{ id: 'dup', stem: 'Що таке третя нормальна форма?' }],
          insertManual: () => 'q1',
          voidAnswers: () => 2,
        }),
      }),
    );
    return { ...r, service };
  }
  const active = { t1: { id: 't1', archived_at: null }, t2: { id: 't2', archived_at: AT } };
  const input = {
    topicId: 't1',
    type: /** @type {const} */ ('single'),
    stem: 'Що таке третя нормальна форма?',
    options: [
      { text: 'Так', isCorrect: true },
      { text: 'Ні', isCorrect: false },
    ],
  };

  it('manual question: approved by the author, duplicate flagged, audit in the transaction', async () => {
    const { service, calls, audit } = setup({ q1: question() }, active);
    const created = await service.createQuestion(U, C, input);
    expect(calls.find((c) => c[0] === 'insertManual')?.[1]).toMatchObject({
      authorId: U,
      explanation: null,
      replacesQuestionId: null,
    });
    expect(created).toMatchObject({ status: 'approved', source: 'manual', duplicateOfId: 'dup' });
    expect(audit).toEqual([
      expect.objectContaining({ action: 'create', entity: 'question', entityId: 'q1', actorId: U }),
    ]);
  });

  it.each([
    ['archived topic', { topicId: 't2' }, '/topicId'],
    ['topic of another course', { topicId: 't9' }, '/topicId'],
    ['replaces an approved question', { replacesQuestionId: 'q1' }, '/replacesQuestionId'],
    ['replaces a missing question', { replacesQuestionId: 'q9' }, '/replacesQuestionId'],
  ])('%s → 422 invalid-reference', async (_why, patch, pointer) => {
    const { service, calls } = setup({ q1: question() }, active);
    await expect(service.createQuestion(U, C, { ...input, ...patch })).rejects.toMatchObject({
      type: 'invalid-reference',
      errors: [expect.objectContaining({ pointer })],
    });
    expect(calls.map((c) => c[0])).not.toContain('insertManual');
  });

  it('replacement of a retired question keeps replaces_question_id', async () => {
    const { service, calls } = setup(
      { q1: question(), old: question({ status: 'retired' }) },
      active,
    );
    await service.createQuestion(U, C, { ...input, replacesQuestionId: 'old' });
    expect(calls.find((c) => c[0] === 'insertManual')?.[1].replacesQuestionId).toBe('old');
  });

  it('missing course or question → 404; stale version → 409', async () => {
    const { service } = setup({ q1: question() }, active);
    await expect(
      service.updateQuestion(U, C, 'q9', { version: 3, stem: 'x' }),
    ).rejects.toMatchObject({ type: 'not-found' });
    await expect(
      service.updateQuestion(U, C, 'q1', { version: 2, stem: 'x' }),
    ).rejects.toMatchObject({ type: 'version-conflict' });
    await expect(service.retireQuestion(U, C, 'q1', { version: 4 })).rejects.toMatchObject({
      type: 'version-conflict',
    });
  });

  it.each(['rejected', 'retired'])('%s question is not editable → 422', async (status) => {
    const { service } = setup({ q1: question({ status: /** @type {any} */ (status) }) });
    await expect(
      service.updateQuestion(U, C, 'q1', { version: 3, stem: 'x' }),
    ).rejects.toMatchObject({ type: 'question-not-editable' });
  });

  it('approved: text fields only — stem and option texts, version + 1 in the repository', async () => {
    const { service, calls, audit } = setup({ q1: question() });
    await service.updateQuestion(U, C, 'q1', {
      version: 3,
      stem: 'Що таке 3НФ?',
      options: [
        { text: 'Так.', isCorrect: true },
        { text: 'Ні', isCorrect: false },
      ],
    });
    const names = calls.map((c) => c[0]);
    expect(calls.find((c) => c[0] === 'update')?.slice(1)).toEqual([
      'q1',
      { stem: 'Що таке 3НФ?', explanation: undefined },
    ]);
    expect(names).toContain('updateOptionTexts');
    expect(audit[0]).toMatchObject({ action: 'update', entity: 'question' });
  });

  it.each([
    ['type', { type: 'multi' }],
    ['topic', { topicId: 't3' }],
    [
      'correctness',
      {
        options: [
          { text: 'Так', isCorrect: false },
          { text: 'Ні', isCorrect: true },
        ],
      },
    ],
    ['option count', { options: [...input.options, { text: 'Можливо', isCorrect: false }] }],
  ])('approved: change of %s → 422, nothing written', async (_why, patch) => {
    const { service, calls } = setup({ q1: question() });
    await expect(
      service.updateQuestion(U, C, 'q1', /** @type {any} */ ({ version: 3, ...patch })),
    ).rejects.toMatchObject({ type: 'question-not-editable' });
    expect(calls.map((c) => c[0])).not.toContain('update');
  });

  describe('approved: option texts against the previous ones (BR-07)', () => {
    const w = (/** @type {number} */ from, /** @type {number} */ n) =>
      Array.from({ length: n }, (_, i) => `слово${from + i}`).join(' ');
    // 11 слів → 9 триграм; дописане слово додає одну: J = 9/10; три слова: J = 9/12 = 0,75.
    const [first, second] = [w(1, 11), w(101, 11)];
    const q = question({
      options: [
        { id: 'o1', text: first, is_correct: true, position: 1 },
        { id: 'o2', text: second, is_correct: false, position: 2 },
      ],
    });
    const patch = (/** @type {string} */ a, /** @type {string} */ b) => ({
      version: 3,
      options: [
        { text: a, isCorrect: true },
        { text: b, isCorrect: false },
      ],
    });

    it.each([
      ['unchanged', first, second],
      ['case and punctuation', `${first.toUpperCase()}.`, second],
      ['J = 0.9', `${first} ще`, second],
      ['J = 8/10', w(1, 10), second, w(1, 12)],
    ])('%s → saved', async (_why, a, b, previous = first) => {
      const [o1, o2] = q.options;
      const { service, calls } = setup({
        q1: question({ options: [{ ...o1, text: previous }, o2] }),
      });
      await service.updateQuestion(U, C, 'q1', patch(a, b));
      expect(calls.map((c) => c[0])).toContain('updateOptionTexts');
    });

    it.each([
      ['swapped', second, first, ['/options/0/text', '/options/1/text']],
      ['J = 0.75', first, `${second} ще три слова`, ['/options/1/text']],
      ['another text', 'Зовсім інший варіант відповіді', second, ['/options/0/text']],
    ])('%s → 422, nothing written', async (_why, a, b, pointers) => {
      const { service, calls } = setup({ q1: q });
      const err = await service.updateQuestion(U, C, 'q1', patch(a, b)).catch((e) => e);
      expect(err).toMatchObject({ type: 'question-not-editable' });
      expect(err.errors.map((/** @type {any} */ e) => e.pointer)).toEqual(pointers);
      expect(calls.map((c) => c[0])).not.toContain('update');
    });
  });

  it('draft: any field; options are checked against the resulting type → 400', async () => {
    const draft = question({ status: 'draft' });
    const { service, calls } = setup({ q1: draft }, active);
    await expect(
      service.updateQuestion(U, C, 'q1', { version: 3, type: 'single', options: [] }),
    ).rejects.toMatchObject({ type: 'validation-error' });
    await service.updateQuestion(U, C, 'q1', { version: 3, type: 'multi' });
    expect(calls.find((c) => c[0] === 'update')?.[2]).toEqual({ type: 'multi' });
    await expect(
      service.updateQuestion(U, C, 'q1', { version: 3, topicId: 't2' }),
    ).rejects.toMatchObject({ type: 'invalid-reference' });
  });

  it('retire: only approved; voidAnswers marks answers voided and is audited', async () => {
    const { service, calls, audit } = setup({ q1: question(), d: question({ status: 'draft' }) });
    await expect(service.retireQuestion(U, C, 'd', { version: 3 })).rejects.toMatchObject({
      type: 'question-not-editable',
    });
    await service.retireQuestion(U, C, 'q1', { version: 3, voidAnswers: true });
    expect(calls.map((c) => c[0])).toEqual(expect.arrayContaining(['retire', 'voidAnswers']));
    expect(audit.at(-1)).toMatchObject({
      action: 'retire',
      entityId: 'q1',
      meta: { courseId: C, voidAnswers: true, voidedAnswers: 2 },
    });
  });

  it('retire without voidAnswers keeps answers', async () => {
    const { service, calls, audit } = setup({ q1: question() });
    await service.retireQuestion(U, C, 'q1', { version: 3 });
    expect(calls.map((c) => c[0])).not.toContain('voidAnswers');
    expect(audit[0].meta).toMatchObject({ voidAnswers: false, voidedAnswers: 0 });
  });
});

describe('CourseService: topics and control events', () => {
  const topics = [
    { id: 'a', title: 'A', position: 1, archived_at: null },
    { id: 'b', title: 'B', position: 2, archived_at: AT },
  ];
  /** @param {Record<string, any>} [overrides] */
  function setup(overrides = {}) {
    const r = recorder();
    const event = {
      id: 'e1',
      type: 'module',
      title: 'МКР',
      event_date: '2026-12-20',
      topic_ids: ['b'],
    };
    const service = new CourseService(
      /** @type {any} */ ({
        ...r,
        courseRepository: r.repo({
          lock: () => ({ id: C }),
          listTopics: () => topics,
          findTopics: (/** @type {string} */ _c, /** @type {string[]} */ ids) =>
            topics.filter((t) => ids.includes(t.id)),
          insertTopic: () => ({ id: 'n', title: 'N', position: 3, archived_at: null }),
          updateTopic: () => topics[0],
          insertControlEvent: () => 'e1',
          findControlEvent: () => event,
          controlEventHasDependencies: () => false,
          ...overrides,
        }),
      }),
    );
    return { ...r, service };
  }

  it('createTopic at position 1 reorders the course topics', async () => {
    const { service, calls } = setup();
    const topic = await service.createTopic(U, C, { title: 'N', position: 1 });
    expect(topic.position).toBe(1);
    expect(calls.find((c) => c[0] === 'reorderTopics')?.slice(1)).toEqual([C, ['n', 'a', 'b']]);
  });

  it('createTopic without position appends without reordering', async () => {
    const { service, calls } = setup();
    expect((await service.createTopic(U, C, { title: 'N' })).position).toBe(3);
    expect(calls.map((c) => c[0])).not.toContain('reorderTopics');
  });

  it('updateTopic: archive and unarchive are audited separately (SRS-FUN-64)', async () => {
    const { service, audit } = setup();
    await service.updateTopic(U, C, 'a', { archived: true });
    await service.updateTopic(U, C, 'b', { archived: false });
    await service.updateTopic(U, C, 'a', { archived: false });
    expect(audit.map((e) => `${e.action}:${e.entityId}`)).toEqual(['archive:a', 'unarchive:b']);
    await expect(service.updateTopic(U, C, 'zz', { title: 'x' })).rejects.toMatchObject({
      type: 'not-found',
    });
  });

  it('new control event: archived topic or topic of another course → 422 with pointers', async () => {
    const { service, calls } = setup();
    await expect(
      service.createControlEvent(U, C, {
        type: 'module',
        title: 'МКР',
        eventDate: '2026-12-20',
        topicIds: ['a', 'b', 'x'],
      }),
    ).rejects.toMatchObject({
      type: 'invalid-reference',
      errors: [
        expect.objectContaining({ pointer: '/topicIds/1' }),
        expect.objectContaining({ pointer: '/topicIds/2' }),
      ],
    });
    expect(calls.map((c) => c[0])).not.toContain('insertControlEvent');
  });

  it('update keeps an archived topic already linked to the event', async () => {
    const { service, calls } = setup();
    await service.updateControlEvent(U, C, 'e1', { topicIds: ['a', 'b'] });
    expect(calls.find((c) => c[0] === 'setControlEventTopics')?.slice(1)).toEqual([
      C,
      'e1',
      ['a', 'b'],
    ]);
  });

  it('delete with dependencies → 409 has-dependencies; missing event → 404', async () => {
    const { service, calls } = setup({ controlEventHasDependencies: () => true });
    await expect(service.deleteControlEvent(U, C, 'e1')).rejects.toMatchObject({
      type: 'has-dependencies',
    });
    expect(calls.map((c) => c[0])).not.toContain('deleteControlEvent');
    const missing = setup({ findControlEvent: () => undefined });
    await expect(missing.service.deleteControlEvent(U, C, 'e9')).rejects.toMatchObject({
      type: 'not-found',
    });
  });
});
