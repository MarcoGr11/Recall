// Зріз 4 «Спроби тесту і SM-2»: чисті функції QualityScorer (SRS-FUN-17, табл. А.1),
// SM2Scheduler (SRS-FUN-19, §2.8.1) і mastery (SRS-FUN-46) на тест-кейсах VER-11.
import { describe, expect, it } from 'vitest';
import { mastery } from '../../src/core/domain/mastery.js';
import { quality } from '../../src/core/domain/qualityScorer.js';
import { addDays, nextReviewState } from '../../src/core/domain/sm2.js';
import { sameSet } from '../../src/core/modules/testing/rules.js';

const TODAY = '2026-12-08';

describe('QualityScorer (SRS-FUN-17, table А.1)', () => {
  it.each([
    // [correct, total, q] — межі інтервалів p
    [10, 10, 5],
    [9, 10, 5],
    [8, 10, 4],
    [3, 4, 4],
    [7, 10, 3],
    [3, 5, 3],
    [5, 10, 2],
    [2, 5, 2],
    [3, 10, 1],
    [1, 10, 1],
    [0, 10, 0],
    [17, 20, 4],
    [18, 20, 5],
  ])('%i of %i → q = %i', (c, n, q) => expect(quality(c, n)).toBe(q));

  it.each([
    // С-3 і правило малих n
    [1, 1, 4],
    [0, 1, 0],
    [2, 2, 5],
    [1, 2, 3],
    [0, 2, 0],
    [2, 3, 3],
    [1, 3, 1],
    [3, 3, 5],
  ])('small n: %i of %i → q = %i (С-3)', (c, n, q) => expect(quality(c, n)).toBe(q));
});

describe('SM2Scheduler (SRS-FUN-19, §2.8.1)', () => {
  /** @param {{ef:number,intervalDays:number,repetitions:number}} s */
  const triple = (s) => [s.repetitions, s.intervalDays, s.ef];

  it('missing state is initialised as (0, 0, 2.50)', () => {
    const s = nextReviewState(null, 5, TODAY);
    expect(triple(s)).toEqual([1, 1, 2.6]);
    expect(s).toMatchObject({ nextReview: '2026-12-09', lastQuality: 5, reviewedOn: TODAY });
  });

  it('С-1: daily q = 5 from (0, 0, 2.50) → intervals 1, 6, 17, 48, 140, 365; EF 2.60…3.10', () => {
    let s = null;
    const seen = [];
    for (let i = 0; i < 6; i += 1) {
      s = nextReviewState(s, 5, TODAY);
      seen.push([s.intervalDays, s.ef]);
    }
    expect(seen).toEqual([
      [1, 2.6],
      [6, 2.7],
      [17, 2.8],
      [48, 2.9],
      [140, 3],
      [365, 3.1],
    ]);
    expect(s?.nextReview).toBe(addDays(TODAY, 365));
  });

  it('С-2: from (rep 3, I 17, EF 2.80) q = 2, 3, 4, 5', () => {
    let s = { repetitions: 3, intervalDays: 17, ef: 2.8 };
    const seen = [];
    for (const q of [2, 3, 4, 5]) {
      s = nextReviewState(s, q, TODAY);
      seen.push(triple(s));
    }
    expect(seen).toEqual([
      [0, 1, 2.8],
      [1, 1, 2.66],
      [2, 6, 2.66],
      [3, 16, 2.76],
    ]);
  });

  it.each([
    [5, 2.6],
    [4, 2.5],
    [3, 2.36],
    [2, 2.5],
    [1, 2.5],
    [0, 2.5],
  ])('reference EF from 2.50 for q = %i → %f (EF unchanged when q < 3)', (q, ef) =>
    expect(nextReviewState({ repetitions: 4, intervalDays: 10, ef: 2.5 }, q, TODAY).ef).toBe(ef),
  );

  it('EF never drops below 1.30', () => {
    expect(nextReviewState({ repetitions: 2, intervalDays: 3, ef: 1.35 }, 3, TODAY).ef).toBe(1.3);
  });

  it('addDays crosses month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('mastery (SRS-FUN-46)', () => {
  it('null without answers', () => expect(mastery([])).toBeNull());
  it('share of correct among the last 10', () => {
    // 7 з 10 останніх, ще 5 старіших правильних не враховуються (П-6)
    const recent = [...Array(7).fill(true), ...Array(3).fill(false), ...Array(5).fill(true)];
    expect(mastery(recent)).toBe(0.7);
    expect(mastery([true, false])).toBe(0.5);
  });
});

describe('sameSet (BR-02)', () => {
  it.each([
    [['a', 'b'], ['b', 'a'], true],
    [['a', 'b'], ['a', 'a'], false],
    [['a', 'a'], ['a', 'b'], false],
    [['a', 'a', 'b'], ['a', 'b'], true],
    [['a'], ['a', 'b'], false],
    [[], [], true],
  ])('%j and %j → %s', (a, b, equal) => {
    expect(sameSet(a, b)).toBe(equal);
  });
});
