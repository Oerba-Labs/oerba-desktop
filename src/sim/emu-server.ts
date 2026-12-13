/* Runs the Android dev panel's helper (src/sim/emu-front.ts) for one emulator: Oerba's own front for Expo's serve-emu, in a utility
   process of the app's (Electron's Node), with words of the app's own (the serial adb listed and the AVD's name) and an environment
   built here, not inherited. One at a time; the panel (src/sim/panel.ts) starts it after the person's press, and stops it when it
   closes, moves to another device, the window closes or the app quits. Its port and token come back by the utility process's own
   channel, never its output. Stopped, it ends serve-emu's sessions, which takes scrcpy's server off the device. */

import { app, utilityProcess, type UtilityProcess } from "electron";
import path from "node:path";
import { avdOf } from "./android";
import { androidEnv, type AndroidSdk } from "./android-run";
import { frontArgs, readMessage, type Acted } from "./emu-rules";
import { ACT_TIMEOUT_MS, wire, type DriveAction } from "../present/drive";
import { refusals } from "../shell/hardening";
import type { SimServing, Started } from "./server";

/** How long a start may take: serve-emu's router listens at once; the device's picture starts with the page. */
const START_MS = 30_000;
const STOP_MS = 10_000;

/** Where the helper is: the folder scripts/stage-serve-emu.mjs staged, in the app's Resources, outside app.asar, once packaged, and
    beside the development bundle otherwise. */
export function emuFrontEntry(): string {
  const root = app.isPackaged ? path.join(process.resourcesPath, "serve-emu") : path.join(__dirname, "resources", "serve-emu");
  return path.join(root, "oerba", "front.mjs");
}

export class EmuServer implements SimServing {
  private child: UtilityProcess | null = null;
  private current: Extract<Started, { origin: string }> | null = null;
  private starting: Promise<Started> | null = null;
  private epoch = 0;
  /** The actions given to the helper that it has not yet answered, by the number each was sent under (0.14.0). */
  private readonly waiting = new Map<number, (a: Acted | null) => void>();
  private sent = 0;
  onGone?: () => void;

  /** `sdk` gives the SDK whose adb serve-emu runs (by PATH, which the environment names first). */
  constructor(private readonly sdk: () => Promise<AndroidSdk | null>) {}

  get running(): Extract<Started, { origin: string }> | null { return this.current; }
  get alive(): boolean { return this.child !== null; }

  /** Starts the helper for this emulator (`id` is its `avd:<name>`, `serial` what adb listed), or returns the one already running for it. */
  async start(id: string, serial?: string): Promise<Started> {
    if (this.current?.udid === id && this.current.serial === serial && this.child) return this.current;
    if (this.starting) return { why: "the dev panel is still starting" };
    const e = this.epoch;
    this.starting = (async (): Promise<Started> => {
      await this.halt();
      return this.epoch === e ? this.spawn(id, serial) : { why: "the panel was closed while it started" };
    })();
    try { return await this.starting; } finally { this.starting = null; }
  }

  private async spawn(id: string, serial: string | undefined): Promise<Started> {
    const args = frontArgs(serial, avdOf(id));
    if (args === null) return { why: "that emulator could not be named" };
    const sdk = await this.sdk();
    if (sdk === null) return { why: "Android's SDK is not on this Mac" };
    return new Promise((resolve) => {
      let child: UtilityProcess;
      try {
        child = utilityProcess.fork(emuFrontEntry(), args, { stdio: "ignore", serviceName: "Oerba dev panel (Android)", env: androidEnv(process.env, sdk.root) });
      } catch {
        resolve({ why: "its helper could not be started" });
        return;
      }
      this.child = child;
      let done = false;
      const finish = (r: Started): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if ("origin" in r) this.current = r;
        resolve(r);
      };
      const timer = setTimeout(() => { finish({ why: "it did not start in time" }); void this.stop(); }, START_MS);
      child.on("message", (raw: unknown) => {
        const m = readMessage(raw);
        if (m === null) return;
        if (m.type === "ready") finish({ origin: `http://127.0.0.1:${m.port}`, port: m.port, token: m.token, udid: id, serial: args[0]! });
        else if (m.type === "refused") refusals.push(`emu-front:${m.what}`);
        else if (m.type === "acted") { const done = this.waiting.get(m.n); this.waiting.delete(m.n); done?.(m); }
        else finish({ why: m.why });
      });
      child.on("exit", () => {
        const unasked = this.child === child;
        if (unasked) { this.child = null; this.current = null; for (const w of this.waiting.values()) w(null); this.waiting.clear(); }
        if (done && unasked) this.onGone?.();
        finish({ why: "its helper stopped while starting" });
      });
    });
  }

  async stop(): Promise<void> {
    this.epoch++;
    await this.halt();
  }

  /** Gives the helper one action to carry out (0.14.0), and waits for how it came out: null if it did not say within the time, or the
      helper went. The command is the app's own reading of the workspace's words, and the helper holds it to its shape again. */
  act(action: DriveAction, timeoutMs = ACT_TIMEOUT_MS, signal?: AbortSignal): Promise<Acted | null> {
    const child = this.child;
    if (!child || !this.current || signal?.aborted) return Promise.resolve(null);
    const n = ++this.sent;
    return new Promise((resolve) => {
      const finish = (a: Acted | null): void => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); this.waiting.delete(n); resolve(a); };
      const onAbort = (): void => finish(null);
      const timer = setTimeout(() => finish(null), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.set(n, finish);
      if (!this.post(child, { type: "act", n, action: wire(action) })) finish(null);
    });
  }

  /** Has the helper keep the app's logs, or let them go, while a driving session runs (0.14.0). */
  watch(on: boolean): void {
    if (this.child) this.post(this.child, { type: "watch", on });
  }

  private post(child: UtilityProcess, m: unknown): boolean {
    try { child.postMessage(m); return true; } catch { return false; }
  }

  /** Asks the helper to stop (it ends serve-emu's sessions first), then kills it if it has not gone in time. */
  private async halt(): Promise<void> {
    const child = this.child;
    this.current = null;
    if (!child) return;
    this.child = null;
    // Nothing waits on a helper that is going: each action it was given is answered as not done.
    for (const done of this.waiting.values()) done(null);
    this.waiting.clear();
    await new Promise<void>((resolve) => {
      let gone = false;
      const t = setTimeout(() => { if (!gone) child.kill(); resolve(); }, STOP_MS);
      child.once("exit", () => { gone = true; clearTimeout(t); resolve(); });
      try { child.postMessage({ type: "stop" }); } catch { child.kill(); }
    });
  }
}
