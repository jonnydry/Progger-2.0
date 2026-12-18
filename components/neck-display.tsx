'use client';

import { useId } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover';

export type NeckWidthMode = 'close' | 'balanced' | 'wide';

export function NeckDisplay({
  left,
  onLeftChange,
  widthMode,
  onWidthModeChange,
  showWidthMode = false,
}: {
  left: boolean;
  onLeftChange: (left: boolean) => void;
  widthMode?: NeckWidthMode;
  onWidthModeChange?: (mode: NeckWidthMode) => void;
  showWidthMode?: boolean;
}) {
  const leftHandedId = useId();
  return (
    <Popover>
      <PopoverTrigger
        className="neck-display-trigger"
        aria-label="Display"
        title="Neck display"
      >
        <SlidersHorizontal size={17} aria-hidden="true" />
        <span>Display</span>
      </PopoverTrigger>
      <PopoverContent
        className="neck-display-panel"
        side="top"
        align="end"
        sideOffset={12}
      >
        <PopoverTitle>Neck display</PopoverTitle>
        <PopoverDescription>
          Set the neck to match your guitar.
        </PopoverDescription>
        <label className="neck-handedness" htmlFor={leftHandedId}>
          <span>
            Left-handed<small>Mirror the fretboard direction</small>
          </span>
          <input
            id={leftHandedId}
            name="left-handed"
            type="checkbox"
            checked={left}
            onChange={(event) => onLeftChange(event.target.checked)}
          />
        </label>
        {showWidthMode && widthMode && onWidthModeChange && (
          <fieldset className="neck-width-control">
            <legend>View width</legend>
            <div className="neck-width-options">
              {(
                [
                  ['close', 'Close'],
                  ['balanced', 'Balanced'],
                  ['wide', 'Wide'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={widthMode === value}
                  onClick={() => onWidthModeChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        <p className="neck-tuning">
          Standard tuning <span>E A D G B E</span>
        </p>
      </PopoverContent>
    </Popover>
  );
}
