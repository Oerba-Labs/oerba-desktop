/* Oerba's look, worn by the app (0.7.2). Oerba's page wears the theme its reader chose in its account panel: their device's, light,
   dark, or one of its palettes (dusk, halloween, matrix), by `data-theme` on its <html>, its colours the custom properties its
   tokens.css sets there. The app follows it, as Oerba's own doors do (Oerba asks a door's page for the scheme chosen there, not
   the device's): the app is light or dark as Oerba is, so the dev panel's Browser tab and the simulator's preview are asked for that
   scheme, and the panel's bar, its grip and the window's ground wear the palette's own colours, whose names the bar's stylesheet
   shares (static/simbar.css).

   What is read comes from Oerba's page, in a world of the app's own (an isolated world: the page's scripts cannot change the code
   that reads, though the page decides what its document says). Only a theme name Oerba has, and colours written #RRGGBB, are
   taken: every colour the bar wears, or none, so that a page that says something else leaves the bar its own colours. */

/** Oerba's themes besides its reader's device's (Oerba's fburl/web/src/theme.ts). Each but light is dark. */
export const THEMES: readonly string[] = ["light", "dark", "dusk", "halloween", "matrix"];

/** The colours the bar wears, by the names Oerba's tokens.css and the bar's stylesheet both use. */
export const LOOK_TOKENS = ["ground", "surface", "sunk", "rule", "ink", "ink2", "muted", "accent", "onacc", "accent-soft", "done", "done-soft", "warn", "warn-soft"] as const;
export type LookToken = (typeof LOOK_TOKENS)[number];
export type Palette = Record<LookToken, string>;

/** What the app wears: the scheme it asks every view for, and the palette, or none (the bar's own, following that scheme). */
export interface Look { scheme: "system" | "light" | "dark"; palette: Palette | null }

/** The app's own look, before Oerba's page has said anything: the Mac's, and the bar's own colours. */
export const OWN_LOOK: Look = { scheme: "system", palette: null };

/** The window's ground under each scheme when Oerba's page gave no palette: Quiet Slate's, as the bar's own stylesheet has them. */
export const OWN_GROUND = { light: "#F6F7F9", dark: "#0C0E12" } as const;

const HEX = /^#[0-9A-Fa-f]{6}$/;

/** The scheme of a theme: none or an unknown name is the device's; light is light; every palette else is dark. */
export function schemeOf(theme: unknown): Look["scheme"] {
  if (typeof theme !== "string" || !THEMES.includes(theme)) return "system";
  return theme === "light" ? "light" : "dark";
}

/** What Oerba's page said, as a look: its theme's scheme, and its palette if every colour is #RRGGBB (upper case), else none. */
export function parseLook(raw: unknown): Look {
  if (typeof raw !== "object" || raw === null) return OWN_LOOK;
  const r = raw as { theme?: unknown; tokens?: unknown };
  const scheme = schemeOf(r.theme);
  if (typeof r.tokens !== "object" || r.tokens === null) return { scheme, palette: null };
  const t = r.tokens as Record<string, unknown>;
  const palette = {} as Palette;
  for (const n of LOOK_TOKENS) {
    const v = typeof t[n] === "string" ? (t[n] as string).trim() : "";
    if (!HEX.test(v)) return { scheme, palette: null };
    palette[n] = v.toUpperCase();
  }
  return { scheme, palette };
}

export const sameLook = (a: Look, b: Look): boolean => a.scheme === b.scheme && JSON.stringify(a.palette) === JSON.stringify(b.palette);

/** The isolated world the app reads Oerba's look in: not the page's (0), not Electron's preload world (999). */
export const LOOK_WORLD = 1043;

/** Reads the theme, the device's scheme and the colours from Oerba's page now: each cut short in the page, so that a page that
    says something long sends no more than a few characters of it. */
const READ = `(() => { const r = document.documentElement; const cs = getComputedStyle(r); const tokens = {};
  for (const n of ${JSON.stringify(LOOK_TOKENS)}) tokens[n] = cs.getPropertyValue("--" + n).slice(0, 32).trim();
  const t = r.getAttribute("data-theme");
  return { theme: t === null ? null : t.slice(0, 16), dark: matchMedia("(prefers-color-scheme: dark)").matches, tokens }; })()`;

export const LOOK_NOW_JS = READ;

/** What a reading saw that decides the colours: the theme's attribute and the device's scheme. */
export interface Seen { theme: string | null; dark: boolean }

export function seenOf(raw: unknown): Seen {
  const r = typeof raw === "object" && raw !== null ? (raw as { theme?: unknown; dark?: unknown }) : {};
  return { theme: typeof r.theme === "string" ? r.theme.slice(0, 16) : null, dark: r.dark === true };
}

/** Waits until Oerba's theme changes (its attribute, or the device's scheme, which System follows), then reads it; or reads it after
    ten minutes, whatever changed. A change made since the last reading, while the app was busy with it, is read at once. */
export function lookNextJs(seen: Seen): string {
  return `new Promise((done) => {
  const r = document.documentElement;
  const mq = matchMedia("(prefers-color-scheme: dark)");
  const now = () => { const t = r.getAttribute("data-theme"); return t === null ? null : t.slice(0, 16); };
  if (now() !== ${JSON.stringify(seen.theme)} || mq.matches !== ${seen.dark ? "true" : "false"}) { done(${READ}); return; }
  let timer = 0;
  const o = new MutationObserver(() => fin());
  const fin = () => { o.disconnect(); mq.removeEventListener("change", fin); clearTimeout(timer); done(${READ}); };
  o.observe(r, { attributes: true, attributeFilter: ["data-theme"] });
  mq.addEventListener("change", fin);
  timer = setTimeout(fin, 600000);
})`;
}

/** How long a reading may wait before the app gives up on it and reads again: past the page's own ten minutes, for a page that went
    away while it waited. */
export const LOOK_WAIT_MS = 660_000;
/** The least time between two readings, so that a page whose theme changes on and on is followed four times a second at most. */
export const LOOK_GAP_MS = 250;
/** So many changes worn within LOOK_BURST_MS, and the app stops following for LOOK_REST_MS: a page that flips its theme on and on
    would otherwise flash the window. */
export const LOOK_BURST = 20;
export const LOOK_BURST_MS = 10_000;
export const LOOK_REST_MS = 60_000;

/** The pace of the following: how long to wait before the next reading, after one that did or did not change the look. */
export class LookPace {
  private worn: number[] = [];
  after(now: number, changed: boolean): number {
    if (!changed) return LOOK_GAP_MS;
    this.worn = this.worn.filter((t) => now - t < LOOK_BURST_MS);
    this.worn.push(now);
    return this.worn.length >= LOOK_BURST ? LOOK_REST_MS : LOOK_GAP_MS;
  }
}
