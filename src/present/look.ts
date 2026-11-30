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

/** Reads the theme and the colours from Oerba's page now. */
const READ = `(() => { const r = document.documentElement; const cs = getComputedStyle(r); const tokens = {};
  for (const n of ${JSON.stringify(LOOK_TOKENS)}) tokens[n] = cs.getPropertyValue("--" + n).trim();
  return { theme: r.getAttribute("data-theme"), tokens }; })()`;

export const LOOK_NOW_JS = READ;

/** Waits until Oerba's theme changes (its attribute, or the device's scheme, which System follows), then reads it; or reads it after
    ten minutes, whatever changed. */
export const LOOK_NEXT_JS = `new Promise((done) => {
  const r = document.documentElement;
  const mq = matchMedia("(prefers-color-scheme: dark)");
  let timer = 0;
  const o = new MutationObserver(() => fin());
  const fin = () => { o.disconnect(); mq.removeEventListener("change", fin); clearTimeout(timer); done(${READ}); };
  o.observe(r, { attributes: true, attributeFilter: ["data-theme"] });
  mq.addEventListener("change", fin);
  timer = setTimeout(fin, 600000);
})`;
