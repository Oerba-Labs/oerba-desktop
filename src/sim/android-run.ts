/* Runs the Android SDK's own tools for the dev panel (0.10.0): its `emulator` and `adb`, found where Set up a device finds the SDK
   (ANDROID_HOME, ANDROID_SDK_ROOT, then ~/Library/Android/sdk), each by its absolute path with fixed words, never a shell, with a
   timeout and a bounded output (src/sim/run.ts's runner). The only variable parts are an AVD's name and a serial adb listed, each held
   to its shape (src/sim/android.ts), and a port held to an integer.

   What it changes: it starts an emulator, with no window of its own (the panel shows it), and stops the ones it started when the app
   quits, since such an emulator has no window to close; it maps one of the emulator's own ports to the Mac's, the port of the app's
   forward (`adb reverse`); it puts Expo Go in, Expo's own build for the project's SDK and only one this release carries by its digest;
   and it opens the forward's address in Expo Go. It never makes, wipes or deletes an emulator. It starts only from a press of the
   person's, through the presence (src/present/presence.ts): no bridge, IPC or page reaches it. */

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { findSdk, realDisk, type Disk } from "../devsetup/probe";
import { avdLabel, emulatorArgs, emulators, expoGoVersion, EXPO_GO_PACKAGE, hasExpoGo, isEmulatorSerial, openArgs, opened, parseAdbDevices, parseAvdName, parseAvds, pickEmulator, reverseArgs, type AndroidOutcome, type Emulator } from "./android";
import { isPort } from "./decide";
import { EXPO_GO_BUILDS, parseVersion, planExpoGo, type Build, type Progress } from "./expogo";
import { envRunner, realRunner, type Runner } from "./run";

const QUICK = 15_000;
/** How long a start may take, in one-second looks: an emulator's first start, with no snapshot, took 100 s on this Mac. */
const BOOT_LOOKS = 240;

export interface AndroidSdk { root: string; adb: string; emulator: string }

/** Starts a program that runs on by itself (the emulator): no shell, no window of the app's, its output let go, not waited for. True if
    it was started. */
export type Starter = (file: string, args: readonly string[], env: Record<string, string>) => boolean;

export const realStarter: Starter = (file, args, env) => {
  try {
    const c = spawn(file, [...args], { detached: true, stdio: "ignore", env });
    c.on("error", () => undefined);
    c.unref();
    return c.pid !== undefined;
  } catch { return false; }
};

/** What the emulator, adb and the panel's helper are started with, built rather than inherited: the account's names and folders, a fixed PATH, the SDK as
    ANDROID_HOME and, where the person set one, their AVD folder. Nothing of the app's own environment passes but those, so no variable
    of the app's reaches the emulator, adb or the helper (ANDROID_SERIAL, which would aim adb at another device, ANDROID_ADB_SERVER_PORT,
    which would give the app's adb and the helper's different servers, and SERVE_EMU_SCRCPY_BASE_URL, among them). */
export function androidEnv(from: Readonly<Record<string, string | undefined>>, sdkRoot: string): Record<string, string> {
  const env: Record<string, string> = { PATH: `${sdkRoot}/platform-tools:${sdkRoot}/emulator:/usr/bin:/bin:/usr/sbin:/sbin`, ANDROID_HOME: sdkRoot, NO_COLOR: "1" };
  for (const k of ["HOME", "TMPDIR", "USER", "LOGNAME"] as const) {
    const v = from[k];
    if (typeof v === "string" && v !== "" && !v.includes("\0")) env[k] = v;
  }
  const avdHome = from["ANDROID_AVD_HOME"];
  if (typeof avdHome === "string" && avdHome.startsWith("/") && !avdHome.includes("\0")) env["ANDROID_AVD_HOME"] = avdHome;
  return env;
}

/** Everything the Android press touches: the self-test and the unit tests put stand-ins here; the app never does. */
export interface AndroidDeps {
  run: Runner;
  start: Starter;
  /** The SDK, with its adb and emulator, or null. */
  sdk(): Promise<AndroidSdk | null>;
  /** The app's environment, which androidEnv narrows. */
  env: Readonly<Record<string, string | undefined>>;
  sleep(ms: number): Promise<void>;
}

/** The SDK found as Set up a device finds it, with its adb and emulator files there; else null. */
export async function findAndroidSdk(disk: Disk, home: string, env: Readonly<Record<string, string | undefined>>): Promise<AndroidSdk | null> {
  const sdk = await findSdk({ run: realRunner, disk, home, env });
  if (sdk === null) return null;
  const adb = `${sdk.abs}/platform-tools/adb`;
  const emulator = `${sdk.abs}/emulator/emulator`;
  return (await disk.isFile(adb)) && (await disk.isFile(emulator)) ? { root: sdk.abs, adb, emulator } : null;
}

export const realAndroid: AndroidDeps = {
  // adb and the emulator, each given the environment built for its SDK (two folders up from the program: platform-tools/adb,
  // emulator/emulator).
  run: envRunner((file) => androidEnv(process.env, path.dirname(path.dirname(file)))),
  start: realStarter,
  sdk: () => findAndroidSdk(realDisk, homedir(), process.env),
  env: process.env,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** What putting Expo Go into an emulator needs: the project's SDK, read through the forward, and the install of a carried APK. */
export interface AndroidExpo {
  sdk(port: number): Promise<number | null>;
  install(serial: string, adb: string, build: Build, progress: Progress): Promise<true | { why: string }>;
}

/** How the presence reaches Android: the app sets `expo` once it is ready; the self-test replaces both. */
export const android: { deps: AndroidDeps; expo: AndroidExpo | null } = { deps: realAndroid, expo: null };

/** The emulators this app started, this run, by serial, with the AVD each was: stopped when it quits (stopStarted). */
const startedHere = new Map<string, string>();

/** The running emulators, by AVD: each serial adb lists online, and the AVD its console names. */
async function runningAvds(run: Runner, sdk: AndroidSdk): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const devices = await run(sdk.adb, ["devices"], QUICK);
  if (devices.code !== 0) return out;
  for (const serial of parseAdbDevices(devices.stdout)) {
    const n = await run(sdk.adb, ["-s", serial, "emu", "avd", "name"], QUICK);
    const avd = n.code === 0 ? parseAvdName(n.stdout) : null;
    if (avd !== null && !out.has(avd)) out.set(avd, serial);
  }
  return out;
}

/** This Mac's emulators, the running ones with their serials; null where the SDK's emulator would not list them. It changes nothing
    (adb starts its own server the first time it is asked, as every adb command does). */
export async function listEmulators(run: Runner, sdk: AndroidSdk): Promise<Emulator[] | null> {
  const avds = await run(sdk.emulator, ["-list-avds"], QUICK);
  if (avds.code !== 0) return null;
  return emulators(parseAvds(avds.stdout), await runningAvds(run, sdk));
}

export type ReadyEmulator =
  | { kind: "ready"; emulator: Emulator & { serial: string }; booted: boolean }
  | { kind: "no-sdk" | "no-emulator" | "failed" }
  | { kind: "boot-failed" | "gone"; name: string };

/** The emulator to use, running and booted: `avd`, which must still be on the Mac (else "gone": another is never used in its place);
    with none asked for, a running one, else the first listed; started with no window and waited for until Android says its boot is
    complete. */
export async function readyEmulator(d: AndroidDeps, avd: string | null): Promise<ReadyEmulator> {
  const sdk = await d.sdk();
  if (sdk === null) return { kind: "no-sdk" };
  const list = await listEmulators(d.run, sdk);
  if (list === null) return { kind: "failed" };
  if (avd !== null && !list.some((e) => e.avd === avd)) return { kind: "gone", name: avdLabel(avd) };
  const pick = pickEmulator(list, avd);
  if (pick === null) return { kind: "no-emulator" };
  if (pick.serial !== null) return { kind: "ready", emulator: { ...pick, serial: pick.serial }, booted: false };
  const args = emulatorArgs(pick.avd);
  if (args === null || !d.start(sdk.emulator, args, androidEnv(d.env, sdk.root))) return { kind: "boot-failed", name: pick.name };
  for (let i = 0; i < BOOT_LOOKS; i++) {
    await d.sleep(1000);
    const serial = (await runningAvds(d.run, sdk)).get(pick.avd);
    if (serial === undefined) continue;
    startedHere.set(serial, pick.avd);
    const b = await d.run(sdk.adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], QUICK);
    if (b.code === 0 && b.stdout.trim() === "1") return { kind: "ready", emulator: { ...pick, serial }, booted: true };
  }
  return { kind: "boot-failed", name: pick.name };
}

/** How many emulators this app started this run and has not stopped. */
export const startedCount = (): number => startedHere.size;

/** Stops the emulators this app started this run (`adb -s <serial> emu kill`, which saves its quick-boot state as closing its window
    would): they have no window, so nothing else would. Each is asked its AVD first, and stopped only if it is still the one started
    there: one the person started is let be, even at a serial one of the app's had before. */
export async function stopStarted(d: AndroidDeps): Promise<number> {
  if (startedHere.size === 0) return 0;
  const sdk = await d.sdk();
  if (sdk === null) return 0;
  let stopped = 0;
  for (const [serial, avd] of [...startedHere]) {
    startedHere.delete(serial);
    if (!isEmulatorSerial(serial)) continue;
    const n = await d.run(sdk.adb, ["-s", serial, "emu", "avd", "name"], QUICK);
    if (n.code !== 0 || parseAvdName(n.stdout) !== avd) continue;
    if ((await d.run(sdk.adb, ["-s", serial, "emu", "kill"], QUICK)).code === 0) stopped++;
  }
  return stopped;
}

/** The whole press for a forward that took `port` here: the emulator ready, its localhost:<port> the Mac's, Expo Go put in where it
    has none for the project's SDK, and exp://127.0.0.1:<port> opened in it. */
export async function openOnEmulator(port: number, d: AndroidDeps, opts: { avd: string | null; expo: AndroidExpo | null; said?: (status: string) => void }): Promise<AndroidOutcome> {
  if (!isPort(port)) return { kind: "failed" };
  const sdk = await d.sdk();
  if (sdk === null) return { kind: "no-sdk" };
  const ready = await readyEmulator(d, opts.avd);
  if (ready.kind === "boot-failed" || ready.kind === "gone") return ready;
  if (ready.kind !== "ready") return { kind: ready.kind };
  const { avd, serial, name } = ready.emulator;
  const rev = reverseArgs(serial, port);
  if (rev === null || (await d.run(sdk.adb, rev, QUICK)).code !== 0) return { kind: "open-failed", name };

  // The Expo Go there, by its version as the package manager gives it; "unknown" if it is there and that could not be read.
  const listed = await d.run(sdk.adb, ["-s", serial, "shell", "pm", "list", "packages", EXPO_GO_PACKAGE], QUICK);
  if (listed.code !== 0) return { kind: "failed" };
  let installed: string | "unknown" | null = null;
  if (hasExpoGo(listed.stdout)) {
    const v = await d.run(sdk.adb, ["-s", serial, "shell", "dumpsys", "package", EXPO_GO_PACKAGE], QUICK);
    installed = (v.code === 0 ? expoGoVersion(v.stdout) : null) ?? "unknown";
  }
  let put: string | undefined;
  if (!opts.expo) {
    if (installed === null) return { kind: "no-expo-go", name };
  } else {
    const plan = planExpoGo(installed, await opts.expo.sdk(port).catch(() => null), EXPO_GO_BUILDS, "android");
    if (plan.kind === "missing") return { kind: "no-expo-go", name };
    if (plan.kind === "unknown-sdk") return { kind: "expo-go-unknown-sdk", name, sdk: plan.sdk, known: Object.keys(EXPO_GO_BUILDS).map(Number) };
    if (plan.kind === "install") {
      // Android puts no older build over a newer, and Oerba does not uninstall the person's Expo Go (its sign-in and its list of projects
      // with it) on the word of a workspace's manifest: the person is told, and does it.
      const have = typeof installed === "string" ? parseVersion(installed) : null;
      const want = parseVersion(plan.build.version);
      if (have && want && (have[0]! > want[0]! || (have[0] === want[0] && (have[1]! > want[1]! || (have[1] === want[1] && have[2]! > want[2]!))))) {
        return { kind: "expo-go-newer", name, have: installed as string, want: plan.build.version, sdk: plan.sdk };
      }
      const say = opts.said ?? (() => undefined);
      say(plan.replacing && typeof installed === "string" ? `Putting Expo Go ${plan.sdk} into ${name}, in place of Expo Go ${installed}…` : `Putting Expo Go ${plan.sdk} into ${name}…`);
      const done = await opts.expo.install(serial, sdk.adb, plan.build, (pc) => say(`Downloading Expo Go ${plan.sdk} for ${name}… ${pc}%`));
      if (done !== true) return { kind: "expo-go-failed", name, why: done.why };
      say(`Opening the app in Expo Go ${plan.build.version}…`);
      put = plan.build.version;
    }
  }
  const o = openArgs(serial, port);
  const r = o === null ? null : await d.run(sdk.adb, o, QUICK);
  if (r === null || r.code !== 0 || !opened(r.stdout)) return { kind: "open-failed", name };
  return { kind: "opened", avd, serial, name, booted: ready.booted, port, ...(put !== undefined ? { put } : {}) };
}

/** Quits Expo Go on each running emulator (`am force-stop`), for Forget Workspaces Allowed to Run, so that no workspace's app let run
    before goes on running and reloading. Nothing else is stopped; none is started. */
export async function quitExpoGoOnEmulators(d: AndroidDeps): Promise<void> {
  const sdk = await d.sdk();
  if (sdk === null) return;
  for (const serial of (await runningAvds(d.run, sdk)).values()) await d.run(sdk.adb, ["-s", serial, "shell", "am", "force-stop", EXPO_GO_PACKAGE], QUICK);
}

/** The label of an emulator not listed (the panel's own fallback). */
export const emulatorName = (avd: string | null): string => (avd ? avdLabel(avd) : "Android emulator");
