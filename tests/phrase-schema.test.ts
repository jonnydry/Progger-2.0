import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { PhraseLocks, PhrasePlan } from '../lib/phrase.ts';
import type { PhraseHistoryLocks } from '../lib/phrase-history.ts';
import {
  CADENCES,
  CONTOURS,
  PHRASE_CORE_KEYS,
  PHRASE_LOCK_KEYS,
  PHRASE_OPTION_KEYS,
  REGISTERS,
  RHYTHMS,
  extractPhraseOptionLocks,
  parsePersistedPhrasePlan,
  parsePhraseLocks,
  phrasePlanKey,
  samePhraseLocks,
  type PersistedPhrasePlan,
} from '../lib/phrase-schema.ts';
import type { TrayPlan } from '../lib/tray.ts';

type AssertEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : never;

// Compile-time proof that history locks, tray plans, and generator plans share
// the canonical schema without drift.
const _historyLocksMatch: AssertEqual<PhraseHistoryLocks, PhraseLocks> = true;
const _trayPlanMatch: AssertEqual<TrayPlan, PersistedPhrasePlan> = true;
const _phrasePlanExtends: PhrasePlan extends PersistedPhrasePlan
  ? true
  : never = true;

void test('lib/phrase-schema.ts stays zero-dependency and eliminates duplicated enum/lock definitions', () => {
  assert.equal(_historyLocksMatch, true);
  assert.equal(_trayPlanMatch, true);
  assert.equal(_phrasePlanExtends, true);

  const schemaSource = readFileSync(
    new URL('../lib/phrase-schema.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(schemaSource, /^\s*import\b/m);
  assert.doesNotMatch(schemaSource, /\bexport\b[^\n]*\bfrom\s*['"]/);
  assert.doesNotMatch(schemaSource, /\bimport\s*\(/);

  const traySource = readFileSync(
    new URL('../lib/tray.ts', import.meta.url),
    'utf8',
  );
  assert.equal(traySource.includes("from './phrase.ts'"), false);
  assert.equal(traySource.includes("from './phrase-audio.ts'"), false);
  assert.equal(traySource.includes("from '@/lib/phrase'"), false);
  assert.equal(traySource.includes("from '@/lib/phrase-audio'"), false);

  for (const file of [
    '../lib/phrase.ts',
    '../lib/phrase-history.ts',
    '../lib/tray.ts',
    '../components/phrase-panel.tsx',
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(
      source,
      /\bconst\s+(?:CONTOURS|RHYTHMS|REGISTERS|CADENCES)\s*=/,
      `${file} should import plan enums from lib/phrase-schema.ts`,
    );
    assert.doesNotMatch(
      source,
      /\bfunction\s+sameLocks\b/,
      `${file} should import samePhraseLocks from lib/phrase-schema.ts`,
    );
  }
});

void test('parsePhraseLocks validates core enums and option fields strictly', () => {
  assert.deepEqual(parsePhraseLocks(undefined), {});
  assert.equal(parsePhraseLocks(null), null);
  assert.equal(parsePhraseLocks([]), null);
  assert.deepEqual(
    parsePhraseLocks({
      contour: CONTOURS[0],
      rhythm: RHYTHMS[1],
      register: REGISTERS[2],
      cadence: CADENCES[0],
      chromatic: true,
      pickup: false,
      turnaround: '  G7  ',
    }),
    {
      contour: 'arch',
      rhythm: 'eighths',
      register: 'high',
      cadence: 'root',
      chromatic: true,
      turnaround: 'G7',
    },
  );
  assert.equal(parsePhraseLocks({ contour: 'zigzag' }), null);
  assert.equal(parsePhraseLocks({ rhythm: 'triplets' }), null);
  assert.equal(parsePhraseLocks({ register: 'sub' }), null);
  assert.equal(parsePhraseLocks({ cadence: 'seventh' }), null);
  assert.equal(parsePhraseLocks({ chromatic: 'yes' }), null);
  assert.equal(parsePhraseLocks({ pickup: 1 }), null);
  assert.equal(parsePhraseLocks({ turnaround: 42 }), null);
  assert.equal(parsePhraseLocks({ turnaround: '   ' }), null);
  assert.equal(parsePhraseLocks({ turnaround: 'x'.repeat(25) }), null);

  // Own-property check ignores inherited prototype fields.
  const inherited = Object.create({ contour: 'zigzag', chromatic: 'bad' });
  assert.deepEqual(parsePhraseLocks(inherited), {});
});

void test('parsePersistedPhrasePlan requires core fields, strips generator-only metadata, and tolerates malformed options', () => {
  assert.equal(parsePersistedPhrasePlan(null), null);
  assert.equal(
    parsePersistedPhrasePlan({
      contour: 'arch',
      rhythm: 'eighths',
      register: 'mid',
    }),
    null,
  );
  assert.deepEqual(
    parsePersistedPhrasePlan({
      contour: 'wave',
      rhythm: 'push',
      register: 'low',
      cadence: 'fifth',
      form: 'sentence',
      cells: ['a', 'b'],
      chromatic: true,
      pickup: 'bad',
      turnaround: '  Dm7  ',
    }),
    {
      contour: 'wave',
      rhythm: 'push',
      register: 'low',
      cadence: 'fifth',
      chromatic: true,
      turnaround: 'Dm7',
    },
  );
  assert.deepEqual(
    parsePersistedPhrasePlan({
      contour: 'rise',
      rhythm: 'quarters',
      register: 'high',
      cadence: 'third',
      chromatic: false,
      pickup: false,
      turnaround: 'x'.repeat(25),
    }),
    {
      contour: 'rise',
      rhythm: 'quarters',
      register: 'high',
      cadence: 'third',
    },
  );
});

void test('samePhraseLocks, extractPhraseOptionLocks, and phrasePlanKey cover every schema key', () => {
  assert.deepEqual(PHRASE_LOCK_KEYS, [
    ...PHRASE_CORE_KEYS,
    ...PHRASE_OPTION_KEYS,
  ]);
  assert.equal(
    samePhraseLocks(
      { contour: 'arch', chromatic: false, pickup: undefined },
      { contour: 'arch', chromatic: undefined, pickup: false },
    ),
    true,
  );
  assert.equal(
    samePhraseLocks({ chromatic: true }, { chromatic: false }),
    false,
  );
  assert.equal(
    samePhraseLocks({ turnaround: 'G7' }, { turnaround: 'Em7' }),
    false,
  );

  const plan: PersistedPhrasePlan = {
    contour: 'fall',
    rhythm: 'long-short',
    register: 'mid',
    cadence: 'third',
    chromatic: true,
    pickup: false,
    turnaround: '  G7  ',
  };
  assert.deepEqual(extractPhraseOptionLocks(plan), {
    chromatic: true,
    turnaround: 'G7',
  });
  assert.deepEqual(
    extractPhraseOptionLocks({
      ...plan,
      chromatic: false,
      turnaround: '   ',
    }),
    {},
  );
  assert.equal(
    phrasePlanKey({ ...plan, turnaround: 'G7' }),
    'fall/long-short/mid/third/chr//G7',
  );
});
