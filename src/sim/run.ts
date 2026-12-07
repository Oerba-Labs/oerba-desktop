/* Runs the Xcode tools for "Open in Dev Panel" on an iOS simulator, one press at a time. Every command is a fixed absolute program with fixed words,
   never a shell, with a timeout and a bounded output; the only variable parts are a UDID held to a UUID's shape and a port held to an
   integer, both checked again here. It starts only from the app's own menu (presence.ts): no bridge, IPC or page reaches it.
   Booting a simulator is the only thing it changes on the Mac: it never erases, shuts down, creates or deletes one. Since 0.9.0 it
   puts one app into a simulator, Expo Go, Expo's own build for the project's SDK and only one this release carries by its digest
   (src/sim/expogo.ts), where the device has none or one for another SDK. */

import { execFile } from "node:child_process";
import { DEVICE_HUB_ID, deviceHubUrl, EXPO_GO, expoUrl, isUdid, parseDevices, pickDevice, SIMULATOR_ID, type Device, type Outcome } from "./decide";
import { appContainer, parseVersion, planExpoGo, type Build, type Progress } from "./expogo";

export interface Ran { code: number | null; stdout: string }
/** Runs one program. The self-test and the unit tests put a stand-in here; the app never does. */
export type Runner = (file: string, args: readonly string[], timeoutMs: number) => Promise<Ran>;

const XCRUN = "/usr/bin/xcrun";
const XCODE_SELECT = "/usr/bin/xcode-select";
const PLUTIL = "/usr/bin/plutil";
const OPEN = "/usr/bin/open";
const QUICK = 15_000;
const LIST = 30_000;
const BOOT = 120_000;

/** Bounded: an output over 4 MB (the device list of a Mac with many simulators is about 100 kB) is an error, not memory. */
export const realRunner: Runner = (file, args, timeoutMs) => runOne(file, args, timeoutMs, undefined);

/** A runner that gives each program the environment `envFor` builds for it, and nothing else of the app's (the Android SDK's tools,
    0.10.0, src/sim/android-run.ts). */
export const envRunner = (envFor: (file: string) => Record<string, string>): Runner => (file, args, timeoutMs) => runOne(file, args, timeoutMs, envFor(file));

function runOne(file: string, args: readonly string[], timeoutMs: number, env: Record<string, string> | undefined): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(file, [...args], { timeout: timeoutMs, maxBuffer: 4_000_000, windowsHide: true, ...(env ? { env } : {}) }, (err, stdout) => {
      const code = err === null ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null;
      resolve({ code, stdout: typeof stdout === "string" ? stdout : "" });
    });
  });
}

/** What putting Expo Go in needs (0.9.0): the project's SDK, read from its Metro's manifest through the forward at a port; the person's
    home, where the simulators' folders are; the install of a carried build into one device; and a line for the panel while it goes. */
export interface ExpoGoDeps {
  sdk(port: number): Promise<number | null>;
  home: string;
  install(udid: string, build: Build, progress: Progress): Promise<true | { why: string }>;
}

/** How the menu's press runs its programs, and puts Expo Go in. The app sets `expo` once it is ready; the self-test replaces both. */
export const simulator: { run: Runner; expo: ExpoGoDeps | null } = { run: realRunner, expo: null };

/** Shows a device: in Device Hub (Xcode 27) by its bundle id and deep link, else in Simulator (Xcode 26 and earlier) by its bundle id.
    True if either opened. Only a press without the dev panel shows a device, which the app no longer makes. */
export async function showDevice(udid: string, run: Runner): Promise<boolean> {
  if (!isUdid(udid)) return false;
  const hub = deviceHubUrl(udid);
  return (hub !== null && (await run(OPEN, ["-b", DEVICE_HUB_ID, hub], QUICK)).code === 0) ||
    (await run(OPEN, ["-b", SIMULATOR_ID, "--args", "-CurrentDeviceUDID", udid], QUICK)).code === 0;
}

/** The Mac's available iOS simulators, read from simctl; it changes nothing. Xcode itself is asked for first, not only the command
    line tools: `xcode-select -p` before anything, since `xcrun` with no tools at all offers to install some. */
export async function listDevices(run: Runner): Promise<{ kind: "ok"; devices: Device[] } | { kind: "no-xcode" } | { kind: "failed" }> {
  if ((await run(XCODE_SELECT, ["-p"], QUICK)).code !== 0) return { kind: "no-xcode" };
  if ((await run(XCRUN, ["--find", "simctl"], QUICK)).code !== 0) return { kind: "no-xcode" };
  const list = await run(XCRUN, ["simctl", "list", "devices", "--json"], LIST);
  if (list.code !== 0) return { kind: "failed" };
  return { kind: "ok", devices: parseDevices(list.stdout) };
}

/** Forget's stop (0.6.3): Expo Go quit on each booted simulator, by `simctl terminate <udid> host.exp.Exponent`, so that no
    workspace's code let run before goes on running and reloading. A device not running it is let be (simctl says so, and that is
    ignored); nothing else is touched. Returns how many it quit. */
export async function quitExpoGo(run: Runner): Promise<number> {
  const listed = await listDevices(run);
  if (listed.kind !== "ok") return 0;
  let quit = 0;
  for (const d of listed.devices) {
    if (!d.booted || !isUdid(d.udid)) continue;
    if ((await run(XCRUN, ["simctl", "terminate", d.udid, EXPO_GO], QUICK)).code === 0) quit++;
  }
  return quit;
}

/** The device to use, booted and ready: `udid` when this Mac still has it, otherwise one picked (pickDevice). Read-only until it
    boots a simulator that was shut down. The dev panel opened on its own uses this alone; a press goes on to open the app. */
export async function readyDevice(run: Runner, udid: string | null): Promise<{ kind: "ready"; device: Device; booted: boolean } | { kind: "no-xcode" | "failed" | "no-iphone" | "boot-failed" }> {
  const listed = await listDevices(run);
  if (listed.kind !== "ok") return { kind: listed.kind };
  const pick = pickDevice(listed.devices, udid);
  if (pick.kind === "none") return { kind: "no-iphone" };
  if (!isUdid(pick.device.udid)) return { kind: "failed" };
  if (pick.kind === "boot") {
    if ((await run(XCRUN, ["simctl", "boot", pick.device.udid], QUICK)).code !== 0) return { kind: "boot-failed" };
    // Boots asynchronously: wait until it is up (this reads, it changes nothing), or the address would meet a device not ready for it.
    if ((await run(XCRUN, ["simctl", "bootstatus", pick.device.udid], BOOT)).code !== 0) return { kind: "boot-failed" };
  }
  return { kind: "ready", device: pick.device, booted: pick.kind === "boot" };
}

/** The whole sequence for a forward that took `port` here. Read-only until it boots a simulator. With `window` false the device is
    not shown in Device Hub: the dev panel shows it instead, once the sequence has opened the address. `udid` is the device to
    use when it is still on this Mac (one the dev panel listed or shows, or the one last used for this workspace); otherwise one is
    picked. */
export async function openInSimulator(port: number, run: Runner, opts: { window: boolean; udid?: string | null; expo?: ExpoGoDeps | null; said?: (status: string) => void } = { window: true }): Promise<Outcome> {
  const url = expoUrl(port);
  if (url === null) return { kind: "failed" };

  const ready = await readyDevice(run, opts.udid ?? null);
  if (ready.kind !== "ready") return { kind: ready.kind };
  const { udid, name } = ready.device;
  // If the window does not open, that does not stop the address being opened, and is said at the end.
  const shown = opts.window ? await showDevice(udid, run) : true;

  const container = await run(XCRUN, ["simctl", "get_app_container", udid, EXPO_GO], QUICK);
  let put: string | undefined;
  if (!opts.expo) {
    if (container.code !== 0) return { kind: "no-expo-go", name };
  } else {
    // The Expo Go there, by the version its own Info.plist gives, read only inside this device's folder; "unknown" if it is there and
    // that could not be read. Then the project's SDK, from its manifest; then what to do (expogo.ts, planExpoGo).
    let installed: string | "unknown" | null = null;
    if (container.code === 0) {
      const app = appContainer(container.stdout, opts.expo.home, udid);
      const v = app === null ? null : await run(PLUTIL, ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", `${app}/Info.plist`], QUICK);
      installed = v !== null && v.code === 0 && parseVersion(v.stdout) !== null ? v.stdout.trim() : "unknown";
    }
    const plan = planExpoGo(installed, await opts.expo.sdk(port).catch(() => null));
    if (plan.kind === "missing") return { kind: "no-expo-go", name };
    if (plan.kind === "unknown-sdk") return { kind: "expo-go-unknown-sdk", name, sdk: plan.sdk };
    if (plan.kind === "install") {
      const say = opts.said ?? (() => undefined);
      // A replace is said, with the version it replaces: one Expo Go runs one SDK, so the project's SDK is what decides.
      const was = plan.replacing && typeof installed === "string" ? parseVersion(installed) : null;
      say(was ? `Putting Expo Go ${plan.sdk} into ${name}, in place of Expo Go ${was.join(".")}…` : `Putting Expo Go ${plan.sdk} into ${name}…`);
      const done = await opts.expo.install(udid, plan.build, (pc) => say(`Downloading Expo Go ${plan.sdk} for ${name}… ${pc}%`));
      if (done !== true) return { kind: "expo-go-failed", name, why: done.why };
      say(`Opening the app in Expo Go ${plan.build.version}…`);
      put = plan.build.version;
    }
  }
  if ((await run(XCRUN, ["simctl", "openurl", udid, url], QUICK)).code !== 0) return { kind: "open-failed", name };
  return { kind: "opened", udid, name, booted: ready.booted, port, shown, ...(put !== undefined ? { put } : {}) };
}

/** One press at a time: a press while another runs is ignored (false). `changed` hears each press begin and end (0.11.0: the dev panel's
    bar holds the other platform's tab while a device press runs). */
export class OnePress {
  private busy = false;
  constructor(private readonly changed: (busy: boolean) => void = () => undefined) {}
  get running(): boolean { return this.busy; }
  async run<T>(f: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
    if (this.busy) return { ran: false };
    this.busy = true;
    // A listener that fails (the bar's view going as it is told) never holds the press, nor Forget's stop, which waits for it.
    const tell = (on: boolean): void => { try { this.changed(on); } catch { /* the press goes on */ } };
    try { tell(true); return { ran: true, value: await f() }; } finally { this.busy = false; tell(false); }
  }
}
