/* How the window is shared between Oerba's page and the dev panel (0.7.1): the column's width for each tab, which the person drags
   by the grip at the panel's left edge, swaps with an even split by a double-click, and, on the Browser tab, expands to the whole
   window. The rules are pure, so a test reads each; SplitMemory keeps each tab's dragged width in a small file of the app's own, so
   that it lasts across restarts.

   The grip and Expand are the bar's own (src/sim/panel.ts, static/simbar.html): the bundled bar, whose messages the main process
   checks came from it. The workspace's page in the Browser tab is a stranger, and has no way to either. */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type SplitTab = "device" | "browser";

/** Oerba's page keeps this much of the window beside the panel, room for OpenCode's chat in a workspace's room. */
export const MIN_PAGE = 400;
/** The panel is never narrower than this, once it is dragged: its bar's two rows need it, and the self-test shows they fit. */
export const MIN_PANEL = 400;
/** The phone's width as it was before 0.7.1, the Device tab's own until it is dragged. */
export const DEVICE_WIDTH = 440;
/** The grip, the panel's left edge, which the bar draws and the person drags. */
export const GRIP = 6;

/** A width the person asked for, held to the window: Oerba's page keeps MIN_PAGE and the panel MIN_PANEL. A window too narrow for
    both (under 800) is halved, as the panel always was, and a drag there changes nothing. */
export function clampWidth(windowWidth: number, wanted: number): number {
  const w = Math.max(0, Math.floor(windowWidth));
  if (w < MIN_PAGE + MIN_PANEL) return Math.floor(w / 2);
  const n = Number.isFinite(wanted) ? wanted : Math.floor(w / 2);
  return Math.round(Math.min(w - MIN_PAGE, Math.max(MIN_PANEL, n)));
}

/** An even split of the window. */
export const evenWidth = (windowWidth: number): number => clampWidth(windowWidth, Math.floor(windowWidth / 2));

/** What each tab's column is, for the window as it is now. */
export interface SplitState {
  /** The width each tab was dragged to, if it ever was. */
  kept: Partial<Record<SplitTab, number>>;
  /** Whether each tab shows an even split, by a double-click on the grip, rather than its kept width. */
  even: Partial<Record<SplitTab, boolean>>;
  /** Whether the Browser tab has the whole window. */
  expanded: boolean;
}

export const freshSplit = (): SplitState => ({ kept: {}, even: {}, expanded: false });

/** The column's width for a tab. Never dragged, the Device tab is a phone's (440, or half a narrow window, as before 0.7.1) and the
    Browser tab an even split; dragged, the width it was left at; a double-click, an even split; expanded, the Browser tab has the
    window. */
export function columnWidth(windowWidth: number, tab: SplitTab, s: SplitState): number {
  const w = Math.max(0, Math.floor(windowWidth));
  if (tab === "browser" && s.expanded) return w;
  if (s.even[tab]) return evenWidth(w);
  const kept = s.kept[tab];
  if (kept !== undefined) return clampWidth(w, kept);
  return tab === "device" ? Math.min(DEVICE_WIDTH, Math.floor(w / 2)) : evenWidth(w);
}

/** The width a drag asks for: the pointer's distance from the window's right edge, less where in the grip it was taken. */
export function dragWidth(windowWidth: number, pointerX: number, grabbedAt: number): number {
  return clampWidth(windowWidth, windowWidth - (pointerX - grabbedAt));
}

/** Expand's key, ⇧⌘↩, pressed in the bar or in the Browser tab's page. It is read from the view's input before the page sees it, which
    only the person's own presses reach: a key the page makes up in its script is an event in the page alone. */
export function isExpandKey(input: { type: string; key: string; meta: boolean; shift: boolean; control: boolean; alt: boolean; isAutoRepeat?: boolean }): boolean {
  // Held down, the key repeats: only its first press counts, or Expand would flip at the key's repeat rate.
  return input.type === "keyDown" && input.key === "Enter" && input.meta && input.shift && !input.control && !input.alt && input.isAutoRepeat !== true;
}

/** How far an arrow key moves the grip: a step, or a long step with Shift. */
export const NUDGE = 16;
export const LONG_NUDGE = 64;

/** Where in the grip a press was, held to the grip. */
export const grabOffset = (x: number): number => (Number.isFinite(x) ? Math.min(GRIP, Math.max(0, x)) : 0);

/** The file's text: the dragged widths alone, two whole numbers at most. Anything else in it is dropped. */
export function parseSplit(text: string): Partial<Record<SplitTab, number>> {
  let root: unknown;
  try { root = JSON.parse(text); } catch { return {}; }
  const out: Partial<Record<SplitTab, number>> = {};
  if (typeof root !== "object" || root === null) return out;
  const kept = (root as { kept?: unknown }).kept;
  if (typeof kept !== "object" || kept === null) return out;
  for (const tab of ["device", "browser"] as const) {
    const n = (kept as Record<string, unknown>)[tab];
    if (typeof n === "number" && Number.isInteger(n) && n >= MIN_PANEL && n <= 20000) out[tab] = n;
  }
  return out;
}

export const serialiseSplit = (kept: Partial<Record<SplitTab, number>>): string => `${JSON.stringify({ kept }, null, 2)}\n`;

/** A width kept is written this long after the last change, so that a held arrow key writes the file once. */
export const WRITE_AFTER_MS = 400;

/** Each tab's dragged width, kept in a file of the app's own (`panel.json` in its data folder): read once, written a moment after a
    drag ends or an arrow key's step, and at once when the app quits (flush). */
export class SplitMemory {
  readonly kept: Partial<Record<SplitTab, number>>;
  private timer: NodeJS.Timeout | null = null;
  constructor(private readonly file: string | null) {
    let text = "";
    if (file) { try { text = readFileSync(file, "utf8"); } catch { /* none yet */ } }
    this.kept = parseSplit(text);
  }

  keep(tab: SplitTab, width: number): void {
    this.kept[tab] = Math.round(width);
    if (!this.file) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), WRITE_AFTER_MS);
    this.timer.unref?.();
  }

  /** Writes what is kept now, if a write is waiting. */
  flush(): void {
    if (!this.timer || !this.file) return;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.new`;
      writeFileSync(tmp, serialiseSplit(this.kept), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch { /* kept for this run alone */ }
  }
}
