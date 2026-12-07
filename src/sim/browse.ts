/* The dev panel's Browser tab (0.7.0), as rules: the sizes it draws a page at, where in the column that page goes and at what zoom,
   which addresses its page may go to and reach, which of a workspace's ports it offers, and the session each workspace's page is
   kept in. Pure: nothing here touches a view (src/sim/webview.ts does), so a test can read every decision.

   A workspace's web page runs the developer's code, so it is a stranger: it may reach that workspace's own forwards on this Mac's
   loopback (src/relay/), as its own dev server's pages expect, and nothing else, by its requests (browserRequestAllowed) or by what
   its session does that is not a request (fenceRules); so that it gains no reach from running here (the Mac's other loopback ports,
   the tailnet as the person, the LAN, the internet as the person) that it has not inside its workspace. A link out of it opens only
   by the person's press in the bar (src/sim/webview.ts). */

import { WEB_PORTS } from "../policy/browser";
import { METRO_PORTS } from "./decide";
import { workspaceKey } from "./remember";

export type Size = "phone" | "tablet" | "desktop" | "fill";
export const SIZE_NAMES: readonly Size[] = ["phone", "tablet", "desktop", "fill"];

/** The page's size in CSS pixels at each: an iPhone's (393 by 852 is the iPhone 16's; 390 by 844 the 12 to 15's), an iPad Air's,
    and a laptop's width with the column's height, so that a desktop page is seen whole across and scrolls down as it would; and
    Fill (0.7.1), the column's own width and height at life size, so that dragging the panel's edge shows the page's layout follow. */
export const SIZES: Readonly<Record<Size, { width: number | null; height: number | null }>> = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1280, height: null },
  fill: { width: null, height: null },
};

/** Chromium's smallest zoom factor: a page drawn smaller than a quarter of its size is not drawn so. */
export const MIN_ZOOM = 0.25;

/** The bar's height in the Browser tab: its two rows, the tabs, the port, Expand and Close, then the four sizes, Reload and DevTools.
    Neither row wraps, and the self-test shows both fit at the panel's narrowest (MIN_PANEL, src/sim/split.ts), so the page's view,
    below them, never covers either. */
export const WEB_BAR_HEIGHT = 80;   // 44 and 36 (0.11.0; static/simbar.css)

export interface Rect { x: number; y: number; width: number; height: number }

/** Where the page goes in the column below the bar, and its zoom: the size's CSS pixels drawn as large as fit (never larger than
    life), centred across and at the top. The page then lays out at exactly the size's width (its innerWidth is the size's), since
    its CSS pixels are the view's divided by the zoom; a navigation keeps it, the zoom being the session's for the host. */
export function browserFrame(size: Size, column: Rect): Rect & { zoom: number } {
  const s = SIZES[size];
  const w = Math.max(0, column.width);
  const h = Math.max(0, column.height);
  if (w === 0 || h === 0) return { x: column.x, y: column.y, width: 0, height: 0, zoom: 1 };
  if (s.width === null) return { x: column.x, y: column.y, width: w, height: h, zoom: 1 };
  const fit = s.height === null ? w / s.width : Math.min(w / s.width, h / s.height);
  const width = Math.min(w, Math.max(1, Math.round(s.width * Math.max(MIN_ZOOM, Math.min(1, fit)))));
  // The zoom is the drawn width's own, so that the page's width in CSS pixels is the size's exactly, not a pixel short of it.
  const zoom = Math.max(MIN_ZOOM, Math.min(1, width / s.width));
  const height = s.height === null ? h : Math.min(h, Math.round(s.height * zoom));
  return { x: column.x + Math.floor((w - width) / 2), y: column.y, width, height, zoom };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(url: string): URL | null {
  try { return new URL(url); } catch { return null; }
}

/** The number of a loopback address on this Mac that is one of `ports`, over `schemes`, with no credentials; else null. */
function forwardPort(u: URL, ports: readonly number[], schemes: readonly string[]): number | null {
  if (!schemes.includes(u.protocol) || u.username !== "" || u.password !== "" || !LOOPBACK.has(u.hostname)) return null;
  if (!/^[1-9][0-9]{0,4}$/.test(u.port)) return null;
  const n = Number(u.port);
  return ports.includes(n) ? n : null;
}

/** Whether a URL is a page of one of the shown workspace's forwards: http on this Mac's loopback, at a number one of its forwards
    took, no credentials. The Browser tab's page, and any frame in it, may be only that: Storybook's preview and the like are frames
    of the same dev server. False while it shows nothing (no ports). */
export function isForwardPage(url: string, ports: readonly number[]): boolean {
  const u = parse(url);
  return u !== null && forwardPort(u, ports, ["http:"]) !== null;
}

/** Whether the Browser tab's page may make a request: to one of the shown workspace's forwards, over http or ws (its pages, its
    API on another of its ports, its hot-reload socket), a blob of such an origin, or a data: URL, which reaches no network.
    Anything else is refused: another program's port on this Mac, another workspace's forwards, the tailnet, the LAN, the internet.
    A dev page's font or script from a CDN is refused with it, and DevTools says so; the system browser, by the menu's Open on
    localhost, has no such limit. */
export function browserRequestAllowed(url: string, ports: readonly number[]): boolean {
  const u = parse(url);
  if (u === null) return false;
  if (u.protocol === "data:") return true;
  if (u.protocol === "blob:") {
    const inner = parse(u.pathname);
    return inner !== null && forwardPort(inner, ports, ["http:"]) !== null;
  }
  return forwardPort(u, ports, ["http:", "ws:"]) !== null;
}

/** Where a workspace's session sends what its request filter never sees, beneath it: DevTools' own fetches (a source map the page
    names is fetched by DevTools from the main process, not as a request of the page's, as the self-test showed on Electron 44),
    WebRTC's TCP (a TURN server's, which the page names) and WebTransport. Every connection goes to a proxy at 127.0.0.1:1, where nothing listens (a privileged
    port), and so fails, except to the shown workspace's own forwards; `<-loopback>` takes away Chromium's own exception for this Mac's
    loopback. The page's own requests are vetted before any of it, so this changes nothing of what they reach. */
export const NOWHERE = "127.0.0.1:1";
export function fenceRules(ports: readonly number[]): { mode: "fixed_servers"; proxyRules: string; proxyBypassRules: string } {
  const own = ports.filter((p) => Number.isInteger(p) && p > 0 && p < 65536).flatMap((p) => [`localhost:${p}`, `127.0.0.1:${p}`, `[::1]:${p}`]);
  return { mode: "fixed_servers", proxyRules: NOWHERE, proxyBypassRules: ["<-loopback>", ...own].join(",") };
}

/** Whether a request in a workspace's session is DevTools' own: its bundled frontend, which Chromium serves in the inspected page's
    session, asked for by DevTools' own contents and never by the page. A web page cannot load a devtools:// address itself; this
    holds even were it to. */
export function devtoolsOwnRequest(url: string, fromPage: boolean): boolean {
  return !fromPage && /^devtools:\/\/devtools\/(?![\s\S]*\.\.)/.test(url);
}

/** The ports the Browser tab offers for a workspace, in order: of those it listens on (On-Demand's word, src/present/ports.ts), the
    usual web servers' first, then any other, then Metro's and Expo's last (8081 serves an Expo app's web build too); null when On-Demand
    has not said, when the usual web ports and Metro's are offered, as the menu offers the usual ports. */
export function webPorts(listening: readonly number[] | null | undefined): number[] {
  if (!listening) return [...WEB_PORTS, ...METRO_PORTS.filter((p) => p === 8081)];
  const metro = new Set<number>([...METRO_PORTS, 19006]);
  const web = WEB_PORTS.filter((p) => listening.includes(p));
  const rest = listening.filter((p) => !WEB_PORTS.includes(p) && !metro.has(p));
  const last = listening.filter((p) => metro.has(p));
  return [...new Set([...web, ...rest, ...last])];
}

/** The port the Browser tab opens on its own, or null, when it should wait for the person's choice: the one last shown for that
    workspace while it is still offered; else, where On-Demand said what listens, the first offered. Where it has not said, nothing is
    guessed: a forward to a port where nothing listens would show only the relay's error. */
export function defaultWebPort(offered: readonly number[], known: boolean, last: number | undefined): number | null {
  if (last !== undefined && offered.includes(last)) return last;
  return known && offered.length > 0 ? offered[0]! : null;
}

/** The session of a workspace's pages in the Browser tab: one of its own for each workspace, in memory alone (no "persist:"), so
    that one workspace's cookies and storage never meet another's, Oerba's or the simulator's, and are gone when the app quits.
    Null for a name not of the workspace shape. */
export function browserPartition(owner: string, name: string): string | null {
  const key = workspaceKey(owner, name);
  return key === null ? null : `oerba-browser:${key}`;
}

/** What the bar's port button reads: the workspace and the port, as `demo · 5173`. */
export const webLabel = (name: string, remote: number): string => `${name} · ${remote}`;
