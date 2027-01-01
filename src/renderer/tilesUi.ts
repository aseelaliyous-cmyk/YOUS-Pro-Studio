/**
 * Advanced Tile Composer UI: Inspector section (pinned into the five
 * Inspector tabs), preview overlay (click-select, drag tile, drag shared
 * borders, corner resize, drop media from the library), layout template
 * application and personal templates. Every edit goes through the host's
 * undoable `run` and the validated mutateProject51 path, so tile edits
 * are one undo step each and locked tracks/tiles are enforced in core.
 */
import {
  activeSequence, clipDurationFrames, clipEndFrame, clone,
  defaultTextStyle, findClip, newId,
  type Clip, type EditorState, type Tile, type TileComposer,
  type TileContent,
} from '../core/model.js';
import {
  TILE_TEMPLATE_CATALOG, alignTiles, animateTilesToRects,
  defaultTileContentTransform, distributeTiles, dragTileEdge,
  duplicateTile, equalizeTiles, evaluateTile, hitTestTile, makeTile,
  makeTileComposer, mergeTiles, parseTileTemplate, renumberZ,
  resizeTileRect, retileComposer, serializeTileTemplate, snapTileRect,
  splitTile, staggerTileEntrance, swapTilePositions, tileCountRects,
  tileRectsFromDrawnLines, tileStyleOf, tileTemplateRects,
  type TileAlignMode, type TileAnimPreset, type TileAnimProp,
  type TileDrawLine, type TileEasing, type TileRect,
} from '../core/tiles.js';
import {
  MOTION_CATALOG, defaultMotionStyle,
} from '../core/content51.js';
import {
  addElementClip, mutateProject51,
} from '../core/timeline.js';
import {
  deleteTileTemplate, saveTileTemplate, type Preferences,
} from '../core/preferences.js';
import { EASE_PRESETS61, applyEasePreset61, type EasePreset61Id } from '../core/motion61.js';
import {
  upsertKeyframe, removeKeyframe, type KeyframeTrack,
} from '../core/keyframes.js';
import { checkInput, el, numInput, panelButton, selectInput } from './panelContext.js';
import { DROP_MIME59, parseDrop59 } from './ui59-drop.js';

export interface TilesHost {
  state(): EditorState;
  run(label: string, fn: (s: EditorState) => EditorState, coalesceKey?: string): boolean;
  status(message: string, isError?: boolean): void;
  render(light?: boolean): void;
  setSelection(ids: string[]): void;
  preferences(): Preferences;
  updatePreferences(next: Preferences, message?: string): void;
}

const ANIM_PRESET_LABELS: [TileAnimPreset, string][] = [
  ['none', 'بدون حركة'],
  ['fade', 'تلاشي Fade'],
  ['slide-left', 'دخول من اليسار'],
  ['slide-right', 'دخول من اليمين'],
  ['slide-up', 'دخول من الأعلى'],
  ['slide-down', 'دخول من الأسفل'],
  ['zoom-in', 'تكبير تدريجي'],
  ['zoom-out', 'تصغير تدريجي'],
  ['spin-in', 'دوران مع تكبير'],
  ['drop', 'سقوط من الأعلى'],
  ['bounce', 'ارتداد'],
  ['shake', 'اهتزاز'],
  ['pulse', 'نبض'],
];
const EASING_LABELS: [TileEasing, string][] = [
  ['linear', 'خطي'],
  ['ease-in', 'تسارع'],
  ['ease-out', 'تباطؤ'],
  ['ease-in-out', 'ناعم'],
  ['back', 'تجاوز خفيف'],
  ['bounce', 'ارتداد'],
];

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function colorInput(
  label: string, value: string, onValue: (v: string) => void,
): HTMLElement {
  const wrap = el('div', 'field');
  const input = el('input');
  input.type = 'color';
  input.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => onValue(input.value));
  wrap.append(el('label', undefined, label), input);
  return wrap;
}
function textInput(
  label: string, value: string, onValue: (v: string) => void,
  multiline = false,
): HTMLElement {
  const wrap = el('div', 'field wide');
  const input = multiline ? el('textarea') : el('input');
  if (!multiline) (input as HTMLInputElement).type = 'text';
  input.value = value;
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => onValue(input.value));
  wrap.append(el('label', undefined, label), input);
  return wrap;
}

interface TileDrag {
  clipId: string;
  tileId: string;
  mode: 'move' | 'edge' | 'resize';
  side?: 'left' | 'right' | 'top' | 'bottom';
  startX: number; startY: number;
  startRect: TileRect;
  startTiles: Tile[];
  moved: boolean;
}

export class TilesUi {
  private selectedClipId: string | null = null;
  private selectedTileIds: string[] = [];
  private clipboardTile: Tile | null = null;
  private overlay: HTMLDivElement | null = null;
  private overlayTiles = new Map<string, HTMLDivElement>();
  private drag: TileDrag | null = null;
  private customCount = 9;
  private templateName = '';
  /** Group-transition settings (stagger / swap / layout change). */
  private groupDuration = 24;
  private groupEasing: TileEasing = 'ease-in-out';
  private groupStagger = 4;
  private groupTargetLayout = 'tiles-4-grid';
  private staggerPreset: TileAnimPreset = 'fade';
  private staggerReverse = false;
  /** Free-draw split tool state (lines in frame fractions). */
  private drawMode = false;
  private drawLines: TileDrawLine[] = [];
  private drawCurrent: TileDrawLine | null = null;

  constructor(private host: TilesHost) {}

  // ------------------------------------------------------------ selection
  selectedTiles(clip: Clip): Tile[] {
    if (!clip.tileComposer) return [];
    if (this.selectedClipId !== clip.id) {
      this.selectedClipId = clip.id;
      this.selectedTileIds = clip.tileComposer.tiles[0]
        ? [clip.tileComposer.tiles[0].id] : [];
    }
    const valid = this.selectedTileIds.filter(
      (id) => clip.tileComposer!.tiles.some((t) => t.id === id));
    if (valid.length === 0 && clip.tileComposer.tiles[0]) {
      valid.push(clip.tileComposer.tiles[0].id);
    }
    this.selectedTileIds = valid;
    return clip.tileComposer.tiles.filter((t) => valid.includes(t.id));
  }
  selectTiles(clipId: string, ids: string[]): void {
    this.selectedClipId = clipId;
    this.selectedTileIds = [...ids];
  }
  /** Preview click landed on a tile layer: select that tile (Shift adds). */
  selectTile(clipId: string, tileId: string, additive = false): void {
    if (additive && this.selectedClipId === clipId) {
      this.selectedTileIds = this.selectedTileIds.includes(tileId)
        ? this.selectedTileIds.filter((id) => id !== tileId)
        : [...this.selectedTileIds, tileId];
    } else {
      this.selectedTileIds = [tileId];
    }
    this.selectedClipId = clipId;
  }
  get selection(): { clipId: string | null; tileIds: string[] } {
    return { clipId: this.selectedClipId, tileIds: [...this.selectedTileIds] };
  }

  // ------------------------------------------------------------ mutations
  private mutateComposer(
    clipId: string, label: string,
    fn: (composer: TileComposer, clip: Clip) => void,
    coalesceKey?: string,
  ): boolean {
    return this.host.run(label, (state) => mutateProject51(state, (draft) => {
      const seq = activeSequence(draft);
      const found = findClip(seq, clipId);
      if (!found?.clip.tileComposer) throw new Error('مؤلّف البلاطات غير موجود');
      fn(found.clip.tileComposer, found.clip);
    }), coalesceKey);
  }

  /** Edit selected tiles (bulk); locked tiles are skipped and reported. */
  private editSelected(
    clip: Clip, label: string, fn: (tile: Tile) => void,
    coalesceKey?: string,
  ): boolean {
    const ids = this.selectedTiles(clip).map((t) => t.id);
    let skipped = 0;
    const ok = this.mutateComposer(clip.id, label, (composer) => {
      for (const tile of composer.tiles) {
        if (!ids.includes(tile.id)) continue;
        if (tile.locked) { skipped++; continue; }
        fn(tile);
      }
    }, coalesceKey);
    if (ok && skipped > 0) {
      this.host.status(`تخطّيت ${skipped} بلاطة مقفلة`, true);
    }
    return ok;
  }

  // ------------------------------------------------------- create / apply
  private fillContents(rects: TileRect[]): Tile[] {
    const state = this.host.state();
    const visual = state.project.mediaPool.filter(
      (a) => (a.kind === 'video' || a.kind === 'image') && a.state === 'online');
    return rects.map((rect, i) => {
      const asset = visual[i % Math.max(1, visual.length)];
      const content: TileContent = asset
        ? {
          type: 'media', mediaId: asset.id, sourceInFrames: 0, speed: 1,
          muted: i !== 0, gainDb: 0, pan: 0, loop: false,
          transform: defaultTileContentTransform(),
        }
        : { type: 'empty' };
      return makeTile(newId(), `بلاطة ${i + 1}`, rect, i, content);
    });
  }

  /**
   * Apply a layout: retile the selected composer preserving contents by
   * order, or create a new composer clip at the playhead filled with
   * library media (first tile audible, the rest muted until enabled).
   */
  applyRects(rects: TileRect[], label: string, templateId?: string,
    at?: { frame: number; trackId?: string }): void {
    const state = this.host.state();
    const seq = activeSequence(state);
    const selectedId = state.session.selection[0];
    const found = selectedId ? findClip(seq, selectedId) : undefined;
    if (found?.clip.kind === 'tiles' && found.clip.tileComposer) {
      let dropped = 0;
      const ok = this.mutateComposer(found.clip.id, label, (composer) => {
        const result = retileComposer(composer, rects, newId, templateId);
        dropped = result.dropped;
        composer.tiles = result.composer.tiles;
        if (templateId) composer.templateId = templateId;
      });
      if (ok) {
        const now = findClip(activeSequence(this.host.state()), found.clip.id);
        this.selectedTileIds = now?.clip.tileComposer?.tiles[0]
          ? [now.clip.tileComposer.tiles[0].id] : [];
        this.host.status(dropped > 0
          ? `${label} — حُذف محتوى ${dropped} بلاطة زائدة عن التخطيط الجديد`
          : `${label} — حُفظ محتوى البلاطات بالترتيب`);
        this.host.render();
      }
      return;
    }
    const fps = seq.fps.num / seq.fps.den;
    const duration = Math.round(5 * fps);
    const composer = makeTileComposer(this.fillContents(rects), templateId);
    let clipId = '';
    const ok = this.host.run(label, (s) => {
      const result = addElementClip(s, {
        kind: 'tiles', name: label.replace(/^تقسيم بلاطات: /, 'بلاطات: '),
        sourceIn: 0, sourceOut: duration, tileComposer: composer,
        atFrame: at?.frame ?? s.session.playheadFrame,
        ...(at?.trackId ? { preferredTrackId: at.trackId } : {}),
      });
      clipId = result.clipId;
      return result.state;
    });
    if (ok && clipId) {
      this.host.setSelection([clipId]);
      const now = findClip(activeSequence(this.host.state()), clipId);
      this.selectedClipId = clipId;
      this.selectedTileIds = now?.clip.tileComposer?.tiles[0]
        ? [now.clip.tileComposer.tiles[0].id] : [];
      this.host.status(`${label} — انقر بلاطة في المعاينة أو الخصائص لتحريرها`);
      this.host.render();
    }
  }

  applyTemplate(templateId: string,
    at?: { frame: number; trackId?: string }): void {
    const entry = TILE_TEMPLATE_CATALOG.find((t) => t.id === templateId);
    try {
      this.applyRects(tileTemplateRects(templateId),
        `تقسيم بلاطات: ${entry?.nameAr ?? templateId}`, templateId, at);
    } catch (e) {
      this.host.status(errText(e), true);
    }
  }

  applyCount(count: number,
    at?: { frame: number; trackId?: string }): void {
    try {
      this.applyRects(tileCountRects(count),
        `تقسيم بلاطات: ${count} بلاطة مخصصة`, `tiles-count-${count}`, at);
    } catch (e) {
      this.host.status(errText(e), true);
    }
  }

  applyPersonalTemplate(name: string,
    at?: { frame: number; trackId?: string }): void {
    const template = this.host.preferences().tileTemplates
      .find((t) => t.name === name);
    if (!template) {
      this.host.status('قالب البلاطات الشخصي غير موجود', true);
      return;
    }
    const state = this.host.state();
    const seq = activeSequence(state);
    const poolIds = new Set(state.project.mediaPool.map((a) => a.id));
    const composer = clone(template.composer);
    let missing = 0;
    for (const tile of composer.tiles) {
      tile.id = newId();
      if (tile.content.type === 'media' && !poolIds.has(tile.content.mediaId)) {
        tile.content = { type: 'empty' };
        missing++;
      }
    }
    const selectedId = state.session.selection[0];
    const found = selectedId ? findClip(seq, selectedId) : undefined;
    if (found?.clip.kind === 'tiles') {
      const ok = this.mutateComposer(found.clip.id,
        `قالب بلاطات شخصي: ${name}`, (target) => {
          target.tiles = composer.tiles;
          target.gap = composer.gap;
          target.backgroundColor = composer.backgroundColor;
          target.backgroundOpacity = composer.backgroundOpacity;
          target.style = composer.style;
          target.templateId = `personal:${name}`;
        });
      if (ok && missing > 0) {
        this.host.status(`طُبّق القالب — ${missing} بلاطة وسائطها غير موجودة في هذا المشروع فصارت فارغة`, true);
      }
      return;
    }
    const fps = seq.fps.num / seq.fps.den;
    let clipId = '';
    const ok = this.host.run(`قالب بلاطات شخصي: ${name}`, (s) => {
      const result = addElementClip(s, {
        kind: 'tiles', name: `بلاطات: ${name}`,
        sourceIn: 0, sourceOut: Math.round(5 * fps),
        tileComposer: composer,
        atFrame: at?.frame ?? s.session.playheadFrame,
        ...(at?.trackId ? { preferredTrackId: at.trackId } : {}),
      });
      clipId = result.clipId;
      return result.state;
    });
    if (ok && clipId) {
      this.host.setSelection([clipId]);
      this.host.render();
      if (missing > 0) {
        this.host.status(`${missing} بلاطة وسائطها غير موجودة في هذا المشروع فصارت فارغة`, true);
      }
    }
  }

  // ------------------------------------------------------------ inspector
  inspectorSection(clip: Clip): HTMLElement | null {
    if (clip.kind !== 'tiles' || !clip.tileComposer) return null;
    const composer = clip.tileComposer;
    const selected = this.selectedTiles(clip);
    const first = selected[0]!;
    const state = this.host.state();
    const seq = activeSequence(state);
    const localFrame = Math.min(clipDurationFrames(clip) - 1,
      Math.max(0, state.session.playheadFrame - clip.startFrame));
    const root = el('section', 'feature-section tiles-section');
    const unit = (
      tab: string, group: string, title: string, children: HTMLElement[],
    ): void => {
      const wrap = el('div', 'insp60-unit tiles-unit');
      wrap.dataset.tab60 = tab;
      wrap.dataset.group60 = group;
      wrap.append(el('h4', 'tiles-unit-title', title));
      const grid = el('div', 'field-grid');
      grid.append(...children);
      wrap.append(grid);
      root.append(wrap);
    };
    const actions = (buttons: HTMLButtonElement[]): HTMLElement => {
      const row = el('div', 'panel-actions tiles-actions');
      row.append(...buttons);
      return row;
    };
    const pct = (v: number): number => Math.round(v * 1000) / 10;

    // ---- basic: layout templates + gap + composer background
    const layoutChildren: HTMLElement[] = [
      selectInput('قالب التقسيم', composer.templateId ?? 'tiles-4-grid',
        TILE_TEMPLATE_CATALOG.map((t): [string, string] =>
          [t.id, `${t.nameAr} (${t.cellCount})`]),
        (v) => this.applyTemplate(v)),
      numInput('عدد مخصص 1–25', this.customCount, '1', (v) => {
        this.customCount = Math.max(1, Math.min(25, Math.round(v)));
        this.applyCount(this.customCount);
      }),
      numInput('المسافة بين البلاطات ٪', pct(composer.gap), '0.1', (v) =>
        this.mutateComposer(clip.id, 'مسافة البلاطات', (c) => {
          c.gap = Math.max(0, Math.min(0.1, v / 100));
        }, `tiles-gap:${clip.id}`)),
      colorInput('لون الخلفية خلف البلاطات', composer.backgroundColor, (v) =>
        this.mutateComposer(clip.id, 'خلفية البلاطات', (c) => {
          c.backgroundColor = v;
        }, `tiles-bg:${clip.id}`)),
      numInput('شفافية الخلفية 0–1', composer.backgroundOpacity, '0.05', (v) =>
        this.mutateComposer(clip.id, 'شفافية خلفية البلاطات', (c) => {
          c.backgroundOpacity = Math.max(0, Math.min(1, v));
        }, `tiles-bgop:${clip.id}`)),
    ];
    layoutChildren.push(actions([
      panelButton('رسم تقسيم حر على المعاينة',
        'ارسم خطوط تقسيم بالماوس على المعاينة ثم أكّد لإنشاء البلاطات من المناطق',
        () => this.startDrawSplit(clip)),
    ]));
    unit('basic', 'transform', 'تقسيم البلاطات', layoutChildren);

    // ---- motion: group transitions (stagger / swap / layout change)
    const groupChildren: HTMLElement[] = [
      numInput('مدة الانتقال الجماعي (إطار)', this.groupDuration, '1',
        (v) => { this.groupDuration = Math.max(1, Math.min(600, Math.round(v))); }),
      selectInput('تخفيف الانتقال الجماعي', this.groupEasing,
        EASING_LABELS.map(([v, l]): [string, string] => [v, l]),
        (v) => { this.groupEasing = v as TileEasing; }),
      numInput('تدرج الانتقال الجماعي (إطار/بلاطة)', this.groupStagger, '1',
        (v) => { this.groupStagger = Math.max(0, Math.min(120, Math.round(v))); }),
      selectInput('حركة الدخول الجماعي المتدرج', this.staggerPreset,
        ANIM_PRESET_LABELS.filter(([v]) => v !== 'none')
          .map(([v, l]): [string, string] => [v, l]),
        (v) => { this.staggerPreset = v as TileAnimPreset; }),
      checkInput('دخول متدرج بترتيب عكسي', this.staggerReverse,
        (v) => { this.staggerReverse = v; }),
      selectInput('تخطيط الانتقال الجماعي', this.groupTargetLayout,
        TILE_TEMPLATE_CATALOG.map((t): [string, string] =>
          [t.id, `${t.nameAr} (${t.cellCount})`]),
        (v) => { this.groupTargetLayout = v; }),
    ];
    groupChildren.push(actions([
      panelButton('دخول جماعي متدرج',
        'نفس حركة الدخول لكل البلاطات بتأخير متزايد حسب الترتيب',
        () => this.applyStaggerEntrance(clip, localFrame)),
      panelButton('تبديل مواقع المحددة',
        'تدوير مواقع البلاطات المحددة (اثنتان = تبديل) بحركة ناعمة عند المؤشر',
        () => this.applySwapPositions(clip, localFrame, true)),
      panelButton('تبديل مواقع الكل',
        'تدوير مواقع كل البلاطات بحركة ناعمة عند المؤشر',
        () => this.applySwapPositions(clip, localFrame, false)),
      panelButton('انتقال جماعي للتخطيط',
        'تحريك كل البلاطات من أماكنها الحالية إلى التخطيط المختار عند المؤشر',
        () => this.applyLayoutTransition(clip, localFrame)),
    ]));
    unit('motion', 'animation', 'انتقالات البلاطات الجماعية', groupChildren);

    // ---- basic: tile picker + geometry (bulk-aware)
    const picker = el('div', 'tiles-picker');
    for (const tile of [...composer.tiles].sort((a, b) => a.z - b.z)) {
      const btn = panelButton(
        `${tile.name}${tile.locked ? ' 🔒' : ''}${tile.hidden ? ' (مخفية)' : ''}`,
        'تحديد البلاطة — Shift للتحديد المتعدد',
        () => undefined);
      btn.classList.toggle('tiles-picked',
        this.selectedTileIds.includes(tile.id));
      btn.setAttribute('aria-pressed',
        String(this.selectedTileIds.includes(tile.id)));
      btn.addEventListener('click', (ev) => {
        if (ev.shiftKey) {
          const ids = this.selectedTileIds.includes(tile.id)
            ? this.selectedTileIds.filter((id) => id !== tile.id)
            : [...this.selectedTileIds, tile.id];
          this.selectedTileIds = ids.length ? ids : [tile.id];
        } else {
          this.selectedTileIds = [tile.id];
        }
        this.host.render();
      });
      picker.append(btn);
    }
    const geoChildren: HTMLElement[] = [picker];
    geoChildren.push(
      textInput('اسم البلاطة', first.name, (v) => {
        if (v.trim()) {
          this.editSelected(clip, 'تسمية البلاطة', (t) => { t.name = v; },
            `tile-name:${first.id}`);
        }
      }),
      numInput('موضع X ٪', pct(first.rect.x), '0.5', (v) => {
        const delta = v / 100 - first.rect.x;
        this.editSelected(clip, 'موضع البلاطة X', (t) => { t.rect.x += delta; });
      }),
      numInput('موضع Y ٪', pct(first.rect.y), '0.5', (v) => {
        const delta = v / 100 - first.rect.y;
        this.editSelected(clip, 'موضع البلاطة Y', (t) => { t.rect.y += delta; });
      }),
      numInput('العرض ٪', pct(first.rect.w), '0.5', (v) =>
        this.editSelected(clip, 'عرض البلاطة', (t) => {
          t.rect.w = Math.max(0.02, v / 100);
        })),
      numInput('الارتفاع ٪', pct(first.rect.h), '0.5', (v) =>
        this.editSelected(clip, 'ارتفاع البلاطة', (t) => {
          t.rect.h = Math.max(0.02, v / 100);
        })),
      numInput('مقياس البلاطة', first.scale, '0.05', (v) =>
        this.editSelected(clip, 'مقياس البلاطة', (t) => {
          t.scale = Math.max(0.01, Math.min(20, v));
        })),
      numInput('دوران البلاطة °', first.rotationDeg, '1', (v) =>
        this.editSelected(clip, 'دوران البلاطة', (t) => {
          t.rotationDeg = v;
        })),
      numInput('شفافية البلاطة 0–1', first.opacity, '0.05', (v) =>
        this.editSelected(clip, 'شفافية البلاطة', (t) => {
          t.opacity = Math.max(0, Math.min(1, v));
        })),
      checkInput('قفل البلاطة', first.locked, (v) => {
        const ids = selected.map((t) => t.id);
        this.mutateComposer(clip.id, v ? 'قفل البلاطة' : 'فتح قفل البلاطة',
          (c) => {
            for (const t of c.tiles) if (ids.includes(t.id)) t.locked = v;
          });
      }),
      checkInput('إخفاء البلاطة مؤقتاً', first.hidden, (v) =>
        this.editSelected(clip, v ? 'إخفاء البلاطة' : 'إظهار البلاطة',
          (t) => { t.hidden = v; })),
    );
    const opButtons: HTMLButtonElement[] = [
      panelButton('تقسيم عمودي', 'تقسيم البلاطة المحددة إلى اثنتين جنباً إلى جنب',
        () => this.splitSelected(clip, 'vertical')),
      panelButton('تقسيم أفقي', 'تقسيم البلاطة المحددة إلى اثنتين فوق وتحت',
        () => this.splitSelected(clip, 'horizontal')),
      panelButton('دمج المحددتين', 'دمج بلاطتين متجاورتين محددتين في واحدة',
        () => this.mergeSelected(clip)),
      panelButton('تكرار البلاطة', 'نسخة من البلاطة بمحتواها وإعداداتها',
        () => this.duplicateSelected(clip)),
      panelButton('حذف البلاطة', 'حذف البلاطات المحددة من المؤلّف',
        () => this.deleteSelected(clip)),
      panelButton('نسخ البلاطة', 'نسخ البلاطة المحددة للصقها في مؤلّف آخر',
        () => {
          this.clipboardTile = clone(first);
          this.host.status(`نُسخت البلاطة «${first.name}»`);
        }),
      panelButton('لصق بلاطة', 'لصق البلاطة المنسوخة هنا',
        () => this.pasteTile(clip)),
      panelButton('للأمام', 'رفع البلاطة فوق جاراتها (ترتيب الطبقات)',
        () => this.reorderSelected(clip, 1)),
      panelButton('للخلف', 'إنزال البلاطة تحت جاراتها (ترتيب الطبقات)',
        () => this.reorderSelected(clip, -1)),
    ];
    geoChildren.push(actions(opButtons));
    const alignModes: [TileAlignMode, string][] = [
      ['left', 'محاذاة يسار'], ['center-x', 'توسيط أفقي'], ['right', 'محاذاة يمين'],
      ['top', 'محاذاة أعلى'], ['center-y', 'توسيط عمودي'], ['bottom', 'محاذاة أسفل'],
    ];
    geoChildren.push(actions([
      ...alignModes.map(([mode, label]) => panelButton(label,
        'محاذاة البلاطات المحددة تلقائياً', () => {
          try {
            const ids = selected.map((t) => t.id);
            this.mutateComposer(clip.id, label, (c) => {
              c.tiles = alignTiles(c.tiles, ids, mode);
            });
          } catch (e) { this.host.status(errText(e), true); }
        })),
      panelButton('توزيع أفقي متساوٍ', 'مسافات متساوية بين المحددة أفقياً', () => {
        try {
          const ids = selected.map((t) => t.id);
          this.mutateComposer(clip.id, 'توزيع البلاطات أفقياً', (c) => {
            c.tiles = distributeTiles(c.tiles, ids, 'x');
          });
        } catch (e) { this.host.status(errText(e), true); }
      }),
      panelButton('توزيع عمودي متساوٍ', 'مسافات متساوية بين المحددة عمودياً', () => {
        try {
          const ids = selected.map((t) => t.id);
          this.mutateComposer(clip.id, 'توزيع البلاطات عمودياً', (c) => {
            c.tiles = distributeTiles(c.tiles, ids, 'y');
          });
        } catch (e) { this.host.status(errText(e), true); }
      }),
      panelButton('تسوية الحجم', 'جعل المحددة بنفس العرض والارتفاع', () => {
        try {
          const ids = selected.map((t) => t.id);
          this.mutateComposer(clip.id, 'تسوية حجم البلاطات', (c) => {
            c.tiles = equalizeTiles(c.tiles, ids);
          });
        } catch (e) { this.host.status(errText(e), true); }
      }),
    ]));
    unit('basic', 'transform',
      `البلاطة المحددة (${selected.length} من ${composer.tiles.length})`,
      geoChildren);

    // ---- basic/advanced: content
    unit('basic', 'identity', 'محتوى البلاطة',
      this.contentChildren(clip, first, selected));

    // ---- appearance: global + per-tile style
    unit('appearance', 'style', 'إطارات وظلال كل البلاطات',
      this.styleChildren(clip, null));
    unit('appearance', 'style', 'إطار وظل البلاطة المحددة',
      this.styleChildren(clip, first));

    // ---- motion: animation presets + keyframes
    unit('motion', 'animation', 'تحريك البلاطة',
      this.animationChildren(clip, first, selected, localFrame));
    unit('motion', 'keyframes', 'كي فريم البلاطة',
      this.keyframeChildren(clip, first, localFrame));

    // ---- advanced: personal templates + export/import
    unit('advanced', 'technical', 'قوالب بلاطات شخصية',
      this.templateChildren(clip));
    void seq;
    return root;
  }


  // ------------------------------------------ group transitions + draw
  private groupOptions(localFrame: number): {
    startFrame: number; durationFrames: number;
    easing: TileEasing; staggerFrames: number;
  } {
    return {
      startFrame: Math.max(0, localFrame),
      durationFrames: this.groupDuration,
      easing: this.groupEasing,
      staggerFrames: this.groupStagger,
    };
  }

  applyStaggerEntrance(clip: Clip, localFrame: number): void {
    let skipped = 0;
    const ok = this.mutateComposer(clip.id, 'دخول جماعي متدرج للبلاطات',
      (composer) => {
        const result = staggerTileEntrance(composer.tiles, {
          preset: this.staggerPreset,
          durationFrames: this.groupDuration,
          easing: this.groupEasing,
          staggerFrames: this.groupStagger,
          startFrame: Math.max(0, localFrame),
          reverseOrder: this.staggerReverse,
        });
        composer.tiles = result.tiles;
        skipped = result.skippedLocked;
      });
    if (ok) {
      this.host.status('طُبق الدخول الجماعي المتدرج على البلاطات'
        + (skipped ? ` · تخطّيت ${skipped} مقفلة` : ''));
      this.host.render();
    }
  }

  applySwapPositions(clip: Clip, localFrame: number, selectedOnly: boolean): void {
    const ids = selectedOnly
      ? this.selectedTiles(clip).map((t) => t.id)
      : (clip.tileComposer?.tiles.map((t) => t.id) ?? []);
    if (ids.length < 2) {
      this.host.status(
        'حدّد بلاطتين على الأقل لتبديل المواقع (Shift للتحديد المتعدد)', true);
      return;
    }
    try {
      let skipped = 0;
      const ok = this.mutateComposer(clip.id, 'تبديل مواقع البلاطات',
        (composer) => {
          const result = swapTilePositions(
            composer.tiles, ids, this.groupOptions(localFrame));
          composer.tiles = result.tiles;
          skipped = result.skippedLocked;
        });
      if (ok) {
        this.host.status(`بُدّلت مواقع ${ids.length} بلاطة بحركة جماعية`
          + (skipped ? ` · تخطّيت ${skipped} مقفلة` : ''));
        this.host.render();
      }
    } catch (e) {
      this.host.status(errText(e), true);
    }
  }

  applyLayoutTransition(clip: Clip, localFrame: number): void {
    try {
      const rects = tileTemplateRects(this.groupTargetLayout);
      let dropped = 0;
      let skipped = 0;
      const ok = this.mutateComposer(clip.id, 'انتقال جماعي لتخطيط بلاطات',
        (composer) => {
          const fromRects = new Map(
            [...composer.tiles].sort((a, b) => a.z - b.z)
              .map((t) => [t.id, { ...t.rect }]));
          const retiled = retileComposer(
            composer, rects, newId, this.groupTargetLayout);
          dropped = retiled.dropped;
          composer.tiles = retiled.composer.tiles;
          composer.templateId = this.groupTargetLayout;
          const targets = new Map<string, TileRect>();
          for (const tile of composer.tiles) {
            targets.set(tile.id, { ...tile.rect });
            const from = fromRects.get(tile.id);
            // Existing tiles start from where they were; brand-new
            // tiles start collapsed at their target centre.
            tile.rect = from ?? {
              x: tile.rect.x + tile.rect.w / 2,
              y: tile.rect.y + tile.rect.h / 2,
              w: 0.02, h: 0.02,
            };
          }
          const result = animateTilesToRects(
            composer.tiles, targets, this.groupOptions(localFrame));
          composer.tiles = result.tiles;
          skipped = result.skippedLocked;
        });
      if (ok) {
        this.host.status('انتقلت البلاطات جماعياً إلى التخطيط الجديد'
          + (dropped ? ` · حُذف محتوى ${dropped} بلاطة زائدة` : '')
          + (skipped ? ` · تخطّيت ${skipped} مقفلة` : ''));
        this.host.render();
      }
    } catch (e) {
      this.host.status(errText(e), true);
    }
  }

  /** Enter free-draw split mode on the preview overlay. */
  startDrawSplit(clip: Clip): void {
    this.selectedClipId = clip.id;
    this.drawMode = true;
    this.drawLines = [];
    this.drawCurrent = null;
    this.host.status(
      'رسم تقسيم حر: اسحب خطوطاً على المعاينة، ثم «تأكيد التقسيم» أو Esc للإلغاء');
    this.host.render();
  }

  get drawingSplit(): boolean { return this.drawMode; }

  private cancelDrawSplit(): void {
    this.drawMode = false;
    this.drawLines = [];
    this.drawCurrent = null;
    this.host.status('أُلغي رسم التقسيم الحر');
    this.host.render();
  }

  private confirmDrawSplit(): void {
    const clip = this.activeComposerClip();
    if (!clip?.tileComposer) { this.cancelDrawSplit(); return; }
    if (this.drawLines.length === 0) {
      this.host.status('ارسم خطاً واحداً على الأقل قبل التأكيد', true);
      return;
    }
    const { rects, applied, ignored } = tileRectsFromDrawnLines(this.drawLines);
    if (applied === 0 || rects.length < 2) {
      this.host.status(
        'الخطوط لم تقسم الإطار — ارسم خطاً يعبر منطقة من طرف لآخر تقريباً', true);
      return;
    }
    this.drawMode = false;
    const lines = this.drawLines;
    this.drawLines = [];
    this.drawCurrent = null;
    let dropped = 0;
    const ok = this.mutateComposer(clip.id, 'تقسيم حر مرسوم', (composer) => {
      const result = retileComposer(composer, rects, newId, 'tiles-free-draw');
      dropped = result.dropped;
      composer.tiles = result.composer.tiles;
      composer.templateId = 'tiles-free-draw';
    });
    if (ok) {
      const now = this.activeComposerClip();
      this.selectedTileIds = now?.tileComposer?.tiles[0]
        ? [now.tileComposer.tiles[0].id] : [];
      this.host.status(
        `أُنشئت ${rects.length} بلاطة من ${lines.length} خط مرسوم`
        + (ignored ? ` · تجاهلت ${ignored} خطاً لا يقسم منطقة` : '')
        + (dropped ? ` · حُذف محتوى ${dropped} بلاطة زائدة` : ''));
      this.host.render();
    }
  }

  private splitSelected(clip: Clip, axis: 'vertical' | 'horizontal'): void {
    const selected = this.selectedTiles(clip);
    try {
      let newIdCreated = '';
      const ok = this.mutateComposer(clip.id,
        axis === 'vertical' ? 'تقسيم بلاطة عمودياً' : 'تقسيم بلاطة أفقياً',
        (composer) => {
          for (const tile of selected) {
            composer.tiles = splitTile(composer.tiles, tile.id, axis, () => {
              newIdCreated = newId();
              return newIdCreated;
            });
          }
        });
      if (ok && newIdCreated) this.selectedTileIds = [newIdCreated];
    } catch (e) { this.host.status(errText(e), true); }
  }
  private mergeSelected(clip: Clip): void {
    const selected = this.selectedTiles(clip);
    if (selected.length !== 2) {
      this.host.status('حدّد بلاطتين متجاورتين بالضبط للدمج (Shift للتحديد المتعدد)', true);
      return;
    }
    try {
      this.mutateComposer(clip.id, 'دمج بلاطتين', (composer) => {
        composer.tiles = mergeTiles(
          composer.tiles, selected[0]!.id, selected[1]!.id);
      });
      this.selectedTileIds = [selected[0]!.id];
    } catch (e) { this.host.status(errText(e), true); }
  }
  private duplicateSelected(clip: Clip): void {
    const selected = this.selectedTiles(clip);
    try {
      let created = '';
      const ok = this.mutateComposer(clip.id, 'تكرار بلاطة', (composer) => {
        for (const tile of selected) {
          const result = duplicateTile(composer.tiles, tile.id, newId);
          composer.tiles = result.tiles;
          created = result.newId;
        }
      });
      if (ok && created) this.selectedTileIds = [created];
    } catch (e) { this.host.status(errText(e), true); }
  }
  private deleteSelected(clip: Clip): void {
    const selected = this.selectedTiles(clip);
    if (selected.length >= (clip.tileComposer?.tiles.length ?? 0)) {
      this.host.status('لا يمكن حذف كل البلاطات — احذف مقطع المؤلّف نفسه من التايملاين', true);
      return;
    }
    const ids = selected.map((t) => t.id);
    const ok = this.mutateComposer(clip.id, 'حذف بلاطة', (composer) => {
      const locked = composer.tiles.filter(
        (t) => ids.includes(t.id) && t.locked);
      if (locked.length) {
        throw new Error(`البلاطة «${locked[0]!.name}» مقفلة — افتح قفلها أولاً`);
      }
      composer.tiles = renumberZ(
        composer.tiles.filter((t) => !ids.includes(t.id)));
    });
    if (ok) this.selectedTileIds = [];
  }
  private pasteTile(clip: Clip): void {
    if (!this.clipboardTile) {
      this.host.status('لا بلاطة منسوخة بعد', true);
      return;
    }
    const state = this.host.state();
    const poolIds = new Set(state.project.mediaPool.map((a) => a.id));
    const pasted = clone(this.clipboardTile);
    pasted.id = newId();
    pasted.locked = false;
    if (pasted.content.type === 'media'
      && !poolIds.has(pasted.content.mediaId)) {
      pasted.content = { type: 'empty' };
      this.host.status('وسائط البلاطة المنسوخة غير موجودة في هذا المشروع فصارت فارغة', true);
    }
    const ok = this.mutateComposer(clip.id, 'لصق بلاطة', (composer) => {
      pasted.z = Math.max(...composer.tiles.map((t) => t.z)) + 1;
      composer.tiles = renumberZ([...composer.tiles, pasted]);
    });
    if (ok) this.selectedTileIds = [pasted.id];
  }
  private reorderSelected(clip: Clip, delta: number): void {
    const ids = this.selectedTiles(clip).map((t) => t.id);
    this.mutateComposer(clip.id,
      delta > 0 ? 'تقديم البلاطة' : 'تأخير البلاطة', (composer) => {
        for (const tile of composer.tiles) {
          if (ids.includes(tile.id)) tile.z += delta * 1.5;
        }
        composer.tiles = renumberZ(composer.tiles);
      });
  }

  private contentChildren(clip: Clip, first: Tile, selected: Tile[]): HTMLElement[] {
    const state = this.host.state();
    const children: HTMLElement[] = [];
    const setContent = (label: string, content: TileContent): void => {
      this.editSelected(clip, label, (t) => { t.content = clone(content); });
    };
    children.push(selectInput('نوع المحتوى', first.content.type, [
      ['empty', 'فارغة'],
      ['media', 'فيديو / صورة'],
      ['text', 'نص'],
      ['color', 'لون خلفية'],
      ['motion', 'محتوى متحرك'],
      ['background', 'خلفية متدرجة'],
    ], (v) => {
      const visual = state.project.mediaPool.find(
        (a) => (a.kind === 'video' || a.kind === 'image') && a.state === 'online');
      switch (v) {
        case 'empty': setContent('إفراغ محتوى البلاطة', { type: 'empty' }); break;
        case 'media':
          if (!visual) {
            this.host.status('استورد فيديو أو صورة أولاً، أو اسحبه من المكتبة إلى البلاطة', true);
            this.host.render();
            return;
          }
          setContent('محتوى بلاطة وسائط', {
            type: 'media', mediaId: visual.id, sourceInFrames: 0, speed: 1,
            muted: false, gainDb: 0, pan: 0, loop: false,
            transform: defaultTileContentTransform(),
          });
          break;
        case 'text':
          setContent('محتوى بلاطة نص', {
            type: 'text', text: 'نص البلاطة',
            textStyle: { ...defaultTextStyle(), fontSize: 64 },
            transform: defaultTileContentTransform(),
          });
          break;
        case 'color':
          setContent('محتوى بلاطة لون', { type: 'color', color: '#2563eb' });
          break;
        case 'motion': {
          const entry = MOTION_CATALOG[0]!;
          setContent('محتوى بلاطة متحرك', {
            type: 'motion', motion: defaultMotionStyle(entry.kind),
            transform: defaultTileContentTransform(),
          });
          break;
        }
        case 'background':
          setContent('محتوى بلاطة خلفية', {
            type: 'background',
            background: {
              type: 'gradient', color1: '#0f172a', color2: '#2563eb', angle: 45,
            },
            transform: defaultTileContentTransform(),
          });
          break;
        default: break;
      }
    }));
    const content = first.content;
    if (content.type === 'media') {
      const assets = state.project.mediaPool.filter((a) => a.state === 'online');
      children.push(
        selectInput('الوسيط داخل البلاطة', content.mediaId,
          assets.map((a): [string, string] => [a.id, a.name]),
          (v) => this.editSelected(clip, 'استبدال محتوى البلاطة', (t) => {
            if (t.content.type === 'media') t.content.mediaId = v;
            else {
              t.content = {
                type: 'media', mediaId: v, sourceInFrames: 0, speed: 1,
                muted: false, gainDb: 0, pan: 0, loop: false,
                transform: defaultTileContentTransform(),
              };
            }
          })),
        numInput('نقطة بداية الفيديو (إطار)', content.sourceInFrames, '1', (v) =>
          this.editSelected(clip, 'بداية فيديو البلاطة', (t) => {
            if (t.content.type === 'media') {
              t.content.sourceInFrames = Math.max(0, Math.round(v));
            }
          })),
        numInput('سرعة فيديو البلاطة ×', content.speed, '0.05', (v) =>
          this.editSelected(clip, 'سرعة فيديو البلاطة', (t) => {
            if (t.content.type === 'media') {
              t.content.speed = Math.max(0.05, Math.min(20, v));
            }
          })),
        checkInput('كتم صوت البلاطة', content.muted, (v) =>
          this.editSelected(clip, v ? 'كتم بلاطة' : 'تفعيل صوت بلاطة', (t) => {
            if (t.content.type === 'media') t.content.muted = v;
          })),
        numInput('كسب صوت البلاطة dB', content.gainDb, '0.5', (v) =>
          this.editSelected(clip, 'كسب بلاطة', (t) => {
            if (t.content.type === 'media') t.content.gainDb = v;
          })),
        numInput('توازن صوت البلاطة', content.pan, '0.05', (v) =>
          this.editSelected(clip, 'توازن بلاطة', (t) => {
            if (t.content.type === 'media') {
              t.content.pan = Math.max(-1, Math.min(1, v));
            }
          })),
        checkInput('تكرار الفيديو عند انتهائه', content.loop, (v) =>
          this.editSelected(clip, 'تكرار فيديو البلاطة', (t) => {
            if (t.content.type === 'media') t.content.loop = v;
          })),
      );
    }
    if (content.type === 'text') {
      const st = content.textStyle;
      const editStyle = (
        label: string,
        fn: (style: typeof st) => void, coalesceKey?: string,
      ): void => {
        this.editSelected(clip, label, (t) => {
          if (t.content.type === 'text') fn(t.content.textStyle);
        }, coalesceKey);
      };
      const fontOptions: [string, string][] = [
        ['Cairo', 'Cairo'], ['Tajawal', 'Tajawal'], ['Amiri', 'Amiri'],
        ...(state.project.userFonts ?? []).map(
          (f): [string, string] => [f.familyName, `${f.familyName} (محلي)`]),
      ];
      if (!fontOptions.some(([v]) => v === st.fontFamily)) {
        fontOptions.push([st.fontFamily, st.fontFamily]);
      }
      children.push(
        textInput('نص البلاطة', content.text, (v) =>
          this.editSelected(clip, 'نص البلاطة', (t) => {
            if (t.content.type === 'text') t.content.text = v;
          }, `tile-text:${first.id}`), true),
        selectInput('خط نص البلاطة', st.fontFamily, fontOptions,
          (v) => editStyle('خط نص بلاطة', (style) => {
            style.fontFamily = v;
          })),
        numInput('حجم خط البلاطة', st.fontSize, '1', (v) =>
          editStyle('حجم خط بلاطة', (style) => {
            style.fontSize = Math.max(8, Math.min(800, v));
          })),
        selectInput('وزن خط البلاطة', String(st.fontWeight),
          [['400', 'عادي 400'], ['500', 'متوسط 500'], ['700', 'عريض 700'], ['800', 'أعرض 800'], ['900', 'أسود 900']],
          (v) => editStyle('وزن خط بلاطة', (style) => {
            style.fontWeight = Number(v) as 400 | 500 | 700 | 800 | 900;
          })),
        colorInput('لون نص البلاطة', st.color, (v) =>
          editStyle('لون نص بلاطة', (style) => { style.color = v; },
            `tile-textcolor:${first.id}`)),
        selectInput('اتجاه نص البلاطة', st.direction,
          [['rtl', 'عربي RTL'], ['ltr', 'لاتيني LTR']],
          (v) => editStyle('اتجاه نص بلاطة', (style) => {
            style.direction = v as typeof st.direction;
          })),
        selectInput('محاذاة نص البلاطة', st.align,
          [['start', 'البداية'], ['center', 'المنتصف'], ['end', 'النهاية']],
          (v) => editStyle('محاذاة نص بلاطة', (style) => {
            style.align = v as typeof st.align;
          })),
        numInput('تباعد أسطر نص البلاطة', st.lineHeight, '0.05', (v) =>
          editStyle('تباعد أسطر بلاطة', (style) => {
            style.lineHeight = Math.max(0.8, Math.min(3, v));
          })),
        numInput('تباعد حروف نص البلاطة em', st.letterSpacingEm ?? 0, '0.01',
          (v) => editStyle('تباعد حروف بلاطة', (style) => {
            const spacing = Math.max(-0.05, Math.min(0.5, v));
            if (spacing === 0) delete style.letterSpacingEm;
            else style.letterSpacingEm = spacing;
          })),
        colorInput('لون إطار نص البلاطة', st.strokeColor, (v) =>
          editStyle('إطار نص بلاطة', (style) => { style.strokeColor = v; },
            `tile-textstroke:${first.id}`)),
        numInput('سمك إطار نص البلاطة', st.strokeWidth, '0.5', (v) =>
          editStyle('إطار نص بلاطة', (style) => {
            style.strokeWidth = Math.max(0, Math.min(60, v));
          })),
        colorInput('لون ظل نص البلاطة', st.shadowColor, (v) =>
          editStyle('ظل نص بلاطة', (style) => { style.shadowColor = v; },
            `tile-textshadow:${first.id}`)),
        numInput('تمويه ظل نص البلاطة', st.shadowBlur, '1', (v) =>
          editStyle('ظل نص بلاطة', (style) => {
            style.shadowBlur = Math.max(0, Math.min(200, v));
          })),
        numInput('إزاحة ظل نص البلاطة X', st.shadowOffsetX, '1', (v) =>
          editStyle('ظل نص بلاطة', (style) => {
            style.shadowOffsetX = Math.max(-200, Math.min(200, v));
          })),
        numInput('إزاحة ظل نص البلاطة Y', st.shadowOffsetY, '1', (v) =>
          editStyle('ظل نص بلاطة', (style) => {
            style.shadowOffsetY = Math.max(-200, Math.min(200, v));
          })),
        colorInput('خلفية نص البلاطة', st.backgroundColor, (v) =>
          editStyle('خلفية نص بلاطة', (style) => {
            style.backgroundColor = v;
          }, `tile-textbg:${first.id}`)),
        numInput('شفافية خلفية نص البلاطة 0–1', st.backgroundOpacity, '0.05',
          (v) => editStyle('خلفية نص بلاطة', (style) => {
            style.backgroundOpacity = Math.max(0, Math.min(1, v));
          })),
        numInput('حشوة نص البلاطة', st.padding, '2', (v) =>
          editStyle('حشوة نص بلاطة', (style) => {
            style.padding = Math.max(0, Math.min(400, v));
          })),
        numInput('استدارة خلفية نص البلاطة', st.cornerRadius, '2', (v) =>
          editStyle('زوايا نص بلاطة', (style) => {
            style.cornerRadius = Math.max(0, Math.min(400, v));
          })),
      );
    }
    if (content.type === 'color') {
      children.push(
        colorInput('لون البلاطة', content.color, (v) =>
          this.editSelected(clip, 'لون بلاطة', (t) => {
            if (t.content.type === 'color') t.content.color = v;
          }, `tile-color:${first.id}`)),
        colorInput('لون ثانٍ للتدرج', content.color2 ?? content.color, (v) =>
          this.editSelected(clip, 'تدرج بلاطة', (t) => {
            if (t.content.type === 'color') t.content.color2 = v;
          }, `tile-color2:${first.id}`)),
      );
    }
    if (content.type === 'motion') {
      const motion = content.motion;
      const editMotion = (
        label: string,
        fn: (m: typeof motion) => void, coalesceKey?: string,
      ): void => {
        this.editSelected(clip, label, (t) => {
          if (t.content.type === 'motion') fn(t.content.motion);
        }, coalesceKey);
      };
      const editMotionContent = (
        label: string,
        fn: (c: Extract<TileContent, { type: 'motion' }>) => void,
      ): void => {
        this.editSelected(clip, label, (t) => {
          if (t.content.type === 'motion') fn(t.content);
        });
      };
      const parseNumbers = (raw: string): number[] | null => {
        const parts = raw.split(/[,،\s]+/).filter(Boolean)
          .map((part) => Number(part.replace(/[٠-٩]/g,
            (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))));
        return parts.length > 0 && parts.length <= 24
          && parts.every((n) => Number.isFinite(n)) ? parts : null;
      };
      children.push(
        selectInput('نوع المحتوى المتحرك', motion.kind,
          MOTION_CATALOG.map((m): [string, string] => [m.kind, m.nameAr]),
          (v) => this.editSelected(clip, 'محتوى متحرك بلاطة', (t) => {
            if (t.content.type === 'motion') {
              // Keep the user's speed/direction/opacity across kinds.
              const keep = {
                speed: t.content.speed, direction: t.content.direction,
                opacity: t.content.opacity,
              };
              t.content.motion = defaultMotionStyle(
                v as typeof motion.kind);
              Object.assign(t.content, keep);
            }
          })),
        numInput('سرعة المحتوى المتحرك ×', content.speed ?? 1, '0.1', (v) =>
          editMotionContent('سرعة موشن بلاطة', (c) => {
            const speed = Math.max(0.05, Math.min(20, v));
            if (speed === 1) delete c.speed; else c.speed = speed;
          })),
        selectInput('اتجاه المحتوى المتحرك', content.direction ?? 'normal',
          [['normal', 'طبيعي'], ['reverse', 'عكسي']],
          (v) => editMotionContent('اتجاه موشن بلاطة', (c) => {
            if (v === 'normal') delete c.direction;
            else c.direction = 'reverse';
          })),
        numInput('حجم المحتوى المتحرك', content.transform.scale, '0.05',
          (v) => editMotionContent('حجم موشن بلاطة', (c) => {
            c.transform.scale = Math.max(0.05, Math.min(20, v));
          })),
        numInput('شفافية المحتوى المتحرك 0–1', content.opacity ?? 1, '0.05',
          (v) => editMotionContent('شفافية موشن بلاطة', (c) => {
            const opacity = Math.max(0, Math.min(1, v));
            if (opacity === 1) delete c.opacity; else c.opacity = opacity;
          })),
        checkInput('تشغيل حركة المحتوى المتحرك', motion.animate, (v) =>
          editMotion('حركة موشن بلاطة', (m) => { m.animate = v; })),
        textInput('عنوان المحتوى المتحرك', motion.title, (v) =>
          editMotion('عنوان موشن بلاطة', (m) => { m.title = v; },
            `tile-motion-title:${first.id}`)),
        textInput('عنوان فرعي للمحتوى المتحرك', motion.subtitle, (v) =>
          editMotion('عنوان موشن بلاطة', (m) => { m.subtitle = v; },
            `tile-motion-sub:${first.id}`)),
        textInput('تسميات المحتوى المتحرك (بفواصل)', motion.labels.join('، '),
          (v) => editMotion('تسميات موشن بلاطة', (m) => {
            m.labels = v.split(/[,،]/).map((x) => x.trim())
              .filter(Boolean).slice(0, 24);
          }, `tile-motion-labels:${first.id}`)),
        textInput('قيم المحتوى المتحرك (بفواصل)', motion.values.join(', '),
          (v) => {
            const values = parseNumbers(v);
            if (!values) {
              this.host.status('قيم المحتوى المتحرك أرقام مفصولة بفواصل', true);
              this.host.render();
              return;
            }
            editMotion('قيم موشن بلاطة', (m) => { m.values = values; });
          }),
        textInput('وحدة المحتوى المتحرك', motion.unit, (v) =>
          editMotion('وحدة موشن بلاطة', (m) => { m.unit = v.slice(0, 24); },
            `tile-motion-unit:${first.id}`)),
        numInput('منازل عشرية للمحتوى المتحرك', motion.decimals, '1', (v) =>
          editMotion('منازل موشن بلاطة', (m) => {
            m.decimals = Math.max(0, Math.min(4, Math.round(v)));
          })),
        numInput('حجم خط المحتوى المتحرك', motion.fontSize, '1', (v) =>
          editMotion('خط موشن بلاطة', (m) => {
            m.fontSize = Math.max(12, Math.min(200, v));
          })),
        colorInput('لون نص المحتوى المتحرك', motion.textColor, (v) =>
          editMotion('لون نص موشن بلاطة', (m) => { m.textColor = v; },
            `tile-motion-text:${first.id}`)),
        colorInput('خلفية المحتوى المتحرك', motion.backgroundColor, (v) =>
          editMotion('خلفية موشن بلاطة', (m) => { m.backgroundColor = v; },
            `tile-motion-bg:${first.id}`)),
        numInput('شفافية خلفية المحتوى المتحرك 0–1',
          motion.backgroundOpacity, '0.05', (v) =>
            editMotion('خلفية موشن بلاطة', (m) => {
              m.backgroundOpacity = Math.max(0, Math.min(1, v));
            })),
        numInput('استدارة زوايا المحتوى المتحرك', motion.cornerRadius, '1',
          (v) => editMotion('زوايا موشن بلاطة', (m) => {
            m.cornerRadius = Math.max(0, Math.min(200, v));
          })),
      );
      // Per-value colours (bar/line/pie/counter/progress/route/stat):
      // one colour input per value, cycling like the renderer does.
      const colorCount = Math.max(1, Math.min(8,
        motion.kind === 'route' ? 1 : motion.values.length || 1));
      for (let i = 0; i < colorCount; i++) {
        const index = i;
        children.push(colorInput(
          colorCount > 1
            ? `لون المحتوى المتحرك ${index + 1}` : 'لون المحتوى المتحرك',
          motion.colors[index % motion.colors.length] ?? '#2563eb',
          (v) => editMotion('ألوان موشن بلاطة', (m) => {
            while (m.colors.length <= index) {
              m.colors.push(m.colors[m.colors.length - 1] ?? '#2563eb');
            }
            m.colors[index] = v;
          }, `tile-motion-color:${first.id}:${index}`)));
      }
    }
    if (content.type === 'background') {
      children.push(
        colorInput('لون خلفية البلاطة الأول', content.background.color1, (v) =>
          this.editSelected(clip, 'خلفية بلاطة', (t) => {
            if (t.content.type === 'background') t.content.background.color1 = v;
          }, `tile-bg1:${first.id}`)),
        colorInput('لون خلفية البلاطة الثاني', content.background.color2, (v) =>
          this.editSelected(clip, 'خلفية بلاطة', (t) => {
            if (t.content.type === 'background') t.content.background.color2 = v;
          }, `tile-bg2:${first.id}`)),
      );
    }
    if (content.type !== 'empty' && content.type !== 'color') {
      const tr = content.transform;
      const editTransform = (
        label: string,
        fn: (transform: typeof tr) => void,
      ): void => {
        this.editSelected(clip, label, (t) => {
          if (t.content.type !== 'empty' && t.content.type !== 'color') {
            fn(t.content.transform);
          }
        });
      };
      children.push(
        selectInput('ملاءمة المحتوى داخل البلاطة', tr.fit, [
          ['cover', 'ملء مع قص'],
          ['contain', 'احتواء كامل'],
          ['stretch', 'تمديد'],
        ], (v) => editTransform('ملاءمة محتوى البلاطة', (t) => {
          t.fit = v as typeof tr.fit;
        })),
        numInput('تكبير المحتوى داخل البلاطة', tr.scale, '0.05', (v) =>
          editTransform('تكبير محتوى البلاطة', (t) => {
            t.scale = Math.max(0.05, Math.min(20, v));
          })),
        numInput('إزاحة المحتوى X ٪', tr.offsetX * 100, '1', (v) =>
          editTransform('إزاحة محتوى البلاطة', (t) => { t.offsetX = v / 100; })),
        numInput('إزاحة المحتوى Y ٪', tr.offsetY * 100, '1', (v) =>
          editTransform('إزاحة محتوى البلاطة', (t) => { t.offsetY = v / 100; })),
        numInput('دوران المحتوى °', tr.rotationDeg, '1', (v) =>
          editTransform('دوران محتوى البلاطة', (t) => { t.rotationDeg = v; })),
        numInput('قص المحتوى يساراً ٪', tr.crop.x * 100, '1', (v) =>
          editTransform('قص محتوى البلاطة', (t) => {
            const left = Math.max(0, Math.min(0.99, v / 100));
            t.crop.w = Math.max(0.01, t.crop.w + t.crop.x - left);
            t.crop.x = left;
          })),
        numInput('قص المحتوى أعلى ٪', tr.crop.y * 100, '1', (v) =>
          editTransform('قص محتوى البلاطة', (t) => {
            const top = Math.max(0, Math.min(0.99, v / 100));
            t.crop.h = Math.max(0.01, t.crop.h + t.crop.y - top);
            t.crop.y = top;
          })),
        numInput('قص المحتوى يميناً ٪', (1 - tr.crop.x - tr.crop.w) * 100, '1', (v) =>
          editTransform('قص محتوى البلاطة', (t) => {
            t.crop.w = Math.max(0.01, 1 - t.crop.x - Math.max(0, v / 100));
          })),
        numInput('قص المحتوى أسفل ٪', (1 - tr.crop.y - tr.crop.h) * 100, '1', (v) =>
          editTransform('قص محتوى البلاطة', (t) => {
            t.crop.h = Math.max(0.01, 1 - t.crop.y - Math.max(0, v / 100));
          })),
      );
    }
    children.push(
      numInput('تأخير ظهور البلاطة (إطار)', first.startOffsetFrames, '1', (v) =>
        this.editSelected(clip, 'توقيت بلاطة', (t) => {
          t.startOffsetFrames = Math.max(0, Math.round(v));
        })),
      numInput('مدة ظهور البلاطة (0 = للنهاية)',
        first.durationFrames ?? 0, '1', (v) =>
          this.editSelected(clip, 'مدة بلاطة', (t) => {
            if (v > 0) t.durationFrames = Math.round(v);
            else delete t.durationFrames;
          })),
    );
    const row = el('div', 'panel-actions tiles-actions');
    row.append(
      panelButton('حذف المحتوى وبقاء البلاطة', 'إفراغ البلاطات المحددة دون حذفها',
        () => setContent('إفراغ محتوى البلاطة', { type: 'empty' })),
      panelButton('تكرار هذا المحتوى في كل البلاطات',
        'نفس الفيديو أو المحتوى في جميع البلاطات', () => {
          const source = clone(first.content);
          this.mutateComposer(clip.id, 'تكرار محتوى في كل البلاطات',
            (composer) => {
              for (const t of composer.tiles) {
                if (!t.locked) t.content = clone(source);
              }
            });
        }),
      panelButton('مزامنة كل البلاطات',
        'إلغاء تأخير الظهور عن كل البلاطات لتبدأ معاً', () => {
          this.mutateComposer(clip.id, 'مزامنة البلاطات', (composer) => {
            for (const t of composer.tiles) {
              if (!t.locked) t.startOffsetFrames = 0;
            }
          });
        }),
    );
    children.push(row);
    void selected;
    return children;
  }

  private styleChildren(clip: Clip, tile: Tile | null): HTMLElement[] {
    const composer = clip.tileComposer!;
    const style = tile ? tileStyleOf(composer, tile) : composer.style;
    const edit = (
      label: string,
      fn: (target: TileComposer['style'], t: Tile | null) => void,
      coalesceKey?: string,
    ): void => {
      if (!tile) {
        this.mutateComposer(clip.id, label, (c) => fn(c.style, null), coalesceKey);
        return;
      }
      this.editSelected(clip, label, (t) => {
        const resolved = tileStyleOf(composer, t);
        fn(resolved, t);
        t.border = resolved.border;
        t.radiusPx = resolved.radiusPx;
        t.shadow = resolved.shadow;
        t.backgroundColor = resolved.backgroundColor;
        t.backgroundOpacity = resolved.backgroundOpacity;
      }, coalesceKey);
    };
    const suffix = tile ? 'البلاطة' : 'البلاطات';
    const children: HTMLElement[] = [
      numInput(`سمك إطار ${suffix} px`, style.border.widthPx, '0.5', (v) =>
        edit('سمك إطار بلاطة', (s) => {
          s.border.widthPx = Math.max(0, Math.min(200, v));
        })),
      colorInput(`لون إطار ${suffix}`, style.border.color, (v) =>
        edit('لون إطار بلاطة', (s) => { s.border.color = v; },
          `tile-border-color:${clip.id}:${tile?.id ?? 'all'}`)),
      numInput(`شفافية إطار ${suffix} 0–1`, style.border.opacity, '0.05', (v) =>
        edit('شفافية إطار بلاطة', (s) => {
          s.border.opacity = Math.max(0, Math.min(1, v));
        })),
      numInput(`استدارة زوايا ${suffix} px`, style.radiusPx, '1', (v) =>
        edit('زوايا بلاطة', (s) => {
          s.radiusPx = Math.max(0, Math.min(1000, v));
        })),
      colorInput(`خلفية ${suffix} خلف المحتوى`, style.backgroundColor, (v) =>
        edit('خلفية بلاطة', (s) => { s.backgroundColor = v; },
          `tile-style-bg:${clip.id}:${tile?.id ?? 'all'}`)),
      numInput(`شفافية خلفية ${suffix} 0–1`, style.backgroundOpacity, '0.05', (v) =>
        edit('شفافية خلفية بلاطة', (s) => {
          s.backgroundOpacity = Math.max(0, Math.min(1, v));
        })),
      checkInput(`ظل ${suffix}`, style.shadow.enabled, (v) =>
        edit('ظل بلاطة', (s) => { s.shadow.enabled = v; })),
      colorInput(`لون ظل ${suffix}`, style.shadow.color, (v) =>
        edit('لون ظل بلاطة', (s) => { s.shadow.color = v; },
          `tile-shadow-color:${clip.id}:${tile?.id ?? 'all'}`)),
      numInput(`شفافية ظل ${suffix} 0–1`, style.shadow.opacity, '0.05', (v) =>
        edit('شفافية ظل بلاطة', (s) => {
          s.shadow.opacity = Math.max(0, Math.min(1, v));
        })),
      numInput(`تمويه ظل ${suffix} px`, style.shadow.blurPx, '1', (v) =>
        edit('تمويه ظل بلاطة', (s) => {
          s.shadow.blurPx = Math.max(0, Math.min(400, v));
        })),
      numInput(`إزاحة ظل ${suffix} X px`, style.shadow.offsetXPx, '1', (v) =>
        edit('إزاحة ظل بلاطة', (s) => { s.shadow.offsetXPx = v; })),
      numInput(`إزاحة ظل ${suffix} Y px`, style.shadow.offsetYPx, '1', (v) =>
        edit('إزاحة ظل بلاطة', (s) => { s.shadow.offsetYPx = v; })),
    ];
    if (tile) {
      const row = el('div', 'panel-actions tiles-actions');
      row.append(panelButton('إلغاء التخصيص والرجوع للعام',
        'حذف إطار وظل وخلفية البلاطة الخاصة لترث إعدادات كل البلاطات', () => {
          this.editSelected(clip, 'إلغاء تخصيص نمط بلاطة', (t) => {
            delete t.border;
            delete t.radiusPx;
            delete t.shadow;
            delete t.backgroundColor;
            delete t.backgroundOpacity;
          });
        }));
      children.push(row);
    }
    return children;
  }

  private animationChildren(
    clip: Clip, first: Tile, selected: Tile[], localFrame: number,
  ): HTMLElement[] {
    const anim = first.animation ?? {
      in: {
        preset: 'none' as TileAnimPreset, startFrame: 0,
        durationFrames: 20, easing: 'ease-out' as TileEasing,
      },
    };
    const editAnim = (
      label: string,
      fn: (animation: NonNullable<Tile['animation']>) => void,
    ): void => {
      this.editSelected(clip, label, (t) => {
        if (!t.animation) {
          t.animation = {
            in: {
              preset: 'none', startFrame: 0, durationFrames: 20,
              easing: 'ease-out',
            },
          };
        }
        fn(t.animation);
      });
    };
    const children: HTMLElement[] = [
      selectInput('حركة دخول البلاطة', anim.in.preset,
        ANIM_PRESET_LABELS.map(([v, l]): [string, string] => [v, l]),
        (v) => editAnim('حركة دخول بلاطة', (a) => {
          a.in.preset = v as TileAnimPreset;
        })),
      numInput('بداية حركة الدخول (إطار)', anim.in.startFrame, '1', (v) =>
        editAnim('توقيت حركة بلاطة', (a) => {
          a.in.startFrame = Math.max(0, Math.round(v));
        })),
      numInput('مدة حركة الدخول (إطار)', anim.in.durationFrames, '1', (v) =>
        editAnim('مدة حركة بلاطة', (a) => {
          a.in.durationFrames = Math.max(1, Math.round(v));
        })),
      selectInput('تخفيف حركة الدخول', anim.in.easing,
        EASING_LABELS.map(([v, l]): [string, string] => [v, l]),
        (v) => editAnim('تخفيف حركة بلاطة', (a) => {
          a.in.easing = v as TileEasing;
        })),
      selectInput('حركة خروج البلاطة', anim.out?.preset ?? 'none',
        ANIM_PRESET_LABELS.map(([v, l]): [string, string] => [v, l]),
        (v) => editAnim('حركة خروج بلاطة', (a) => {
          if (v === 'none') delete a.out;
          else {
            a.out = {
              preset: v as TileAnimPreset,
              startFrame: a.out?.startFrame
                ?? Math.max(0, clipDurationFrames(clip) - 20),
              durationFrames: a.out?.durationFrames ?? 20,
              easing: a.out?.easing ?? 'ease-in',
            };
          }
        })),
    ];
    if (anim.out) {
      children.push(
        numInput('بداية حركة الخروج (إطار)', anim.out.startFrame, '1', (v) =>
          editAnim('توقيت خروج بلاطة', (a) => {
            if (a.out) a.out.startFrame = Math.max(0, Math.round(v));
          })),
        numInput('مدة حركة الخروج (إطار)', anim.out.durationFrames, '1', (v) =>
          editAnim('مدة خروج بلاطة', (a) => {
            if (a.out) a.out.durationFrames = Math.max(1, Math.round(v));
          })),
      );
    }
    const row = el('div', 'panel-actions tiles-actions');
    row.append(
      panelButton('دخول متدرج لكل البلاطات',
        'نفس حركة الدخول لكل بلاطة بتأخير متزايد — الضبط من «انتقالات البلاطات الجماعية»',
        () => this.applyStaggerEntrance(clip, localFrame)),
      panelButton('إلغاء حركات كل البلاطات', 'إزالة حركات الدخول والخروج عن الكل',
        () => {
          this.mutateComposer(clip.id, 'إلغاء حركات البلاطات', (composer) => {
            for (const t of composer.tiles) {
              if (!t.locked) delete t.animation;
            }
          });
        }),
    );
    children.push(row);
    void selected;
    void localFrame;
    return children;
  }

  private keyframeChildren(
    clip: Clip, first: Tile, localFrame: number,
  ): HTMLElement[] {
    const composer = clip.tileComposer!;
    const evaluated = evaluateTile(composer, first, localFrame);
    const tileLocal = Math.max(0, localFrame - first.startOffsetFrames);
    const values: Record<TileAnimProp, number> = {
      x: first.rect.x, y: first.rect.y, w: first.rect.w, h: first.rect.h,
      opacity: evaluated.opacity, rotation: first.rotationDeg,
      scale: first.scale,
      contentScale: evaluated.contentTransform?.scale ?? 1,
      contentOffsetX: evaluated.contentTransform?.offsetX ?? 0,
      contentOffsetY: evaluated.contentTransform?.offsetY ?? 0,
    };
    const labels: [TileAnimProp, string][] = [
      ['x', 'موضع X'], ['y', 'موضع Y'], ['w', 'العرض'], ['h', 'الارتفاع'],
      ['opacity', 'الشفافية'], ['rotation', 'الدوران'], ['scale', 'المقياس'],
      ['contentScale', 'تكبير المحتوى'],
      ['contentOffsetX', 'إزاحة المحتوى X'],
      ['contentOffsetY', 'إزاحة المحتوى Y'],
    ];
    const children: HTMLElement[] = [];
    const note = el('div', 'field wide');
    note.append(el('label', undefined,
      'الكي فريم عند موضع المؤشر الحالي داخل المؤلّف، بنفس محرك حركة المقاطع وتخفيفه.'));
    children.push(note);
    for (const [prop, label] of labels) {
      const track = first.keyframes?.[prop] ?? [];
      const has = track.some((kf) => kf.frame === tileLocal);
      const row = el('div', 'kf-diamond-row tiles-kf-row');
      row.append(el('span', 'prop-name', `${label} (${track.length})`));
      const toggle = panelButton(has ? '◆' : '◇',
        has ? 'حذف كي فريم البلاطة عند المؤشر' : 'إضافة كي فريم بلاطة عند المؤشر',
        () => {
          this.editSelected(clip,
            has ? 'حذف كي فريم بلاطة' : 'إضافة كي فريم بلاطة', (t) => {
              const keyframes = { ...(t.keyframes ?? {}) };
              const existing = keyframes[prop] ?? [];
              const next = has
                ? removeKeyframe(existing, tileLocal)
                : upsertKeyframe(existing, {
                  frame: tileLocal, value: values[prop], easing: 'bezier',
                });
              if (next.length > 0) keyframes[prop] = next;
              else delete keyframes[prop];
              if (Object.keys(keyframes).length > 0) t.keyframes = keyframes;
              else delete t.keyframes;
            });
        });
      toggle.setAttribute('aria-label',
        `${has ? 'حذف' : 'إضافة'} كي فريم ${label} للبلاطة`);
      row.append(toggle);
      children.push(row);
    }
    children.push(selectInput('تخفيف كي فريم المؤشر', 'bezier', [
      ['linear', 'خطي'],
      ['hold', 'ثبات'],
      ['bezier', 'بيزييه ناعم'],
      ...EASE_PRESETS61.map((p): [string, string] =>
        [`ease:${p.id}`, p.labelAr]),
    ], (v) => {
      this.editSelected(clip, 'تخفيف كي فريم بلاطة', (t) => {
        if (!t.keyframes) return;
        for (const prop of Object.keys(t.keyframes) as TileAnimProp[]) {
          const track: KeyframeTrack = t.keyframes[prop]!;
          const at = track.findIndex((kf) => kf.frame === tileLocal);
          if (at < 0) continue;
          if (v === 'bezier') {
            const kf = { ...track[at]!, easing: 'bezier' as const };
            delete kf.bezier;
            track[at] = kf;
          } else {
            const presetId = (v.startsWith('ease:')
              ? v.slice(5) : v) as EasePreset61Id;
            track[at] = applyEasePreset61(track[at]!, presetId);
          }
        }
      });
    }));
    return children;
  }

  private templateChildren(clip: Clip): HTMLElement[] {
    const children: HTMLElement[] = [
      textInput('اسم القالب الشخصي', this.templateName, (v) => {
        this.templateName = v;
      }),
    ];
    const row = el('div', 'panel-actions tiles-actions');
    row.append(
      panelButton('حفظ التقسيم كقالب شخصي',
        'حفظ في التفضيلات لإعادة استخدامه في أي مشروع', () => {
          const name = this.templateName.trim()
            || `تقسيم ${clip.tileComposer!.tiles.length} بلاطة`;
          try {
            this.host.updatePreferences(
              saveTileTemplate(this.host.preferences(), name,
                clip.tileComposer!),
              `حُفظ قالب البلاطات «${name}»`);
            this.templateName = '';
            this.host.render();
          } catch (e) { this.host.status(errText(e), true); }
        }),
      panelButton('تصدير القالب JSON', 'تنزيل ملف قالب بلاطات قابل للمشاركة',
        () => {
          const name = this.templateName.trim() || clip.name;
          const blob = new Blob(
            [serializeTileTemplate(name, clip.tileComposer!)],
            { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = el('a');
          a.href = url;
          a.download = `${name.replace(/[^\p{L}\p{N}-]+/gu, '-')}.youspro-tiles.json`;
          a.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          this.host.status('صُدّر قالب البلاطات JSON');
        }),
    );
    const importLabel = el('label', 'tiles-import-label', 'استيراد قالب JSON');
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.setAttribute('aria-label', 'استيراد قالب بلاطات JSON');
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      void file.text().then((raw) => {
        try {
          const template = parseTileTemplate(raw);
          this.host.updatePreferences(
            saveTileTemplate(this.host.preferences(), template.name,
              template.composer),
            `استُورد قالب البلاطات «${template.name}»`);
          this.host.render();
        } catch (e) {
          this.host.status(`قالب غير صالح: ${errText(e)}`, true);
        }
      });
    });
    importLabel.append(fileInput);
    row.append(importLabel);
    children.push(row);
    for (const template of this.host.preferences().tileTemplates) {
      const item = el('div', 'panel-actions tiles-actions');
      item.append(
        panelButton(`تطبيق «${template.name}»`,
          `${template.composer.tiles.length} بلاطة محفوظة`,
          () => this.applyPersonalTemplate(template.name)),
        panelButton('حذف القالب', `حذف قالب «${template.name}» من التفضيلات`,
          () => {
            this.host.updatePreferences(
              deleteTileTemplate(this.host.preferences(), template.name),
              `حُذف قالب البلاطات «${template.name}»`);
            this.host.render();
          }),
      );
      children.push(item);
    }
    return children;
  }

  // -------------------------------------------------------- library cards
  /** Cards for the library layouts section (features51 renders them). */
  librarySection(
    makeCard: (
      title: string, desc: string, onClick: () => void,
      preview: HTMLCanvasElement | undefined,
      dropRef?: string,
    ) => HTMLElement,
    previewFor: (rects: TileRect[]) => HTMLCanvasElement,
    query: string,
  ): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const entry of TILE_TEMPLATE_CATALOG) {
      if (query && !`${entry.nameAr} ${entry.description} ${entry.keywords.join(' ')}`
        .toLowerCase().includes(query)) continue;
      out.push(makeCard(entry.nameAr,
        `${entry.cellCount} بلاطة · ${entry.description} · محتوى مستقل لكل بلاطة`,
        () => this.applyTemplate(entry.id),
        previewFor(tileTemplateRects(entry.id)),
        `tiles:${entry.id}`));
    }
    for (const count of [5, 6, 8, 9, 12, 16, 20, 25]) {
      const label = `${count} بلاطة بعدد مخصص`;
      if (query && !label.includes(query)) continue;
      out.push(makeCard(label, 'شبكة تلقائية بعدد البلاطات المطلوب',
        () => this.applyCount(count), previewFor(tileCountRects(count)),
        `tiles-count:${count}`));
    }
    if (!query || 'رسم تقسيم حر خطوط'.includes(query)) {
      out.push(makeCard('رسم تقسيم حر من الصفر',
        'ارسم خطوط التقسيم بالماوس على المعاينة وتنشأ البلاطات من المناطق',
        () => {
          const state = this.host.state();
          const seq = activeSequence(state);
          const existing = state.session.selection[0]
            ? findClip(seq, state.session.selection[0]) : undefined;
          if (existing?.clip.kind === 'tiles') {
            // Draw over the current composer; contents map by order.
            this.startDrawSplit(existing.clip);
            return;
          }
          this.applyTemplate('tiles-single');
          const after = this.host.state();
          const found = after.session.selection[0]
            ? findClip(activeSequence(after), after.session.selection[0])
            : undefined;
          if (found?.clip.kind === 'tiles') this.startDrawSplit(found.clip);
        },
        previewFor([{ x: 0, y: 0, w: 0.62, h: 1 },
          { x: 0.62, y: 0, w: 0.38, h: 0.45 },
          { x: 0.62, y: 0.45, w: 0.38, h: 0.55 }])));
    }
    for (const template of this.host.preferences().tileTemplates) {
      if (query && !template.name.toLowerCase().includes(query)) continue;
      out.push(makeCard(`قالب شخصي: ${template.name}`,
        `${template.composer.tiles.length} بلاطة محفوظة من تقسيمك`,
        () => this.applyPersonalTemplate(template.name),
        previewFor(template.composer.tiles.map((t) => t.rect)),
        `tiles-personal:${template.name}`));
    }
    return out;
  }

  /** Timeline drop of a library tile card. */
  applyDropRef(ref: string, frame: number, trackId?: string): void {
    const at = { frame, ...(trackId ? { trackId } : {}) };
    if (ref.startsWith('tiles-count:')) {
      this.applyCount(Number(ref.slice(12)), at);
    } else if (ref.startsWith('tiles-personal:')) {
      this.applyPersonalTemplate(ref.slice(15), at);
    } else if (ref.startsWith('tiles:')) {
      this.applyTemplate(ref.slice(6), at);
    } else {
      this.host.status('بطاقة بلاطات غير معروفة', true);
    }
  }

  // ------------------------------------------------------- preview overlay
  /**
   * Sync the tile overlay over the program canvas. Visible only when a
   * tiles clip is selected and the playhead is inside it. Pointer work is
   * delegated to the persistent root so re-renders during a drag keep
   * pointer capture; tile divs are reused by id.
   */
  syncOverlay(
    stage: HTMLElement, canvas: HTMLCanvasElement, suppress = false,
  ): void {
    if (suppress) {
      if (this.overlay) this.overlay.hidden = true;
      return;
    }
    const state = this.host.state();
    const seq = activeSequence(state);
    const selectedId = state.session.selection[0];
    const found = selectedId ? findClip(seq, selectedId) : undefined;
    const clip = found?.clip;
    const frame = state.session.playheadFrame;
    const active = clip?.kind === 'tiles' && clip.tileComposer
      && frame >= clip.startFrame && frame < clipEndFrame(clip)
      && !found!.track.hidden && clip.enabled !== false;
    if (!active) {
      if (this.overlay) this.overlay.hidden = true;
      return;
    }
    if (!this.overlay) {
      const root = el('div', 'tiles-overlay');
      root.setAttribute('role', 'group');
      root.setAttribute('aria-label',
        'بلاطات المعاينة — انقر بلاطة لتحديدها واسحبها أو اسحب حدودها');
      root.tabIndex = 0;
      root.addEventListener('pointerdown', (ev) => this.overlayPointerDown(ev, canvas));
      root.addEventListener('pointermove', (ev) => this.overlayPointerMove(ev, canvas));
      root.addEventListener('pointerup', (ev) => this.overlayPointerUp(ev));
      root.addEventListener('pointercancel', () => { this.drag = null; });
      root.addEventListener('keydown', (ev) => this.overlayKeyDown(ev));
      root.addEventListener('dragover', (ev) => {
        if (ev.dataTransfer?.types.some((t) =>
          t === 'application/x-yous-asset' || t === DROP_MIME59)) {
          ev.preventDefault();
          ev.dataTransfer.dropEffect = 'copy';
        }
      });
      root.addEventListener('drop', (ev) => this.overlayDrop(ev, canvas));
      stage.append(root);
      this.overlay = root;
    }
    const root = this.overlay;
    const stageRect = stage.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    if (canvasRect.width <= 0 || canvasRect.height <= 0) {
      root.hidden = true;
      return;
    }
    root.hidden = false;
    root.style.left = `${canvasRect.left - stageRect.left}px`;
    root.style.top = `${canvasRect.top - stageRect.top}px`;
    root.style.width = `${canvasRect.width}px`;
    root.style.height = `${canvasRect.height}px`;
    const composer = clip!.tileComposer!;
    const localFrame = frame - clip!.startFrame;
    const selected = this.selectedTiles(clip!).map((t) => t.id);
    const seen = new Set<string>();
    for (const tile of composer.tiles) {
      const evaluated = evaluateTile(composer, tile, localFrame);
      if (!evaluated.visible) continue;
      seen.add(tile.id);
      let node = this.overlayTiles.get(tile.id);
      if (!node) {
        node = el('div', 'tiles-overlay-tile');
        node.append(el('span', 'tiles-overlay-label'));
        const handle = el('span', 'tiles-overlay-resize');
        handle.title = 'اسحب لتغيير حجم البلاطة — Shift يحافظ على التناسب';
        node.append(handle);
        this.overlayTiles.set(tile.id, node);
        root.append(node);
      }
      const r = evaluated.rect;
      node.style.left = `${r.x * 100}%`;
      node.style.top = `${r.y * 100}%`;
      node.style.width = `${r.w * 100}%`;
      node.style.height = `${r.h * 100}%`;
      node.style.transform =
        `rotate(${evaluated.rotationDeg}deg) scale(${evaluated.scale})`;
      node.classList.toggle('tiles-overlay-selected', selected.includes(tile.id));
      node.classList.toggle('tiles-overlay-locked', tile.locked);
      const label = node.querySelector('.tiles-overlay-label') as HTMLElement;
      const contentLabel = tile.content.type === 'media'
        ? state.project.mediaPool.find(
          (a) => a.id === (tile.content as { mediaId: string }).mediaId)?.name
          ?? 'وسائط'
        : tile.content.type === 'text' ? tile.content.text
          : tile.content.type === 'empty' ? 'فارغة — اسحب فيديو هنا'
            : tile.content.type === 'color' ? 'لون'
              : tile.content.type === 'motion' ? 'متحرك' : 'خلفية';
      label.textContent = `${tile.name} · ${contentLabel}`;
      node.title = tile.locked
        ? `${tile.name} مقفلة`
        : `${tile.name} — اسحب للنقل، الحدود للتقسيم، الزاوية للحجم`;
    }
    for (const [id, node] of this.overlayTiles) {
      if (!seen.has(id)) {
        node.remove();
        this.overlayTiles.delete(id);
      }
    }
    this.syncDrawOverlay(root);
  }

  /** Free-draw split lines + confirm/cancel toolbar on the overlay. */
  private syncDrawOverlay(root: HTMLDivElement): void {
    root.classList.toggle('tiles-drawing', this.drawMode);
    root.querySelectorAll('.tiles-draw-line, .tiles-draw-toolbar')
      .forEach((node) => node.remove());
    if (!this.drawMode) return;
    const lines = this.drawCurrent
      ? [...this.drawLines, this.drawCurrent] : this.drawLines;
    for (const line of lines) {
      const vertical = Math.abs(line.x2 - line.x1)
        <= Math.abs(line.y2 - line.y1);
      const node = el('div', 'tiles-draw-line');
      if (vertical) {
        const x = (line.x1 + line.x2) / 2;
        const top = Math.min(line.y1, line.y2);
        node.style.left = `calc(${x * 100}% - 1.5px)`;
        node.style.top = `${top * 100}%`;
        node.style.width = '3px';
        node.style.height = `${Math.abs(line.y2 - line.y1) * 100}%`;
      } else {
        const y = (line.y1 + line.y2) / 2;
        const left = Math.min(line.x1, line.x2);
        node.style.top = `calc(${y * 100}% - 1.5px)`;
        node.style.left = `${left * 100}%`;
        node.style.height = '3px';
        node.style.width = `${Math.abs(line.x2 - line.x1) * 100}%`;
      }
      root.append(node);
    }
    const { rects, applied } = tileRectsFromDrawnLines(this.drawLines);
    const bar = el('div', 'tiles-draw-toolbar');
    bar.append(el('span', undefined,
      this.drawLines.length === 0
        ? 'اسحب لرسم خط تقسيم على المعاينة'
        : `${this.drawLines.length} خط · ${applied > 0 ? rects.length : 1} منطقة`));
    const confirm = panelButton('تأكيد التقسيم',
      'إنشاء البلاطات من المناطق المرسومة (عملية تراجع واحدة)',
      () => this.confirmDrawSplit());
    confirm.classList.add('primary');
    confirm.id = 'btn-tiles-draw-confirm';
    const undoLine = panelButton('حذف آخر خط', 'إزالة آخر خط مرسوم', () => {
      this.drawLines.pop();
      this.host.render();
    });
    const cancel = panelButton('إلغاء', 'إلغاء رسم التقسيم (Esc)',
      () => this.cancelDrawSplit());
    cancel.id = 'btn-tiles-draw-cancel';
    bar.append(confirm, undoLine, cancel);
    root.append(bar);
  }

  private overlayPoint(
    ev: PointerEvent | DragEvent, canvas: HTMLCanvasElement,
  ): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left) / Math.max(1, rect.width),
      y: (ev.clientY - rect.top) / Math.max(1, rect.height),
    };
  }
  private activeComposerClip(): Clip | null {
    const state = this.host.state();
    const seq = activeSequence(state);
    const id = state.session.selection[0];
    const found = id ? findClip(seq, id) : undefined;
    return found?.clip.kind === 'tiles' ? found.clip : null;
  }

  private overlayPointerDown(ev: PointerEvent, canvas: HTMLCanvasElement): void {
    const clip = this.activeComposerClip();
    if (!clip?.tileComposer) return;
    const point = this.overlayPoint(ev, canvas);
    if (this.drawMode) {
      if ((ev.target as HTMLElement).closest('.tiles-draw-toolbar')) return;
      ev.preventDefault();
      ev.stopPropagation();
      const clamped = {
        x: Math.max(0, Math.min(1, point.x)),
        y: Math.max(0, Math.min(1, point.y)),
      };
      this.drawCurrent = {
        x1: clamped.x, y1: clamped.y, x2: clamped.x, y2: clamped.y,
      };
      try { this.overlay?.setPointerCapture(ev.pointerId); } catch { /* synthetic */ }
      this.host.render();
      return;
    }
    const composer = clip.tileComposer;
    // Full rect (not gap-inset): clicking exactly on a shared boundary
    // must select a tile and start the edge drag, not fall in the gap.
    const tile = hitTestTile(composer.tiles, point, 0);
    if (!tile) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.shiftKey) {
      const ids = this.selectedTileIds.includes(tile.id)
        ? this.selectedTileIds.filter((id) => id !== tile.id)
        : [...this.selectedTileIds, tile.id];
      this.selectedTileIds = ids.length ? ids : [tile.id];
      this.host.render();
      return;
    }
    this.selectedClipId = clip.id;
    if (!this.selectedTileIds.includes(tile.id)) {
      this.selectedTileIds = [tile.id];
    }
    const rect = canvas.getBoundingClientRect();
    const edgePx = 9;
    const dxRight = Math.abs(point.x - (tile.rect.x + tile.rect.w)) * rect.width;
    const dxLeft = Math.abs(point.x - tile.rect.x) * rect.width;
    const dyBottom = Math.abs(point.y - (tile.rect.y + tile.rect.h)) * rect.height;
    const dyTop = Math.abs(point.y - tile.rect.y) * rect.height;
    const nearCorner = dxRight < 16 && dyBottom < 16;
    let mode: TileDrag['mode'] = 'move';
    let side: TileDrag['side'];
    if (nearCorner) mode = 'resize';
    else if (dxRight < edgePx) { mode = 'edge'; side = 'right'; }
    else if (dxLeft < edgePx) { mode = 'edge'; side = 'left'; }
    else if (dyBottom < edgePx) { mode = 'edge'; side = 'bottom'; }
    else if (dyTop < edgePx) { mode = 'edge'; side = 'top'; }
    this.drag = {
      clipId: clip.id, tileId: tile.id, mode, side,
      startX: point.x, startY: point.y,
      startRect: clone(tile.rect),
      startTiles: clone(composer.tiles), moved: false,
    };
    try { this.overlay?.setPointerCapture(ev.pointerId); } catch { /* synthetic */ }
    this.host.render();
  }

  private overlayPointerMove(ev: PointerEvent, canvas: HTMLCanvasElement): void {
    if (this.drawMode && this.drawCurrent) {
      const point = this.overlayPoint(ev, canvas);
      this.drawCurrent.x2 = Math.max(0, Math.min(1, point.x));
      this.drawCurrent.y2 = Math.max(0, Math.min(1, point.y));
      this.host.render();
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    const clip = this.activeComposerClip();
    if (!clip?.tileComposer || clip.id !== drag.clipId) return;
    const point = this.overlayPoint(ev, canvas);
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 0.002) return;
    drag.moved = true;
    const seq = activeSequence(this.host.state());
    const frameAspect = seq.width / Math.max(1, seq.height);
    const startTiles = drag.startTiles;
    try {
      this.mutateComposer(clip.id,
        drag.mode === 'edge' ? 'سحب حد البلاطات'
          : drag.mode === 'resize' ? 'تغيير حجم بلاطة' : 'نقل بلاطة',
        (composer) => {
          // Recompute from the drag-start geometry each move so the
          // result is exact, not accumulated.
          composer.tiles = clone(startTiles);
          const tile = composer.tiles.find((t) => t.id === drag.tileId)!;
          if (tile.locked) {
            throw new Error(`البلاطة «${tile.name}» مقفلة — افتح قفلها أولاً`);
          }
          if (drag.mode === 'edge' && drag.side) {
            const delta = drag.side === 'left' || drag.side === 'right'
              ? dx : dy;
            composer.tiles = dragTileEdge(
              composer.tiles, drag.tileId, drag.side, delta);
          } else if (drag.mode === 'resize') {
            tile.rect = resizeTileRect(
              drag.startRect, 'se', dx, dy, ev.shiftKey, frameAspect);
          } else {
            const ids = this.selectedTileIds.includes(drag.tileId)
              ? this.selectedTileIds : [drag.tileId];
            const startById = new Map(
              startTiles.map((t) => [t.id, t.rect]));
            for (const t of composer.tiles) {
              if (!ids.includes(t.id) || t.locked) continue;
              const start = startById.get(t.id)!;
              t.rect = { ...start, x: start.x + dx, y: start.y + dy };
            }
            const main = composer.tiles.find((t) => t.id === drag.tileId)!;
            const others = composer.tiles
              .filter((t) => !ids.includes(t.id)).map((t) => t.rect);
            const snapped = snapTileRect(main.rect, others);
            const snapDx = snapped.x - main.rect.x;
            const snapDy = snapped.y - main.rect.y;
            for (const t of composer.tiles) {
              if (ids.includes(t.id) && !t.locked) {
                t.rect.x += snapDx;
                t.rect.y += snapDy;
              }
            }
          }
        }, `tile-drag:${drag.clipId}:${drag.tileId}:${drag.mode}`);
    } catch (e) {
      this.host.status(errText(e), true);
      this.drag = null;
    }
  }

  private overlayPointerUp(ev: PointerEvent): void {
    if (this.drawMode && this.drawCurrent) {
      const line = this.drawCurrent;
      this.drawCurrent = null;
      if (Math.hypot(line.x2 - line.x1, line.y2 - line.y1) >= 0.03) {
        this.drawLines.push(line);
      }
      ev.preventDefault();
      ev.stopPropagation();
      this.host.render();
      return;
    }
    if (this.drag?.moved) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    this.drag = null;
    this.host.render();
  }

  private overlayKeyDown(ev: KeyboardEvent): void {
    if (this.drawMode) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        this.cancelDrawSplit();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        this.confirmDrawSplit();
      }
      return;
    }
    const clip = this.activeComposerClip();
    if (!clip) return;
    const step = ev.shiftKey ? 0.001 : 0.01;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0],
      ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const move = delta[ev.key];
    if (!move) return;
    ev.preventDefault();
    this.editSelected(clip, 'نقل بلاطة بالأسهم', (t) => {
      t.rect.x += move[0];
      t.rect.y += move[1];
    }, `tile-keys:${clip.id}`);
  }

  private overlayDrop(ev: DragEvent, canvas: HTMLCanvasElement): void {
    const clip = this.activeComposerClip();
    if (!clip?.tileComposer || !ev.dataTransfer) return;
    const point = this.overlayPoint(ev, canvas);
    const tile = hitTestTile(
      clip.tileComposer.tiles, point, clip.tileComposer.gap);
    if (!tile) return;
    const assetId = ev.dataTransfer.getData('application/x-yous-asset');
    const payload = parseDrop59(ev.dataTransfer.getData(DROP_MIME59));
    const mediaId = assetId
      || (payload?.source === 'asset' ? payload.ref : '');
    if (!mediaId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const asset = this.host.state().project.mediaPool
      .find((a) => a.id === mediaId);
    if (!asset || asset.kind === 'audio') {
      this.host.status('اسحب فيديو أو صورة إلى البلاطة', true);
      return;
    }
    this.selectedTileIds = [tile.id];
    this.mutateComposer(clip.id, 'وضع وسيط في بلاطة', (composer) => {
      const target = composer.tiles.find((t) => t.id === tile.id)!;
      if (target.locked) {
        throw new Error(`البلاطة «${target.name}» مقفلة — افتح قفلها أولاً`);
      }
      target.content = {
        type: 'media', mediaId, sourceInFrames: 0, speed: 1,
        muted: false, gainDb: 0, pan: 0, loop: false,
        transform: target.content.type === 'media'
          ? target.content.transform : defaultTileContentTransform(),
      };
    });
    this.host.status(`وُضع «${asset.name}» في البلاطة «${tile.name}» دون تغيير مكانها`);
  }
}
