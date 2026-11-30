import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Browser } from 'playwright';
import {
  DRONE_MODES,
  DRONE_ROOTS,
  dronePitches,
  type DroneModeId,
} from '../lib/drone.ts';
import { QUALITIES, diatonicChords, voicings } from '../lib/harmony.ts';
import { SCALES } from '../lib/music.ts';
import { DRONE_DUCK_FLOOR, OUTPUT_KNEE } from '../lib/audio-output.ts';
import { FULL_SCALE_MARGIN } from '../lib/drone-levels.ts';
import { launchNamed, type BrowserName } from './browser-launch.ts';
import { headroomSourceHash } from './headroom-sources.ts';
import {
  CONFIRM_COUNT,
  PREDICTION_LIMIT,
  REV_FRET_KEY,
  contextVoicings,
  fretKey,
  headroomCases,
  attachPublishedOffsets,
  loudestMeasured,
  soundingCount,
  type HeadroomReport,
  type HeadroomRow,
  type WorstCase,
} from './drone-headroom-run.ts';

/** Drone, one walk note, and the loudest chord, summed at volume 1. */
const MIX_CEILING = 0.8913;

/**
 * Each sound's worst rendered mix. The grid is every key and mode, sustain,
 * key change, and sound switch, with a walk window of up to four notes and
 * that context's loudest measured chord, swept ±20 ms. −1.5 dBFS.
 */
const SOUND_LIMIT = 0.8414;

const WORST_FIXTURE = new URL('./fixtures/headroom-worst.json', import.meta.url);

type SweepFile = {
  sources: string;
  chromium: { seconds: number; cases: WorstCase[] };
  firefox: { seconds: number; cases: WorstCase[] };
};

type PeakRow = {
  root: string;
  mode: string;
  octave: string;
  sound: string;
  limited: number;
  via: string;
  gap: number;
  mix: number;
};

type PeakReport = {
  ua?: string;
  error?: string;
  walkPeak: number;
  walkMidi: number;
  walkAt: number;
  chordPeak: number;
  chordAt: number;
  rows: PeakRow[];
  together: Record<string, number>;
  swept: Record<string, number>;
};

function pluckAttackLevel(): number {
  const source = readFileSync(
    new URL('../lib/voicing-audio.ts', import.meta.url),
    'utf8',
  );
  const bus = source.match(
    /bus\.gain\.value = ([0-9]*\.?[0-9]+) \/ pitches\.length/,
  );
  const attack = source.match(
    /envelope\.gain\.linearRampToValueAtTime\(([0-9]*\.?[0-9]+), at \+ 0\.006\)/,
  );
  if (!bus || !attack) throw new Error('Pluck level is not in lib/voicing-audio.ts.');
  return Number(bus[1]) * Number(attack[1]);
}

function bundleProbe(): string {
  const entry = join(tmpdir(), 'drone-peak-entry.ts');
  const outfile = join(tmpdir(), 'drone-peak-probe.js');
  const root = process.cwd();
  writeFileSync(
    entry,
    `export {
  startLiveVoice,
  startWalkPluck,
  prepareCelloBuffer,
  soundLinearCap,
  createOutputChain,
  REED_TIMING,
  ROOM_SECONDS,
  TAIL_MARGIN,
} from '${root}/lib/drone-audio.ts';
export { dronePitches, scaleWalk } from '${root}/lib/drone.ts';
`,
  );
  execFileSync(
    join(root, 'node_modules/esbuild/bin/esbuild'),
    [entry, '--bundle', '--format=esm', `--outfile=${outfile}`, '--platform=browser'],
    { stdio: 'ignore' },
  );
  return outfile;
}

function page(): string {
  return `<!doctype html>
<meta charset="utf-8" />
<title>peak</title>
<script type="module">
import {
  startLiveVoice,
  startWalkPluck,
  prepareCelloBuffer,
  soundLinearCap,
  createOutputChain,
  dronePitches,
} from '/probe.js';

const files = [
  'cello-d2.m4a',
  'cello-a2.m4a',
  'cello-e3.m4a',
  'cello-b3.m4a',
  'cello-f4.m4a',
];

function peakOf(rendered) {
  let peak = 0;
  let at = 0;
  for (let channel = 0; channel < rendered.numberOfChannels; channel += 1) {
    const data = rendered.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) {
      const value = Math.abs(data[index]);
      if (value > peak) {
        peak = value;
        at = index / rendered.sampleRate;
      }
    }
  }
  return { peak, at };
}

function startChord(context, midis, when, destination) {
  const bus = context.createGain();
  bus.gain.value = 0.75 / midis.length;
  bus.connect(destination || context.destination);
  midis.forEach((midi, index) => {
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    const filter = context.createBiquadFilter();
    const frequency = 440 * 2 ** ((midi - 69) / 12);
    const real = new Float32Array(25);
    const imaginary = new Float32Array(25);
    for (let harmonic = 1; harmonic < imaginary.length; harmonic += 1) {
      if (frequency * harmonic < context.sampleRate / 2) {
        imaginary[harmonic] = Math.sin(harmonic * Math.PI * 0.23) / harmonic ** 1.35;
      }
    }
    oscillator.setPeriodicWave(context.createPeriodicWave(real, imaginary));
    oscillator.frequency.value = frequency;
    const at = when + index * 0.045;
    filter.type = 'lowpass';
    filter.Q.value = 0.45;
    filter.frequency.setValueAtTime(Math.min(5500, frequency * 12), at);
    filter.frequency.exponentialRampToValueAtTime(Math.max(600, frequency * 2), at + 1.3);
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(0.85, at + 0.006);
    envelope.gain.exponentialRampToValueAtTime(0.12, at + 0.65);
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + 2.5);
    envelope.gain.linearRampToValueAtTime(0, at + 2.52);
    oscillator.connect(filter);
    filter.connect(envelope);
    envelope.connect(bus);
    oscillator.start(at);
    oscillator.stop(at + 2.525);
  });
}

async function graph(context, sound) {
  const chain = createOutputChain(context);
  await chain.installDuck();
  chain.setDrone(true, 0, 0);
  const master = context.createGain();
  master.gain.value = soundLinearCap(sound);
  master.connect(chain.droneInput);
  return { master, bus: chain.chordInput };
}

async function renderOverlap(buffers, root, mode, octave, sound, gap, walk) {
  const rate = 48000;
  const seconds = 0.05 + gap + 0.9;
  const context = new OfflineAudioContext(2, Math.ceil(rate * seconds), rate);
  const { master, bus } = await graph(context, sound);
  const pitches = dronePitches(root, mode, octave);
  const cello = sound === 'cello' ? buffers : null;
  const start = 0.05;
  const now = start + gap;
  const when = now + 0.02;
  const first = startLiveVoice(context, master, pitches, start, 0.2, sound, cello);
  first.stop(when, 0.16, now);
  startLiveVoice(context, master, pitches, when, 0.2, sound, cello);
  if (walk) startWalkPluck(context, bus, walk.midi, walk.at, 1);
  if (walk && walk.chord) startChord(context, walk.chord, walk.chordAt, bus);
  return peakOf(await context.startRendering());
}

async function renderVoice(buffers, root, mode, octave, sound, attack, seconds, walk) {
  const rate = 48000;
  const context = new OfflineAudioContext(2, Math.ceil(rate * seconds), rate);
  const { master, bus } = await graph(context, sound);
  const voice = startLiveVoice(
    context,
    master,
    dronePitches(root, mode, octave),
    0.05,
    attack,
    sound,
    sound === 'cello' ? buffers : null,
  );
  if (walk) startWalkPluck(context, bus, walk.midi, walk.at, 1);
  if (walk && walk.chord) startChord(context, walk.chord, walk.chordAt, bus);
  return peakOf(await context.startRendering());
}

try {
  const decodeCtx = new AudioContext();
  const buffers = new Map();
  for (const file of files) {
    const bytes = await (await fetch('/audio/' + file)).arrayBuffer();
    const decoded = await decodeCtx.decodeAudioData(bytes.slice(0));
    buffers.set(file, prepareCelloBuffer(decodeCtx, decoded));
  }
  let walkPeak = 0;
  let walkMidi = 60;
  let walkAt = 0;
  for (let midi = 40; midi <= 84; midi += 1) {
    const rate = 48000;
    const context = new OfflineAudioContext(2, Math.ceil(rate * 0.12), rate);
    const { bus } = await graph(context, 'reed');
    startWalkPluck(context, bus, midi, 0.01, 1);
    const value = peakOf(await context.startRendering());
    if (value.peak > walkPeak) {
      walkPeak = value.peak;
      walkMidi = midi;
      walkAt = value.at - 0.01;
    }
  }
  const chordCandidates = [];
  for (let midi = 40; midi <= 84; midi += 2) chordCandidates.push([midi]);
  chordCandidates.push(
    [40, 45, 50, 55, 59, 64],
    [40, 45, 50],
    [52, 55, 59],
    [64, 69, 74],
  );
  let chordPeak = 0;
  let chordMidis = [60];
  let chordAt = 0;
  for (const midis of chordCandidates) {
    const rate = 48000;
    const context = new OfflineAudioContext(2, Math.ceil(rate * 0.12), rate);
    startChord(context, midis, 0.01);
    const value = peakOf(await context.startRendering());
    if (value.peak > chordPeak) {
      chordPeak = value.peak;
      chordMidis = midis;
      chordAt = value.at - 0.01;
    }
  }
  const roots = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const rows = [];
  for (const sound of ['reed', 'bow', 'cello']) {
    for (const root of roots) {
      for (const mode of ['ionian', 'locrian']) {
        for (const octave of ['low', 'layered']) {
          const sustained = await renderVoice(buffers, root, mode, octave, sound, 1.6, 3.6);
          const switched = await renderVoice(buffers, root, mode, octave, sound, 0.2, 1.2);
          const gaps = [0.232, 0.252, 0.254, 0.278, 0.28];
          let crossed = 0;
          let crossAt = 0;
          let crossGap = gaps[0];
          for (const gap of gaps) {
            const value = await renderOverlap(
              buffers,
              root,
              mode,
              octave,
              sound,
              gap,
            );
            if (value.peak > crossed) {
              crossed = value.peak;
              crossAt = value.at;
              crossGap = gap;
            }
          }
          const limited = Math.max(sustained.peak, switched.peak, crossed);
          const via =
            crossed >= sustained.peak && crossed >= switched.peak
              ? 'crossfade'
              : switched.peak >= sustained.peak
                ? 'switch'
                : 'sustain';
          const peakAt =
            via === 'crossfade' ? crossAt : via === 'switch' ? switched.at : sustained.at;
          const attack = via === 'sustain' ? 1.6 : 0.2;
          const mixSeconds = via === 'sustain' ? 3.6 : via === 'switch' ? 1.2 : 0.05 + crossGap + 0.9;
          const aligned = {
            midi: walkMidi,
            at: Math.max(0.001, peakAt - walkAt),
            chord: chordMidis,
            chordAt: Math.max(0.001, peakAt - chordAt),
          };
          const mixed =
            via === 'crossfade'
              ? await renderOverlap(buffers, root, mode, octave, sound, crossGap, aligned)
              : await renderVoice(
                  buffers,
                  root,
                  mode,
                  octave,
                  sound,
                  attack,
                  mixSeconds,
                  aligned,
                );
          rows.push({
            root,
            mode,
            octave,
            sound,
            limited,
            via,
            gap: crossGap,
            peakAt,
            mix: mixed.peak,
          });
          if (rows.length % 12 === 0) console.log('measured ' + rows.length);
        }
      }
    }
  }
  const together = {};
  const swept = {};
  for (const sound of ['reed', 'bow', 'cello']) {
    const ofSound = rows.filter((item) => item.sound === sound);
    const row = ofSound.reduce((best, item) => (item.mix > best.mix ? item : best));
    const withWalk =
      row.via === 'crossfade'
        ? await renderOverlap(buffers, row.root, row.mode, row.octave, sound, row.gap, {
            midi: walkMidi,
            at: Math.max(0.001, row.peakAt - walkAt),
          })
        : await renderVoice(
            buffers,
            row.root,
            row.mode,
            row.octave,
            sound,
            row.via === 'sustain' ? 1.6 : 0.2,
            row.via === 'sustain' ? 3.6 : 1.2,
            {
              midi: walkMidi,
              at: Math.max(0.001, row.peakAt - walkAt),
            },
          );
    together[sound] = withWalk.peak;
    let sweep = row.mix;
    for (let shift = -0.02; shift <= 0.02; shift += 0.004) {
      const aligned = {
        midi: walkMidi,
        at: Math.max(0.001, row.peakAt - walkAt + shift),
        chord: chordMidis,
        chordAt: Math.max(0.001, row.peakAt - chordAt + shift),
      };
      const found =
        row.via === 'crossfade'
          ? await renderOverlap(
              buffers,
              row.root,
              row.mode,
              row.octave,
              sound,
              row.gap,
              aligned,
            )
          : await renderVoice(
              buffers,
              row.root,
              row.mode,
              row.octave,
              sound,
              row.via === 'sustain' ? 1.6 : 0.2,
              row.via === 'sustain' ? 3.6 : 1.2,
              aligned,
            );
      if (found.peak > sweep) sweep = found.peak;
    }
    swept[sound] = sweep;
  }
  await fetch('/result', {
    method: 'POST',
    body: JSON.stringify({
      ua: navigator.userAgent,
      walkPeak,
      walkMidi,
      walkAt,
      chordPeak,
      chordAt,
      rows,
      together,
      swept,
    }),
  });
  document.title = 'done';
} catch (error) {
  await fetch('/result', {
    method: 'POST',
    body: JSON.stringify({ error: String(error && error.stack ? error.stack : error) }),
  });
  document.title = 'done';
}
</script>`;
}


function serve(bundlePath: string, html = page()): Promise<{
  server: Server;
  url: string;
  result: Promise<string>;
  close: () => void;
}> {
  let settle: (body: string) => void = () => {};
  const result = new Promise<string>((resolve) => {
    settle = resolve;
  });
  const sockets = new Set<Socket>();
  const audioDir = join(process.cwd(), 'public/audio/drone');
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/probe.js')) {
      res.setHeader('content-type', 'text/javascript');
      res.end(readFileSync(bundlePath));
      return;
    }
    if (url.startsWith('/audio/')) {
      const file = url.slice('/audio/'.length).split('?')[0] ?? '';
      res.setHeader('content-type', 'audio/mp4');
      res.end(readFileSync(join(audioDir, file)));
      return;
    }
    if (url.startsWith('/result') && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        res.end('ok');
        settle(Buffer.concat(chunks).toString());
      });
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(html);
  });
  const close = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return new Promise((resolve) => {
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('no port');
      resolve({
        server,
        url: `http://127.0.0.1:${address.port}/`,
        result,
        close,
      });
    });
  });
}

async function waitForReport(
  result: Promise<string>,
  limit = 340000,
): Promise<PeakReport> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const body = await Promise.race([
    result,
    new Promise<string>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Peak render timed out')),
        limit,
      );
    }),
  ]);
  if (timer) clearTimeout(timer);
  return JSON.parse(body) as PeakReport;
}

async function renderInBrowser(
  browser: Browser,
  name: BrowserName,
  bundlePath: string,
  html: string,
  limit: number,
): Promise<PeakReport> {
  const { url, result, close } = await serve(bundlePath, html);
  try {
    const tab = await browser.newPage();
    const errors: string[] = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    tab.on('console', (message) => console.log(message.text()));
    await tab.goto(url, { waitUntil: 'load', timeout: 120000 });
    const report = await waitForReport(result, limit);
    console.log(`${name} ${browser.version()}`);
    if (errors.length && !report.error) report.error = errors.join('\n');
    await tab.close();
    return report;
  } finally {
    close();
  }
}

function assertHeadroom(report: PeakReport, pluck: number) {
  assert.equal(report.error, undefined, report.error);
  assert.equal(report.rows.length, 12 * 2 * 2 * 3);
  assert.ok(report.chordPeak > 0.5, `chord peak ${report.chordPeak}`);
  assert.ok(report.walkPeak > 0.05, `walk peak ${report.walkPeak}`);
  const worst: Record<string, PeakRow> = {};
  for (const row of report.rows) {
    const ducked = row.limited * DRONE_DUCK_FLOOR;
    const sum = ducked + pluck;
    const walkSum = ducked + report.walkPeak;
    assert.ok(
      row.limited <= OUTPUT_KNEE,
      `${row.sound} ${row.root} ${row.mode} ${row.octave} ${row.via} drone peak ${row.limited} entered the limiter`,
    );
    assert.ok(
      sum <= FULL_SCALE_MARGIN,
      `${row.sound} ${row.root} ${row.mode} ${row.octave} ${row.via} ducked ${ducked} + pluck ${pluck} = ${sum}`,
    );
    assert.ok(
      walkSum <= FULL_SCALE_MARGIN,
      `${row.sound} walk sum ${walkSum}`,
    );
    const best = worst[row.sound];
    if (!best || row.limited > best.limited) worst[row.sound] = row;
  }
  for (const sound of ['reed', 'bow', 'cello']) {
    const row = worst[sound];
    assert.ok(row, sound);
    assert.ok(
      report.together[sound] <= FULL_SCALE_MARGIN,
      `${sound} drone plus walk ${report.together[sound]}`,
    );
    const sum = row.limited * DRONE_DUCK_FLOOR + pluck;
    const mixes = report.rows.filter((item) => item.sound === sound);
    const loudestMix = mixes.reduce((best, item) =>
      item.mix > best.mix ? item : best,
    );
    console.log(
      `${sound} ${row.root} ${row.mode} ${row.octave} ${row.via} gap ${row.gap} peak ${row.limited} + pluck ${pluck} = ${sum} walk ${report.walkPeak} (midi ${report.walkMidi} at ${report.walkAt}) together ${report.together[sound]} mix ${loudestMix.mix} on ${loudestMix.root} ${loudestMix.mode} ${loudestMix.octave} ${loudestMix.via} swept ${report.swept[sound]} chord ${report.chordPeak} at ${report.chordAt}`,
    );
  }
  for (const sound of ['reed', 'bow', 'cello']) {
    const mixes = report.rows.filter((item) => item.sound === sound);
    const loudestMix = mixes.reduce((best, item) =>
      item.mix > best.mix ? item : best,
    );
    const swept = report.swept[sound];
    assert.ok(
      typeof swept === 'number' && Number.isFinite(swept) && swept > 0,
      `${sound} swept mix ${swept}`,
    );
    assert.ok(
      loudestMix.mix < MIX_CEILING,
      `${sound} mix ${loudestMix.mix} on ${loudestMix.root} ${loudestMix.mode} ${loudestMix.octave} ${loudestMix.via}`,
    );
    assert.ok(
      swept < MIX_CEILING,
      `${sound} swept mix ${swept}`,
    );
    const worstCase = Math.max(loudestMix.mix, swept);
    assert.ok(
      worstCase <= OUTPUT_KNEE,
      `${sound} worst case ${worstCase} engaged the limiter (knee ${OUTPUT_KNEE})`,
    );
    assert.ok(
      worstCase <= SOUND_LIMIT,
      `${sound} worst case ${worstCase} vs ${SOUND_LIMIT}`,
    );
  }
}

/**
 * Single-note model: one walk midi and one chord candidate list, not the
 * key×mode grid. Cello mixes about 0.8302 on this page.
 */
void test(
  'Chrome keeps every drone sound, the loudest pluck, and a walk note at or under -1 dBFS',
  { timeout: 360000 },
  async (t) => {
    const browser = await launchNamed('chromium', t);
    try {
      const pluck = pluckAttackLevel();
      const report = await renderInBrowser(
        browser,
        'chromium',
        bundleProbe(),
        page(),
        340000,
      );
      console.log(report.ua);
      assertHeadroom(report, pluck);
    } finally {
      await browser.close();
    }
  },
);

/**
 * Single-note model: one walk midi and one chord candidate list, not the
 * key×mode grid. Cello mixes about 0.8302 on this page.
 */
void test(
  'Firefox keeps every drone sound, the loudest pluck, and a walk note at or under -1 dBFS',
  { timeout: 360000 },
  async (t) => {
    const browser = await launchNamed('firefox', t);
    try {
      const pluck = pluckAttackLevel();
      const report = await renderInBrowser(
        browser,
        'firefox',
        bundleProbe(),
        page(),
        340000,
      );
      console.log(report.ua);
      assertHeadroom(report, pluck);
    } finally {
      await browser.close();
    }
  },
);

function headroomBundle(): string {
  const entry = join(tmpdir(), 'drone-headroom-entry.ts');
  const outfile = join(tmpdir(), 'drone-headroom-probe.js');
  const root = process.cwd();
  writeFileSync(
    entry,
    `export { runHeadroom, runHeadroomSubset } from '${root}/tests/drone-headroom-run.ts';\n`,
  );
  execFileSync(
    join(root, 'node_modules/esbuild/bin/esbuild'),
    [entry, '--bundle', '--format=esm', `--outfile=${outfile}`, '--platform=browser'],
    { stdio: 'ignore' },
  );
  return outfile;
}

function rowKey(row: HeadroomRow): string {
  return [row.sound, row.root, row.mode, row.via, row.from].join('\0');
}

function mergeHeadroom(
  grid: HeadroomReport,
  confirmed: HeadroomReport,
): HeadroomReport {
  const updates = new Map(
    (confirmed.rows ?? []).map((row) => [rowKey(row), row]),
  );
  return {
    ...grid,
    rows: (grid.rows ?? []).map((row) => updates.get(rowKey(row)) ?? row),
    worstCases: confirmed.worstCases,
    comparisons: confirmed.comparisons,
    seconds: (grid.seconds ?? 0) + (confirmed.seconds ?? 0),
  };
}

function headroomPage(
  mode: 'all' | 'grid' | 'confirm' = 'all',
  rows?: HeadroomRow[],
): string {
  const payload = JSON.stringify(rows ?? null).replaceAll('<', '\\u003c');
  const call =
    mode === 'grid'
      ? 'runHeadroom({ confirm: false })'
      : mode === 'confirm'
        ? `runHeadroom({ rows: ${payload} })`
        : 'runHeadroom()';
  return `<!doctype html>
<meta charset="utf-8" />
<title>headroom</title>
<script type="module">
import { runHeadroom } from '/probe.js';
try {
  const report = await ${call};
  await fetch('/result', { method: 'POST', body: JSON.stringify(report) });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : '';
  await fetch('/result', {
    method: 'POST',
    body: JSON.stringify({ error: message + '\\n' + (stack || '') }),
  });
}
document.title = 'done';
</script>`;
}

void test('the headroom grid is every key and mode, and it uses the chord player', () => {
  const cases = headroomCases();
  assert.equal(cases.length, DRONE_ROOTS.length * DRONE_MODES.length * 3 * 4);
  for (const root of DRONE_ROOTS) {
    for (const mode of DRONE_MODES) {
      const here = cases.filter((item) => item.root === root && item.mode === mode.id);
      assert.equal(here.length, 12, `${root} ${mode.id}`);
      assert.deepEqual(
        here.map((item) => item.via).sort(),
        [
          'key-change',
          'key-change',
          'key-change',
          'sound-switch',
          'sound-switch',
          'sound-switch',
          'sound-switch',
          'sound-switch',
          'sound-switch',
          'sustain',
          'sustain',
          'sustain',
        ],
      );
    }
  }
  const source = readFileSync(
    new URL('./drone-headroom-run.ts', import.meta.url),
    'utf8',
  );
  assert.match(source, /scheduleVoicing\(/);
  assert.equal(source.includes('startChord'), false);
  assert.equal(source.includes('0.75 /'), false);
  assert.match(source, /loudestMeasured\(/);
  assert.match(source, /for \(let step = -5; step <= 5; step \+= 1\)/);
  const changes = cases.filter((item) => item.via === 'key-change');
  assert.equal(changes.length, DRONE_ROOTS.length * DRONE_MODES.length * 3);
  for (const item of changes) {
    assert.notEqual(item.fromRoot, item.root, `${item.sound} ${item.root} ${item.mode}`);
    const from = dronePitches(
      item.fromRoot,
      item.fromMode as DroneModeId,
      item.octave,
    ).map((pitch) => pitch.midi);
    const to = dronePitches(item.root, item.mode as DroneModeId, item.octave).map(
      (pitch) => pitch.midi,
    );
    assert.notDeepEqual(
      from,
      to,
      `${item.root} ${item.mode} ${from.join(',')} vs ${to.join(',')}`,
    );
  }
  for (const item of cases) {
    if (item.via === 'key-change') continue;
    assert.equal(item.fromRoot, item.root, item.via);
    assert.equal(item.fromMode, item.mode, item.via);
  }
});

void test('each key measures every playable voicing, and the peak picks the chord', () => {
  const eb = contextVoicings('Eb', 'ionian');
  assert.equal(
    eb.some((choice) => fretKey(choice.frets) === REV_FRET_KEY),
    false,
  );
  assert.ok(eb.some((choice) => choice.midis.length >= 3));
  assert.equal(
    eb.some((choice) => fretKey(choice.frets) === '0,x,x,x,x,x'),
    false,
  );
  assert.equal(new Set(eb.map((choice) => fretKey(choice.frets))).size, eb.length);
  for (const root of DRONE_ROOTS) {
    for (const mode of DRONE_MODES) {
      const choices = contextVoicings(root, mode.id);
      const scale = SCALES.find(
        (item) =>
          item.formula.length === mode.formula.length &&
          item.formula.every((degree, index) => degree === mode.formula[index]),
      );
      if (!scale) throw new Error(`No scale for ${mode.id}.`);
      const catalog = new Set<string>();
      for (const chord of diatonicChords(root, scale)) {
        const quality = QUALITIES.find((item) => item.id === chord.qualityId);
        if (!quality) throw new Error(chord.qualityId);
        for (const voicing of voicings(chord.root, quality)) {
          if (soundingCount(voicing.frets) < 2) continue;
          catalog.add(fretKey(voicing.frets));
        }
      }
      assert.ok(choices.length > 0, `${root} ${mode.id} playable`);
      assert.deepEqual(
        new Set(choices.map((choice) => fretKey(choice.frets))),
        catalog,
        `${root} ${mode.id}`,
      );
      for (const choice of choices) {
        assert.ok(
          soundingCount(choice.frets) >= 2,
          `${root} ${mode.id} ${fretKey(choice.frets)}`,
        );
        assert.ok(choice.midis.length >= 2, `${root} ${mode.id}`);
      }
      assert.ok(
        choices.some((choice) => choice.midis.length >= 3),
        `${root} ${mode.id} grip`,
      );
    }
  }
  const dyad = loudestMeasured(
    [
      {
        frets: [null, 8, null, null, null, null],
        midis: [53],
        label: 'A-string fret 8',
      },
      {
        frets: [0, 2, null, null, null, null],
        midis: [40, 47],
        label: 'E5 dyad',
      },
    ],
    [0.2, 0.9],
  );
  assert.equal(dyad.choice.label, 'E5 dyad');
  assert.equal(dyad.peak, 0.9);
  const single = loudestMeasured(
    [
      {
        frets: [0, 2, null, null, null, null],
        midis: [40, 47],
        label: 'E5 dyad',
      },
      {
        frets: [null, 8, null, null, null, null],
        midis: [53],
        label: 'A-string fret 8',
      },
    ],
    [0.4, 0.7],
  );
  assert.equal(fretKey(single.choice.frets), REV_FRET_KEY);
  const tied = loudestMeasured(
    [
      {
        frets: [13, null, null, null, null, null],
        midis: [53],
        label: 'E-string fret 13',
      },
      {
        frets: [null, 8, null, null, null, null],
        midis: [53],
        label: 'A-string fret 8',
      },
    ],
    [0.6378752589225769, 0.6378752589225769],
  );
  assert.equal(fretKey(tied.choice.frets), REV_FRET_KEY);
});

function assertGrid(report: HeadroomReport) {
  assert.equal(report.error, undefined, report.error);
  const rows = report.rows ?? [];
  assert.equal(rows.length, DRONE_ROOTS.length * DRONE_MODES.length * 3 * 4);
  assert.equal(report.caps?.reed, 0.1257);
  assert.equal(report.caps?.bow, 0.1437);
  assert.equal(report.caps?.cello, 0.1469);
  assert.ok((report.chord?.peak ?? 0) > 0.5, JSON.stringify(report.chord));
  assert.equal(report.rev?.frets, REV_FRET_KEY);
  assert.deepEqual(report.rev?.midis, [53]);
  assert.equal(report.rev?.mixes.length, 2);
  const revPeak = report.rev?.peak ?? 0;
  assert.ok(revPeak > 0.5, `rev chord ${revPeak}`);
  for (const mix of report.rev?.mixes ?? []) {
    assert.ok(
      mix.confirmed <= OUTPUT_KNEE,
      `rev ${mix.pair} limited ${mix.confirmed} entered the limiter (knee ${OUTPUT_KNEE})`,
    );
    assert.ok(
      mix.confirmed <= SOUND_LIMIT,
      `rev ${mix.pair} limited ${mix.confirmed} vs ${SOUND_LIMIT}`,
    );
    assert.ok(
      mix.confirmed < FULL_SCALE_MARGIN,
      `rev ${mix.pair} limited ${mix.confirmed}`,
    );
    console.log(
      `rev ${mix.pair} shift ${mix.shift} dry ${mix.linear} limited ${mix.confirmed} chord ${report.rev?.frets} ${revPeak}`,
    );
  }
  const contexts = report.contexts ?? [];
  assert.equal(contexts.length, DRONE_ROOTS.length * DRONE_MODES.length);
  const eb = contexts.find((item) => item.root === 'Eb' && item.mode === 'ionian');
  if (!eb) throw new Error('Eb ionian chord');
  assert.notEqual(eb.frets, REV_FRET_KEY);
  assert.ok(soundingCount(eb.frets.split(',').map((part) => (part === 'x' ? null : Number(part)))) >= 2);
  console.log(
    `Eb ionian playable ${eb.label} ${eb.frets} notes ${eb.midis.length} peak ${eb.peak}; probe ${REV_FRET_KEY} ${revPeak}`,
  );
  assert.equal(report.chord?.frets, eb.frets);
  for (const item of contexts) {
    const frets = item.frets.split(',').map((part) => (part === 'x' ? null : Number(part)));
    const sounding = soundingCount(frets);
    assert.ok(
      sounding >= 2,
      `${item.root} ${item.mode} ${item.frets} has ${sounding} strings`,
    );
  }
  for (const row of rows) {
    const chord = contexts.find((item) => item.root === row.root && item.mode === row.mode);
    assert.equal(row.chordFrets, chord?.frets, `${row.root} ${row.mode}`);
    assert.equal(row.chordPeak, chord?.peak);
    assert.ok(row.chordPeak > 0.2, `${row.root} ${row.mode} ${row.chordPeak}`);
    assert.ok(
      row.rendered || row.peak <= PREDICTION_LIMIT,
      `${row.sound} ${row.root} ${row.mode} ${row.via} prediction ${row.peak} was not rendered`,
    );
    if (row.via === 'key-change') {
      assert.notEqual(row.fromRoot, row.root, `${row.sound} ${row.root}`);
      assert.notEqual(row.fromMidis, row.toMidis, `${row.root} ${row.fromMidis}`);
    } else {
      assert.equal(row.fromRoot, row.root);
      assert.equal(row.fromMode, row.mode);
      assert.equal(row.fromMidis, row.toMidis);
    }
  }
  for (const root of DRONE_ROOTS) {
    for (const mode of DRONE_MODES) {
      const here = rows.filter((row) => row.root === root && row.mode === mode.id);
      assert.equal(here.length, 12, `${root} ${mode.id}`);
    }
  }
  for (const sound of ['reed', 'bow', 'cello']) {
    const ofSound = rows.filter((row) => row.sound === sound);
    assert.equal(ofSound.filter((row) => row.via === 'sustain').length, 12 * 7);
    assert.equal(ofSound.filter((row) => row.via === 'key-change').length, 12 * 7);
    assert.equal(
      ofSound.filter((row) => row.via === 'sound-switch').length,
      12 * 7 * 2,
    );
    let worst = ofSound.find((row) => row.rendered) ?? ofSound[0];
    if (!worst) throw new Error(sound);
    for (const row of ofSound) {
      assert.ok(
        Number.isFinite(row.peak) && row.peak > 0.15,
        `${sound} ${row.root} ${row.mode} ${row.via} ${row.peak}`,
      );
      if (row.rendered) {
        assert.ok(
          row.confirmed <= OUTPUT_KNEE,
          `${sound} ${row.via} from ${row.from || '-'} ${row.root} ${row.mode} ${row.kind} limited ${row.confirmed} entered the limiter`,
        );
        assert.ok(
          row.confirmed <= SOUND_LIMIT && row.confirmed < FULL_SCALE_MARGIN,
          `${sound} ${row.via} from ${row.from || '-'} ${row.root} ${row.mode} ${row.kind} limited ${row.confirmed} dry ${row.peak} vs ${SOUND_LIMIT}`,
        );
        if (row.confirmed > worst.confirmed) worst = row;
      }
    }
    console.log(
      `${sound} worst ${worst.via} from ${worst.from || '-'} ${worst.root} ${worst.mode} ${worst.octave} ${worst.kind} ${worst.later} after ${worst.pred} shift ${worst.shift} dry ${worst.peak} limited ${worst.confirmed} chord ${worst.chordLabel} ${worst.chordFrets} ${worst.chordPeak}`,
    );
    assert.ok(worst.confirmed > 0.5, `${sound} worst ${worst.confirmed}`);
    const rendered = ofSound.filter((row) => row.rendered);
    assert.ok(rendered.length >= CONFIRM_COUNT, sound);
    for (const row of rendered) {
      assert.ok(
        row.confirmed <= OUTPUT_KNEE,
        `${sound} ${row.root} ${row.mode} ${row.via} render ${row.confirmed} entered the limiter`,
      );
      assert.ok(
        row.confirmed <= SOUND_LIMIT,
        `${sound} ${row.root} ${row.mode} ${row.via} render ${row.confirmed}`,
      );
      const notes =
        row.kind === 'single'
          ? 1
          : row.kind === 'pair'
            ? 2
            : row.kind === 'triple'
              ? 3
              : 4;
      assert.equal(row.noteShifts.length, notes);
    }
  }
  for (const item of report.comparisons ?? []) {
    console.log(
      `limiter worst ${item.sound} shaped ${item.dry} limited ${item.limited} net ${item.netDb.toFixed(2)} dB reduction ${item.reductionDb.toFixed(2)} dB ${item.root} ${item.mode} ${item.via} ${item.chordFrets}`,
    );
  }
  if (report.limiter && report.limiter.mixes > 0) {
    const sweep = report.limiter;
    console.log(
      `limiter engagement ${sweep.reduced}/${sweep.mixes} (${(sweep.reduced / sweep.mixes).toFixed(4)}) max ${sweep.maxReductionDb.toFixed(2)} dB above-knee ${sweep.aboveKnee} chords ${sweep.chordsReduced}/${sweep.chordCount} knee ${sweep.kneeStart.toFixed(4)}`,
    );
    assert.equal(sweep.aboveKnee, 0, `limiter engaged on ${sweep.aboveKnee} mixes`);
    assert.equal(sweep.reduced, 0);
    assert.ok(sweep.maxReductionDb < 0.01, `reduction ${sweep.maxReductionDb}`);
  }
  for (const item of report.comparisons ?? []) {
    assert.ok(
      item.limited <= OUTPUT_KNEE,
      `${item.sound} comparison ${item.limited} entered the limiter`,
    );
    assert.ok(
      Math.abs(item.netDb) < 0.05,
      `${item.sound} limiter changed the peak by ${item.netDb} dB`,
    );
  }
}

function fretSounding(key: string): number {
  return soundingCount(key.split(',').map((part) => (part === 'x' ? null : Number(part))));
}

function readSweep(): SweepFile {
  return JSON.parse(readFileSync(WORST_FIXTURE, 'utf8')) as SweepFile;
}

function readWorst(name: BrowserName): WorstCase[] {
  const parsed = readSweep();
  const expected = headroomSourceHash();
  if (parsed.sources !== expected) {
    throw new Error(
      `headroom-worst.json was not generated from the current audio sources and drone assets (fixture ${parsed.sources ?? 'missing'}, tree ${expected})`,
    );
  }
  const block = parsed[name];
  if (!block?.cases?.length) {
    throw new Error(`headroom-worst.json has no ${name} cases to render`);
  }
  return block.cases;
}

/** Stored offsets for this audio tree. A sources change starts the search fresh. */
function publishedWorst(name: BrowserName): WorstCase[] {
  const parsed = readSweep();
  if (parsed.sources !== headroomSourceHash()) return [];
  return parsed[name]?.cases ?? [];
}

void test('the push job has worst cases to render', () => {
  for (const name of ['chromium', 'firefox'] as const) {
    const cases = readWorst(name);
    assert.ok(cases.length > 0, `${name} has no worst cases to render`);
    for (const item of cases) {
      assert.ok(
        fretSounding(item.chordFrets) >= 2,
        `${name} ${item.sound} ${item.chordFrets} is not a playable voicing`,
      );
    }
  }
});

function subsetPage(cases: WorstCase[]): string {
  const payload = JSON.stringify(cases).replaceAll('<', '\\u003c');
  return `<!doctype html>
<meta charset="utf-8" />
<title>headroom-subset</title>
<script type="module">
import { runHeadroomSubset } from '/probe.js';
const cases = ${payload};
try {
  const report = await runHeadroomSubset(cases);
  await fetch('/result', { method: 'POST', body: JSON.stringify(report) });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : '';
  await fetch('/result', {
    method: 'POST',
    body: JSON.stringify({ error: message + '\\n' + (stack || '') }),
  });
}
document.title = 'done';
</script>`;
}

function assertSubset(report: HeadroomReport, cases: WorstCase[]) {
  assert.equal(report.error, undefined, report.error);
  const rows = report.rows ?? [];
  assert.equal(rows.length, cases.length);
  assert.ok(rows.length > 0, 'subset rendered nothing');
  for (const row of rows) {
    assert.ok(
      fretSounding(row.chordFrets) >= 2,
      `${row.sound} ${row.root} ${row.chordFrets} is not a playable voicing`,
    );
    assert.ok(
      row.rendered || row.peak <= PREDICTION_LIMIT,
      `${row.sound} ${row.root} ${row.mode} ${row.via} prediction ${row.peak} was not rendered`,
    );
    assert.ok(
      row.chordPeak > 0.2,
      `${row.sound} ${row.root} ${row.mode} chord ${row.chordPeak}`,
    );
  }
  for (const sound of ['reed', 'bow', 'cello']) {
    const ofSound = rows.filter((row) => row.sound === sound);
    const rendered = ofSound.filter((row) => row.rendered);
    assert.ok(
      rendered.length >= CONFIRM_COUNT,
      `${sound} rendered ${rendered.length} of the top ${CONFIRM_COUNT}`,
    );
    for (const row of rendered) {
      assert.equal(row.rendered, true);
      assert.ok(
        row.confirmed <= OUTPUT_KNEE,
        `${sound} ${row.root} ${row.mode} ${row.via} ${row.confirmed} entered the limiter`,
      );
      assert.ok(
        row.confirmed <= SOUND_LIMIT,
        `${sound} ${row.root} ${row.mode} ${row.via} ${row.confirmed}`,
      );
    }
    const compared = (report.comparisons ?? [])
      .filter((item) => item.sound === sound)
      .sort((left, right) => right.limited - left.limited)[0];
    if (compared) {
      console.log(
        `limiter ${sound} shaped ${compared.dry} limited ${compared.limited} net ${compared.netDb.toFixed(2)} dB reduction ${compared.reductionDb.toFixed(2)} dB ${compared.root} ${compared.mode} ${compared.chordFrets}`,
      );
      assert.ok(
        compared.limited <= SOUND_LIMIT,
        `${sound} limited ${compared.limited}`,
      );
    }
  }
  if (report.limiter) {
    const sweep = report.limiter;
    console.log(
      `limiter engagement ${sweep.reduced}/${sweep.mixes} max ${sweep.maxReductionDb.toFixed(2)} dB above-knee ${sweep.aboveKnee} chords ${sweep.chordsReduced}/${sweep.chordCount}`,
    );
  }
}

function recordCheck(name: string, rows: NonNullable<HeadroomReport['rows']>) {
  const summary = ['reed', 'bow', 'cello'].map((sound) => {
    const ofSound = rows.filter((row) => row.sound === sound);
    let worst = ofSound[0];
    for (const row of ofSound) {
      if (!worst || row.confirmed > worst.confirmed) worst = row;
    }
    if (!worst) throw new Error(`${name} ${sound}`);
    return `${sound} ${worst.confirmed} ${worst.root} ${worst.mode} ${worst.chordFrets}`;
  });
  const line = `HEADROOM_CHECK ${name} passed; ${summary.join('; ')}`;
  console.log(line);
  const path = process.env.HEADROOM_CHECK_RESULT;
  if (path) appendFileSync(path, `${line}\n`);
}

void test(
  'Chrome re-renders the last full sweep worst mixes at or below -1.5 dBFS',
  { timeout: 300000 },
  async (t) => {
    if (process.env.HEADROOM_SWEEP === 'full') {
      t.skip('the full sweep replaces the subset');
      return;
    }
    const cases = readWorst('chromium');
    const browser = await launchNamed('chromium', t);
    try {
      const report = (await renderInBrowser(
        browser,
        'chromium',
        headroomBundle(),
        subsetPage(cases),
        240000,
      )) as unknown as HeadroomReport;
      console.log(report.ua);
      assertSubset(report, cases);
      recordCheck('chromium', report.rows ?? []);
    } finally {
      await browser.close();
    }
  },
);

void test(
  'Firefox re-renders the last full sweep worst mixes at or below -1.5 dBFS',
  { timeout: 300000 },
  async (t) => {
    if (process.env.HEADROOM_SWEEP === 'full') {
      t.skip('the full sweep replaces the subset');
      return;
    }
    const cases = readWorst('firefox');
    const browser = await launchNamed('firefox', t);
    try {
      const report = (await renderInBrowser(
        browser,
        'firefox',
        headroomBundle(),
        subsetPage(cases),
        240000,
      )) as unknown as HeadroomReport;
      console.log(report.ua);
      assertSubset(report, cases);
      recordCheck('firefox', report.rows ?? []);
    } finally {
      await browser.close();
    }
  },
);

void test(
  'nightly full headroom sweep',
  { timeout: 7200000 },
  async (t) => {
    if (process.env.HEADROOM_SWEEP !== 'full') {
      t.skip('the nightly workflow runs the full sweep');
      return;
    }
    const bundle = headroomBundle();
    const written: Omit<SweepFile, 'sources'> = {
      chromium: { seconds: 0, cases: [] },
      firefox: { seconds: 0, cases: [] },
    };
    for (const name of ['chromium', 'firefox'] as const) {
      const browser = await launchNamed(name, t);
      try {
        const grid = (await renderInBrowser(
          browser,
          name,
          bundle,
          headroomPage('grid'),
          3400000,
        )) as unknown as HeadroomReport;
        assert.equal(grid.error, undefined, grid.error);
        const confirmed = (await renderInBrowser(
          browser,
          name,
          bundle,
          headroomPage(
            'confirm',
            attachPublishedOffsets(grid.rows ?? [], publishedWorst(name)),
          ),
          3400000,
        )) as unknown as HeadroomReport;
        const report = mergeHeadroom(grid, confirmed);
        console.log(report.ua);
        assertGrid(report);
        const seconds = report.seconds ?? 0;
        const cases = report.worstCases ?? [];
        console.log(`headroom sweep ${name} ${seconds}s`);
        console.log(`HEADROOM_WORST ${name} ${JSON.stringify(cases)}`);
        assert.ok(cases.length >= CONFIRM_COUNT * 3, name);
        written[name] = { seconds, cases };
      } finally {
        await browser.close();
      }
    }
    if (process.env.HEADROOM_WRITE === '1') {
      const file: SweepFile = { sources: headroomSourceHash(), ...written };
      writeFileSync(WORST_FIXTURE, `${JSON.stringify(file, null, 2)}\n`);
    }
  },
);

