import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TIMING_OFFSETS } from './drone-headroom-run.ts';
import {
  HEADROOM_FLOAT_TOLERANCE,
  formatHeadroomFixture,
  parseHeadroomFixture,
  type HeadroomFixture,
} from '../scripts/headroom-fixture-changed.ts';

const fixtureUrl = new URL('./fixtures/headroom-worst.json', import.meta.url);
const scriptPath = fileURLToPath(
  new URL('../scripts/headroom-fixture-changed.ts', import.meta.url),
);
const committed = readFileSync(fixtureUrl, 'utf8');
const COMPACT_NOTE_SHIFTS =
  /"noteShifts": \[-?\d+(?:\.\d+)?(?:, -?\d+(?:\.\d+)?)*\]/;

function loadLive(): HeadroomFixture {
  return parseHeadroomFixture(committed);
}

function nudgeWithin(value: number): number {
  let low = 0;
  let high = 1;
  let best = value;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const mid = (low + high) / 2;
    const candidate = value + HEADROOM_FLOAT_TOLERANCE * mid;
    if (Math.abs(candidate - value) <= HEADROOM_FLOAT_TOLERANCE) {
      best = candidate;
      low = mid;
    } else {
      high = mid;
    }
  }
  return best;
}

function nudgeOver(value: number): number {
  let step = HEADROOM_FLOAT_TOLERANCE * 1.1;
  while (Math.abs(value + step - value) <= HEADROOM_FLOAT_TOLERANCE) {
    step *= 2;
  }
  return value + step;
}

function noiseFloats(fixture: HeadroomFixture): void {
  for (const sweep of [fixture.chromium, fixture.firefox]) {
    for (const item of sweep.cases) {
      item.prediction = nudgeWithin(item.prediction);
      item.confirmed = nudgeWithin(item.confirmed);
      item.chordShift = nudgeWithin(item.chordShift);
      item.noteShifts = item.noteShifts.map((shift) => nudgeWithin(shift));
    }
  }
}

void test('the committed headroom fixture parses, uses compact noteShifts, and stays on the timing grid', () => {
  const live = loadLive();
  assert.equal(formatHeadroomFixture(live), committed);
  const pretty = `${JSON.stringify(live, null, 2)}\n`;
  assert.notEqual(pretty, committed);
  assert.match(committed, COMPACT_NOTE_SHIFTS);
  assert.doesNotMatch(committed, /"noteShifts": \[\n/);
  assert.match(pretty, /"noteShifts": \[\n/);

  for (const sweep of [live.chromium, live.firefox]) {
    assert.ok(sweep.cases.length > 0);
    for (const item of sweep.cases) {
      for (const shift of item.noteShifts) {
        assert.ok(
          TIMING_OFFSETS.includes(shift),
          `${shift} is off the timing grid`,
        );
      }
      assert.ok(
        TIMING_OFFSETS.includes(item.chordShift),
        `${item.chordShift} is off the timing grid`,
      );
    }
  }
});

void test('the nightly script restores the live fixture on noise and rewrites a real peak change compactly', () => {
  const directory = mkdtempSync(join(tmpdir(), 'headroom-live-'));
  const relative = 'tests/fixtures/headroom-worst.json';
  try {
    const target = join(directory, relative);
    mkdirSync(join(directory, 'tests/fixtures'), { recursive: true });
    writeFileSync(target, committed);
    execFileSync('git', ['init', '-b', 'main'], {
      cwd: directory,
      stdio: 'ignore',
    });
    execFileSync('git', ['add', relative], { cwd: directory, stdio: 'ignore' });
    execFileSync(
      'git',
      [
        '-c',
        'user.email=test@example.com',
        '-c',
        'user.name=Test',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-m',
        'init',
      ],
      { cwd: directory, stdio: 'ignore' },
    );

    const regenerated = structuredClone(loadLive());
    regenerated.chromium.seconds += 500;
    regenerated.firefox.seconds = 3;
    noiseFloats(regenerated);
    writeFileSync(target, `${JSON.stringify(regenerated, null, 2)}\n`);
    const unchanged = execFileSync(
      process.execPath,
      ['--experimental-strip-types', scriptPath, relative],
      { cwd: directory, encoding: 'utf8' },
    ).trim();
    assert.equal(unchanged, 'changed=false');
    assert.equal(readFileSync(target, 'utf8'), committed);

    const changed = structuredClone(loadLive());
    const targetCase = changed.chromium.cases[0];
    if (!targetCase) throw new Error('chromium has no cases');
    targetCase.confirmed = nudgeOver(targetCase.confirmed);
    writeFileSync(target, `${JSON.stringify(changed, null, 2)}\n`);
    const updated = execFileSync(
      process.execPath,
      ['--experimental-strip-types', scriptPath, relative],
      { cwd: directory, encoding: 'utf8' },
    ).trim();
    const written = readFileSync(target, 'utf8');
    assert.equal(updated, 'changed=true');
    assert.equal(written, formatHeadroomFixture(changed));
    assert.match(written, COMPACT_NOTE_SHIFTS);
    assert.doesNotMatch(written, /"noteShifts": \[\n/);
    assert.notEqual(written, committed);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
