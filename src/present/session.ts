/* One driving session (0.14.0; release 5 of the dev panel): while the dev panel shows a workspace's app on an Android emulator and that
   workspace's driving port is listening (src/present/drive.ts), this asks the port for the next action, one after another, as the
   person; holds what it says to the contract's shape, rate and edges; has the panel's own helper carry it out; and answers it at the
   same door. It ends when the port leaves the list (the presence tells it), after three asks in a row that failed, when the panel stops
   showing that workspace's app, or when the person presses Stop; and whichever way it ends, it leaves nothing held: no timer, no ask
   in the air, no subscription to the app's logs, no mark on the bar, and an action still waiting is answered not done.

   It has no Electron in it and asks nothing of Oerba itself: the presence gives it its doors (`io`), its hands (`act`, `scale`) and its
   eyes (`showing`), so that a test can run a whole session against stand-ins. */

import { doneBody, driveId, parseDrive, RateWindow, refusal, type DriveAction, type Outcome } from "./drive";
import type { NextRead } from "./fetch";
import type { Acted } from "../sim/emu-rules";

export interface DriveIo {
  /** One ask of the workspace's `/next`, given up at once when the signal is. */
  next(owner: string, name: string, signal: AbortSignal): Promise<NextRead>;
  /** One answer at its `/done`: whether it arrived. */
  done(owner: string, name: string, body: string): Promise<boolean>;
}

export interface SessionDeps {
  owner: string;
  name: string;
  io: DriveIo;
  /** Whether the panel still shows this workspace's app on this emulator: asked every second. */
  showing(): boolean;
  /** Has the panel's helper carry out an action; null where it did not answer in time. Given up when the signal is (the session ended). */
  act(a: DriveAction, signal: AbortSignal): Promise<Acted | null>;
  /** A screenshot's PNG as a JPEG at most 540 pixels wide, or null where it could not be made. */
  scale(png: Uint8Array): { jpeg: Uint8Array; width: number; height: number } | null;
  /** The bar says who is driving, or (null) no one is. */
  driving(by: string | null): void;
  /** The app's logs are kept, or let go, while the session runs. */
  watch(on: boolean): void;
  /** The session ended, and why; `stopped` where it was the person's Stop. Called once. */
  ended(why: string, stopped: boolean): void;
  /** The ids answered and the bodies they were answered with, kept by the presence across sessions of one workspace (at most 16): an action
      asked before a session ended, whose answer failed, is not done by the next. */
  answered?: Map<string, string>;
  now?: () => number;
  /** How often the panel is looked at, how long it waits after an ask that found nothing, and after one that failed. */
  timings?: { showingMs: number; idleMs: number; failMs: number };
}

/** How many asks in a row may fail before the session ends. */
export const MAX_FAILED_ASKS = 3;

export class DriveSession {
  private readonly ctl = new AbortController();
  private over = false;
  private by: string | null = null;
  private waiting: string | null = null;
  private fails = 0;
  /** The last 16 actions answered, by id, with the body each was answered with: the workspace serves a waiting action to every ask until it
      is answered, so one served again (our answer did not arrive) is answered again with the same body, and never done twice. */
  private readonly answered: Map<string, string>;
  private readonly rate = new RateWindow();
  private readonly timer: ReturnType<typeof setInterval>;
  private wake: (() => void) | null = null;
  private lastNotDone = false;
  private readonly t: { showingMs: number; idleMs: number; failMs: number };
  /** Resolves once the loop has ended: for a test to wait on. */
  readonly finished: Promise<void>;

  constructor(private readonly d: SessionDeps) {
    this.answered = d.answered ?? new Map();
    this.t = d.timings ?? { showingMs: 1000, idleMs: 250, failMs: 1000 };
    d.watch(true);
    this.timer = setInterval(() => { if (!d.showing()) this.end("the panel no longer shows that app"); }, this.t.showingMs);
    this.finished = this.loop();
  }

  get ending(): boolean { return this.over; }
  get owner(): string { return this.d.owner; }
  get name(): string { return this.d.name; }

  /** The person pressed Stop: the waiting action is answered so, and the session ends. */
  stop(): void { this.end("the person pressed Stop", true); }

  /** Ends the session, whichever way it came to end. An action still waiting is answered not done, saying why. */
  end(why: string, stopped = false): void {
    if (this.over) return;
    this.over = true;
    clearInterval(this.timer);
    this.ctl.abort();
    this.wake?.();
    const id = this.waiting;
    this.waiting = null;
    // Best effort, and it holds nothing: the workspace's own tool gives up on its own if this never arrives.
    if (id !== null) void this.d.io.done(this.d.owner, this.d.name, doneBody(id, { ok: false, why: stopped ? "the person pressed Stop" : `Oerba Desktop stopped driving: ${why}` })).catch(() => false);
    this.d.watch(false);
    this.d.driving(null);
    this.d.ended(why, stopped);
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.wake = null; resolve(); }, ms);
      this.wake = () => { clearTimeout(timer); this.wake = null; resolve(); };
    });
  }

  private async loop(): Promise<void> {
    while (!this.over) {
      const r: NextRead = await this.d.io.next(this.d.owner, this.d.name, this.ctl.signal).catch((): NextRead => ({ kind: "failed" }));
      if (this.over) break;
      if (r.kind === "failed") {
        if (++this.fails >= MAX_FAILED_ASKS) { this.end("three asks in a row failed"); break; }
        await this.pause(this.t.failMs);
        continue;
      }
      this.fails = 0;
      if (r.kind === "none") { await this.pause(this.t.idleMs); continue; }
      await this.one(r.body);
      // As after nothing waiting: a refused or malformed action, or an answer served again, does not make a hot loop of asks.
      if (this.lastNotDone && !this.over) await this.pause(this.t.idleMs);
    }
  }

  /** One action read: decided, done, and answered, unless the session ended meanwhile (end() answered it). One whose id cannot be read
      is not answered: there is nothing to answer it by. */
  private async one(body: Record<string, unknown>): Promise<void> {
    this.lastNotDone = true;
    const id = driveId(body);
    if (id === null) return;
    const before = this.answered.get(id);
    if (before !== undefined) { await this.d.io.done(this.d.owner, this.d.name, before).catch(() => false); return; }
    this.waiting = id;
    const out = await this.decide(body).catch((): Outcome => ({ ok: false, why: "Oerba Desktop could not do that" }));
    // An action given up when the session ended was answered then (end()); this one's answer is not sent.
    if (this.over) return;
    this.waiting = null;
    this.lastNotDone = !out.ok;
    const text = doneBody(id, out);
    this.answered.set(id, text);
    if (this.answered.size > 16) this.answered.delete(this.answered.keys().next().value as string);
    await this.d.io.done(this.d.owner, this.d.name, text).catch(() => false);
  }

  private async decide(body: Record<string, unknown>): Promise<Outcome> {
    const a = parseDrive(body);
    if (a === null) return { ok: false, why: "that is not an action Oerba Desktop does" };
    // The bar says who drives from the first action it takes in, whatever comes of it.
    if (this.by !== a.by) { this.by = a.by; this.d.driving(a.by); }
    if (!this.rate.allow((this.d.now ?? Date.now)())) return { ok: false, why: "too many actions: at most five a second" };
    const barred = refusal(a);
    if (barred !== null) return { ok: false, why: barred };
    const r = await this.d.act(a, this.ctl.signal);
    if (r === null) return { ok: false, why: "the emulator did not answer in time" };
    if (!r.ok) return { ok: false, why: r.why };
    if (a.act === "look") {
      if (!r.png) return { ok: false, why: "the emulator gave no picture" };
      const shot = this.d.scale(r.png);
      return shot === null ? { ok: false, why: "the screenshot was too large to send" } : { ok: true, why: "", image: shot };
    }
    if (a.act === "logs") return { ok: true, why: "", lines: r.lines ?? [] };
    return { ok: true, why: "" };
  }
}
