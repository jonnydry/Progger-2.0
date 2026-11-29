import {
  DRONE_MAX_LINEAR_GAIN,
  REED_TIMING,
  ROOM_SECONDS,
  TAIL_MARGIN,
  OUTPUT_KNEE,
  createDroneStage,
  createOutputChain,
  limiterKneeStart,
  outputLimitSample,
  prepareCelloBuffer,
  soundLinearCap,
  startLiveVoice,
  startWalkPluck,
} from '../lib/drone-audio.ts';
import {
  DRONE_MODES,
  DRONE_ROOTS,
  type DroneModeId,
  type DroneOctave,
  type DroneSoundId,
  dronePitches,
  scaleWalk,
} from '../lib/drone.ts';
import { QUALITIES, diatonicChords, voicings } from '../lib/harmony.ts';
import { SCALES } from '../lib/music.ts';
import { scheduleVoicing, voicingMidi } from '../lib/voicing-audio.ts';

/**
 * Neighbourhood sums read as much as 0.021 low against a full render.
 * A sum above this is not evidence. That row is rendered, and an
 * unrendered sum above this fails the grid.
 */
export const PREDICTION_LIMIT = 0.816;

/** Full-render ceiling, −1.5 dBFS. */
export const RENDER_LIMIT = 0.8414;

/** Full renders per sound. The nightly file keeps this list. */
export const CONFIRM_COUNT = 10;

export const TIMING_OFFSETS = Array.from(
  { length: 11 },
  (_, step) => (step - 5) * 0.004,
);

/**
 * A confirmed peak must clear the incumbent by this much before the timing
 * offset moves. The nightly fixture uses the same 1e-6 band for prediction
 * and confirmed. Render noise around 1e-7 is inside the band.
 */
export const CONFIRMED_PEAK_EPSILON = 1e-6;

/**
 * Loudest timing offset for a confirmed render.
 *
 * Peaks less than CONFIRMED_PEAK_EPSILON below the loudest are one result.
 * The incumbent offset stays when it is in that band, so a near-tie cannot
 * swing a note from −0.02 to +0.02. When the incumbent is outside the band,
 * the earliest grid offset in the band wins. That choice does not follow
 * which end was louder by ~1e-7. A peak at least CONFIRMED_PEAK_EPSILON
 * louder still replaces the incumbent.
 */
export function chooseConfirmedOffset(
  incumbent: number,
  offsets: readonly number[],
  peaks: readonly number[],
): { offset: number; peak: number } {
  if (!offsets.length || offsets.length !== peaks.length) {
    throw new Error('Each timing offset needs one measured peak.');
  }
  let loudest = Number.NEGATIVE_INFINITY;
  for (const peak of peaks) {
    if (peak === undefined || !Number.isFinite(peak)) {
      throw new Error('A timing peak was not measured.');
    }
    if (peak > loudest) loudest = peak;
  }
  const band: number[] = [];
  for (let index = 0; index < peaks.length; index += 1) {
    const peak = peaks[index];
    if (peak !== undefined && loudest - peak < CONFIRMED_PEAK_EPSILON) {
      band.push(index);
    }
  }
  const incumbentIndex = timingOffsetIndex(offsets, incumbent);
  if (incumbentIndex >= 0 && band.includes(incumbentIndex)) {
    const offset = offsets[incumbentIndex];
    const peak = peaks[incumbentIndex];
    if (offset === undefined || peak === undefined) {
      throw new Error('The incumbent timing offset was not measured.');
    }
    return { offset, peak };
  }
  const chosen = band[0];
  const offset = chosen === undefined ? undefined : offsets[chosen];
  const peak = chosen === undefined ? undefined : peaks[chosen];
  if (chosen === undefined || offset === undefined || peak === undefined) {
    throw new Error('No timing offset was measured.');
  }
  return { offset, peak };
}

/** Grid index of `value`, allowing a dust difference smaller than one step. */
function timingOffsetIndex(offsets: readonly number[], value: number): number {
  const exact = offsets.indexOf(value);
  if (exact >= 0) return exact;
  let found = -1;
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index];
    if (offset === undefined || Math.abs(offset - value) > 1e-9) continue;
    if (found >= 0) return -1;
    found = index;
  }
  return found;
}

/** Identity shared by a measured row and a stored worst case. */
export function headroomCaseKey(item: {
  sound: string;
  root: string;
  mode: string;
  octave: string;
  via: string;
  from: string;
  fromRoot: string;
  fromMode: string;
  kind: string;
  index: number;
  chordFrets: string;
}): string {
  return [
    item.sound,
    item.root,
    item.mode,
    item.octave,
    item.via,
    item.from,
    item.fromRoot,
    item.fromMode,
    item.kind,
    String(item.index),
    item.chordFrets,
  ].join('\0');
}

/**
 * Copy stored note and chord offsets onto matching rows.
 *
 * The confirmed search keeps a published offset when its peak is inside the
 * 1e-6 band. `shift` stays the linear prediction, which is still the descent
 * start for coordinates that have not been published.
 */
export function attachPublishedOffsets(
  rows: readonly HeadroomRow[],
  published: readonly WorstCase[],
): HeadroomRow[] {
  const byKey = new Map<string, WorstCase>();
  for (const item of published) byKey.set(headroomCaseKey(item), item);
  return rows.map((row) => {
    const prior = byKey.get(headroomCaseKey(row));
    if (!prior || prior.noteShifts.length !== kindCount(row.kind)) {
      return { ...row, noteShifts: [...row.noteShifts] };
    }
    return {
      ...row,
      noteShifts: [...prior.noteShifts],
      chordShift: prior.chordShift,
    };
  });
}

/** The other drone root, so a key-change case leaves the key it arrives on. */
export function keyChangeSource(
  root: string,
  mode: string,
): { root: string; mode: string } {
  const index = DRONE_ROOTS.indexOf(root as (typeof DRONE_ROOTS)[number]);
  const next = DRONE_ROOTS[(index + 1) % DRONE_ROOTS.length];
  if (index < 0 || !next || next === root) {
    throw new Error(`No other key for ${root}.`);
  }
  return { root: next, mode };
}

const RATE = 48000;
const DRONE_AT = 4;
const LEAD = 0.02;
const RADIUS = Math.round(0.025 * RATE);

export type HeadroomCase = {
  root: string;
  mode: string;
  octave: DroneOctave;
  sound: DroneSoundId;
  via: 'sustain' | 'key-change' | 'sound-switch';
  from: string;
  fromRoot: string;
  fromMode: string;
};

export type HeadroomRow = {
  sound: string;
  from: string;
  root: string;
  mode: string;
  octave: string;
  via: string;
  peak: number;
  confirmed: number;
  kind: string;
  shift: number;
  index: number;
  later: string;
  pred: string;
  droneAt: number;
  chordLabel: string;
  chordFrets: string;
  chordPeak: number;
  fromRoot: string;
  fromMode: string;
  fromMidis: string;
  toMidis: string;
  noteShifts: number[];
  chordShift: number;
  rendered: boolean;
};

export type WorstCase = {
  sound: string;
  root: string;
  mode: string;
  octave: string;
  via: string;
  from: string;
  fromRoot: string;
  fromMode: string;
  kind: string;
  index: number;
  noteShifts: number[];
  chordShift: number;
  chordFrets: string;
  prediction: number;
  confirmed: number;
};

export type ContextChord = {
  root: string;
  mode: string;
  label: string;
  frets: string;
  midis: number[];
  peak: number;
  count: number;
};

export type RevMix = {
  pair: string;
  pred: string;
  later: string;
  shift: number;
  linear: number;
  confirmed: number;
};

export type LimiterComparison = {
  sound: string;
  root: string;
  mode: string;
  via: string;
  chordFrets: string;
  dry: number;
  limited: number;
  netDb: number;
  reductionDb: number;
  reductionAt: number;
  lagSamples: number;
  windowDry: number;
  windowWet: number;
};

export type LimiterSweep = {
  kneeStart: number;
  mixes: number;
  aboveKnee: number;
  reduced: number;
  maxReductionDb: number;
  chordCount: number;
  chordsReduced: number;
};

export type HeadroomReport = {
  ua?: string;
  error?: string;
  chord?: {
    label: string;
    frets: string;
    midis: number[];
    peak: number;
    at: number;
  };
  contexts?: ContextChord[];
  rev?: {
    frets: string;
    midis: number[];
    peak: number;
    at: number;
    mixes: RevMix[];
  };
  rows?: HeadroomRow[];
  caps?: { reed: number; bow: number; cello: number };
  seconds?: number;
  worstCases?: WorstCase[];
  limiter?: LimiterSweep;
  comparisons?: LimiterComparison[];
};

type Channels = Float32Array[];
type Clip = { channels: Channels; peakAt: number };

type ChordChoice = {
  frets: (number | null)[];
  midis: number[];
  label: string;
};

function withSource(
  spec: Omit<HeadroomCase, 'fromRoot' | 'fromMode'>,
): HeadroomCase {
  if (spec.via === 'key-change') {
    const source = keyChangeSource(spec.root, spec.mode);
    return { ...spec, fromRoot: source.root, fromMode: source.mode };
  }
  return { ...spec, fromRoot: spec.root, fromMode: spec.mode };
}

export function headroomCases(): HeadroomCase[] {
  const sounds: DroneSoundId[] = ['reed', 'bow', 'cello'];
  const cases: HeadroomCase[] = [];
  for (const root of DRONE_ROOTS) {
    for (const mode of DRONE_MODES) {
      for (const sound of sounds) {
        cases.push(
          withSource({
            root,
            mode: mode.id,
            octave: 'layered',
            sound,
            via: 'sustain',
            from: '',
          }),
        );
        cases.push(
          withSource({
            root,
            mode: mode.id,
            octave: 'layered',
            sound,
            via: 'key-change',
            from: sound,
          }),
        );
        for (const from of sounds) {
          if (from === sound) continue;
          cases.push(
            withSource({
              root,
              mode: mode.id,
              octave: 'layered',
              sound,
              via: 'sound-switch',
              from,
            }),
          );
        }
      }
    }
  }
  return cases;
}

export function caseMidis(spec: HeadroomCase): { from: string; to: string } {
  const list = (root: string, mode: string) =>
    dronePitches(root, mode as DroneModeId, spec.octave)
      .map((pitch) => pitch.midi)
      .join(',');
  return {
    from: list(spec.fromRoot, spec.fromMode),
    to: list(spec.root, spec.mode),
  };
}

function switchMoment(): { now: number; when: number } {
  const now = DRONE_AT + REED_TIMING.playAttack + 0.2;
  return { now, when: now + 0.02 };
}

function droneSpan(via: HeadroomCase['via']): { start: number; end: number } {
  if (via === 'sustain') return { start: DRONE_AT, end: DRONE_AT + 3.6 };
  const { now } = switchMoment();
  return {
    start: now,
    end: now + REED_TIMING.switchFade + ROOM_SECONDS + TAIL_MARGIN,
  };
}

function renderSeconds(via: HeadroomCase['via']): number {
  return droneSpan(via).end + 0.45;
}

function samples(seconds: number): number {
  return Math.ceil(RATE * seconds);
}

function copyChannels(rendered: AudioBuffer): Channels {
  const channels: Channels = [];
  for (let channel = 0; channel < rendered.numberOfChannels; channel += 1) {
    const data = new Float32Array(rendered.length);
    rendered.copyFromChannel(data, channel);
    channels.push(data);
  }
  return channels;
}

function peakOf(
  channels: Channels,
  from = 0,
  until = Infinity,
): { peak: number; at: number } {
  let peak = 0;
  let at = from;
  const start = Math.max(0, Math.floor(from * RATE));
  const end = Math.min(channels[0]?.length ?? 0, Math.ceil(until * RATE));
  for (const data of channels) {
    for (let index = start; index < end; index += 1) {
      const value = Math.abs(data[index] ?? 0);
      if (value > peak) {
        peak = value;
        at = index / RATE;
      }
    }
  }
  return { peak, at };
}

/**
 * Stem renders and the linearity check sum in the dry graph.
 * A confirmed mix sends the drone, the walk, and the chord through the
 * limiter, the same bus the page uses while the drone is on.
 */
async function scheduleMix(
  context: BaseAudioContext,
  buffers: ReadonlyMap<string, AudioBuffer>,
  spec: HeadroomCase,
  notes: WalkNote[],
  chord: ChordChoice,
  chordAt: number,
  mode: 'dry' | 'shaped' | 'limited',
): Promise<void> {
  if (mode === 'limited' || mode === 'shaped') {
    const master = context.createGain();
    master.gain.value = 1;
    let chordInput: AudioNode;
    if (mode === 'limited') {
      const chain = createOutputChain(context);
      await chain.installDuck();
      chain.setDrone(true, 0, 0);
      master.connect(chain.droneInput);
      chordInput = chain.chordInput;
    } else {
      const stage = createDroneStage(context, context.destination);
      await stage.installDuck();
      master.connect(stage.input);
      chordInput = stage.chordInput;
    }
    scheduleDrone(context, master, buffers, spec);
    for (const note of notes) {
      startWalkPluck(context, chordInput, note.midi, note.at, 1);
    }
    scheduleVoicing(context, chord.frets, chordAt, chordInput);
    return;
  }
  const master = context.createGain();
  master.gain.value = 1;
  master.connect(context.destination);
  scheduleDrone(context, master, buffers, spec);
  for (const note of notes) {
    startWalkPluck(context, context.destination, note.midi, note.at, 1);
  }
  scheduleVoicing(context, chord.frets, chordAt, context.destination);
}

function dryMaster(context: BaseAudioContext): GainNode {
  const master = context.createGain();
  master.gain.value = 1;
  master.connect(context.destination);
  return master;
}

function scheduleDrone(
  context: BaseAudioContext,
  master: AudioNode,
  buffers: ReadonlyMap<string, AudioBuffer>,
  spec: HeadroomCase,
): void {
  const incoming = dronePitches(spec.root, spec.mode as DroneModeId, spec.octave);
  const outgoing = dronePitches(
    spec.fromRoot,
    spec.fromMode as DroneModeId,
    spec.octave,
  );
  const midis = caseMidis(spec);
  if (spec.via === 'key-change' && midis.from === midis.to) {
    throw new Error(
      `Key change stayed on ${spec.root} ${spec.mode} (${midis.to}).`,
    );
  }
  const cello = (sound: string) => (sound === 'cello' ? buffers : null);
  if (spec.via === 'sustain') {
    startLiveVoice(
      context,
      master,
      incoming,
      DRONE_AT,
      REED_TIMING.playAttack,
      spec.sound,
      cello(spec.sound),
      soundLinearCap(spec.sound),
    );
    return;
  }
  const from = spec.via === 'key-change' ? spec.sound : spec.from;
  const { now, when } = switchMoment();
  const held = startLiveVoice(
    context,
    master,
    outgoing,
    DRONE_AT,
    REED_TIMING.playAttack,
    from as DroneSoundId,
    cello(from),
    soundLinearCap(from as DroneSoundId),
  );
  held.stop(when, REED_TIMING.switchFade, now);
  startLiveVoice(
    context,
    master,
    incoming,
    when,
    REED_TIMING.switchAttack,
    spec.sound,
    cello(spec.sound),
    soundLinearCap(spec.sound),
  );
}

async function renderOffline(
  seconds: number,
  schedule: (context: OfflineAudioContext) => void | Promise<void>,
): Promise<Channels> {
  const context = new OfflineAudioContext(2, samples(seconds), RATE);
  await schedule(context);
  return copyChannels(await context.startRendering());
}

const MODE_SCALE_ID: Record<string, string> = {
  ionian: 'major',
  dorian: 'dorian',
  phrygian: 'phrygian',
  lydian: 'lydian',
  mixolydian: 'mixolydian',
  aeolian: 'minor',
  locrian: 'locrian',
};

/** A-string fret 8, the single F3 Rev rendered for E♭ Ionian. Not a catalog voicing. */
export const REV_FRET_KEY = 'x,8,x,x,x,x';

export function soundingCount(frets: readonly (number | null)[]): number {
  let count = 0;
  for (const fret of frets) if (fret !== null) count += 1;
  return count;
}

export function fretKey(frets: readonly (number | null)[]): string {
  return frets.map((fret) => (fret === null ? 'x' : String(fret))).join(',');
}

function scaleForMode(modeId: string) {
  const scale = SCALES.find((item) => item.id === MODE_SCALE_ID[modeId]);
  if (!scale) throw new Error(`No scale for ${modeId}.`);
  return scale;
}

const voicingCache = new Map<string, ReturnType<typeof voicings>>();

function cachedVoicings(root: string, qualityId: string) {
  const key = `${root}|${qualityId}`;
  const hit = voicingCache.get(key);
  if (hit) return hit;
  const quality = QUALITIES.find((item) => item.id === qualityId);
  if (!quality) throw new Error(`Unknown quality ${qualityId}.`);
  const found = voicings(root, quality);
  voicingCache.set(key, found);
  return found;
}

/**
 * Shapes measured for one key and mode: every diatonic grip the scale page
 * opens. Catalog voicings have at least two sounding strings. One-note
 * frets are not candidates. The app cannot play them. The loudest shape
 * is chosen by a rendered peak.
 */
export function contextVoicings(root: string, modeId: string): ChordChoice[] {
  const scale = scaleForMode(modeId);
  const seen = new Set<string>();
  const choices: ChordChoice[] = [];
  const add = (frets: readonly (number | null)[], label: string) => {
    if (soundingCount(frets) < 2) return;
    const key = fretKey(frets);
    if (seen.has(key)) return;
    seen.add(key);
    choices.push({ frets: [...frets], midis: voicingMidi(frets), label });
  };
  for (const chord of diatonicChords(root, scale)) {
    for (const voicing of cachedVoicings(chord.root, chord.qualityId)) {
      add(voicing.frets, `${chord.symbol} ${voicing.name}`);
    }
  }
  return choices;
}

/** Highest measured peak. An equal peak keeps A-string fret 8 when it tied. */
export function loudestMeasured(
  choices: readonly ChordChoice[],
  peaks: readonly number[],
): { choice: ChordChoice; peak: number } {
  if (!choices.length || choices.length !== peaks.length) {
    throw new Error('Each voicing needs one measured peak.');
  }
  let best = Number.NEGATIVE_INFINITY;
  for (const peak of peaks) {
    if (peak === undefined || !Number.isFinite(peak)) {
      throw new Error('A voicing peak was not measured.');
    }
    if (peak > best) best = peak;
  }
  const tied = choices.filter((_, index) => peaks[index] === best);
  const rev = tied.find((choice) => fretKey(choice.frets) === REV_FRET_KEY);
  const choice = rev ?? tied[0];
  if (!choice) throw new Error('No voicing was measured.');
  return { choice, peak: best };
}

async function renderChord(frets: readonly (number | null)[], seconds: number): Promise<Clip> {
  const channels = await renderOffline(seconds, (context) => {
    scheduleVoicing(context, frets, LEAD, context.destination);
  });
  const found = peakOf(channels);
  return { channels, peakAt: found.at - LEAD };
}

function walkPeakSample(offset: number): number {
  return Math.round((LEAD + offset) * RATE);
}

type Extra = { channels: Channels; origin: number; center: number };

function placeScheduled(clip: Clip, start: number): Extra {
  const origin = Math.round(start * RATE) - Math.round(LEAD * RATE);
  return {
    channels: clip.channels,
    origin,
    center: origin + walkPeakSample(clip.peakAt),
  };
}

function neighborhoodPeak(base: Channels, extras: Extra[]): number {
  let peak = 0;
  const length = base[0]?.length ?? 0;
  for (const extra of extras) {
    const from = Math.max(0, extra.center - RADIUS);
    const to = Math.min(length, extra.center + RADIUS);
    for (let channel = 0; channel < base.length; channel += 1) {
      const data = base[channel];
      if (!data) continue;
      for (let index = from; index < to; index += 1) {
        let value = data[index] ?? 0;
        for (const item of extras) {
          const at = index - item.origin;
          const lane = item.channels[channel] ?? item.channels[0];
          if (lane && at >= 0 && at < lane.length) value += lane[at] ?? 0;
        }
        const abs = value < 0 ? -value : value;
        if (abs > peak) peak = abs;
      }
    }
  }
  return peak;
}

type WalkNote = { midi: number; name: string; at: number };

function placedNotes(
  notes: { midi: number; note: { name: string } }[],
  index: number,
  count: number,
  droneAt: number,
  offsets: Map<number, number>,
  shift: number | readonly number[],
): WalkNote[] {
  const chain: WalkNote[] = [];
  for (let back = 0; back < count; back += 1) {
    const note = notes[index - back];
    if (!note) return [];
    const noteShift = typeof shift === 'number' ? shift : (shift[back] ?? 0);
    const at = droneAt - (offsets.get(note.midi) ?? 0) + noteShift - back * 0.8;
    if (at < 0.001) return [];
    chain.push({ midi: note.midi, name: note.note.name, at });
  }
  return chain;
}

function kindName(count: number): string {
  if (count === 1) return 'single';
  if (count === 2) return 'pair';
  if (count === 3) return 'triple';
  return 'quad';
}

function kindCount(kind: string): number {
  if (kind === 'single') return 1;
  if (kind === 'pair') return 2;
  if (kind === 'triple') return 3;
  return 4;
}

function searchMix(
  drone: Channels,
  droneAt: number,
  notes: { midi: number; note: { name: string } }[],
  walks: Map<number, Clip>,
  chord: Clip,
): { peak: number; index: number; count: number; shift: number } {
  const offsets = new Map<number, number>();
  for (const note of notes) offsets.set(note.midi, walks.get(note.midi)?.peakAt ?? 0);
  const mixAt = (
    index: number,
    count: number,
    shift: number,
  ): number => {
    const chain = placedNotes(notes, index, count, droneAt, offsets, shift);
    if (!chain.length) return -1;
    const extras = chain.map((note) => {
      const clip = walks.get(note.midi);
      if (!clip) throw new Error(`Missing walk ${note.midi}`);
      return placeScheduled(clip, note.at);
    });
    extras.push(placeScheduled(chord, droneAt - chord.peakAt + shift));
    return neighborhoodPeak(drone, extras);
  };
  let best = { peak: -1, index: 1, count: 1, shift: 0 };
  for (let index = 0; index < notes.length; index += 1) {
    for (const count of [1, 2, 3, 4]) {
      const peak = mixAt(index, count, 0);
      if (peak > best.peak) best = { peak, index, count, shift: 0 };
    }
  }
  for (let step = -5; step <= 5; step += 1) {
    const shift = step * 0.004;
    for (const count of [1, 2, 3, 4]) {
      const peak = mixAt(best.index, count, shift);
      if (peak > best.peak) best = { peak, index: best.index, count, shift };
    }
  }
  return best;
}

const REDUCTION_WINDOW = Math.round(0.02 * RATE);
const REDUCTION_FLOOR = 0.02;
/** Below this, table interpolation is not counted as gain reduction. */
function bestLag(dry: Channels, wet: Channels): number {
  const left = dry[0];
  const right = wet[0];
  if (!left || !right) return 0;
  let peak = 0;
  let peakAt = 0;
  for (let index = 0; index < left.length; index += 1) {
    const value = Math.abs(left[index] ?? 0);
    if (value > peak) {
      peak = value;
      peakAt = index;
    }
  }
  const radius = Math.round(0.02 * RATE);
  const from = Math.max(0, peakAt - Math.round(0.04 * RATE));
  const to = Math.min(left.length, peakAt + Math.round(0.04 * RATE));
  let best = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let lag = -radius; lag <= radius; lag += 1) {
    let score = 0;
    for (let index = from; index < to; index += 4) {
      score += (left[index] ?? 0) * (right[index + lag] ?? 0);
    }
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best;
}

function windowReductionDb(
  dry: Channels,
  wet: Channels,
  lag = 0,
): { db: number; at: number; dryPeak: number; wetPeak: number } {
  const length = Math.min(dry[0]?.length ?? 0, wet[0]?.length ?? 0);
  let max = 0;
  let at = 0;
  let dryAtMax = 0;
  let wetAtMax = 0;
  for (let start = 0; start + REDUCTION_WINDOW <= length; start += REDUCTION_WINDOW) {
    let dryPeak = 0;
    let wetPeak = 0;
    for (const data of dry) {
      for (let index = start; index < start + REDUCTION_WINDOW; index += 1) {
        const value = Math.abs(data[index] ?? 0);
        if (value > dryPeak) dryPeak = value;
      }
    }
    for (const data of wet) {
      for (let index = start; index < start + REDUCTION_WINDOW; index += 1) {
        const value = Math.abs(data[index + lag] ?? 0);
        if (value > wetPeak) wetPeak = value;
      }
    }
    if (dryPeak < REDUCTION_FLOOR) continue;
    const db = 20 * Math.log10(dryPeak / Math.max(wetPeak, 1e-12));
    if (db > max) {
      max = db;
      at = start / RATE;
      dryAtMax = dryPeak;
      wetAtMax = wetPeak;
    }
  }
  return { db: max, at, dryPeak: dryAtMax, wetPeak: wetAtMax };
}

function mixSeconds(spec: HeadroomCase, notes: WalkNote[], chordAt: number): number {
  return (
    Math.max(
      renderSeconds(spec.via),
      ...notes.map((note) => note.at + 2.8),
      chordAt + 3.2,
    ) + 0.15
  );
}

async function renderMix(
  buffers: ReadonlyMap<string, AudioBuffer>,
  spec: HeadroomCase,
  notes: WalkNote[],
  chord: ChordChoice,
  chordAt: number,
  mode: 'dry' | 'shaped' | 'limited',
): Promise<Channels> {
  return renderOffline(mixSeconds(spec, notes, chordAt), (context) =>
    scheduleMix(context, buffers, spec, notes, chord, chordAt, mode),
  );
}

async function renderCombined(
  buffers: ReadonlyMap<string, AudioBuffer>,
  spec: HeadroomCase,
  notes: WalkNote[],
  chord: ChordChoice,
  chordAt: number,
  mode: 'dry' | 'shaped' | 'limited' = 'dry',
): Promise<number> {
  return peakOf(await renderMix(buffers, spec, notes, chord, chordAt, mode)).peak;
}

async function pool(
  count: number,
  worker: (index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  async function run(): Promise<void> {
    while (next < count) {
      const index = next;
      next += 1;
      await worker(index);
    }
  }
  const width = Math.min(4, count);
  await Promise.all(Array.from({ length: width }, () => run()));
}

type ReadyChord = {
  choice: ChordChoice;
  clip: Clip;
  peak: number;
  count: number;
};

function contextId(root: string, mode: string): string {
  return `${root}|${mode}`;
}

async function measureContextChords(log: (message: string) => void): Promise<{
  ready: Map<string, ReadyChord>;
  rev: { choice: ChordChoice; clip: Clip; peak: number };
}> {
  const lists = new Map<string, ChordChoice[]>();
  const unique = new Map<string, ChordChoice>();
  for (const root of DRONE_ROOTS) {
    for (const mode of DRONE_MODES) {
      const choices = contextVoicings(root, mode.id);
      if (!choices.length) throw new Error(`${root} ${mode.id} has no voicing.`);
      lists.set(contextId(root, mode.id), choices);
      for (const choice of choices) {
        const key = fretKey(choice.frets);
        if (!unique.has(key)) unique.set(key, choice);
      }
    }
  }
  const eb = lists.get(contextId('Eb', 'ionian'));
  if (!eb?.length) throw new Error('Eb ionian has no playable voicing.');
  if (eb.some((choice) => fretKey(choice.frets) === REV_FRET_KEY)) {
    throw new Error('Eb ionian still includes the one-note A-string probe.');
  }
  const shapes = [...unique.values()];
  log(`voicings ${shapes.length}`);
  const shortPeaks = Array.from({ length: shapes.length }, () => Number.NaN);
  await pool(shapes.length, async (index) => {
    const choice = shapes[index];
    if (!choice) return;
    const clip = await renderChord(choice.frets, 0.6);
    shortPeaks[index] = peakOf(clip.channels).peak;
  });
  const peakByKey = new Map<string, number>();
  shapes.forEach((shape, index) => {
    const peak = shortPeaks[index];
    if (peak === undefined) throw new Error(`Missing peak for ${shape.label}.`);
    peakByKey.set(fretKey(shape.frets), peak);
  });
  const selected = new Map<
    string,
    { choice: ChordChoice; peak: number; count: number }
  >();
  const winnerKeys = new Set<string>();
  for (const [key, choices] of lists) {
    if (choices.some((choice) => soundingCount(choice.frets) < 2)) {
      throw new Error(`${key} includes a voicing the app cannot play.`);
    }
    const measured = loudestMeasured(
      choices,
      choices.map((choice) => {
        const peak = peakByKey.get(fretKey(choice.frets));
        if (peak === undefined) throw new Error(`Missing peak for ${choice.label}.`);
        return peak;
      }),
    );
    selected.set(key, { choice: measured.choice, peak: measured.peak, count: choices.length });
    winnerKeys.add(fretKey(measured.choice.frets));
  }
  const revChoice: ChordChoice = {
    frets: fretsFromKey(REV_FRET_KEY),
    midis: voicingMidi(fretsFromKey(REV_FRET_KEY)),
    label: 'A-string fret 8',
  };
  const clips = new Map<string, Clip>();
  for (const key of winnerKeys) {
    const shape = unique.get(key);
    if (!shape) throw new Error(`Missing shape ${key}.`);
    const clip = await renderChord(shape.frets, 3.2);
    const peak = peakOf(clip.channels).peak;
    if (!(clip.peakAt >= 0) || !(peak > 0.2)) {
      throw new Error(`${shape.label} rendered at ${peak}.`);
    }
    clips.set(key, clip);
  }
  const ready = new Map<string, ReadyChord>();
  for (const [key, item] of selected) {
    const id = fretKey(item.choice.frets);
    const clip = clips.get(id);
    if (!clip) throw new Error(`Missing clip ${id}.`);
    const full = peakOf(clip.channels).peak;
    const choices = lists.get(key);
    if (!choices) throw new Error(`Missing choices for ${key}.`);
    for (const choice of choices) {
      const short = peakByKey.get(fretKey(choice.frets));
      if (
        short !== undefined &&
        short > full + 0.002 &&
        fretKey(choice.frets) !== fretKey(item.choice.frets)
      ) {
        throw new Error(
          `${key} kept ${item.choice.label} at ${full}, below ${choice.label} at ${short}.`,
        );
      }
    }
    ready.set(key, {
      choice: item.choice,
      clip,
      peak: full,
      count: item.count,
    });
  }
  const revClip = await renderChord(revChoice.frets, 3.2);
  const revPeak = peakOf(revClip.channels).peak;
  if (!(revClip.peakAt >= 0) || !(revPeak > 0.2)) {
    throw new Error(`A-string fret 8 rendered at ${revPeak}.`);
  }
  return {
    ready,
    rev: { choice: revChoice, clip: revClip, peak: revPeak },
  };
}

async function renderRevMixes(
  buffers: ReadonlyMap<string, AudioBuffer>,
  drone: Channels,
  droneAt: number,
  walks: Map<number, Clip>,
  rev: { choice: ChordChoice; clip: Clip },
): Promise<RevMix[]> {
  const notes = scaleWalk('Eb', 'ionian');
  const pairs: { index: number; pred: string; later: string; name: string }[] = [];
  for (let index = 1; index < notes.length; index += 1) {
    const later = notes[index];
    const pred = notes[index - 1];
    if (!later || !pred || later.midi !== 67 || later.note.name !== 'G') continue;
    pairs.push({
      index,
      pred: `${pred.note.name}${pred.midi}`,
      later: `${later.note.name}${later.midi}`,
      name: `${pred.note.name}${pred.midi} then G${later.midi}`,
    });
  }
  if (pairs.length !== 2) throw new Error(`Expected two G4 steps, found ${pairs.length}.`);
  const spec = headroomCases().find(
    (item) =>
      item.root === 'Eb' &&
      item.mode === 'ionian' &&
      item.sound === 'cello' &&
      item.via === 'sustain',
  );
  if (!spec) throw new Error('Eb ionian cello sustain is missing.');
  const offsets = new Map([...walks].map(([midi, clip]) => [midi, clip.peakAt]));
  const mixes: RevMix[] = [];
  for (const pair of pairs) {
    let best = { peak: -1, shift: 0 };
    for (let step = -5; step <= 5; step += 1) {
      const shift = step * 0.004;
      const chain = placedNotes(notes, pair.index, 2, droneAt, offsets, shift);
      if (chain.length !== 2) continue;
      const extras = chain.map((note) => {
        const clip = walks.get(note.midi);
        if (!clip) throw new Error(`Missing walk ${note.midi}.`);
        return placeScheduled(clip, note.at);
      });
      extras.push(placeScheduled(rev.clip, droneAt - rev.clip.peakAt + shift));
      const peak = neighborhoodPeak(drone, extras);
      if (peak > best.peak) best = { peak, shift };
    }
    const chain = placedNotes(notes, pair.index, 2, droneAt, offsets, best.shift);
    const chordAt = droneAt - rev.clip.peakAt + best.shift;
    const dry = await renderCombined(buffers, spec, chain, rev.choice, chordAt, 'dry');
    if (Math.abs(dry - best.peak) > 0.01) {
      throw new Error(`Rev ${pair.name} linear ${best.peak} combined ${dry}.`);
    }
    const confirmed = await renderCombined(
      buffers,
      spec,
      chain,
      rev.choice,
      chordAt,
      'limited',
    );
    const revCeiling = Math.min(OUTPUT_KNEE, RENDER_LIMIT);
    if (confirmed > revCeiling) {
      throw new Error(
        `Rev ${pair.name} limited ${confirmed} entered the limiter (ceiling ${revCeiling}).`,
      );
    }
    mixes.push({
      pair: pair.name,
      pred: pair.pred,
      later: pair.later,
      shift: best.shift,
      linear: best.peak,
      confirmed,
    });
  }
  return mixes;
}

function worstFrom(row: HeadroomRow): WorstCase {
  return {
    sound: row.sound,
    root: row.root,
    mode: row.mode,
    octave: row.octave,
    via: row.via,
    from: row.from,
    fromRoot: row.fromRoot,
    fromMode: row.fromMode,
    kind: row.kind,
    index: row.index,
    noteShifts: row.noteShifts,
    chordShift: row.chordShift,
    chordFrets: row.chordFrets,
    prediction: row.peak,
    confirmed: row.confirmed,
  };
}

function specFromWorst(item: WorstCase): HeadroomCase {
  return {
    root: item.root,
    mode: item.mode,
    octave: item.octave as DroneOctave,
    sound: item.sound as DroneSoundId,
    via: item.via as HeadroomCase['via'],
    from: item.from,
    fromRoot: item.fromRoot,
    fromMode: item.fromMode,
  };
}

export function fretsFromKey(key: string): (number | null)[] {
  const frets = key.split(',').map((part) => (part === 'x' ? null : Number(part)));
  if (
    frets.length !== 6 ||
    frets.some((fret) => fret !== null && !Number.isInteger(fret))
  ) {
    throw new Error(`Bad fret key ${key}.`);
  }
  return frets;
}

/** Full renders of one alignment, trying each walk note's offset, then the chord. */
async function searchRenderedOffsets(
  buffers: ReadonlyMap<string, AudioBuffer>,
  spec: HeadroomCase,
  row: HeadroomRow,
  notes: { midi: number; note: { name: string } }[],
  walks: Map<number, Clip>,
  ready: ReadyChord,
): Promise<{ confirmed: number; noteShifts: number[]; chordShift: number }> {
  const count = kindCount(row.kind);
  const offsets = new Map([...walks].map(([midi, clip]) => [midi, clip.peakAt]));
  const published =
    row.noteShifts.length === count ? row.noteShifts : undefined;
  let noteShifts = Array.from({ length: count }, () => row.shift);
  let chordShift = row.shift;
  const measure = async (shifts: readonly number[], chord: number) => {
    const chain = placedNotes(notes, row.index, count, row.droneAt, offsets, shifts);
    if (chain.length !== count) return -1;
    return renderCombined(
      buffers,
      spec,
      chain,
      ready.choice,
      row.droneAt - ready.clip.peakAt + chord,
      'limited',
    );
  };
  const loudest = async (
    current: number,
    trial: (offset: number) => Promise<number>,
  ) => {
    const peaks = Array.from({ length: TIMING_OFFSETS.length }, () => -1);
    await pool(TIMING_OFFSETS.length, async (index) => {
      const offset = TIMING_OFFSETS[index];
      if (offset === undefined) return;
      peaks[index] = await trial(offset);
    });
    return chooseConfirmedOffset(current, TIMING_OFFSETS, peaks);
  };
  for (let back = 0; back < count; back += 1) {
    const chosen = await loudest(published?.[back] ?? row.shift, (offset) => {
      const trial = noteShifts.slice();
      trial[back] = offset;
      return measure(trial, chordShift);
    });
    noteShifts = noteShifts.slice();
    noteShifts[back] = chosen.offset;
  }
  const chord = await loudest(published ? row.chordShift : chordShift, (offset) =>
    measure(noteShifts, offset),
  );
  chordShift = chord.offset;
  if (!(chord.peak > 0)) {
    throw new Error(
      `${spec.sound} ${spec.root} ${spec.mode} ${spec.via} full render was silent.`,
    );
  }
  return { confirmed: chord.peak, noteShifts, chordShift };
}

function specForRow(row: HeadroomRow, cases: readonly HeadroomCase[]): HeadroomCase {
  const spec = cases.find(
    (item) =>
      item.sound === row.sound &&
      item.root === row.root &&
      item.mode === row.mode &&
      item.via === row.via &&
      item.from === row.from,
  );
  if (!spec) {
    throw new Error(`Missing case for ${row.sound} ${row.root} ${row.mode} ${row.via}.`);
  }
  return spec;
}

function rowPlacement(
  row: HeadroomRow,
  walks: Map<number, Clip>,
  chordPeakAt: number,
): { notes: WalkNote[]; chordAt: number } | null {
  const scaleNotes = scaleWalk(row.root, row.mode);
  const offsets = new Map([...walks].map(([midi, clip]) => [midi, clip.peakAt]));
  const count = kindCount(row.kind);
  const shifts = row.noteShifts.length === count ? row.noteShifts : row.shift;
  const notes = placedNotes(
    scaleNotes,
    row.index,
    count,
    row.droneAt,
    offsets,
    shifts,
  );
  if (notes.length !== count) return null;
  return { notes, chordAt: row.droneAt - chordPeakAt + row.chordShift };
}

async function compareAlignment(
  buffers: ReadonlyMap<string, AudioBuffer>,
  spec: HeadroomCase,
  notes: WalkNote[],
  chord: ChordChoice,
  chordAt: number,
): Promise<LimiterComparison> {
  const dry = await renderMix(buffers, spec, notes, chord, chordAt, 'shaped');
  const limited = await renderMix(buffers, spec, notes, chord, chordAt, 'limited');
  const dryPeak = peakOf(dry).peak;
  const limitedPeak = peakOf(limited).peak;
  const lag = bestLag(dry, limited);
  const reduction = windowReductionDb(dry, limited, lag);
  return {
    sound: spec.sound,
    root: spec.root,
    mode: spec.mode,
    via: spec.via,
    chordFrets: fretKey(chord.frets),
    dry: dryPeak,
    limited: limitedPeak,
    netDb:
      20 * Math.log10(Math.max(limitedPeak, 1e-12) / Math.max(dryPeak, 1e-12)),
    reductionDb: reduction.db,
    reductionAt: reduction.at,
    lagSamples: lag,
    windowDry: reduction.dryPeak,
    windowWet: reduction.wetPeak,
  };
}

function clipStats(channels: Channels): { over: boolean; maxDb: number; peak: number } {
  let peak = 0;
  for (const data of channels) {
    for (let index = 0; index < data.length; index += 1) {
      const value = Math.abs(data[index] ?? 0);
      if (value > peak) peak = value;
    }
  }
  const over = peak > OUTPUT_KNEE;
  const limited = outputLimitSample(peak);
  const maxDb =
    over && limited > 0 ? 20 * Math.log10(peak / limited) : 0;
  return { over, maxDb, peak };
}

async function measureLimiter(
  buffers: ReadonlyMap<string, AudioBuffer>,
  rows: readonly HeadroomRow[],
  cases: readonly HeadroomCase[],
  walks: Map<number, Clip>,
  ready: Map<string, ReadyChord>,
  log: (message: string) => void,
): Promise<LimiterSweep> {
  const knee = limiterKneeStart();
  const chords = new Set(rows.map((row) => row.chordFrets));
  const stats = Array.from({ length: rows.length }, () => ({
    over: false,
    maxDb: 0,
    peak: 0,
  }));
  let finished = 0;
  await pool(rows.length, async (index) => {
    const row = rows[index];
    if (!row) return;
    const spec = specForRow(row, cases);
    const chord = ready.get(contextId(spec.root, spec.mode));
    if (!chord) throw new Error(`No chord for ${spec.root} ${spec.mode}.`);
    const placed = rowPlacement(row, walks, chord.clip.peakAt);
    if (!placed) return;
    const shaped = await renderMix(
      buffers,
      spec,
      placed.notes,
      chord.choice,
      placed.chordAt,
      'shaped',
    );
    const found = clipStats(shaped);
    stats[index] = found;
    if (found.over) {
      log(
        `above knee ${row.sound} ${row.root} ${row.mode} ${row.octave} ${row.via} from ${row.from || '-'} peak ${found.peak.toFixed(5)} reduction ${found.maxDb.toFixed(2)} dB chord ${row.chordFrets}`,
      );
    }
    finished += 1;
    if (finished % 24 === 0) log(`clip ${finished}/${rows.length}`);
  });
  const chordReduced = new Set<string>();
  let reduced = 0;
  let aboveKnee = 0;
  let maxReductionDb = 0;
  rows.forEach((row, index) => {
    const found = stats[index];
    if (!found) return;
    if (found.maxDb > maxReductionDb) maxReductionDb = found.maxDb;
    if (!found.over) return;
    aboveKnee += 1;
    reduced += 1;
    chordReduced.add(row.chordFrets);
  });
  log(
    `limiter engagement ${reduced}/${rows.length} (${(reduced / rows.length).toFixed(4)}) max ${maxReductionDb.toFixed(2)} dB above-knee ${aboveKnee} measured ${finished} chords ${chordReduced.size}/${chords.size} knee ${knee.toFixed(4)}`,
  );
  if (aboveKnee > 0) {
    throw new Error(
      `limiter engaged on ${aboveKnee}/${rows.length} mixes, max ${maxReductionDb.toFixed(2)} dB`,
    );
  }
  return {
    kneeStart: knee,
    mixes: rows.length,
    aboveKnee,
    reduced,
    maxReductionDb,
    chordCount: chords.size,
    chordsReduced: chordReduced.size,
  };
}

export async function runHeadroom(options?: {
  /** Skip the rendered confirmation. The chord sweep uses a second page for that. */
  confirm?: boolean;
  /** Rows already measured. Skips the grid and runs the confirmation on these. */
  rows?: HeadroomRow[];
}): Promise<HeadroomReport> {
  const started = performance.now();
  const log = (message: string) => {
    console.log(message);
  };
  const files = [
    'cello-d2.m4a',
    'cello-a2.m4a',
    'cello-e3.m4a',
    'cello-b3.m4a',
    'cello-f4.m4a',
  ];
  const decodeContext = new AudioContext();
  const buffers = new Map<string, AudioBuffer>();
  try {
    for (const file of files) {
      const bytes = await (await fetch(`/audio/${file}`)).arrayBuffer();
      const decoded = await decodeContext.decodeAudioData(bytes.slice(0));
      buffers.set(file, prepareCelloBuffer(decodeContext, decoded));
    }
    const measured = await measureContextChords(log);
    const ebKey = contextId('Eb', 'ionian');
    const ebChord = measured.ready.get(ebKey);
    if (!ebChord) throw new Error('Eb ionian has no measured chord.');
    log(
      `chord ${ebChord.choice.label} frets ${fretKey(ebChord.choice.frets)} peak ${ebChord.peak} at ${ebChord.clip.peakAt} of ${ebChord.count}`,
    );
    const midis = new Set<number>();
    for (const root of DRONE_ROOTS) {
      for (const mode of DRONE_MODES) {
        for (const note of scaleWalk(root, mode.id)) midis.add(note.midi);
      }
    }
    const walks = new Map<number, Clip>();
    for (const midi of midis) {
      const channels = await renderOffline(2.8, (context) => {
        startWalkPluck(context, context.destination, midi, LEAD, 1);
      });
      const found = peakOf(channels);
      if (!(found.peak > 0.01)) throw new Error(`Walk ${midi} was silent.`);
      walks.set(midi, { channels, peakAt: found.at - LEAD });
    }
    const check = headroomCases().find(
      (item) =>
        item.root === 'Eb' &&
        item.mode === 'ionian' &&
        item.sound === 'cello' &&
        item.via === 'sustain',
    );
    if (!check) throw new Error('Eb ionian cello sustain is missing.');
    const checkNotes = scaleWalk(check.root, check.mode);
    const checkDrone = await renderOffline(renderSeconds(check.via), (context) => {
      scheduleDrone(context, dryMaster(context), buffers, check);
    });
    const checkSpan = droneSpan(check.via);
    const checkPeak = peakOf(checkDrone, checkSpan.start, checkSpan.end);
    const checkSearch = searchMix(
      checkDrone,
      checkPeak.at,
      checkNotes,
      walks,
      ebChord.clip,
    );
    const checkPlaced = placedNotes(
      checkNotes,
      checkSearch.index,
      checkSearch.count,
      checkPeak.at,
      new Map(
        [...walks].map(([midi, clip]) => [midi, clip.peakAt]),
      ),
      checkSearch.shift,
    );
    const checkCombined = await renderCombined(
      buffers,
      check,
      checkPlaced,
      ebChord.choice,
      checkPeak.at - ebChord.clip.peakAt + checkSearch.shift,
      'dry',
    );
    const revMixes = await renderRevMixes(
      buffers,
      checkDrone,
      checkPeak.at,
      walks,
      measured.rev,
    );
    for (const mix of revMixes) {
      log(
        `rev ${mix.pair} shift ${mix.shift} linear ${mix.linear} confirmed ${mix.confirmed}`,
      );
    }
    const gap = Math.abs(checkCombined - checkSearch.peak);
    log(
      `linearity cello Eb ionian ${kindName(checkSearch.count)} linear ${checkSearch.peak} combined ${checkCombined} gap ${gap}`,
    );
    if (gap > 0.01) {
      throw new Error(
        `Linear mix missed the rendered chord by ${gap} (linear ${checkSearch.peak}, combined ${checkCombined}).`,
      );
    }
    const cases = headroomCases();
    const rows: HeadroomRow[] = options?.rows
      ? options.rows.map((row) => ({ ...row, noteShifts: [...row.noteShifts] }))
      : [];
    if (!options?.rows) {
    for (let index = 0; index < cases.length; index += 1) {
      const spec = cases[index];
      if (!spec) continue;
      const notes = scaleWalk(spec.root, spec.mode);
      const span = droneSpan(spec.via);
      const drone = await renderOffline(renderSeconds(spec.via), (context) => {
        scheduleDrone(context, dryMaster(context), buffers, spec);
      });
      const dronePeak = peakOf(drone, span.start, span.end);
      if (!(dronePeak.peak > 0.01)) {
        throw new Error(
          `${spec.sound} ${spec.root} ${spec.mode} ${spec.via} drone was silent.`,
        );
      }
      const ready = measured.ready.get(contextId(spec.root, spec.mode));
      if (!ready) throw new Error(`No chord for ${spec.root} ${spec.mode}.`);
      const found = searchMix(drone, dronePeak.at, notes, walks, ready.clip);
      const later = notes[found.index];
      const pred = notes[found.index - 1];
      const midis = caseMidis(spec);
      rows.push({
        sound: spec.sound,
        from: spec.from,
        root: spec.root,
        mode: spec.mode,
        octave: spec.octave,
        via: spec.via,
        peak: found.peak,
        confirmed: found.peak,
        kind: kindName(found.count),
        shift: found.shift,
        index: found.index,
        later: later ? `${later.note.name}${later.midi}` : '',
        pred: pred ? `${pred.note.name}${pred.midi}` : '',
        droneAt: dronePeak.at,
        chordLabel: ready.choice.label,
        chordFrets: fretKey(ready.choice.frets),
        chordPeak: ready.peak,
        fromRoot: spec.fromRoot,
        fromMode: spec.fromMode,
        fromMidis: midis.from,
        toMidis: midis.to,
        noteShifts: [],
        chordShift: found.shift,
        rendered: false,
      });
      if ((index + 1) % 24 === 0) {
        const elapsed = ((performance.now() - started) / 1000).toFixed(0);
        log(`measured ${index + 1}/${cases.length} ${elapsed}s`);
      }
    }
    }
    const limiter = options?.rows
      ? {
          kneeStart: limiterKneeStart(),
          mixes: 0,
          aboveKnee: 0,
          reduced: 0,
          maxReductionDb: 0,
          chordCount: 0,
          chordsReduced: 0,
        }
      : await measureLimiter(buffers, rows, cases, walks, measured.ready, log);
    const worstCases: WorstCase[] = [];
    const comparisons: LimiterComparison[] = [];
    if (options?.confirm !== false) {
    const selected: HeadroomRow[] = [];
    for (const sound of ['reed', 'bow', 'cello']) {
      const ranked = rows
        .filter((row) => row.sound === sound)
        .sort((a, b) => b.peak - a.peak);
      const top = ranked.slice(0, CONFIRM_COUNT);
      const hot = ranked.filter(
        (row) => row.peak > PREDICTION_LIMIT && !top.includes(row),
      );
      const loudest = ranked[0];
      log(
        `${sound} max prediction ${loudest?.peak ?? 0} above ${PREDICTION_LIMIT}: ${ranked.filter((row) => row.peak > PREDICTION_LIMIT).length}`,
      );
      selected.push(...top, ...hot);
    }
    for (const row of selected) {
        const spec = cases.find(
          (item) =>
            item.sound === row.sound &&
            item.root === row.root &&
            item.mode === row.mode &&
            item.via === row.via &&
            item.from === row.from,
        );
        if (!spec) {
          throw new Error(`Missing case for ${row.sound} ${row.root} ${row.mode}.`);
        }
        const ready = measured.ready.get(contextId(spec.root, spec.mode));
        if (!ready) throw new Error(`No chord for ${spec.root} ${spec.mode}.`);
        const searched = await searchRenderedOffsets(
          buffers,
          spec,
          row,
          scaleWalk(spec.root, spec.mode),
          walks,
          ready,
        );
        row.confirmed = searched.confirmed;
        row.noteShifts = searched.noteShifts;
        row.chordShift = searched.chordShift;
        row.rendered = true;
        const ceiling = Math.min(OUTPUT_KNEE, RENDER_LIMIT);
        if (row.confirmed > ceiling) {
          throw new Error(
            `${row.sound} ${row.root} ${row.mode} ${row.via} full render ${row.confirmed} entered the limiter (ceiling ${ceiling})`,
          );
        }
        log(
          `confirmed ${row.sound} ${row.root} ${row.mode} ${row.via} prediction ${row.peak} render ${row.confirmed} shifts ${row.noteShifts.join(',')} chord ${row.chordShift}`,
        );
        worstCases.push(worstFrom(row));
    }
    for (const sound of ['reed', 'bow', 'cello']) {
      const ranked = rows
        .filter((row) => row.sound === sound && row.rendered)
        .sort((left, right) => right.confirmed - left.confirmed);
      const row = ranked[0];
      if (!row) continue;
      const spec = specForRow(row, cases);
      const chord = measured.ready.get(contextId(spec.root, spec.mode));
      if (!chord) throw new Error(`No chord for ${spec.root} ${spec.mode}.`);
      const placed = rowPlacement(row, walks, chord.clip.peakAt);
      if (!placed) {
        throw new Error(
          `${sound} worst alignment ${row.root} ${row.mode} does not fit.`,
        );
      }
      const compared = await compareAlignment(
        buffers,
        spec,
        placed.notes,
        chord.choice,
        placed.chordAt,
      );
      if (compared.reductionDb > limiter.maxReductionDb) {
        limiter.maxReductionDb = compared.reductionDb;
      }
      comparisons.push(compared);
      log(
        `limiter worst ${sound} shaped ${compared.dry} limited ${compared.limited} net ${compared.netDb.toFixed(2)} dB reduction ${compared.reductionDb.toFixed(2)} dB ${compared.chordFrets}`,
      );
    }
    }
    const contexts: ContextChord[] = [];
    for (const root of DRONE_ROOTS) {
      for (const mode of DRONE_MODES) {
        const ready = measured.ready.get(contextId(root, mode.id));
        if (!ready) throw new Error(`No chord for ${root} ${mode.id}.`);
        contexts.push({
          root,
          mode: mode.id,
          label: ready.choice.label,
          frets: fretKey(ready.choice.frets),
          midis: ready.choice.midis,
          peak: ready.peak,
          count: ready.count,
        });
      }
    }
    return {
      ua: navigator.userAgent,
      chord: {
        label: ebChord.choice.label,
        frets: fretKey(ebChord.choice.frets),
        midis: ebChord.choice.midis,
        peak: ebChord.peak,
        at: ebChord.clip.peakAt,
      },
      contexts,
      rev: {
        frets: fretKey(measured.rev.choice.frets),
        midis: measured.rev.choice.midis,
        peak: measured.rev.peak,
        at: measured.rev.clip.peakAt,
        mixes: revMixes,
      },
      rows,
      caps: {
        reed: DRONE_MAX_LINEAR_GAIN,
        bow: soundLinearCap('bow'),
        cello: soundLinearCap('cello'),
      },
      seconds: (performance.now() - started) / 1000,
      worstCases,
      limiter,
      comparisons,
    };
  } finally {
    void decodeContext.close();
  }
}

/** Re-render stored alignments. Does not search offsets or pick new cases. */
export async function runHeadroomSubset(
  cases: WorstCase[],
): Promise<HeadroomReport> {
  const started = performance.now();
  if (!cases.length) throw new Error('The headroom worst-case list is empty.');
  const files = [
    'cello-d2.m4a',
    'cello-a2.m4a',
    'cello-e3.m4a',
    'cello-b3.m4a',
    'cello-f4.m4a',
  ];
  const decodeContext = new AudioContext();
  const buffers = new Map<string, AudioBuffer>();
  try {
    for (const file of files) {
      const bytes = await (await fetch(`/audio/${file}`)).arrayBuffer();
      const decoded = await decodeContext.decodeAudioData(bytes.slice(0));
      buffers.set(file, prepareCelloBuffer(decodeContext, decoded));
    }
    const midis = new Set<number>();
    for (const item of cases) {
      const notes = scaleWalk(item.root, item.mode);
      const count = kindCount(item.kind);
      if (item.noteShifts.length !== count) {
        throw new Error(
          `${item.sound} ${item.root} ${item.mode} stored shifts do not cover ${item.kind}.`,
        );
      }
      for (let back = 0; back < count; back += 1) {
        const note = notes[item.index - back];
        if (!note) {
          throw new Error(
            `Missing walk note for ${item.sound} ${item.root} ${item.mode}.`,
          );
        }
        midis.add(note.midi);
      }
    }
    const walks = new Map<number, Clip>();
    for (const midi of midis) {
      const channels = await renderOffline(2.8, (context) => {
        startWalkPluck(context, context.destination, midi, LEAD, 1);
      });
      const found = peakOf(channels);
      if (!(found.peak > 0.01)) throw new Error(`Walk ${midi} was silent.`);
      walks.set(midi, { channels, peakAt: found.at - LEAD });
    }
    const chords = new Map<string, Clip>();
    for (const item of cases) {
      if (chords.has(item.chordFrets)) continue;
      const clip = await renderChord(fretsFromKey(item.chordFrets), 3.2);
      chords.set(item.chordFrets, clip);
    }
    const offsets = new Map([...walks].map(([midi, clip]) => [midi, clip.peakAt]));
    const rows: HeadroomRow[] = [];
    const comparisons: LimiterComparison[] = [];
    for (const item of cases) {
      const spec = specFromWorst(item);
      const notes = scaleWalk(spec.root, spec.mode);
      const span = droneSpan(spec.via);
      const drone = await renderOffline(renderSeconds(spec.via), (context) => {
        scheduleDrone(context, dryMaster(context), buffers, spec);
      });
      const dronePeak = peakOf(drone, span.start, span.end);
      const clip = chords.get(item.chordFrets);
      if (!clip) throw new Error(`Missing chord ${item.chordFrets}.`);
      const count = kindCount(item.kind);
      const chain = placedNotes(
        notes,
        item.index,
        count,
        dronePeak.at,
        offsets,
        item.noteShifts,
      );
      if (chain.length !== count) {
        throw new Error(
          `${item.sound} ${item.root} ${item.mode} stored alignment does not fit.`,
        );
      }
      const frets = fretsFromKey(item.chordFrets);
      const choice = { frets, midis: voicingMidi(frets), label: item.chordFrets };
      const chordAt = dronePeak.at - clip.peakAt + item.chordShift;
      const compared = await compareAlignment(buffers, spec, chain, choice, chordAt);
      const confirmed = compared.limited;
      comparisons.push(compared);
      const lists = caseMidis(spec);
      rows.push({
        sound: item.sound,
        from: item.from,
        root: item.root,
        mode: item.mode,
        octave: item.octave,
        via: item.via,
        peak: item.prediction,
        confirmed,
        kind: item.kind,
        shift: item.chordShift,
        index: item.index,
        later: '',
        pred: '',
        droneAt: dronePeak.at,
        chordLabel: item.chordFrets,
        chordFrets: item.chordFrets,
        chordPeak: peakOf(clip.channels).peak,
        fromRoot: item.fromRoot,
        fromMode: item.fromMode,
        fromMidis: lists.from,
        toMidis: lists.to,
        noteShifts: [...item.noteShifts],
        chordShift: item.chordShift,
        rendered: true,
      });
    }
    return {
      ua: navigator.userAgent,
      rows,
      seconds: (performance.now() - started) / 1000,
      worstCases: cases,
      comparisons,
    };
  } finally {
    void decodeContext.close();
  }
}
