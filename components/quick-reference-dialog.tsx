'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronsDownUp,
  Compass,
  Search,
  X,
} from 'lucide-react';
import type { Chord } from '@/lib/harmony';
import { pretty, type Note } from '@/lib/music';
import {
  matchesMusicChoice,
  musicChoiceDescription,
  type MusicChoice,
  type MusicSearchKind,
} from '@/lib/music-search';
import { noteDescription, readableNoteName } from '@/lib/note-presentation';
import { quickRootOptions } from '@/lib/quick-reference';
import { focusTrayTab } from '@/lib/tray';

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function scrollOptionIntoList(
  list: HTMLElement | null,
  el: HTMLElement | null,
) {
  if (!list || !el) return;
  const listRect = list.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  if (elRect.top < listRect.top + 4) {
    list.scrollTop -= listRect.top + 4 - elRect.top;
  } else if (elRect.bottom > listRect.bottom - 4) {
    list.scrollTop += elRect.bottom - (listRect.bottom - 4);
  }
}

export type QuickReferenceDialogProps = {
  kind: 'scales' | 'chords';
  root: string;
  roots: readonly string[];
  value: string;
  title: string;
  notes: readonly Note[];
  options: readonly MusicChoice[];
  searchKind: MusicSearchKind;
  context: readonly Chord[];
  activeChord: number;
  openPanelsCount: number;
  onSelectKind: (next: 'scales' | 'chords') => void;
  onSelectRoot: (nextRoot: string) => void;
  onSelectValue: (nextValue: string) => void;
  onSelectContextChord: (index: number) => void;
  onReturnToMatch: () => void;
  onJumpToNeck: () => void;
  onJumpToTop: () => void;
  onCollapsePanels: () => void;
  onClose: () => void;
};

export function QuickReferenceDialog({
  kind,
  root,
  roots,
  value,
  title,
  notes,
  options,
  searchKind,
  context,
  activeChord,
  openPanelsCount,
  onSelectKind,
  onSelectRoot,
  onSelectValue,
  onSelectContextChord,
  onReturnToMatch,
  onJumpToNeck,
  onJumpToTop,
  onCollapsePanels,
  onClose,
}: QuickReferenceDialogProps) {
  const [entered, setEntered] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const panelRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const closeAction = useRef(onClose);
  const restoreOpenerFocus = useRef(true);

  useEffect(() => {
    closeAction.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const panel = panelRef.current;
    const opener = document.activeElement;
    const container = panel?.closest('.quick-ref-root');
    const covered: HTMLElement[] = [];
    for (const child of document.body.children) {
      if (!(child instanceof HTMLElement) || child === container) continue;
      if (child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      covered.push(child);
    }
    closeRef.current?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => setEntered(true));

    function focusable(): HTMLElement[] {
      if (!panel) return [];
      return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (node) => !node.hasAttribute('disabled'),
      );
    }

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAction.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) {
        event.preventDefault();
        return;
      }
      const active = document.activeElement;
      const index = items.findIndex((node) => node === active);
      if (focusTrayTab(items, index, event.shiftKey)) event.preventDefault();
    }

    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
      for (const child of covered) child.removeAttribute('inert');
      if (
        restoreOpenerFocus.current &&
        opener instanceof HTMLElement &&
        opener.isConnected
      ) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  const rootChoices = useMemo(
    () => quickRootOptions(root, roots),
    [root, roots],
  );

  const grouped = useMemo(() => {
    const groups: { label: string; items: MusicChoice[] }[] = [];
    const byLabel = new Map<string, MusicChoice[]>();
    for (const item of options) {
      if (!matchesMusicChoice(item, query, searchKind)) continue;
      const label = item.group ?? '';
      let list = byLabel.get(label);
      if (!list) {
        list = [];
        byLabel.set(label, list);
        groups.push({ label, items: list });
      }
      list.push(item);
    }
    return groups;
  }, [options, query, searchKind]);

  const orderedChoices = useMemo(
    () => grouped.flatMap((group) => group.items),
    [grouped],
  );

  const indexByValue = useMemo(
    () => new Map(orderedChoices.map((choice, index) => [choice.value, index])),
    [orderedChoices],
  );

  const safeActiveIndex =
    activeIndex >= 0 && orderedChoices.length > 0
      ? Math.min(activeIndex, orderedChoices.length - 1)
      : -1;

  const activeOptionId =
    safeActiveIndex >= 0
      ? `quick-ref-opt-${orderedChoices[safeActiveIndex].value}`
      : undefined;

  useEffect(() => {
    if (query) return;
    const list = listRef.current;
    const selectedButton = list?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    scrollOptionIntoList(list, selectedButton ?? null);
  }, [kind, query]);

  useEffect(() => {
    if (!activeOptionId) return;
    const list = listRef.current;
    const target = list?.querySelector<HTMLElement>(
      `#${CSS.escape(activeOptionId)}`,
    );
    scrollOptionIntoList(list, target ?? null);
  }, [activeOptionId]);

  const setListRef = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
  }, []);

  const modal = (
    <div className={`quick-ref-root${entered ? ' is-in' : ''}`}>
      <button
        type="button"
        className="quick-ref-backdrop"
        aria-label="Close quick reference menu"
        tabIndex={-1}
        onClick={() => closeAction.current()}
      />
      <dialog
        id="quick-reference-dialog"
        ref={panelRef}
        className="quick-ref-panel"
        open
        aria-modal="true"
        aria-labelledby="quick-reference-title"
      >
        <div className="quick-ref-head">
          <div className="quick-ref-heading">
            <p className="quick-ref-kicker">Quick reference</p>
            <h2 id="quick-reference-title">
              <span className="quick-ref-root-name">{pretty(root)}</span>{' '}
              <span>{title}</span>
            </h2>
            <div
              className="quick-ref-notes"
              aria-label={kind === 'scales' ? 'Scale notes' : 'Chord tones'}
            >
              {notes.map((note) => (
                <span
                  key={note.degree}
                  className={note.degree === '1' ? 'is-root' : undefined}
                  title={noteDescription(note)}
                >
                  {pretty(readableNoteName(note))}
                  <small>{pretty(note.degree)}</small>
                </span>
              ))}
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="quick-ref-close"
            aria-label="Close quick reference menu"
            onClick={() => closeAction.current()}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="quick-ref-body">
          <fieldset
            className="quick-ref-mode"
            aria-label="Quick reference type"
          >
            <div className="quick-ref-mode-grid">
              <button
                type="button"
                aria-pressed={kind === 'scales'}
                onClick={() => {
                  setQuery('');
                  setActiveIndex(-1);
                  onSelectKind('scales');
                }}
              >
                Scales & modes
              </button>
              <button
                type="button"
                aria-pressed={kind === 'chords'}
                onClick={() => {
                  setQuery('');
                  setActiveIndex(-1);
                  onSelectKind('chords');
                }}
              >
                Chords
              </button>
            </div>
          </fieldset>

          <fieldset className="quick-ref-roots" aria-label="Quick root note">
            <legend className="quick-ref-legend">Root</legend>
            <div className="quick-ref-root-grid">
              {rootChoices.map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  aria-pressed={candidate === root}
                  onClick={() => onSelectRoot(candidate)}
                >
                  {pretty(candidate)}
                </button>
              ))}
            </div>
          </fieldset>

          {kind === 'scales' && context.length > 0 && (
            <fieldset
              className="quick-ref-context"
              aria-label="Progression target chords"
            >
              <legend className="quick-ref-legend">Chord tones</legend>
              <div className="quick-ref-context-row">
                {context.map((chord, index) => (
                  <button
                    key={`${chord.symbol}-${index}`}
                    type="button"
                    aria-pressed={index === activeChord}
                    onClick={() => onSelectContextChord(index)}
                  >
                    {pretty(chord.symbol)}
                  </button>
                ))}
                <button
                  type="button"
                  className="quick-ref-context-back"
                  onClick={() => {
                    restoreOpenerFocus.current = false;
                    onClose();
                    onReturnToMatch();
                  }}
                >
                  <ArrowLeft size={14} aria-hidden="true" /> Match chords
                </button>
              </div>
            </fieldset>
          )}

          <div className="quick-ref-picker">
            <label htmlFor="quick-ref-search" className="quick-ref-legend">
              {kind === 'scales' ? 'Scale or mode' : 'Chord quality'}
            </label>
            <div className="quick-ref-search-wrap">
              <Search size={15} aria-hidden="true" />
              <input
                ref={searchInputRef}
                id="quick-ref-search"
                name="quick-ref-search"
                type="search"
                role="combobox"
                aria-expanded={orderedChoices.length > 0}
                aria-controls={
                  orderedChoices.length > 0
                    ? 'quick-ref-options-list'
                    : undefined
                }
                aria-autocomplete="list"
                aria-activedescendant={activeOptionId}
                value={query}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder={
                  kind === 'scales'
                    ? 'Filter scales, e.g. Aeolian'
                    : 'Filter chords, e.g. m7♭5'
                }
                onChange={(event) => {
                  const nextQuery = event.target.value;
                  setQuery(nextQuery);
                  setActiveIndex(nextQuery.trim() ? 0 : -1);
                }}
                onKeyDown={(event) => {
                  if (!orderedChoices.length) return;
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setActiveIndex((current) => {
                      if (current < 0) {
                        const selectedIdx = indexByValue.get(value) ?? -1;
                        return Math.min(
                          selectedIdx + 1,
                          orderedChoices.length - 1,
                        );
                      }
                      return Math.min(current + 1, orderedChoices.length - 1);
                    });
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActiveIndex((current) => {
                      if (current < 0) {
                        const selectedIdx = indexByValue.get(value) ?? 1;
                        return Math.max(selectedIdx - 1, 0);
                      }
                      return Math.max(current - 1, 0);
                    });
                  } else if (event.key === 'Enter' && safeActiveIndex >= 0) {
                    event.preventDefault();
                    onSelectValue(orderedChoices[safeActiveIndex].value);
                    onClose();
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  className="quick-ref-clear"
                  aria-label="Clear filter"
                  onClick={() => {
                    setQuery('');
                    setActiveIndex(-1);
                    searchInputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
            <p className="sr-only" aria-live="polite">
              {query.trim()
                ? `${orderedChoices.length} matching ${kind === 'scales' ? 'scales' : 'chords'}`
                : ''}
            </p>

            {grouped.length === 0 ? (
              <div className="quick-ref-list">
                <p className="quick-ref-empty">
                  No matching {kind === 'scales' ? 'scales' : 'chords'}. Try
                  another name or clear the filter.
                </p>
              </div>
            ) : (
              <div
                ref={setListRef}
                id="quick-ref-options-list"
                role="listbox"
                tabIndex={-1}
                className="quick-ref-list"
                aria-label={
                  kind === 'scales'
                    ? 'Matching scales and modes'
                    : 'Matching chord qualities'
                }
              >
                {grouped.map((group, groupIndex) => {
                  const groupLabelId = group.label
                    ? `quick-ref-group-${groupIndex}`
                    : undefined;
                  return (
                    <div
                      key={group.label || 'default'}
                      role={groupLabelId ? 'group' : undefined}
                      aria-labelledby={groupLabelId}
                      className="quick-ref-group"
                    >
                      {group.label && (
                        <div
                          id={groupLabelId}
                          role="presentation"
                          className="quick-ref-group-label"
                        >
                          {group.label}
                        </div>
                      )}
                      <div className="quick-ref-options">
                        {group.items.map((choice) => {
                          const flatIndex =
                            indexByValue.get(choice.value) ?? -1;
                          const selected = choice.value === value;
                          const highlighted =
                            safeActiveIndex >= 0 &&
                            flatIndex === safeActiveIndex;
                          const description = musicChoiceDescription(
                            choice,
                            searchKind,
                          );
                          return (
                            <button
                              key={choice.value}
                              id={`quick-ref-opt-${choice.value}`}
                              type="button"
                              role="option"
                              tabIndex={-1}
                              aria-selected={selected}
                              className={`quick-ref-option${highlighted ? ' is-highlighted' : ''}`}
                              onClick={() => {
                                onSelectValue(choice.value);
                                onClose();
                              }}
                            >
                              <span className="quick-ref-option-text">
                                <span>{choice.label}</span>
                                {description && <small>{description}</small>}
                              </span>
                              {selected && (
                                <Check
                                  size={15}
                                  aria-hidden="true"
                                  className="quick-ref-check"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="quick-ref-foot">
          <button
            type="button"
            onClick={() => {
              restoreOpenerFocus.current = false;
              onClose();
              onJumpToNeck();
            }}
          >
            <Compass size={15} aria-hidden="true" /> Neck
          </button>
          <button
            type="button"
            onClick={() => {
              restoreOpenerFocus.current = false;
              onClose();
              onJumpToTop();
            }}
          >
            <ArrowUp size={15} aria-hidden="true" /> Top
          </button>
          {openPanelsCount > 0 && (
            <button
              type="button"
              className="quick-ref-collapse"
              onClick={() => {
                restoreOpenerFocus.current = false;
                onCollapsePanels();
                onClose();
              }}
            >
              <ChevronsDownUp size={15} aria-hidden="true" /> Collapse open (
              {openPanelsCount})
            </button>
          )}
        </div>
      </dialog>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modal, document.body);
}
