// YOUS-PRO Studio 5.9: drag anything from the library to the timeline.
//
// Asil: «اريد اي عنصر في المكتبه سواء وسائط او كتابه او انتقالات او
// خطوط او تأثيرات اقدر اسحبها مباشره للتايم لاين». Media and shape
// cards already dragged; the Visual Browser cards were draggable but
// the timeline never accepted their payload. This module is the one
// payload every library surface now emits; main.ts owns the timeline
// drop indicator + placement, Features52 applies browser items.
//
// Drop semantics (main.ts):
//   - create items (media/text/template/shape/motion/vfx/background/
//     particles/emoji/social) land at the drop frame on the drop track
//     (preferred track; placement scans forward for a free slot).
//   - apply items (transition/animation/clip effect/cinematic grade)
//     apply to the clip under the drop point — or to the whole
//     multi-selection when that clip is part of it (bulk, one undo).
//   - font on a text clip applies the font to it (bulk if selected);
//     font on empty timeline creates a text clip in that font.
//   - layout builds the split layout starting at the drop frame.
//   - locked tracks refuse with a clear message; one undo step each.

export const DROP_MIME59 = 'application/x-youspro-drop59';

export type DropSource59 =
  | 'browser' | 'text-preset' | 'template' | 'background-preset'
  | 'font' | 'layout' | 'shape' | 'asset' | 'tiles' | 'montage';

export interface DropPayload59 {
  v: 1;
  source: DropSource59;
  /** Browser item id, preset id, template id, font family, layout id… */
  ref: string;
}

export function encodeDrop59(payload: DropPayload59): string {
  return JSON.stringify(payload);
}

const SOURCES59: readonly string[] = [
  'browser', 'text-preset', 'template', 'background-preset',
  'font', 'layout', 'shape', 'asset', 'tiles', 'montage',
];

export function parseDrop59(raw: string | null | undefined): DropPayload59 | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const p = parsed as Partial<DropPayload59>;
    if (p.v !== 1 || typeof p.ref !== 'string' || !p.ref
      || typeof p.source !== 'string' || !SOURCES59.includes(p.source)) {
      return null;
    }
    return { v: 1, source: p.source as DropSource59, ref: p.ref };
  } catch {
    return null;
  }
}

export type DropAction59 = 'create' | 'apply-clip' | 'font' | 'layout';

/** What dropping this payload does. Browser apply-items are the
 *  transition/animation/effect/cinematic families (id prefixes). */
export function classifyDrop59(payload: DropPayload59): DropAction59 {
  if (payload.source === 'font') return 'font';
  if (payload.source === 'layout' || payload.source === 'tiles') return 'layout';
  if (payload.source === 'browser') {
    const prefix = payload.ref.split(':')[0] ?? '';
    if (['tr51', 'tr52', 'anim51', 'fx51', 'cine52'].includes(prefix)) {
      return 'apply-clip';
    }
  }
  return 'create';
}

/** Make a library card draggable to the timeline with this payload. */
export function makeDraggable59(
  node: HTMLElement, payload: DropPayload59,
): void {
  node.draggable = true;
  node.dataset.drop59 = encodeDrop59(payload);
  if (node.title && !node.title.includes('اسحب')) {
    node.title = `${node.title} — أو اسحبه إلى التايملاين`;
  }
  node.addEventListener('dragstart', (ev) => {
    // A pointer drag already in flight owns this gesture.
    if (libraryPointerDragActive()) {
      ev.preventDefault();
      return;
    }
    ev.dataTransfer?.setData(DROP_MIME59, encodeDrop59(payload));
    ev.dataTransfer?.setData('text/plain', payload.ref);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  });
  makePointerDraggable59(node, payload);
}

// ---------------------------------------------------- pointer-drag fallback
//
// Why: HTML5 drag-and-drop alone proved unreliable for the user
// («اسحب للتايم لاين لا ينتقل», transitions especially). The cards
// are <button> elements wrapping a live-preview <canvas>; native
// drag initiation from the canvas/button varies, HTML5 DnD does not
// exist on touch at all, and the drop target was only the exact
// timeline canvas. This pointer-based drag is the reliable path:
// mouse drags after a small threshold, touch/pen after a long press
// (so library scrolling still works), with a visible ghost; main.ts
// registers the drop handler that shows the timeline indicator and
// applies the payload through the same handleLibraryDrop59 path.
// Native HTML5 drag stays wired for desktop users who prefer it and
// for dropping media into preview tiles.

export type LibraryPointerDropPhase = 'move' | 'up' | 'cancel';
export type LibraryPointerDropHandler = (
  payload: DropPayload59, clientX: number, clientY: number,
  phase: LibraryPointerDropPhase,
) => boolean;

let pointerDropHandler: LibraryPointerDropHandler | null = null;
export function setLibraryPointerDropHandler(
  handler: LibraryPointerDropHandler | null,
): void {
  pointerDropHandler = handler;
}

/** True while a pointer drag is in flight (click suppression). */
let pointerDragActive = false;
export function libraryPointerDragActive(): boolean {
  return pointerDragActive;
}

function dragGhostLabel(node: HTMLElement): string {
  const title = node.querySelector('b')?.textContent?.trim()
    || node.getAttribute('aria-label')?.split('—')[0]?.trim()
    || node.textContent?.trim().slice(0, 40)
    || 'عنصر مكتبة';
  return title;
}

/**
 * Pointer drag for a library card. Returns a detach function.
 * A completed drag suppresses the click that follows pointerup so
 * dropping never also triggers click-to-add.
 */
export function makePointerDraggable59(
  node: HTMLElement, payload: DropPayload59,
): () => void {
  let startX = 0;
  let startY = 0;
  let pointerId: number | null = null;
  let armed = false;
  let dragging = false;
  let longPressTimer = 0;
  let ghost: HTMLDivElement | null = null;

  const cleanup = (): void => {
    if (longPressTimer) window.clearTimeout(longPressTimer);
    longPressTimer = 0;
    ghost?.remove();
    ghost = null;
    pointerId = null;
    armed = false;
    dragging = false;
    pointerDragActive = false;
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onCancel, true);
  };

  const beginDrag = (clientX: number, clientY: number): void => {
    dragging = true;
    pointerDragActive = true;
    ghost = document.createElement('div');
    ghost.className = 'lib-drag-ghost';
    ghost.textContent = dragGhostLabel(node);
    // Position by transform (compositor-only), not left/top layout:
    // the ghost follows every pointermove during a library drag.
    ghost.style.left = '0';
    ghost.style.top = '0';
    ghost.style.transform =
      `translate(${clientX}px, ${clientY}px) translate(-50%, -130%)`;
    document.body.append(ghost);
    pointerDropHandler?.(payload, clientX, clientY, 'move');
  };

  const onMove = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    if (!dragging) {
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (ev.pointerType === 'mouse') {
        if (dist < 8) return;
        beginDrag(ev.clientX, ev.clientY);
      } else {
        // Touch/pen before the long press fires = library scroll.
        if (dist > 10) cleanup();
        return;
      }
    }
    ev.preventDefault();
    if (ghost) {
      ghost.style.transform =
        `translate(${ev.clientX}px, ${ev.clientY}px) translate(-50%, -130%)`;
    }
    pointerDropHandler?.(payload, ev.clientX, ev.clientY, 'move');
  };

  const suppressNextClick = (): void => {
    const suppress = (ev: Event): void => {
      ev.preventDefault();
      ev.stopPropagation();
      window.removeEventListener('click', suppress, true);
    };
    window.addEventListener('click', suppress, true);
    window.setTimeout(
      () => window.removeEventListener('click', suppress, true), 350);
  };

  const onUp = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    const wasDragging = dragging;
    const { clientX, clientY } = ev;
    cleanup();
    if (wasDragging) {
      suppressNextClick();
      pointerDropHandler?.(payload, clientX, clientY, 'up');
    }
  };
  const onCancel = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    const wasDragging = dragging;
    const { clientX, clientY } = ev;
    cleanup();
    if (wasDragging) {
      pointerDropHandler?.(payload, clientX, clientY, 'cancel');
    }
  };

  const onDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    // Inner controls (favourite/preview/apply buttons, inputs) keep
    // their own behaviour; the card itself may be a <button>.
    const target = ev.target as HTMLElement;
    const inner = target.closest('button, input, select, textarea, a');
    if (inner && inner !== node) return;
    startX = ev.clientX;
    startY = ev.clientY;
    pointerId = ev.pointerId;
    armed = true;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    if (ev.pointerType !== 'mouse') {
      longPressTimer = window.setTimeout(() => {
        if (armed && pointerId !== null && !dragging) {
          beginDrag(startX, startY);
        }
      }, 320);
    }
  };

  node.addEventListener('pointerdown', onDown);
  return () => {
    node.removeEventListener('pointerdown', onDown);
    cleanup();
  };
}
