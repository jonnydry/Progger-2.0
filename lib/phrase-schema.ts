/**
 * Canonical phrase plan and lock schema.
 *
 * Kept separate from the phrase generator (`lib/phrase.ts`) so eager modules
 * (`lib/tray.ts`, `lib/phrase-history.ts`) and UI components share one
 * compile-time-exhaustive definition without pulling the generator into the
 * initial bundle.
 */

export const CONTOURS = ['arch', 'rise', 'fall', 'wave'] as const;
export const RHYTHMS = ['quarters', 'eighths', 'long-short', 'push'] as const;
export const REGISTERS = ['low', 'mid', 'high'] as const;
export const CADENCES = ['root', 'third', 'fifth'] as const;

export type Contour = (typeof CONTOURS)[number];
export type RhythmId = (typeof RHYTHMS)[number];
export type RegisterName = (typeof REGISTERS)[number];
export type CadenceTarget = (typeof CADENCES)[number];

/** Core dimensions that every generated or persisted phrase plan names. */
export type PhraseCorePlan = {
  contour: Contour;
  rhythm: RhythmId;
  register: RegisterName;
  cadence: CadenceTarget;
};

/** Optional modifier locks that travel with both PhraseLocks and persisted plans. */
export type PhraseOptionLocks = {
  /** Optional half-step chromatic approaches into strong chord tones / cadence. */
  chromatic?: boolean;
  /** Optional upbeat pickup entry on beat 0.5 ("and of 1"). */
  pickup?: boolean;
  /** Optional diatonic turnaround chord symbol for bars 3–4 of a 4-bar phrase. */
  turnaround?: string;
};

/** Songwriting locks: pin any of these and the rest is still seeded. */
export type PhraseLocks = Partial<PhraseCorePlan> & PhraseOptionLocks;

/** Serialized plan stored in the practice tray and extended by `PhrasePlan`. */
export type PersistedPhrasePlan = PhraseCorePlan & PhraseOptionLocks;

export type PhraseCoreKey = keyof PhraseCorePlan;
export type PhraseOptionKey = keyof PhraseOptionLocks;
export type PhraseLockKey = keyof PhraseLocks;

type AssertExact<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;

const _lockKeysExact: AssertExact<
  PhraseLockKey,
  PhraseCoreKey | PhraseOptionKey
> = true;
const _planKeysExact: AssertExact<
  keyof PersistedPhrasePlan,
  PhraseCoreKey | PhraseOptionKey
> = true;
const _keysDisjoint: AssertExact<PhraseCoreKey & PhraseOptionKey, never> = true;
void _lockKeysExact;
void _planKeysExact;
void _keysDisjoint;

type ParseResult<V> =
  | { readonly ok: true; readonly value: V | undefined }
  | { readonly ok: false };

type CoreFieldHandler<K extends PhraseCoreKey> = {
  readonly key: K;
  readonly equal: (a: PhraseLocks, b: PhraseLocks) => boolean;
  readonly keyPart: (plan: PersistedPhrasePlan) => string;
  readonly assign: (target: Partial<PhraseCorePlan>, raw: unknown) => boolean;
};

type OptionFieldHandler<K extends PhraseOptionKey> = {
  readonly key: K;
  readonly assign: (target: PhraseOptionLocks, raw: unknown) => boolean;
  readonly equal: (a: PhraseLocks, b: PhraseLocks) => boolean;
  readonly keyPart: (plan: PersistedPhrasePlan) => string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseFlagOption(value: unknown): ParseResult<boolean> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'boolean') return { ok: false };
  return { ok: true, value: value ? true : undefined };
}

function parseTextOption(max: number) {
  return (value: unknown): ParseResult<string> => {
    if (value === undefined) return { ok: true, value: undefined };
    if (typeof value !== 'string') return { ok: false };
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > max) return { ok: false };
    return { ok: true, value: trimmed };
  };
}

function coreSpec<
  K extends PhraseCoreKey,
  const V extends readonly PhraseCorePlan[K][],
>(
  key: K,
  values: PhraseCorePlan[K] extends V[number] ? V : never,
): CoreFieldHandler<K> {
  const set = new Set<string>(values);
  return {
    key,
    equal: (a, b) => a[key] === b[key],
    keyPart: (plan) => plan[key],
    assign: (target, raw) => {
      if (typeof raw !== 'string' || !set.has(raw)) return false;
      target[key] = raw as PhraseCorePlan[K];
      return true;
    },
  };
}

function optionSpec<K extends PhraseOptionKey>(
  key: K,
  spec: {
    readonly parse: (
      value: unknown,
    ) => ParseResult<NonNullable<PhraseOptionLocks[K]>>;
    readonly equal: (
      a: PhraseOptionLocks[K],
      b: PhraseOptionLocks[K],
    ) => boolean;
    readonly keyPart: (value: PhraseOptionLocks[K]) => string;
  },
): OptionFieldHandler<K> {
  return {
    key,
    assign: (target, raw) => {
      const result = spec.parse(raw);
      if (!result.ok) return false;
      if (result.value !== undefined) {
        target[key] = result.value as PhraseOptionLocks[K];
      }
      return true;
    },
    equal: (a, b) => spec.equal(a[key], b[key]),
    keyPart: (plan) => spec.keyPart(plan[key]),
  };
}

const PHRASE_CORE_SPEC: {
  [K in PhraseCoreKey]: CoreFieldHandler<K>;
} = {
  contour: coreSpec('contour', CONTOURS),
  rhythm: coreSpec('rhythm', RHYTHMS),
  register: coreSpec('register', REGISTERS),
  cadence: coreSpec('cadence', CADENCES),
};

const PHRASE_OPTION_SPEC: {
  [K in PhraseOptionKey]-?: OptionFieldHandler<K>;
} = {
  chromatic: optionSpec('chromatic', {
    parse: parseFlagOption,
    equal: (a, b) => Boolean(a) === Boolean(b),
    keyPart: (value) => (value ? 'chr' : ''),
  }),
  pickup: optionSpec('pickup', {
    parse: parseFlagOption,
    equal: (a, b) => Boolean(a) === Boolean(b),
    keyPart: (value) => (value ? 'pu' : ''),
  }),
  turnaround: optionSpec('turnaround', {
    parse: parseTextOption(24),
    equal: (a, b) => a === b,
    keyPart: (value) => value ?? '',
  }),
};

export const PHRASE_CORE_KEYS = Object.keys(
  PHRASE_CORE_SPEC,
) as readonly PhraseCoreKey[];

export const PHRASE_OPTION_KEYS = Object.keys(
  PHRASE_OPTION_SPEC,
) as readonly PhraseOptionKey[];

export const PHRASE_LOCK_KEYS: readonly PhraseLockKey[] = [
  ...PHRASE_CORE_KEYS,
  ...PHRASE_OPTION_KEYS,
];

/**
 * Parse persisted `PhraseLocks` strictly (rejecting unknown enum values or
 * malformed option fields with `null`, matching `lib/phrase-history.ts`).
 */
export function parsePhraseLocks(value: unknown): PhraseLocks | null {
  if (value === undefined) return {};
  if (!isRecord(value)) return null;
  const locks: PhraseLocks = {};
  for (const key of PHRASE_CORE_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    const raw = value[key];
    if (raw !== undefined && !PHRASE_CORE_SPEC[key].assign(locks, raw)) {
      return null;
    }
  }
  for (const key of PHRASE_OPTION_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    if (!PHRASE_OPTION_SPEC[key].assign(locks, value[key])) return null;
  }
  return locks;
}

/**
 * Parse a persisted tray plan: all core dimensions are required, and valid
 * optional modifier locks are preserved while malformed optional fields are
 * omitted for forward/backward storage compatibility.
 */
export function parsePersistedPhrasePlan(
  value: unknown,
): PersistedPhrasePlan | null {
  if (!isRecord(value)) return null;
  const core: Partial<PhraseCorePlan> = {};
  for (const key of PHRASE_CORE_KEYS) {
    if (!Object.hasOwn(value, key)) return null;
    if (!PHRASE_CORE_SPEC[key].assign(core, value[key])) return null;
  }
  const plan = core as PersistedPhrasePlan;
  for (const key of PHRASE_OPTION_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    PHRASE_OPTION_SPEC[key].assign(plan, value[key]);
  }
  return plan;
}

/** Semantic equality over every field in `PhraseLocks`. */
export function samePhraseLocks(a: PhraseLocks, b: PhraseLocks): boolean {
  for (const key of PHRASE_CORE_KEYS) {
    if (!PHRASE_CORE_SPEC[key].equal(a, b)) return false;
  }
  for (const key of PHRASE_OPTION_KEYS) {
    if (!PHRASE_OPTION_SPEC[key].equal(a, b)) return false;
  }
  return true;
}

/** Extract active optional modifier locks from a generated or persisted plan. */
export function extractPhraseOptionLocks(
  plan: PersistedPhrasePlan,
): PhraseOptionLocks {
  const locks: PhraseOptionLocks = {};
  for (const key of PHRASE_OPTION_KEYS) {
    PHRASE_OPTION_SPEC[key].assign(locks, plan[key]);
  }
  return locks;
}

/** Canonical identity fragment covering every persisted field of a phrase plan. */
export function phrasePlanKey(plan: PersistedPhrasePlan): string {
  const parts: string[] = [];
  for (const key of PHRASE_CORE_KEYS) {
    parts.push(PHRASE_CORE_SPEC[key].keyPart(plan));
  }
  for (const key of PHRASE_OPTION_KEYS) {
    parts.push(PHRASE_OPTION_SPEC[key].keyPart(plan));
  }
  return parts.join('/');
}
