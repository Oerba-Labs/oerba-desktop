/* The Android dev panel's helper (0.10.0), as rules: what its front answers and what it refuses. The helper is Oerba's own small
   server (src/sim/emu-front.ts), run in a utility process of the app's, in front of Expo's serve-emu (Apache-2.0, carried in Expo's
   expo-device-hub, MIT, whose page draws the emulator). serve-emu's router grants the whole device behind its token: installing apps,
   pushing files, starting and stopping emulators. The front passes on only what the panel's page asks to show the emulator and drive it
   (its picture, taps, swipes, keys, text, rotation and a screenshot, and the settings it reads to draw its toolbar), for the one
   emulator the panel shows, and refuses the rest. Pure: nothing here listens or runs anything, so a test can read every decision. */

import { isAvdName, isEmulatorSerial } from "./android";
import { isPng, MAX_LOG_CHARS, MAX_LOG_LINES, parseDrive, plain, type DriveAction } from "../present/drive";

/** serve-emu's routes the page may reach, under /vendor/serve-emu, and the methods for each. Every other route of serve-emu's is
    refused: among them an app's icon (/api/apps/icon, which pulls the app's APK from the device and unpacks it on
    the Mac), installing an app (/api/apps/install), pushing a file (/api/files/import), starting or stopping an emulator
    (/api/avds/*), choosing another device (/api/devices/select), feeding the camera a picture, replaying or recording a session, routes
    of GPS points, an app's permissions and data, and WebRTC, which the panel does not use. */
export const EMU_ROUTES: ReadonlyMap<string, readonly string[]> = new Map([
  // What the page reads to know the device and draw its toolbar.
  ["/api", ["GET"]],
  ["/api/stream-settings", ["GET"]],
  ["/api/stream-mode", ["GET"]],
  ["/api/camera", ["GET"]],
  ["/api/fold", ["GET"]],
  ["/api/foreground", ["GET"]],
  ["/api/uimode", ["GET"]],
  ["/api/reduce-motion", ["GET"]],
  ["/api/network", ["GET"]],
  ["/api/high-text-contrast", ["GET"]],
  ["/api/font-weight", ["GET"]],
  ["/api/font-scale", ["GET"]],
  ["/api/display-density", ["GET"]],
  ["/api/location", ["GET"]],
  ["/api/metrics", ["GET"]],
  ["/health", ["GET"]],
  // What the person does on the device: taps, swipes, keys and text, the keyboard shown or hidden, rotation, a screenshot.
  ["/api/tap", ["POST"]],
  ["/api/swipe", ["POST"]],
  ["/api/key", ["POST"]],
  ["/api/text", ["POST"]],
  ["/api/software-keyboard", ["GET", "POST"]],
  ["/api/orientation", ["GET", "POST"]],
  ["/api/screenshot", ["POST"]],
]);

/** Where the page's own files are: its stylesheets, its script and its icon, each a file the build staged (src/sim/emu-front.ts lists
    them at its start). The 3D models of devices are not carried: the panel's device list names none. */
export const isClientFile = (p: string): boolean => /^\/(?:favicon\.ico|_expo\/static\/(?:css\/[A-Za-z0-9._-]{1,120}\.css|js\/web\/[A-Za-z0-9._-]{1,120}\.js))(?![\s\S])/.test(p);

export type Route =
  | { kind: "page" }
  | { kind: "file"; path: string }
  | { kind: "devices" }
  | { kind: "serve-emu"; path: string }
  | { kind: "emu-devices" }
  | { kind: "refused" }
  | { kind: "missing" };

/** What a request is: the page, one of its files, the device list (Oerba's own, of the one emulator), a route of serve-emu's it may
    reach, one refused, or nothing. A query naming a device names the panel's, or the request is refused. */
export function route(method: string, url: string, serial: string): Route {
  let u: URL;
  try { u = new URL(url, "http://front.invalid"); } catch { return { kind: "missing" }; }
  if (u.origin !== "http://front.invalid") return { kind: "missing" };
  const p = u.pathname;
  const device = u.searchParams.getAll("device");
  if (device.length > 1 || (device.length === 1 && device[0] !== serial)) return { kind: "refused" };
  if (p === "/") return method === "GET" ? { kind: "page" } : { kind: "refused" };
  if (p === "/api/devices") return method === "GET" ? { kind: "devices" } : { kind: "refused" };
  if (isClientFile(p)) return method === "GET" ? { kind: "file", path: p } : { kind: "refused" };
  // serve-emu's own device list names every device adb lists, a phone on USB too: the front asks it and passes on the one emulator.
  if (p === "/vendor/serve-emu/api/devices") return method === "GET" ? { kind: "emu-devices" } : { kind: "refused" };
  if (p === "/vendor/serve-emu" || p.startsWith("/vendor/serve-emu/")) {
    const rest = p.slice("/vendor/serve-emu".length) || "/";
    const methods = EMU_ROUTES.get(rest);
    return methods && methods.includes(method) ? { kind: "serve-emu", path: rest } : { kind: "refused" };
  }
  return { kind: "missing" };
}

/** The WebSocket routes the page opens: serve-emu's stream and controls, the device list's updates (Oerba's own), and the hub's agent
    interactions socket, which the page asks for and the front keeps open and silent. Null for any other. */
export function socketRoute(url: string, serial: string): "serve-emu" | "devices" | "silent" | null {
  let u: URL;
  try { u = new URL(url, "http://front.invalid"); } catch { return null; }
  if (u.origin !== "http://front.invalid") return null;
  const device = u.searchParams.getAll("device");
  if (device.length > 1 || (device.length === 1 && device[0] !== serial)) return null;
  if (u.pathname === "/vendor/serve-emu/ws") return "serve-emu";
  if (u.pathname === "/api/devices/ws") return "devices";
  if (u.pathname === "/api/argent-interactions/ws") return "silent";
  return null;
}

/** The front's own address, which every request must name as its Host (so a page elsewhere that a name was pointed at, by a DNS
    rebinding, is refused) and every WebSocket as its Origin. */
export const frontOrigin = (port: number): string => `http://127.0.0.1:${port}`;
export const hostOk = (host: unknown, port: number): boolean => host === `127.0.0.1:${port}`;

/** Whether a request is the page's own: Sec-Fetch-Site says same-origin (or none, a navigation typed or loaded by the app), else, where
    a client sends none, its Origin is the front's or absent. */
export function sameOrigin(headers: Readonly<Record<string, string | string[] | undefined>>, port: number): boolean {
  const site = headers["sec-fetch-site"];
  if (typeof site === "string") return site === "same-origin" || site === "none";
  const origin = headers["origin"];
  return origin === undefined || origin === frontOrigin(port);
}

/** The cookie the page's token becomes: a name of its own, HttpOnly, sent to the front alone. */
export const COOKIE = "oerba_emu";
export const tokenCookie = (token: string): string => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`;

/** The cookie's value, if the request carries exactly one; null otherwise. */
export function cookieToken(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const found = header.split(";").map((p) => p.trim()).filter((p) => p.startsWith(`${COOKIE}=`));
  return found.length === 1 ? found[0]!.slice(COOKIE.length + 1) : null;
}

/** A token as the front mints it: 43 characters of base64url (32 random bytes). */
export const isToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}(?![\s\S])/.test(v);

/** The words the front is started with: the emulator's serial and its AVD's name, each held to its shape; null for anything else. */
export function frontArgs(serial: unknown, avd: unknown): string[] | null {
  return isEmulatorSerial(serial) && isAvdName(avd) ? [serial, avd] : null;
}

/** The hub's page, set for one Android device as the hub's own server sets it: no mount, Android alone, H.264 over the WebSocket, its
    sidebar hidden and no controls for booting, making or removing devices. Every placeholder is replaced; the serial is held to its
    shape, so nothing but it reaches the page. */
export function configurePage(html: string, serial: string): string | null {
  if (!isEmulatorSerial(serial)) return null;
  return html.replaceAll("{{singleDevice}}", serial).replaceAll("{{mount}}", "").replaceAll("{{platform}}", "android").replaceAll("{{transport}}", "h264")
    .replaceAll("{{hideSidebar}}", "true").replaceAll("{{hideBootDevice}}", "true");
}

/** serve-emu's device list (`{ ok, currentSerial, devices: [{ serial, … }] }`) cut to the one emulator the panel shows; null for anything
    not of that shape. */
export function oneDevice(answer: unknown, serial: string): { ok: true; currentSerial: string; devices: object[] } | null {
  if (typeof answer !== "object" || answer === null) return null;
  const devices = (answer as { devices?: unknown }).devices;
  if (!Array.isArray(devices)) return null;
  const mine = devices.filter((d): d is object => typeof d === "object" && d !== null && (d as { serial?: unknown }).serial === serial);
  return { ok: true, currentSerial: serial, devices: mine.slice(0, 1) };
}

/** The device list the page reads, in the hub's shape: the one emulator, booted, with no 3D model (none is carried). */
export function deviceList(serial: string, name: string): { simulators: never[]; emulators: object[]; errors: never[] } {
  return { simulators: [], emulators: [{ id: serial, name, version: "Android", platform: "android", booted: true, physical: false, supported: true, model: null, deviceModel: null }], errors: [] };
}

/** What a driving action came to in the helper (0.14.0): which command it answers, whether it was done, a sentence either way, and for a
    look serve-emu's own PNG (the app scales it), for the logs their lines. */
export interface Acted { n: number; ok: boolean; why: string; png?: Uint8Array; lines?: string[] }

/** What the helper tells the app: its port and token once it listens, a route it refused (for the self-test), why it stopped, or how
    an action it was given came out. */
export type FrontMessage = { type: "ready"; port: number; token: string } | { type: "refused"; what: string } | { type: "failed"; why: string } | ({ type: "acted" } & Acted);

/** What the app tells the helper (0.14.0): to stop; to keep, or let go, the app's logs while a driving session runs; or to carry out one
    action a workspace asked for, which `n` is answered by. The action is the app's own reading of what the workspace said, and the
    helper holds it to the same shape again, so that nothing reaches the emulator that the contract does not name. */
export type FrontCommand = { type: "stop" } | { type: "watch"; on: boolean } | { type: "act"; n: number; action: DriveAction };

const exactKeys = (o: Record<string, unknown>, required: readonly string[], optional: readonly string[]): boolean =>
  required.every((k) => k in o) && Object.keys(o).every((k) => required.includes(k) || optional.includes(k));

/** A command from the app, held to its shape; null for anything else. */
export function readCommand(m: unknown): FrontCommand | null {
  if (typeof m !== "object" || m === null) return null;
  const o = m as Record<string, unknown>;
  if (o["type"] === "stop" && exactKeys(o, ["type"], [])) return { type: "stop" };
  if (o["type"] === "watch" && exactKeys(o, ["type", "on"], []) && typeof o["on"] === "boolean") return { type: "watch", on: o["on"] };
  if (o["type"] === "act" && exactKeys(o, ["type", "n", "action"], []) && typeof o["n"] === "number" && Number.isInteger(o["n"]) && o["n"] >= 1 && o["n"] <= 2_147_483_647) {
    const a = typeof o["action"] === "object" && o["action"] !== null ? parseDrive(o["action"] as Record<string, unknown>) : null;
    return a === null ? null : { type: "act", n: o["n"], action: a };
  }
  return null;
}

/** A message from the helper, held to its shape; null for anything else. */
export function readMessage(m: unknown): FrontMessage | null {
  if (typeof m !== "object" || m === null) return null;
  const o = m as Record<string, unknown>;
  if (o["type"] === "ready" && typeof o["port"] === "number" && Number.isInteger(o["port"]) && o["port"] >= 1024 && o["port"] <= 65535 && isToken(o["token"])) return { type: "ready", port: o["port"], token: o["token"] };
  if (o["type"] === "refused" && typeof o["what"] === "string") return { type: "refused", what: o["what"].replace(/[^A-Za-z0-9/ _.-]/g, "").slice(0, 80) };
  if (o["type"] === "failed" && typeof o["why"] === "string") return { type: "failed", why: o["why"].replace(/[^A-Za-z0-9 ,.'-]/g, "").slice(0, 120) };
  if (o["type"] === "acted" && exactKeys(o, ["type", "n", "ok", "why"], ["png", "lines"]) && typeof o["n"] === "number" && Number.isInteger(o["n"]) && o["n"] >= 1 && o["n"] <= 2_147_483_647 && typeof o["ok"] === "boolean" && typeof o["why"] === "string") {
    const r: Acted = { n: o["n"], ok: o["ok"], why: plain(o["why"], 200) };
    if ("png" in o) { if (!isPng(o["png"])) return null; r.png = o["png"]; }
    if ("lines" in o) {
      const l = o["lines"];
      if (!Array.isArray(l) || l.length > MAX_LOG_LINES || !l.every((x) => typeof x === "string")) return null;
      r.lines = (l as string[]).map((x) => plain(x, MAX_LOG_CHARS));
    }
    return { type: "acted", ...r };
  }
  return null;
}
