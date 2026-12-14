import { useRef, useState, type PointerEvent, type MouseEvent } from 'react';

type Drag = {
  id: number;
  x: number;
  y: number;
  mode: 'day' | 'week' | 'thumb';
  strip?: HTMLElement;
  horizontal: boolean;
};

export function useDaySwipe(enabled: boolean, step: (days: number) => void) {
  const pointer = useRef<Drag | null>(null);
  const ignoreClick = useRef(false);
  const [preview, setPreview] = useState<number | null>(null);

  function cancel() {
    pointer.current = null;
    setPreview(null);
  }

  function start(e: PointerEvent<HTMLElement>) {
    if (!enabled || !e.isPrimary || e.button !== 0) {
      cancel();
      return;
    }
    ignoreClick.current = false;
    const target = e.target as HTMLElement;
    if (target.closest('.arrows, .segments, .warning')) return;
    const strip = target.closest<HTMLElement>('.strip') ?? undefined;
    const thumb = strip && target.closest('[aria-pressed="true"]');
    pointer.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      horizontal: false,
      mode: thumb ? 'thumb' : strip ? 'week' : 'day',
      strip,
    };
  }

  function move(e: PointerEvent<HTMLElement>) {
    const drag = pointer.current;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = Math.abs(e.clientX - drag.x);
    const dy = Math.abs(e.clientY - drag.y);
    if (!drag.horizontal) {
      if (Math.max(dx, dy) < 9) return;
      if (dx < dy * 1.4) return cancel();
      drag.horizontal = true;
      ignoreClick.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (drag.mode === 'thumb' && drag.strip) setPreview(dayAt(drag.strip, e.clientX));
  }

  function end(e: PointerEvent<HTMLElement>) {
    const drag = pointer.current;
    if (!drag || drag.id !== e.pointerId) return;
    cancel();
    if (!drag.horizontal) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) < Math.abs(dy) * 1.4) return;
    if (drag.mode === 'thumb' && drag.strip) {
      const strip = drag.strip;
      const selected = Array.from(strip.children).findIndex(
        (el) => el.getAttribute('aria-pressed') === 'true',
      );
      const delta = dayAt(strip, e.clientX) - selected;
      if (delta) return step(delta);
      // A swipe outwards from the first or last day still pages the strip.
      if ((selected !== 0 || dx > 0) && (selected !== 6 || dx < 0)) return;
    }
    if (Math.abs(dx) >= 42) step((dx < 0 ? 1 : -1) * (drag.mode === 'day' ? 1 : 7));
  }

  function suppressDragClick(e: MouseEvent<HTMLElement>) {
    if (ignoreClick.current && e.detail !== 0) {
      e.stopPropagation();
      e.preventDefault();
      ignoreClick.current = false;
    }
  }

  return {
    preview,
    handlers: enabled
      ? {
          onPointerDown: start,
          onPointerMove: move,
          onPointerUp: end,
          onPointerCancel: cancel,
          onClickCapture: suppressDragClick,
        }
      : {},
  };
}

function dayAt(strip: HTMLElement, x: number) {
  const { left, width } = strip.getBoundingClientRect();
  return Math.max(0, Math.min(6, Math.floor(((x - left) * 7) / width)));
}
