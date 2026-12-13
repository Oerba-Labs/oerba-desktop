/* Which device each workspace was last opened on, so that the next press, or the offer when its Metro starts, uses that device; and
   which device the dev panel last showed, which the panel opened on its own shows again, and since 0.11.0 the last of each platform,
   which that platform's tab shows again; and which workspaces the person has let run
   in the iOS Simulator (0.6.3), each asked once, since there a workspace's code can read the Mac's files (SECURITY.md).
   Kept in one small file of the app's own (devices.json in its data folder, mode 0600), read and written whole, and held to its
   shape on the way in and out: at most MAX_REMEMBERED workspaces, each named `owner/workspace` in On-Demand's strict shape, each
   device a UUID-shaped UDID, or since 0.10.0 an Android emulator's `avd:<name>`, and a plain name. A file that is not that is read as
   empty, and nothing in it is ever run or opened: a remembered device is only a preference, used when simctl or the SDK's emulator
   still lists it (pickDevice, pickEmulator). */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeviceId, platformOf, type Platform } from "./android";

export interface Remembered { udid: string; name: string }

export const MAX_REMEMBERED = 200;
const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/;
const NAME = /^[^\x00-\x1f\x7f]{1,60}(?![\s\S])/;

/** The key a workspace is remembered by, or null for a name not of On-Demand's shape. */
export function workspaceKey(owner: string, name: string): string | null {
  const k = `${owner.toLowerCase()}/${name.toLowerCase()}`;
  return KEY.test(k) && k.length <= 130 ? k : null;
}

/** The file's text as a map, oldest first; anything not of the shape is left out, and a file that is not JSON is empty. */
export function parseRemembered(text: string): Map<string, Remembered> {
  const out = new Map<string, Remembered>();
  let root: unknown;
  try { root = JSON.parse(text); } catch { return out; }
  const list = typeof root === "object" && root !== null ? (root as { workspaces?: unknown }).workspaces : null;
  if (!Array.isArray(list)) return out;
  for (const e of list.slice(-MAX_REMEMBERED)) {
    if (typeof e !== "object" || e === null) continue;
    const { key, udid, name } = e as Record<string, unknown>;
    if (typeof key !== "string" || !KEY.test(key) || !isDeviceId(udid) || typeof name !== "string" || !NAME.test(name)) continue;
    out.delete(key);
    out.set(key, { udid, name });
  }
  return out;
}

/** The device the dev panel last showed, from the file's text, held to the same shape; null if there is none. */
export function parsePanelDevice(text: string): Remembered | null {
  let root: unknown;
  try { root = JSON.parse(text); } catch { return null; }
  const e = typeof root === "object" && root !== null ? (root as { panel?: unknown }).panel : null;
  if (typeof e !== "object" || e === null) return null;
  const { udid, name } = e as Record<string, unknown>;
  return isDeviceId(udid) && typeof name === "string" && NAME.test(name) ? { udid, name } : null;
}

/** The device the dev panel last showed of each platform (0.11.0), from the file's `platforms`, each held to the same shape and to its
    own platform; a file from before 0.11.0 has none, and its one device is its own platform's last. */
export function parsePlatformDevices(text: string): Record<Platform, Remembered | null> {
  const out: Record<Platform, Remembered | null> = { ios: null, android: null };
  let root: unknown;
  try { root = JSON.parse(text); } catch { return out; }
  const each = typeof root === "object" && root !== null ? (root as { platforms?: unknown }).platforms : null;
  if (typeof each === "object" && each !== null) {
    for (const p of ["ios", "android"] as const) {
      const e = (each as Record<string, unknown>)[p];
      if (typeof e !== "object" || e === null) continue;
      const { udid, name } = e as Record<string, unknown>;
      if (isDeviceId(udid) && platformOf(udid) === p && typeof name === "string" && NAME.test(name)) out[p] = { udid, name };
    }
  }
  const last = parsePanelDevice(text);
  if (last && out[platformOf(last.udid)] === null) out[platformOf(last.udid)] = last;
  return out;
}

/** The workspaces the person has let run in the iOS Simulator, from the file's text, held to the key's shape; oldest first. */
export function parseAllowed(text: string): string[] {
  let root: unknown;
  try { root = JSON.parse(text); } catch { return []; }
  const list = typeof root === "object" && root !== null ? (root as { allowed?: unknown }).allowed : null;
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const k of list.slice(-MAX_REMEMBERED)) if (typeof k === "string" && KEY.test(k) && k.length <= 130) { out.delete(k); out.add(k); }
  return [...out];
}

/** The workspaces whose agent the person stopped from driving (0.14.0), from the file's text, held to the key's shape. */
export function parseStopped(text: string): string[] {
  let root: unknown;
  try { root = JSON.parse(text); } catch { return []; }
  const list = typeof root === "object" && root !== null ? (root as { stopped?: unknown }).stopped : null;
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const k of list.slice(-MAX_REMEMBERED)) if (typeof k === "string" && KEY.test(k) && k.length <= 130) { out.delete(k); out.add(k); }
  return [...out];
}

export const serialiseRemembered = (m: ReadonlyMap<string, Remembered>, panel: Remembered | null = null, allowed: Iterable<string> = [], platforms: Partial<Record<Platform, Remembered | null>> = {}, stopped: Iterable<string> = []): string => {
  const ok = [...allowed].slice(-MAX_REMEMBERED);
  const held = [...stopped].slice(-MAX_REMEMBERED);
  const each: Partial<Record<Platform, Remembered>> = {};
  for (const p of ["ios", "android"] as const) { const r = platforms[p]; if (r) each[p] = { udid: r.udid, name: r.name }; }
  return `${JSON.stringify({ workspaces: [...m].slice(-MAX_REMEMBERED).map(([key, r]) => ({ key, udid: r.udid, name: r.name })), ...(panel ? { panel: { udid: panel.udid, name: panel.name } } : {}), ...(Object.keys(each).length ? { platforms: each } : {}), ...(ok.length ? { allowed: ok } : {}), ...(held.length ? { stopped: held } : {}) }, null, 1)}\n`;
};

export class DeviceMemory {
  private map: Map<string, Remembered> | null = null;
  private panelDevice: Remembered | null = null;
  private platformDevice: Record<Platform, Remembered | null> = { ios: null, android: null };
  private allowedSet = new Set<string>();
  private stoppedSet = new Set<string>();

  /** `file` null keeps the memory in this process alone (the unit tests). */
  constructor(private readonly file: string | null) {}

  private load(): Map<string, Remembered> {
    if (this.map) return this.map;
    let text = "";
    if (this.file) { try { text = readFileSync(this.file, "utf8"); } catch { /* none yet */ } }
    this.map = parseRemembered(text);
    this.panelDevice = parsePanelDevice(text);
    this.platformDevice = parsePlatformDevices(text);
    this.allowedSet = new Set(parseAllowed(text));
    this.stoppedSet = new Set(parseStopped(text));
    return this.map;
  }

  get(owner: string, name: string): Remembered | null {
    const k = workspaceKey(owner, name);
    return k === null ? null : this.load().get(k) ?? null;
  }

  /** Remembers a device for a workspace, as the newest entry; the oldest goes past MAX_REMEMBERED. A write that fails is let go:
      the device is remembered for this run and asked again next time. */
  set(owner: string, name: string, r: Remembered): void {
    const k = workspaceKey(owner, name);
    if (k === null || !isDeviceId(r.udid) || !NAME.test(r.name)) return;
    const m = this.load();
    m.delete(k);
    m.set(k, { udid: r.udid, name: r.name });
    while (m.size > MAX_REMEMBERED) m.delete(m.keys().next().value as string);
    this.save();
  }

  /** The device the dev panel last showed, whatever it showed on it; or, given a platform, the last it showed of that one (0.11.0). */
  getPanel(platform?: Platform): Remembered | null {
    this.load();
    return platform === undefined ? this.panelDevice : this.platformDevice[platform];
  }

  /** The device the dev panel shows now: the last it showed, and its platform's last. */
  setPanel(r: Remembered): void {
    if (!isDeviceId(r.udid) || !NAME.test(r.name)) return;
    this.load();
    const p = platformOf(r.udid);
    const same = (x: Remembered | null): boolean => x?.udid === r.udid && x.name === r.name;
    if (same(this.panelDevice) && same(this.platformDevice[p])) return;
    this.panelDevice = { udid: r.udid, name: r.name };
    this.platformDevice = { ...this.platformDevice, [p]: { udid: r.udid, name: r.name } };
    this.save();
  }

  /** Whether the person has let this workspace's code run in the iOS Simulator. */
  isAllowed(owner: string, name: string): boolean {
    const k = workspaceKey(owner, name);
    this.load();
    return k !== null && this.allowedSet.has(k);
  }

  /** The person said Open: their yes for this workspace, kept as the newest; a name not of the shape is not kept, and is asked again. */
  allow(owner: string, name: string): void {
    const k = workspaceKey(owner, name);
    if (k === null) return;
    this.load();
    this.allowedSet.delete(k);
    this.allowedSet.add(k);
    while (this.allowedSet.size > MAX_REMEMBERED) this.allowedSet.delete(this.allowedSet.values().next().value as string);
    this.save();
  }

  /** Whether the person pressed Stop on this workspace's agent and has not since opened its app on a device themselves (0.14.0). Kept in
      the file beside the yes, so that a restart of the app does not let a stopped agent drive again. Written only by the person's
      Stop, and let go only by `release`, which the presence calls for the person's own press or their answer to a question. */
  isStopped(owner: string, name: string): boolean {
    const k = workspaceKey(owner, name);
    this.load();
    return k !== null && this.stoppedSet.has(k);
  }

  /** The person's Stop. */
  stop(owner: string, name: string): void {
    const k = workspaceKey(owner, name);
    if (k === null) return;
    this.load();
    this.stoppedSet.delete(k);
    this.stoppedSet.add(k);
    while (this.stoppedSet.size > MAX_REMEMBERED) this.stoppedSet.delete(this.stoppedSet.values().next().value as string);
    this.save();
  }

  /** The person opened the app again: the workspace may drive again. */
  release(owner: string, name: string): void {
    const k = workspaceKey(owner, name);
    this.load();
    if (k !== null && this.stoppedSet.delete(k)) this.save();
  }

  /** How many workspaces have the person's yes. */
  allowedCount(): number {
    this.load();
    return this.allowedSet.size;
  }

  /** Every yes let go: each workspace is asked again before it next runs in the simulator. False when the file could not be
      written, so the yes would come back at the next start: the caller says so. */
  forgetAllowed(): boolean {
    this.load();
    if (this.allowedSet.size === 0) return true;
    this.allowedSet.clear();
    return this.save();
  }

  /** Writes the file whole, by rename; a write that fails is let go (see set), and says so: false. With no file (the self-test's
      memory), there is nothing to write, and that is not a failure. */
  private save(): boolean {
    if (!this.file || !this.map) return true;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, serialiseRemembered(this.map, this.panelDevice, this.allowedSet, this.platformDevice, this.stoppedSet), { mode: 0o600 });
      renameSync(tmp, this.file);
      return true;
    } catch { return false; /* kept in memory */ }
  }
}
