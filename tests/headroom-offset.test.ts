import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CONFIRMED_PEAK_EPSILON,
  TIMING_OFFSETS,
  attachPublishedOffsets,
  chooseConfirmedOffset,
  type HeadroomRow,
  type WorstCase,
} from './drone-headroom-run.ts';

/**
 * Pull request 101 stored reed C locrian (sound-switch from bow) at
 * noteShifts [-0.02, 0.02] with this confirmed peak. Pull request 110
 * measured the other end of the grid about 6e-8 louder and reversed the
 * second shift to -0.02. That is ten 4 ms steps, past the four-step quiet
 * limit, so each landing opened a new pull request.
 */
const CHROMIUM_CONFIRMED = 0.6871269941329956;
const REVERSED_CONFIRMED = 0.6871270537376404;
const QUIET_MIDDLE = 0.5;

function endPeaks(louder: number): number[] {
  const high = Math.max(CHROMIUM_CONFIRMED, REVERSED_CONFIRMED);
  const low = Math.min(CHROMIUM_CONFIRMED, REVERSED_CONFIRMED);
  return TIMING_OFFSETS.map((offset) => {
    if (offset === louder) return high;
    if (offset === -louder) return low;
    return QUIET_MIDDLE;
  });
}

/** The comparison the nightly search used before the epsilon. */
function strictGreater(peaks: readonly number[]): number {
  let best = { offset: 0, peak: -1 };
  TIMING_OFFSETS.forEach((offset, index) => {
    const peak = peaks[index] ?? -1;
    if (peak > best.peak) best = { offset, peak };
  });
  return best.offset;
}

void test('a ~1e-7 tie between ±0.02 does not flip noteShifts', () => {
  assert.equal(CONFIRMED_PEAK_EPSILON, 1e-6);
  assert.equal(TIMING_OFFSETS[0], -0.02);
  assert.equal(TIMING_OFFSETS[TIMING_OFFSETS.length - 1], 0.02);
  const delta = REVERSED_CONFIRMED - CHROMIUM_CONFIRMED;
  assert.ok(delta > 0 && delta < 1e-7, `peak delta ${delta}`);
  assert.equal(Math.round((0.02 - -0.02) / 0.004), 10);

  const towardPlus = endPeaks(0.02);
  const towardMinus = endPeaks(-0.02);
  const strictPlus = strictGreater(towardPlus);
  const strictMinus = strictGreater(towardMinus);
  assert.deepEqual([-0.02, strictPlus], [-0.02, 0.02]);
  assert.deepEqual([-0.02, strictMinus], [-0.02, -0.02]);
  assert.notDeepEqual([-0.02, strictPlus], [-0.02, strictMinus]);
  console.log(
    `strict greater-than flips the second noteShift ${strictPlus} -> ${strictMinus} on delta ${delta}`,
  );

  // With no published offset, the prediction shift is the incumbent. It is
  // not either tied end, so both nights take the earliest end in the band.
  const incumbent = -0.004;
  const nightPlus = chooseConfirmedOffset(
    incumbent,
    TIMING_OFFSETS,
    towardPlus,
  );
  const nightMinus = chooseConfirmedOffset(
    incumbent,
    TIMING_OFFSETS,
    towardMinus,
  );
  assert.equal(nightPlus.offset, nightMinus.offset);
  assert.equal(nightPlus.offset, -0.02);
  console.log(
    `prediction incumbent ${incumbent} resolves both nights to ${nightPlus.offset}`,
  );

  // The committed second shift stays when it is the incumbent and the other
  // end only wins by ~6e-8.
  const heldPlus = chooseConfirmedOffset(0.02, TIMING_OFFSETS, towardMinus);
  const heldPlusAgain = chooseConfirmedOffset(0.02, TIMING_OFFSETS, towardPlus);
  assert.equal(heldPlus.offset, 0.02);
  assert.equal(heldPlusAgain.offset, 0.02);
  const heldMinus = chooseConfirmedOffset(-0.02, TIMING_OFFSETS, towardPlus);
  const heldMinusAgain = chooseConfirmedOffset(
    -0.02,
    TIMING_OFFSETS,
    towardMinus,
  );
  assert.equal(heldMinus.offset, -0.02);
  assert.equal(heldMinusAgain.offset, -0.02);
  console.log(
    'incumbent ±0.02 stays put when the other end is louder by less than 1e-6',
  );
});

void test('a confirmed peak at least 1e-6 louder still moves the offset', () => {
  const louder = CHROMIUM_CONFIRMED + CONFIRMED_PEAK_EPSILON;
  const gain = louder - CHROMIUM_CONFIRMED;
  assert.ok(gain >= CONFIRMED_PEAK_EPSILON, `gain ${gain}`);
  const peaks = TIMING_OFFSETS.map((offset) => {
    if (offset === 0.02) return louder;
    if (offset === -0.02) return CHROMIUM_CONFIRMED;
    return QUIET_MIDDLE;
  });
  const moved = chooseConfirmedOffset(-0.02, TIMING_OFFSETS, peaks);
  assert.equal(moved.offset, 0.02);
  assert.equal(moved.peak, louder);
  console.log(`confirmed gain ${gain} moves -0.02 -> ${moved.offset}`);

  const under = CHROMIUM_CONFIRMED + CONFIRMED_PEAK_EPSILON * 0.9;
  const underGain = under - CHROMIUM_CONFIRMED;
  assert.ok(
    underGain > 0 && underGain < CONFIRMED_PEAK_EPSILON,
    `under gain ${underGain}`,
  );
  const underPeaks = TIMING_OFFSETS.map((offset) => {
    if (offset === 0.02) return under;
    if (offset === -0.02) return CHROMIUM_CONFIRMED;
    return QUIET_MIDDLE;
  });
  const stayed = chooseConfirmedOffset(-0.02, TIMING_OFFSETS, underPeaks);
  assert.equal(stayed.offset, -0.02);
  console.log(`confirmed gain ${underGain} keeps -0.02`);
});

function measuredRow(item: WorstCase, shift: number): HeadroomRow {
  return {
    sound: item.sound,
    from: item.from,
    root: item.root,
    mode: item.mode,
    octave: item.octave,
    via: item.via,
    peak: item.prediction,
    confirmed: item.confirmed,
    kind: item.kind,
    shift,
    index: item.index,
    later: '',
    pred: '',
    droneAt: 4,
    chordLabel: item.chordFrets,
    chordFrets: item.chordFrets,
    chordPeak: 0.5,
    fromRoot: item.fromRoot,
    fromMode: item.fromMode,
    fromMidis: '',
    toMidis: '',
    noteShifts: [],
    chordShift: shift,
    rendered: false,
  };
}

void test('the published reed C locrian shifts stay through the ±0.02 tie', () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL('./fixtures/headroom-timing-grid.json', import.meta.url),
      'utf8',
    ),
  ) as { chromium: { cases: WorstCase[] } };
  const frozen = fixture.chromium.cases.find(
    (row) =>
      row.sound === 'reed' &&
      row.root === 'C' &&
      row.mode === 'locrian' &&
      row.via === 'sound-switch' &&
      row.from === 'bow' &&
      row.kind === 'pair',
  );
  if (!frozen) throw new Error('missing the frozen reed C locrian pair');
  assert.equal(frozen.chordShift, -0.004);
  const item: WorstCase = { ...frozen, noteShifts: [-0.02, 0.02] };

  const prediction = -0.004;
  const [seeded] = attachPublishedOffsets(
    [measuredRow(item, prediction)],
    [item],
  );
  if (!seeded) throw new Error('missing the seeded row');
  assert.equal(seeded.shift, prediction);
  assert.deepEqual(seeded.noteShifts, [-0.02, 0.02]);
  assert.equal(seeded.chordShift, -0.004);

  const firstPeaks = TIMING_OFFSETS.map((offset) =>
    offset === -0.02 ? 0.7 : 0.5,
  );
  for (const secondPeaks of [endPeaks(0.02), endPeaks(-0.02)]) {
    const shifts = [firstPeaks, secondPeaks].map(
      (peaks, index) =>
        chooseConfirmedOffset(
          seeded.noteShifts[index] ?? seeded.shift,
          TIMING_OFFSETS,
          peaks,
        ).offset,
    );
    assert.deepEqual(shifts, [-0.02, 0.02]);
  }
  console.log(
    'published noteShifts [-0.02, 0.02] stay on both sides of the tie',
  );

  const other = measuredRow(item, prediction);
  other.index += 1;
  const [untouched] = attachPublishedOffsets([other], [item]);
  assert.deepEqual(untouched?.noteShifts, []);
  assert.equal(untouched?.chordShift, prediction);

  const search = readFileSync(
    new URL('./drone-headroom-run.ts', import.meta.url),
    'utf8',
  );
  const nightly = readFileSync(
    new URL('./drone-peak.test.ts', import.meta.url),
    'utf8',
  );
  assert.match(search, /published\?\.\[back\] \?\? row\.shift/);
  assert.match(search, /published \? row\.chordShift : chordShift/);
  assert.match(
    nightly,
    /attachPublishedOffsets\(grid\.rows \?\? \[\], publishedWorst\(name\)\)/,
  );
});

void test('a published chord offset inside the band is kept', () => {
  const peaks = TIMING_OFFSETS.map((offset) => {
    if (offset === -0.02) return 0.6 + 5.96e-8;
    if (offset === 0.012) return 0.6;
    return 0.4;
  });
  const early = peaks[TIMING_OFFSETS.indexOf(-0.02)];
  if (early === undefined) throw new Error('missing the early chord peak');
  const gain = early - 0.6;
  assert.ok(gain > 0 && gain < CONFIRMED_PEAK_EPSILON, `chord gain ${gain}`);
  assert.equal(
    chooseConfirmedOffset(0.012, TIMING_OFFSETS, peaks).offset,
    0.012,
  );
  assert.equal(
    chooseConfirmedOffset(-0.004, TIMING_OFFSETS, peaks).offset,
    -0.02,
  );
  console.log(
    'published chord 0.012 stays; prediction -0.004 would take -0.02',
  );
});
