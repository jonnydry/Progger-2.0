'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { MODAL_FOCUSABLE_SELECTOR, focusModalTab } from '@/lib/modal-dialog';

function bodyDirectAncestor(node: HTMLElement | null): HTMLElement | null {
  let current = node;
  while (current && current.parentElement !== document.body) {
    current = current.parentElement;
  }
  return current;
}

export function useModalDialog({
  panelRef,
  initialFocusRef,
  onClose,
  escapeInInputs = true,
}: {
  panelRef: RefObject<HTMLDialogElement | null>;
  initialFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  escapeInInputs?: boolean;
}) {
  const [entered, setEntered] = useState(false);
  const closeAction = useRef(onClose);
  const initialFocus = useRef(initialFocusRef);
  const escapeInInputsRef = useRef(escapeInInputs);
  const restoreOpenerFocus = useRef(true);

  useEffect(() => {
    closeAction.current = onClose;
  }, [onClose]);

  useEffect(() => {
    initialFocus.current = initialFocusRef;
  }, [initialFocusRef]);

  useEffect(() => {
    escapeInInputsRef.current = escapeInInputs;
  }, [escapeInInputs]);

  useEffect(() => {
    const panel = panelRef.current;
    const opener = document.activeElement;
    const container = bodyDirectAncestor(panel);
    const covered: HTMLElement[] = [];
    if (panel && container) {
      for (const child of document.body.children) {
        if (!(child instanceof HTMLElement) || child === container) continue;
        if (child.hasAttribute('inert')) continue;
        child.setAttribute('inert', '');
        covered.push(child);
      }
    }
    initialFocus.current.current?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => setEntered(true));

    function focusable(): HTMLElement[] {
      if (!panel) return [];
      return [
        ...panel.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR),
      ].filter((node) => !node.hasAttribute('disabled'));
    }

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (!escapeInInputsRef.current) {
          const target = event.target;
          if (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement
          ) {
            return;
          }
        }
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
      if (focusModalTab(items, index, event.shiftKey)) event.preventDefault();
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
  }, [panelRef]);

  const suppressOpenerFocus = useCallback(() => {
    restoreOpenerFocus.current = false;
  }, []);

  return { entered, suppressOpenerFocus };
}
