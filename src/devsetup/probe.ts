/* The device setup's checks (0.9.0). Every one only reads: it looks for a folder or a file, or asks Xcode's own tools, each a fixed
   absolute program with fixed words, never a shell, with a timeout and a bounded output (src/sim/run.ts's runner). Nothing here
   changes the Mac. What touches the system is passed in, so a test stands in for it. Nothing a workspace, a page or the bar said
   reaches any of it: the only inputs are this Mac's files, its environment and what Xcode printed. */

import { readdir, stat } from "node:fs/promises";
import { parseDevices } from "../sim/decide";
import type { Runner } from "../sim/run";
import { isApi, isIphoneTypeId, isRuntimeId, isSdkPath, isXcodeName, type Facts } from "./steps";

/** What the checks read of the disk: whether a path is a folder or a file, and a folder's names. Each answers false or [] on any error. */
export interface Disk {
  isDir(p: string): Promise<boolean>;
  isFile(p: string): Promise<boolean>;
  list(p: string): Promise<string[]>;
}

export interface ProbeDeps {
  run: Runner;
  disk: Disk;
  /** The person's home folder. */
  home: string;
  /** The app's environment: ANDROID_HOME, ANDROID_SDK_ROOT and ANDROID_AVD_HOME are read, nothing else. */
  env: Readonly<Record<string, string | undefined>>;
}

const XCODE_SELECT = "/usr/bin/xcode-select";
const XCODEBUILD = "/usr/bin/xcodebuild";
const XCRUN = "/usr/bin/xcrun";
const QUICK = 15_000;
const LIST = 30_000;
export const ANDROID_STUDIO = "Android Studio.app";
const BREWS = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];

/** The newest available iOS runtime of `simctl list runtimes --json`, and the newest iPhone it supports (the highest number, a plain
    "iPhone 17" before a Pro or a Plus); nulls for anything that is not that. */
export function parseRuntimes(text: string): { runtime: string | null; iphoneType: { id: string; name: string } | null } {
  let root: unknown;
  try { root = JSON.parse(text); } catch { return { runtime: null, iphoneType: null }; }
  const list = typeof root === "object" && root !== null ? (root as { runtimes?: unknown }).runtimes : null;
  if (!Array.isArray(list)) return { runtime: null, iphoneType: null };
  let best: { id: string; version: number[]; types: unknown } | null = null;
  for (const r of list as unknown[]) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (o["isAvailable"] !== true || !isRuntimeId(o["identifier"])) continue;
    const version = o["identifier"].replace(/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-/, "").split("-").map(Number);
    if (best === null || newer(version, best.version)) best = { id: o["identifier"], version, types: o["supportedDeviceTypes"] };
  }
  if (best === null) return { runtime: null, iphoneType: null };
  let type: { id: string; name: string; n: number; plain: boolean } | null = null;
  for (const t of Array.isArray(best.types) ? (best.types as unknown[]) : []) {
    if (typeof t !== "object" || t === null) continue;
    const o = t as Record<string, unknown>;
    if (o["productFamily"] !== "iPhone" || !isIphoneTypeId(o["identifier"]) || typeof o["name"] !== "string") continue;
    const m = /^com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-([0-9]{1,3})(-.*)?$/.exec(o["identifier"]);
    if (!m) continue;
    const n = Number(m[1]);
    const plain = m[2] === undefined;
    if (type === null || n > type.n || (n === type.n && plain && !type.plain)) type = { id: o["identifier"], name: o["name"], n, plain };
  }
  return { runtime: best.id, iphoneType: type ? { id: type.id, name: type.name } : null };
}

function newer(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** iOS: Xcode in Applications; the command line using an Xcode, its licence accepted and its first run done; the newest iOS
    runtime; an iPhone simulator. `xcode-select -p` is asked before anything else, since `xcrun` with no tools at all offers to
    install some (as src/sim/run.ts asks). */
export async function probeIos(d: ProbeDeps): Promise<Facts["ios"]> {
  const apps = await d.disk.list("/Applications");
  const xcode = apps.filter((n) => isXcodeName(n)).sort((a, b) => (a === "Xcode.app" ? -1 : b === "Xcode.app" ? 1 : a.localeCompare(b)))[0] ?? null;
  const facts: Facts["ios"] = { xcode, ready: false, runtime: null, iphone: false, iphoneType: null };
  const selected = await d.run(XCODE_SELECT, ["-p"], QUICK);
  // The Command Line Tools alone (/Library/Developer/CommandLineTools) have no simulator: an Xcode must be the one chosen.
  if (selected.code !== 0 || !/\.app\/Contents\/Developer\s*$/.test(selected.stdout)) return facts;
  const licence = await d.run(XCODEBUILD, ["-license", "check"], QUICK);
  const first = await d.run(XCODEBUILD, ["-checkFirstLaunchStatus"], QUICK);
  facts.ready = licence.code === 0 && first.code === 0;
  if (!facts.ready) return facts;
  const runtimes = await d.run(XCRUN, ["simctl", "list", "runtimes", "--json"], LIST);
  if (runtimes.code === 0) Object.assign(facts, parseRuntimes(runtimes.stdout));
  const devices = await d.run(XCRUN, ["simctl", "list", "devices", "--json"], LIST);
  if (devices.code === 0) facts.iphone = parseDevices(devices.stdout).some((x) => x.iphone);
  return facts;
}

/** The SDK's folder: ANDROID_HOME, then ANDROID_SDK_ROOT, then Android Studio's own place, ~/Library/Android/sdk; the first that is
    a folder. Returned as a command would name it: ~/… under the home. A path of another shape is not used. */
export async function findSdk(d: ProbeDeps): Promise<{ abs: string; shown: string } | null> {
  const home = d.home.replace(/\/+$/, "");
  const candidates = [d.env["ANDROID_HOME"], d.env["ANDROID_SDK_ROOT"], `${home}/Library/Android/sdk`];
  for (const c of candidates) {
    if (typeof c !== "string" || !c.startsWith("/")) continue;
    const abs = c.replace(/\/+$/, "");
    const shown = abs.startsWith(`${home}/`) ? `~/${abs.slice(home.length + 1)}` : abs;
    if (!isSdkPath(shown) || !(await d.disk.isDir(abs))) continue;
    return { abs, shown };
  }
  return null;
}

/** Android: Android Studio in Applications; the SDK with adb, the emulator and Google's licence; its newest platform; an arm64
    system image; an emulator made; the command-line tools; Homebrew. Files and folders alone: no program is run. */
export async function probeAndroid(d: ProbeDeps): Promise<Facts["android"]> {
  const home = d.home.replace(/\/+$/, "");
  const studio = (await d.disk.isDir(`/Applications/${ANDROID_STUDIO}`)) || (await d.disk.isDir(`${home}/Applications/${ANDROID_STUDIO}`));
  let brew = false;
  for (const b of BREWS) if (await d.disk.isFile(b)) { brew = true; break; }
  const facts: Facts["android"] = { studio, sdk: null, tools: false, licences: false, api: null, image: false, avd: false, cmdline: false, brew };
  const sdk = await findSdk(d);
  if (sdk !== null) {
    facts.sdk = sdk.shown;
    facts.tools = (await d.disk.isFile(`${sdk.abs}/platform-tools/adb`)) && (await d.disk.isFile(`${sdk.abs}/emulator/emulator`));
    facts.licences = await d.disk.isFile(`${sdk.abs}/licenses/android-sdk-license`);
    facts.cmdline = (await d.disk.isFile(`${sdk.abs}/cmdline-tools/latest/bin/sdkmanager`)) && (await d.disk.isFile(`${sdk.abs}/cmdline-tools/latest/bin/avdmanager`));
    const apis = (await d.disk.list(`${sdk.abs}/platforms`)).map((n) => /^android-([0-9]{2})$/.exec(n)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1])).filter(isApi);
    facts.api = apis.length > 0 ? Math.max(...apis) : null;
    // system-images/android-NN/<tag>/arm64-v8a
    for (const level of (await d.disk.list(`${sdk.abs}/system-images`)).filter((n) => /^android-[0-9A-Za-z.-]{1,20}$/.test(n))) {
      for (const tag of (await d.disk.list(`${sdk.abs}/system-images/${level}`)).filter((n) => /^[A-Za-z0-9_.-]{1,60}$/.test(n))) {
        if (await d.disk.isDir(`${sdk.abs}/system-images/${level}/${tag}/arm64-v8a`)) { facts.image = true; break; }
      }
      if (facts.image) break;
    }
  }
  // Emulators are made in ANDROID_AVD_HOME, else ~/.android/avd, each with a NAME.ini beside its folder.
  const avdHome = typeof d.env["ANDROID_AVD_HOME"] === "string" && d.env["ANDROID_AVD_HOME"].startsWith("/") ? d.env["ANDROID_AVD_HOME"] : `${home}/.android/avd`;
  facts.avd = (await d.disk.list(avdHome)).some((n) => /^[A-Za-z0-9_.-]{1,100}\.ini$/.test(n));
  return facts;
}

export async function probeAll(d: ProbeDeps): Promise<Facts> {
  const [ios, android] = await Promise.all([probeIos(d), probeAndroid(d)]);
  return { ios, android };
}

/** The disk as the checks read it: stat and readdir, false or [] on any error, a folder's first 2,000 names at most. */
export const realDisk: Disk = {
  isDir: async (p) => { try { return (await stat(p)).isDirectory(); } catch { return false; } },
  isFile: async (p) => { try { return (await stat(p)).isFile(); } catch { return false; } },
  list: async (p) => { try { return (await readdir(p)).slice(0, 2000); } catch { return []; } },
};
