'use client';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
} from 'react';
import { flushSync } from 'react-dom';
import { ThemeToggle } from '@/components/theme-toggle';
import { DroneControls, useReedDrone } from '@/components/drone-controls';
import { PondScene } from '@/components/pond-scene';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronsDownUp,
  BookOpen,
  Music2,
  PanelTopClose,
} from 'lucide-react';
import { MusicSelect } from '@/components/music-select';
import { Fretboard } from '@/components/fretboard';
import { VoicingBrowser } from '@/components/voicing-browser';
import { qualityGroup } from '@/lib/chord-presentation';
import { MatchChords } from '@/components/match-chords';
import { UnderwaterScene } from '@/components/underwater-scene';
import { NoteSpelling } from '@/components/note-spelling';
import { NeckDisplay, type NeckWidthMode } from '@/components/neck-display';
import { PhraseLauncher } from '@/components/phrase-launcher';
import { QuickReferenceDialog } from '@/components/quick-reference-dialog';
import type {
  PhraseHistoryChord,
  PhraseHistoryPlace,
} from '@/lib/phrase-history';
import { PracticeTrayHost } from '@/components/practice-tray-host';
import type { PhraseFretMark } from '@/lib/phrase-marks';
import {
  countOpenWorkspacePanels,
  nextReadingPanel,
  shouldShowQuickTrigger,
  type ReadingPanel,
} from '@/lib/quick-reference';
import {
  dispatchPhraseStop,
  type TrayChordRef,
  type TrayItem,
  type TrayPhrase,
} from '@/lib/tray';
import { readableNoteName, noteDescription } from '@/lib/note-presentation';
import { scaleReturnFocusId } from '@/lib/explore-focus';
import { nearestPatternIndex } from '@/lib/practice-position';
import { connectedFormForScale } from '@/lib/connected-neck';
import {
  matchingVoicingIndex,
  voicingIndexForChange,
} from '@/lib/voicing-navigation';
import {
  SCALES,
  ROOTS,
  patterns,
  pretty,
  spell,
  pitchClass,
} from '@/lib/music';
import {
  diatonicChords,
  QUALITIES,
  voicings,
  type Chord,
  type Candidate,
} from '@/lib/harmony';

function wrappedTitleClass(kind: string, scaleId: string): string {
  if (kind !== 'scales') return '';
  if (
    scaleId === 'half-whole-diminished' ||
    scaleId === 'whole-half-diminished'
  )
    return 'wrap-wide';
  if (scaleId === 'phrygian-dominant') return 'wrap-mid';
  if (scaleId === 'melodic-minor') return 'wrap-jazz';
  if (scaleId === 'major-pentatonic' || scaleId === 'lydian-augmented')
    return 'wrap-brief';
  return '';
}

function chordRecord(chord: TrayChordRef): Chord | null {
  const quality = QUALITIES.find((entry) => entry.id === chord.qualityId);
  if (!quality) return null;
  const tones = chord.notes.filter((note) => note.degree !== 'bass');
  const notes = tones.length ? tones : chord.notes;
  return {
    original: chord.symbol,
    root: chord.root,
    quality,
    bass: chord.bass,
    notes,
    pcs: [...new Set(notes.map((note) => note.pc))],
    symbol: chord.symbol,
  };
}

export default function Home() {
  const [page, setPage] = useState('explore'),
    [kind, setKind] = useState('scales');
  const [scaleRoot, setScaleRoot] = useState('A'),
    [chordRoot, setChordRoot] = useState('C');
  const root = kind === 'scales' ? scaleRoot : chordRoot;
  const setRoot = kind === 'scales' ? setScaleRoot : setChordRoot;
  const [scaleId, setScaleId] = useState('dorian'),
    [qualityId, setQualityId] = useState('major');
  const drone = useReedDrone({
    active: page === 'explore' && kind === 'scales',
    root: scaleRoot,
    scaleId,
  });
  const [chordView, setChordView] = useState<'shape' | 'tones'>('shape');
  const [voicingIndex, setVoicingIndex] = useState(0);
  const [voicingBass, setVoicingBass] = useState('all');
  const [voicingNearFret, setVoicingNearFret] = useState<number | null>(null);
  const [voicingStrings, setVoicingStrings] = useState('all');
  const [readingPanel, setReadingPanel] = useState<ReadingPanel>(null);
  const [widthMode, setWidthMode] = useState<NeckWidthMode>('balanced');
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [phrasesOpen, setPhrasesOpen] = useState(false);
  const [phraseCloseSignal, setPhraseCloseSignal] = useState(0);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [quickTriggerVisible, setQuickTriggerVisible] = useState(false);
  const [quickTriggerFocused, setQuickTriggerFocused] = useState(false);
  const [practice, setPractice] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const selectionBarRef = useRef<HTMLDivElement>(null);
  const theorySummaryRef = useRef<HTMLElement>(null);
  const practiceToggleRef = useRef<HTMLButtonElement>(null);
  const pendingTheoryAnchor = useRef<number | null>(null);
  const [phraseMarks, setPhraseMarks] = useState<
    readonly PhraseFretMark[] | null
  >(null);
  const [phraseFocus, setPhraseFocus] = useState<number | null>(null);
  const [heldPhrase, setHeldPhrase] = useState<TrayPhrase | null>(null);
  const [phraseOpenSignal, setPhraseOpenSignal] = useState(0);
  const releaseHeld = useCallback(() => setHeldPhrase(null), []);
  const showPhraseMarks = useCallback(
    (marks: readonly PhraseFretMark[] | null, focus: number | null) => {
      setPhraseMarks(marks);
      setPhraseFocus(focus);
    },
    [],
  );
  const returnPoint = useRef<{ id: string; scroll: number } | null>(null);
  const matchReturnPoint = useRef<{
    element: HTMLElement | null;
    scroll: number;
  } | null>(null);
  const pendingMatchReturn = useRef<typeof matchReturnPoint.current>(null);
  const [view, setView] = useState<'map' | 'pattern'>('pattern');
  const neckProgress = useRef(0.3);
  const rememberNeckProgress = useCallback((progress: number) => {
    neckProgress.current = progress;
  }, []);
  const [degrees, setDegrees] = useState(false),
    [left, setLeft] = useState(false),
    [position, setPosition] = useState(() =>
      patterns(
        spell('A', SCALES.find((s) => s.id === 'dorian')!.formula),
      ).findIndex((p) => p.start === 5),
    );
  const [context, setContext] = useState<Chord[]>([]),
    [activeChord, setActiveChord] = useState(0);
  const [localChoice, setLocalChoice] = useState<number | null>(null);
  const scale = SCALES.find((s) => s.id === scaleId)!;
  const quality = QUALITIES.find((q) => q.id === qualityId)!;
  const formula = kind === 'scales' ? scale.formula : quality.formula;
  const title = kind === 'scales' ? scale.name : quality.name;
  const notes = useMemo(() => spell(root, formula), [root, formula]);
  const shapes = useMemo(
    () => (kind === 'scales' ? patterns(notes) : []),
    [notes, kind],
  );
  const shape =
    kind === 'scales' && view === 'pattern'
      ? shapes[Math.min(position, shapes.length - 1)]
      : undefined;
  const related = useMemo(() => diatonicChords(root, scale), [root, scale]);
  const chordVoicings = useMemo(() => voicings(root, quality), [root, quality]);
  const selectedVoicing =
    kind === 'chords' && chordView === 'shape'
      ? chordVoicings[Math.min(voicingIndex, chordVoicings.length - 1)]
      : undefined;
  useEffect(() => {
    const sync = () => {
      const destination = location.hash === '#match' ? 'match' : 'explore';
      if (destination !== 'match') pendingMatchReturn.current = null;
      if (destination !== 'explore') {
        setQuickSwitcherOpen(false);
        setQuickTriggerVisible(false);
        setQuickTriggerFocused(false);
      }
      setPage(destination);
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  useEffect(() => {
    const expected = location.hash === '#match' ? 'match' : 'explore';
    if (page !== expected) return;
    document.documentElement.dataset.hydrated = 'true';
  }, [page]);
  useEffect(
    () => () => {
      delete document.documentElement.dataset.hydrated;
    },
    [],
  );
  useLayoutEffect(() => {
    if (!quickSwitcherOpen && kind === 'scales') {
      returnPoint.current = null;
    }
  }, [kind, quickSwitcherOpen]);
  useLayoutEffect(() => {
    const beforeTop = pendingTheoryAnchor.current;
    if (beforeTop === null) return;
    pendingTheoryAnchor.current = null;
    const afterTop = theorySummaryRef.current?.getBoundingClientRect().top;
    if (afterTop !== undefined && Math.abs(afterTop - beforeTop) > 1) {
      window.scrollBy({ top: afterTop - beforeTop, behavior: 'instant' });
    }
  }, [readingPanel]);
  useEffect(() => {
    if (page !== 'explore') return;
    const locked = quickSwitcherOpen || quickTriggerFocused;
    let frame: number | null = null;
    const evaluate = () => {
      const header = headerRef.current;
      const hero = selectionBarRef.current;
      const heroRect = hero?.getBoundingClientRect() ?? null;
      const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
      const next = shouldShowQuickTrigger({
        page,
        heroRect: heroRect
          ? { bottom: heroRect.bottom, height: heroRect.height }
          : null,
        headerBottom,
        locked,
      });
      setQuickTriggerVisible((current) => (current === next ? current : next));
    };
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        evaluate();
      });
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    const observer =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(schedule)
        : null;
    if (headerRef.current) observer?.observe(headerRef.current);
    if (selectionBarRef.current) observer?.observe(selectionBarRef.current);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
    };
  }, [page, practice, kind, quickSwitcherOpen, quickTriggerFocused]);
  useLayoutEffect(() => {
    if (page !== 'match') return;
    const point = pendingMatchReturn.current;
    pendingMatchReturn.current = null;
    if (!point) return;
    if (point.element?.isConnected && point.element.getClientRects().length) {
      point.element.focus({ preventScroll: true });
      window.scrollTo({ top: point.scroll, behavior: 'instant' });
    } else {
      const main = document.getElementById('main-content');
      main?.focus({ preventScroll: true });
      main?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }, [page]);
  useEffect(() => {
    const registry = (
      document as Document & {
        modelContext?: {
          registerTool: (
            tool: unknown,
            options: { signal: AbortSignal },
          ) => void | Promise<void>;
        };
      }
    ).modelContext;
    if (!registry?.registerTool) return;
    const lifecycle = new AbortController();
    const tool = {
      name: 'explore_scale',
      title: 'Explore a guitar scale',
      description:
        'Choose a root and scale in Progger, show its notes on the guitar neck, and return the scale formula.',
      inputSchema: {
        type: 'object',
        properties: {
          root: { type: 'string', enum: ROOTS },
          scaleId: { type: 'string', enum: SCALES.map((s) => s.id) },
        },
        required: ['root', 'scaleId'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute(input: unknown) {
        if (!input || typeof input !== 'object')
          throw new Error('Expected root and scaleId.');
        const value = input as Record<string, unknown>;
        if (
          Object.keys(value).some(
            (key) => !['root', 'scaleId'].includes(key),
          ) ||
          typeof value.root !== 'string' ||
          !ROOTS.includes(value.root)
        )
          throw new Error('Choose a supported root.');
        const selected = SCALES.find((s) => s.id === value.scaleId);
        if (!selected) throw new Error('Choose a supported scaleId.');
        const chosenRoot = value.root;
        const nextNotes = spell(chosenRoot, selected.formula);
        returnPoint.current = null;
        flushSync(() => {
          setScaleRoot(chosenRoot);
          setScaleId(selected.id);
          setKind('scales');
          setPage('explore');
          setView('map');
          setPosition(
            connectedFormForScale(
              chosenRoot,
              selected.formula,
              neckProgress.current,
            ),
          );
          setContext([]);
        });
        location.hash = 'explore';
        return {
          root: chosenRoot,
          scale: selected.name,
          notes: nextNotes.map((n) => n.name),
          formula: selected.formula,
        };
      },
    };
    try {
      void Promise.resolve(
        registry.registerTool(tool, { signal: lifecycle.signal }),
      ).catch(() => {});
    } catch {
      /* A missing optional browser capability must not block the reference. */
    }
    return () => lifecycle.abort();
  }, []);
  function choose(rootValue: string, id: string) {
    setRoot(rootValue);
    setVoicingBass('all');
    if (kind === 'chords') {
      setVoicingIndex(
        voicingIndexForChange(
          voicings(rootValue, quality),
          { bass: 'all', strings: voicingStrings, nearFret: voicingNearFret },
          voicingIndex,
          'root',
        ),
      );
      return;
    }
    if (rootValue !== scaleRoot || id !== scaleId) {
      returnPoint.current = null;
    }
    setVoicingIndex(0);
    const nextScale = SCALES.find((s) => s.id === id)!;
    const nextPatterns = patterns(spell(rootValue, nextScale.formula));
    setScaleId(id);
    setPosition(
      nearestPatternIndex(nextPatterns, shapes[position]?.start ?? 0),
    );
    setLocalChoice(null);
    if (!nextPatterns.length) setView('map');
  }
  function selectQuality(value: string) {
    const nextQuality = QUALITIES.find((q) => q.id === value)!;
    setQualityId(value);
    setVoicingBass('all');
    setVoicingIndex(
      voicingIndexForChange(
        voicings(root, nextQuality),
        {
          bass: 'all',
          strings: voicingStrings,
          nearFret: voicingNearFret,
        },
        voicingIndex,
        'quality',
      ),
    );
  }
  function switchKindInPlace(next: 'scales' | 'chords') {
    if (next === kind) return;
    if (next === 'chords') {
      setKind('chords');
      setVoicingBass('all');
      setVoicingIndex(
        voicingIndexForChange(
          voicings(chordRoot, quality),
          {
            bass: 'all',
            strings: voicingStrings,
            nearFret: voicingNearFret,
          },
          voicingIndex,
          'chord-tab',
        ),
      );
      setChordView('shape');
      return;
    }
    setKind('scales');
  }
  function collapseAllPanels() {
    setOverviewOpen(false);
    setReadingPanel(null);
    if (phrasesOpen) setPhraseCloseSignal((signal) => signal + 1);
  }
  const scaleOptions = useMemo(
    () =>
      SCALES.map((s) => ({
        value: s.id,
        label: s.name,
        group: s.family,
      })),
    [],
  );
  const chordOptions = useMemo(
    () =>
      QUALITIES.map((q) => ({
        value: q.id,
        label: q.name,
        group: qualityGroup(q),
      })),
    [],
  );
  const openPanelsCount = countOpenWorkspacePanels({
    overviewOpen: kind === 'scales' && overviewOpen,
    phrasesOpen,
    readingPanel:
      kind === 'chords' && readingPanel === 'theory' ? null : readingPanel,
  });
  const showQuickTrigger =
    page === 'explore' &&
    (quickTriggerVisible || quickSwitcherOpen || quickTriggerFocused);
  const navigate = useCallback(function navigate(destination: string) {
    pendingMatchReturn.current = null;
    if (destination !== 'explore') {
      setQuickSwitcherOpen(false);
      setQuickTriggerVisible(false);
      setQuickTriggerFocused(false);
    }
    setPage(destination);
    location.hash = destination;
  }, []);
  const openMatch = useCallback(
    function openMatch(
      candidate: Candidate,
      chords: Chord[],
      activeChordIndex?: number,
    ) {
      returnPoint.current = null;
      const element = document.activeElement;
      matchReturnPoint.current = {
        element:
          element instanceof HTMLElement && element.closest('.match-workspace')
            ? element
            : null,
        scroll: window.scrollY,
      };
      setScaleRoot(candidate.root);
      setScaleId(candidate.scale.id);
      setKind('scales');
      setPosition(
        connectedFormForScale(
          candidate.root,
          candidate.scale.formula,
          neckProgress.current,
        ),
      );
      setView('map');
      setContext(chords);
      setActiveChord(activeChordIndex ?? 0);
      setLocalChoice(activeChordIndex ?? null);
      navigate('explore');
      document.getElementById('main-content')?.focus();
    },
    [navigate],
  );
  function returnToMatch() {
    pendingMatchReturn.current = matchReturnPoint.current ?? {
      element: null,
      scroll: 0,
    };
    matchReturnPoint.current = null;
    // Native fragment navigation can scroll after the layout-effect restore.
    // Keep the history entry, but let the explicit return own focus and scroll.
    window.history.pushState(window.history.state, '', '#match');
    setQuickSwitcherOpen(false);
    setQuickTriggerVisible(false);
    setQuickTriggerFocused(false);
    setPage('match');
  }
  function openChord(chordRoot: string, id: string, bass?: string) {
    returnPoint.current = {
      id: document.activeElement?.id || 'main-content',
      scroll: window.scrollY,
    };
    setChordRoot(chordRoot);
    setQualityId(id);
    const requestedBass = bass ? pitchClass(bass) : undefined;
    const nextVoicings = voicings(
      chordRoot,
      QUALITIES.find((candidate) => candidate.id === id)!,
    );
    const bassIndex =
      requestedBass === undefined
        ? -1
        : nextVoicings.findIndex(
            (voicing) => voicing.bass.pc === requestedBass,
          );
    const nextBass = bassIndex >= 0 ? String(requestedBass) : 'all';
    setVoicingBass(nextBass);
    setVoicingIndex(
      matchingVoicingIndex(
        nextVoicings,
        { bass: nextBass, strings: voicingStrings, nearFret: voicingNearFret },
        bassIndex >= 0 ? bassIndex : 0,
      ),
    );
    setChordView('shape');
    setKind('chords');
    requestAnimationFrame(() => {
      document
        .getElementById('return-to-scale')
        ?.focus({ preventScroll: true });
      document
        .getElementById('main-content')
        ?.scrollIntoView({ block: 'start' });
    });
  }
  function returnToScale(event?: { currentTarget: HTMLElement }) {
    if (kind === 'scales') return;
    const sourceId = event?.currentTarget.id;
    setKind('scales');
    const point = returnPoint.current;
    returnPoint.current = null;
    const focusId = scaleReturnFocusId(point, sourceId);
    if (point?.id.startsWith('scale-chord-')) setReadingPanel('theory');
    if (!focusId) return;
    requestAnimationFrame(() => {
      const target = document.getElementById(focusId);
      if (target && target.getClientRects().length) {
        target.focus({ preventScroll: true });
      } else {
        document
          .querySelector<HTMLElement>(
            '.theory-details > summary, #scales-reference-tab',
          )
          ?.focus({ preventScroll: true });
      }
      if (point) window.scrollTo({ top: point.scroll, behavior: 'instant' });
    });
  }
  const currentChord = context[activeChord];
  const contextVoicingBass = useMemo(() => {
    if (!currentChord?.bass) return undefined;
    const bassPc = pitchClass(currentChord.bass);
    return voicings(currentChord.root, currentChord.quality).some(
      (voicing) => voicing.bass.pc === bassPc,
    )
      ? currentChord.bass
      : undefined;
  }, [currentChord]);
  const soundingNotes = useMemo(
    () =>
      currentChord
        ? [
            ...currentChord.notes.map((n) => ({ name: n.name, pc: n.pc })),
            ...(currentChord.bass &&
            !currentChord.notes.some(
              (n) => n.pc === pitchClass(currentChord.bass!),
            )
              ? [
                  {
                    name: currentChord.bass,
                    pc: pitchClass(currentChord.bass),
                  },
                ]
              : []),
          ]
        : [],
    [currentChord],
  );
  const targets = useMemo(
    () => (kind === 'scales' ? soundingNotes.map((note) => note.pc) : []),
    [kind, soundingNotes],
  );
  const phraseScaleNotes = useMemo(
    () => spell(scaleRoot, scale.formula),
    [scaleRoot, scale],
  );
  const phraseChord = useMemo(() => {
    if (kind === 'chords') {
      return {
        symbol: `${root}${quality.symbol}`,
        notes,
        root,
        qualityId,
        fromContext: false,
      };
    }
    if (currentChord) {
      const bassPc = currentChord.bass ? pitchClass(currentChord.bass) : null;
      const slashBass =
        bassPc !== null &&
        currentChord.bass &&
        !currentChord.notes.some((note) => note.pc === bassPc)
          ? [
              ...currentChord.notes,
              { name: currentChord.bass, pc: bassPc, degree: 'bass' },
            ]
          : currentChord.notes;
      return {
        symbol: currentChord.symbol,
        notes: slashBass,
        root: currentChord.root,
        qualityId: currentChord.quality.id,
        bass: currentChord.bass,
        fromContext: true,
      };
    }
    return null;
  }, [kind, root, quality, qualityId, notes, currentChord]);
  const outside = soundingNotes.filter(
    (n) => !notes.some((scaleNote) => scaleNote.pc === n.pc),
  );
  const instrumentControls = (
    <>
      <div className="segmented" role="group" aria-label="Fretboard view">
        <button
          aria-pressed={
            kind === 'scales'
              ? view === 'map'
              : chordView === 'tones' || !chordVoicings.length
          }
          onClick={() =>
            kind === 'scales' ? setView('map') : setChordView('tones')
          }
        >
          {kind === 'scales' ? 'All notes' : 'All chord tones'}
        </button>
        {kind === 'chords' && chordVoicings.length > 0 && (
          <button
            aria-pressed={chordView === 'shape'}
            onClick={() => setChordView('shape')}
          >
            Chord shapes
          </button>
        )}
        {shapes.length > 0 && (
          <button
            aria-pressed={view === 'pattern'}
            onClick={() => setView('pattern')}
          >
            Connected forms
          </button>
        )}
      </div>

      <div className="display-controls">
        <div
          className="segmented compact"
          role="group"
          aria-label="Note labels"
        >
          <button aria-pressed={!degrees} onClick={() => setDegrees(false)}>
            Notes
          </button>
          <button aria-pressed={degrees} onClick={() => setDegrees(true)}>
            Degrees
          </button>
        </div>
        <NeckDisplay
          left={left}
          onLeftChange={setLeft}
          widthMode={widthMode}
          onWidthModeChange={setWidthMode}
          showWidthMode={kind === 'scales'}
        />
      </div>
    </>
  );
  const voicingBrowser = selectedVoicing && (
    <VoicingBrowser
      active={page === 'explore'}
      voicings={chordVoicings}
      index={Math.min(voicingIndex, chordVoicings.length - 1)}
      bassFilter={voicingBass}
      nearFret={voicingNearFret}
      strings={voicingStrings}
      onNearFretChange={setVoicingNearFret}
      symbol={root + quality.symbol}
      onSelect={setVoicingIndex}
      onStringsChange={(nextStrings) => {
        setVoicingStrings(nextStrings);
        setVoicingIndex(
          voicingIndexForChange(
            chordVoicings,
            {
              bass: voicingBass,
              strings: nextStrings,
              nearFret: voicingNearFret,
            },
            voicingIndex,
            'strings',
          ),
        );
      }}
      onBassChange={(bass) => {
        setVoicingBass(bass);
        setVoicingIndex(
          voicingIndexForChange(
            chordVoicings,
            { bass, strings: voicingStrings, nearFret: voicingNearFret },
            voicingIndex,
            'bass',
          ),
        );
      }}
      onReset={() => {
        // Cleared filters include the held shape. Applying each clear through
        // its own handler would still see the previous filters and jump away.
        setVoicingStrings('all');
        setVoicingNearFret(null);
        setVoicingBass('all');
      }}
    />
  );
  const phraseContextKey = `${kind}|${scaleRoot}|${scaleId}|${chordRoot}|${qualityId}|${currentChord?.symbol ?? ''}`;
  const trayCapture = {
    position,
    view,
    place: kind === 'chords' ? ('chord' as const) : ('scale' as const),
    degrees,
    left,
    chordRoot,
    qualityId,
    chordView,
    voicingIndex,
    voicingBass,
    voicingStrings,
    voicingNearFret,
  };
  const trayView =
    page !== 'explore'
      ? null
      : kind === 'chords'
        ? {
            kind: 'chord' as const,
            chordRoot,
            qualityId,
            qualitySymbol: quality.symbol,
            qualityName: quality.name,
            chordView,
            voicingIndex,
            voicingBass,
            voicingStrings,
            voicingNearFret,
            degrees,
            left,
            scaleRoot,
            scaleId,
          }
        : {
            kind: 'scale' as const,
            scaleRoot,
            scaleId,
            scaleName: scale.name,
            view,
            position,
            degrees,
            left,
            chord: currentChord
              ? {
                  symbol: currentChord.symbol,
                  root: currentChord.root,
                  qualityId: currentChord.quality.id,
                  bass: currentChord.bass,
                  notes: currentChord.notes.map((note) => ({
                    name: note.name,
                    pc: note.pc,
                    degree: note.degree,
                  })),
                  fromContext: true as const,
                }
              : null,
          };
  function restoreTrayItem(item: TrayItem) {
    dispatchPhraseStop(window, 'restore');
    returnPoint.current = null;
    setLocalChoice(null);
    const fit = (
      rootNote: string,
      nextScaleId: string,
      index: number,
      nextView: 'map' | 'pattern',
    ) => {
      const nextScale = SCALES.find((entry) => entry.id === nextScaleId);
      const count = nextScale
        ? patterns(spell(rootNote, nextScale.formula)).length
        : 0;
      if (!count) return { position: 0, view: 'map' as const };
      return { position: Math.min(index, count - 1), view: nextView };
    };
    navigate('explore');
    setDegrees(item.degrees);
    setLeft(item.left);
    if (item.type === 'chord') {
      setHeldPhrase(null);
      setScaleRoot(item.scaleRoot);
      setScaleId(item.scaleId);
      setKind('chords');
      setChordRoot(item.chordRoot);
      setQualityId(item.qualityId);
      setChordView(item.chordView);
      setVoicingBass(item.voicingBass);
      setVoicingStrings(item.voicingStrings);
      setVoicingNearFret(item.voicingNearFret);
      setVoicingIndex(item.voicingIndex);
      setContext([]);
      return;
    }
    if (item.type === 'scale') {
      setHeldPhrase(null);
      const placed = fit(
        item.scaleRoot,
        item.scaleId,
        item.position,
        item.view,
      );
      setKind('scales');
      setScaleRoot(item.scaleRoot);
      setScaleId(item.scaleId);
      setView(placed.view);
      setPosition(placed.position);
      const highlighted = item.chord ? chordRecord(item.chord) : null;
      setContext(highlighted ? [highlighted] : []);
      setActiveChord(0);
      return;
    }
    setScaleRoot(item.key);
    setScaleId(item.scaleId);
    const placed = fit(item.key, item.scaleId, item.position, item.view);
    setView(placed.view);
    setPosition(placed.position);
    if (item.place === 'chord') {
      setKind('chords');
      setChordRoot(item.chordRoot);
      setQualityId(item.qualityId);
      setChordView(item.chordView);
      setVoicingBass(item.voicingBass);
      setVoicingStrings(item.voicingStrings);
      setVoicingNearFret(item.voicingNearFret);
      setVoicingIndex(item.voicingIndex);
      setContext([]);
    } else {
      setKind('scales');
      const highlighted = item.chord?.fromContext
        ? chordRecord(item.chord)
        : null;
      setContext(highlighted ? [highlighted] : []);
      setActiveChord(0);
    }
    setHeldPhrase(item);
    setPhraseOpenSignal((signal) => signal + 1);
  }
  function restorePhraseContext(next: {
    scaleRoot: string;
    scaleId: string;
    place: PhraseHistoryPlace;
    chord: PhraseHistoryChord | null;
  }) {
    const nextScale = SCALES.find((entry) => entry.id === next.scaleId);
    if (!nextScale || !ROOTS.includes(next.scaleRoot)) return;
    returnPoint.current = null;
    setScaleRoot(next.scaleRoot);
    setScaleId(next.scaleId);
    const nextPatterns = patterns(spell(next.scaleRoot, nextScale.formula));
    setPosition(
      nearestPatternIndex(nextPatterns, shapes[position]?.start ?? 0),
    );
    if (!nextPatterns.length) setView('map');
    setLocalChoice(null);
    if (next.place === 'chord' && next.chord) {
      const selected = QUALITIES.find(
        (item) => item.id === next.chord?.qualityId,
      );
      setKind('chords');
      setChordRoot(next.chord.root);
      setQualityId(next.chord.qualityId);
      setContext([]);
      setActiveChord(0);
      setVoicingBass('all');
      setChordView('shape');
      if (selected) {
        setVoicingIndex(
          voicingIndexForChange(
            voicings(next.chord.root, selected),
            {
              bass: 'all',
              strings: voicingStrings,
              nearFret: voicingNearFret,
            },
            voicingIndex,
            'chord-tab',
          ),
        );
      }
      return;
    }
    setKind('scales');
    if (next.chord?.fromContext) {
      const record = chordRecord({
        symbol: next.chord.symbol,
        root: next.chord.root,
        qualityId: next.chord.qualityId,
        bass: next.chord.bass,
        notes: next.chord.notes,
        fromContext: true,
      });
      setContext(record ? [record] : []);
      setActiveChord(0);
      return;
    }
    setContext([]);
    setActiveChord(0);
  }
  return (
    <div
      className={`app-shell night-swim ${page === 'explore' && practice ? 'practice-view' : ''}`}
    >
      <header
        ref={headerRef}
        className={`site-header${showQuickTrigger ? ' has-context-trigger' : ''}`}
      >
        <a
          href="#explore"
          onClick={() => navigate('explore')}
          className="brand"
          aria-label="Progger home"
        >
          <span>PROGGER</span>
        </a>
        <div className="header-nav-row">
          <nav aria-label="Main navigation">
            <a
              href="#explore"
              aria-current={page === 'explore' ? 'page' : undefined}
              onClick={() => navigate('explore')}
            >
              Explore
            </a>
            <a
              href="#match"
              aria-current={page === 'match' ? 'page' : undefined}
              onClick={() => navigate('match')}
            >
              Match chords
            </a>
          </nav>
          {showQuickTrigger && (
            <button
              type="button"
              className="header-context-trigger"
              aria-haspopup="dialog"
              aria-expanded={quickSwitcherOpen}
              aria-controls={
                quickSwitcherOpen ? 'quick-reference-dialog' : undefined
              }
              aria-label={`Quick reference menu: ${pretty(root)} ${title}${kind === 'scales' && currentChord ? `, chord target ${pretty(currentChord.symbol)}` : ''}`}
              onFocus={() => setQuickTriggerFocused(true)}
              onBlur={() => setQuickTriggerFocused(false)}
              onClick={() => setQuickSwitcherOpen(true)}
            >
              <span className="header-context-root">{pretty(root)}</span>
              <span className="header-context-title">{title}</span>
              {kind === 'scales' && currentChord && (
                <span className="header-context-chord">
                  · {pretty(currentChord.symbol)}
                </span>
              )}
              <ChevronDown size={15} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="header-utilities">
          <PracticeTrayHost view={trayView} onRestore={restoreTrayItem} />
          <ThemeToggle />
        </div>
      </header>
      {quickSwitcherOpen && page === 'explore' && (
        <QuickReferenceDialog
          kind={kind === 'chords' ? 'chords' : 'scales'}
          root={root}
          roots={ROOTS}
          value={kind === 'scales' ? scaleId : qualityId}
          title={title}
          notes={notes}
          options={kind === 'scales' ? scaleOptions : chordOptions}
          searchKind={kind === 'scales' ? 'scale' : 'quality'}
          context={context}
          activeChord={activeChord}
          openPanelsCount={openPanelsCount}
          onSelectKind={switchKindInPlace}
          onSelectRoot={(value) => choose(value, scaleId)}
          onSelectValue={(value) => {
            if (kind === 'scales') choose(root, value);
            else selectQuality(value);
          }}
          onSelectContextChord={(index) => {
            if (
              index !== activeChord &&
              returnPoint.current?.id === 'context-chord-preview'
            ) {
              returnPoint.current = null;
            }
            setActiveChord(index);
          }}
          onReturnToMatch={returnToMatch}
          onJumpToNeck={() => {
            requestAnimationFrame(() => {
              const neck = document.querySelector<HTMLElement>('.neck');
              neck?.scrollIntoView({ block: 'start', behavior: 'instant' });
              neck
                ?.querySelector<HTMLElement>('.neck-scroll')
                ?.focus({ preventScroll: true });
            });
          }}
          onJumpToTop={() => {
            setQuickTriggerVisible(false);
            setQuickTriggerFocused(false);
            requestAnimationFrame(() => {
              window.scrollTo({ top: 0, behavior: 'instant' });
              document
                .getElementById('main-content')
                ?.focus({ preventScroll: true });
            });
          }}
          onCollapsePanels={() => {
            collapseAllPanels();
            requestAnimationFrame(() => {
              const heroBottom =
                selectionBarRef.current?.getBoundingClientRect().bottom ?? 0;
              const headerBottom =
                headerRef.current?.getBoundingClientRect().bottom ?? 0;
              if (heroBottom > headerBottom) {
                setQuickTriggerFocused(false);
                document
                  .getElementById('main-content')
                  ?.focus({ preventScroll: true });
              } else {
                headerRef.current
                  ?.querySelector<HTMLElement>('.header-context-trigger')
                  ?.focus({ preventScroll: true });
              }
            });
          }}
          onClose={() => setQuickSwitcherOpen(false)}
        />
      )}
      <div className="header-scene" aria-hidden="true">
        <PondScene />
      </div>
      <main id="main-content" tabIndex={-1}>
        <h1 className="sr-only">
          {page === 'match'
            ? 'Match your chords'
            : `${pretty(root)} ${title} guitar reference`}
        </h1>
        <div className="workspace-tools" hidden={page !== 'explore'}>
          {openPanelsCount >= 2 && (
            <button
              type="button"
              className="collapse-panels-button"
              onClick={() => {
                collapseAllPanels();
                practiceToggleRef.current?.focus({ preventScroll: true });
              }}
            >
              <ChevronsDownUp size={15} aria-hidden="true" /> Collapse open (
              {openPanelsCount})
            </button>
          )}
          <button
            ref={practiceToggleRef}
            className="practice-toggle"
            aria-pressed={practice}
            onClick={() => {
              setPractice(!practice);
              setQuickTriggerVisible(false);
              requestAnimationFrame(() =>
                window.scrollTo({ top: 0, behavior: 'instant' }),
              );
            }}
          >
            <PanelTopClose size={16} aria-hidden="true" /> Practice view
          </button>
        </div>
        <div hidden={page !== 'match'}>
          <MatchChords onExplore={openMatch} />
        </div>
        <div hidden={page !== 'explore'}>
          {kind === 'chords' && (
            <div className="context-banner chord-return">
              <button id="return-to-scale" onClick={returnToScale}>
                <ArrowLeft size={15} /> Back to {pretty(scaleRoot)} {scale.name}
              </button>
            </div>
          )}
          {kind === 'scales' && context.length > 0 && (
            <div className="context-banner">
              <button onClick={returnToMatch}>
                <ArrowLeft size={15} /> Back to your chords
              </button>
              <span>{context.map((c) => pretty(c.symbol)).join(' → ')}</span>
              <button
                onClick={() => {
                  setContext([]);
                  setLocalChoice(null);
                }}
              >
                Clear context
              </button>
            </div>
          )}
          <section
            className="explorer-panel"
            aria-label="Guitar reference explorer"
          >
            <div className="reference-water">
              <UnderwaterScene />
              <div
                className="reference-tabs"
                role="group"
                aria-label="Reference type"
              >
                <button
                  id="scales-reference-tab"
                  aria-pressed={kind === 'scales'}
                  onClick={returnToScale}
                >
                  Scales & modes
                </button>
                <button
                  aria-pressed={kind === 'chords'}
                  onClick={() => {
                    if (kind === 'chords') return;
                    setKind('chords');
                    returnPoint.current = null;
                    setVoicingBass('all');
                    setVoicingIndex(
                      voicingIndexForChange(
                        voicings(chordRoot, quality),
                        {
                          bass: 'all',
                          strings: voicingStrings,
                          nearFret: voicingNearFret,
                        },
                        voicingIndex,
                        'chord-tab',
                      ),
                    );
                    setChordView('shape');
                  }}
                >
                  Chords
                </button>
              </div>
              <div className="selection-overview">
                <div className="selection-bar" ref={selectionBarRef}>
                  <label
                    htmlFor="explore-root"
                    className={`root-select ${root.length > 2 ? 'extended-root' : ''}`}
                  >
                    <span className="sr-only">Root note</span>
                    <MusicSelect
                      id="explore-root"
                      label="Root note"
                      value={root}
                      onValueChange={(value) => choose(value, scaleId)}
                      options={(!ROOTS.includes(root)
                        ? [root, ...ROOTS]
                        : ROOTS
                      ).map((r) => ({ value: r, label: pretty(r) }))}
                    />
                  </label>
                  <label
                    htmlFor="explore-type"
                    className={`scale-select ${title.length > 11 ? 'long-title' : ''} ${wrappedTitleClass(kind, scaleId)}`}
                  >
                    <span className="sr-only">
                      {kind === 'scales' ? 'Scale / mode' : 'Chord quality'}
                    </span>
                    <MusicSelect
                      key={kind}
                      id="explore-type"
                      searchable
                      searchKind={kind === 'scales' ? 'scale' : 'quality'}
                      label={
                        kind === 'scales' ? 'Scale / mode' : 'Chord quality'
                      }
                      value={kind === 'scales' ? scaleId : qualityId}
                      onValueChange={(value) => {
                        if (kind === 'scales') choose(root, value);
                        else selectQuality(value);
                      }}
                      options={kind === 'scales' ? scaleOptions : chordOptions}
                    />
                  </label>
                </div>
                <p className="scale-caption">
                  {kind === 'scales'
                    ? scale.description.split('.')[0] + '.'
                    : selectedVoicing
                      ? 'One shape at a time. Find your next voicing.'
                      : 'Every chord tone, across the neck.'}
                </p>
                {kind === 'chords' && (
                  <p className="formula-label">Full chord formula</p>
                )}
                <div
                  className="note-palette"
                  aria-label={
                    kind === 'scales' ? 'Scale notes' : 'Full chord formula'
                  }
                >
                  {notes.map((n) => {
                    const played = selectedVoicing?.soundedNotes.some(
                      (note) => note.pc === n.pc,
                    );
                    return (
                      <div
                        key={n.degree}
                        className={`palette-note ${n.degree === '1' ? 'root-palette' : ''} ${selectedVoicing ? (played ? 'formula-played' : 'formula-omitted') : ''} ${kind === 'scales' && drone.walkPc === n.pc ? 'palette-walking' : ''}`}
                      >
                        <span title={noteDescription(n)}>
                          {pretty(readableNoteName(n))}
                        </span>
                        <small>{pretty(n.degree)}</small>
                        {selectedVoicing && (
                          <span className="formula-state">
                            {played ? 'played' : 'omitted'}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
                <NoteSpelling key={`${kind}:${root}:${title}`} notes={notes} />
              </div>
            </div>
            {kind === 'scales' && currentChord && (
              <div
                className="chord-targets"
                role="group"
                aria-label="Highlight chord tones"
              >
                {localChoice !== null && context[localChoice] && (
                  <p className="local-choice-note">
                    Local choice for {pretty(context[localChoice].symbol)}.
                    Check each chord for notes outside this palette.
                  </p>
                )}
                <p className="chord-landing-help">
                  Pick a chord to highlight its notes. Try landing on one as
                  that chord plays.
                </p>
                <span>Chord tones</span>
                {context.map((c, i) => (
                  <button
                    key={i}
                    aria-pressed={i === activeChord}
                    onClick={() => setActiveChord(i)}
                  >
                    {pretty(c.symbol)}
                  </button>
                ))}
                <span className="target-description">
                  {currentChord.notes.map(noteDescription).join(' · ')}
                  {currentChord.bass && ` / Bass ${pretty(currentChord.bass)}`}
                </span>
                <div className="outside-palette">
                  {outside.length > 0 && (
                    <span>
                      Outside this palette:{' '}
                      {outside.map(noteDescription).join(', ')}.
                    </span>
                  )}
                  <button
                    id="context-chord-preview"
                    onClick={() =>
                      openChord(
                        currentChord.root,
                        currentChord.quality.id,
                        contextVoicingBass,
                      )
                    }
                  >
                    See{' '}
                    {pretty(
                      currentChord.root +
                        currentChord.quality.symbol +
                        (contextVoicingBass ? `/${contextVoicingBass}` : ''),
                    )}{' '}
                    chord shapes <ArrowUpRight size={14} />
                  </button>
                  {currentChord.bass && !contextVoicingBass && (
                    <span className="muted">
                      No {pretty(currentChord.symbol)} shape in this library.
                    </span>
                  )}
                </div>
              </div>
            )}
            {!practice && voicingBrowser}
            <Fretboard
              controls={instrumentControls}
              controlsAbove={practice}
              belowNeck={
                <div className="under-neck">
                  <PhraseLauncher
                    leading={
                      kind === 'scales' ? (
                        <DroneControls
                          enabled={drone.enabled}
                          volume={drone.volume}
                          sound={drone.sound}
                          celloAvailable={drone.celloAvailable}
                          walking={drone.walking}
                          message={drone.message}
                          rootName={pretty(scaleRoot)}
                          onToggle={() => drone.toggle()}
                          onVolume={(value) => drone.setVolume(value)}
                          onSound={(value) => drone.setSound(value)}
                          onWalk={() => drone.walk()}
                        />
                      ) : null
                    }
                    active={page === 'explore'}
                    scaleRoot={scaleRoot}
                    scaleId={scale.id}
                    scaleName={scale.name}
                    scaleNotes={phraseScaleNotes}
                    chord={phraseChord}
                    held={heldPhrase}
                    contextKey={phraseContextKey}
                    onReleaseHeld={releaseHeld}
                    onRestoreContext={restorePhraseContext}
                    capture={trayCapture}
                    openSignal={phraseOpenSignal}
                    closeSignal={phraseCloseSignal}
                    onOpenChange={setPhrasesOpen}
                    tabHost={
                      <div id="phrase-tab-host" className="phrase-tab-host" />
                    }
                    onMarks={showPhraseMarks}
                  />
                </div>
              }
              notes={selectedVoicing?.soundedNotes ?? notes}
              root={`${pretty(root)} ${title}`}
              pattern={shape}
              availablePatterns={shapes}
              onPatternSelect={(index) => {
                setPosition(index);
                setView('pattern');
              }}
              onPatternFollow={setPosition}
              onNeckProgress={rememberNeckProgress}
              activePatternIndex={position}
              voicing={selectedVoicing}
              scope={kind === 'scales' ? 'scale' : 'chord'}
              degrees={degrees}
              left={left}
              widthMode={widthMode}
              overviewOpen={overviewOpen}
              onOverviewOpenChange={setOverviewOpen}
              stringRefOpen={readingPanel === 'strings'}
              onStringRefOpenChange={(open) =>
                setReadingPanel((current) =>
                  nextReadingPanel(current, 'strings', open),
                )
              }
              targets={targets}
              noteLabel={kind === 'scales' ? 'Scale note' : 'Chord note'}
              phraseMarks={phraseMarks ?? []}
              focusFret={phraseFocus}
            />
            {practice && voicingBrowser}
          </section>
          {kind === 'chords' && (
            <p className="voicing-hint">
              {selectedVoicing
                ? '× mute · ○ open. Compact shapes use adjacent strings; full grips may need a barre. Markers show frets, not finger assignments.'
                : !chordVoicings.length
                  ? 'No shape in this library. Showing every chord-tone location.'
                  : 'Choose Chord shapes for a playable fingering.'}
            </p>
          )}
          {kind === 'scales' && (
            <details
              className="theory-details reference-guide"
              open={readingPanel === 'theory'}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                if (
                  open &&
                  readingPanel === 'strings' &&
                  theorySummaryRef.current
                ) {
                  pendingTheoryAnchor.current =
                    theorySummaryRef.current.getBoundingClientRect().top;
                }
                setReadingPanel((current) =>
                  nextReadingPanel(current, 'theory', open),
                );
              }}
            >
              <summary ref={theorySummaryRef}>
                <BookOpen size={20} aria-hidden="true" />
                <span className="guide-summary-text">
                  <span>Chords & scale notes</span>
                  <small>
                    {pretty(root)} {scale.name} · {notes.length} notes
                  </small>
                </span>
                <ChevronDown
                  className="disclosure-chevron"
                  size={18}
                  aria-hidden="true"
                />
              </summary>
              <div className="theory-content">
                <div className="scale-story">
                  <span className="reference-eyebrow">The sound</span>
                  <h2>
                    {pretty(root)} {scale.name}
                  </h2>
                  <p>{scale.description}</p>
                  <div className="listening-note">
                    <Music2 size={17} aria-hidden="true" />
                    <div>
                      <span className="reference-eyebrow">Listen for it</span>
                      <p>
                        {scale.color} Start and finish a short phrase on{' '}
                        {pretty(root)} to hear it as home.
                      </p>
                    </div>
                  </div>
                  <p className="muted">
                    The small numbers under each note show its degree relative
                    to {pretty(root)}.
                  </p>
                  {![5, 7].includes(notes.length) && (
                    <p className="muted">
                      Practice patterns are available for five- and seven-note
                      scales. Use the full-neck map for this {notes.length}-note
                      scale.
                    </p>
                  )}
                </div>
                {related.length > 0 && (
                  <section className="related-chords">
                    <span className="reference-eyebrow">The harmony</span>
                    <h3>Chords in this scale</h3>
                    <p className="chord-explainer">
                      Choose a triad to explore its shapes.
                    </p>
                    <div className="harmony-row">
                      {related.map((chord, i) => (
                        <button
                          key={i}
                          id={`scale-chord-${i}`}
                          onClick={() => openChord(chord.root, chord.qualityId)}
                        >
                          <small>
                            {pretty(scale.formula[i].replace(/\d+/, ''))}
                            {['minor', 'dim'].includes(chord.qualityId)
                              ? ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii'][i]
                              : ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'][i]}
                            {chord.qualityId === 'dim'
                              ? '°'
                              : chord.qualityId === 'aug'
                                ? '+'
                                : ''}
                          </small>
                          <strong>{pretty(chord.symbol)}</strong>
                          <ArrowUpRight size={15} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            </details>
          )}
        </div>
        <footer>Find your next note.</footer>
      </main>
    </div>
  );
}
