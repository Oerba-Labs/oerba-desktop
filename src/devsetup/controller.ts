/* The dev panel's Set up a device (0.9.0): which of its screens is shown (the two platforms' cards, one platform's steps, or the
   prompt for the person's agent), the checks asked again every few seconds while it is shown, so that each step ticks itself, and
   what the bar's presses do. A press names a screen, a step by its id (src/devsetup/steps.ts, STEP_IDS), or one of a few words; the
   command copied and the page or app opened are this app's own for that step, from what the checks read, never words from the
   bar. Nothing here installs anything: it copies, opens Xcode, Android Studio, the App Store or Google's page, and checks. */

import { agentPrompt, isStepId, platformView, promptCounts, stepOf, type Facts, type OpenTarget, type Platform, type PlatformView } from "./steps";

export type SetupView = "cards" | "ios" | "android" | "agent";

/** What the bar draws while Set up a device is shown. */
export interface SetupBar {
  view: SetupView;
  ios: PlatformView;
  android: PlatformView;
  /** The agent's prompt, for the platforms it was asked from, and how many steps it leaves to the agent and to the person. */
  prompt: string;
  left: number;
  mine: number;
  /** "Checking…" until the first check is back, then when the last was. */
  checked: string;
  /** What was just copied (a step's id, or "agent"), for its tick; null otherwise. */
  copied: string | null;
  /** Whether a device is shown behind it, to go back to. */
  back: boolean;
}

export interface SetupHooks {
  probe(): Promise<Facts>;
  /** Shows Set up a device in the panel, opening the panel if it is closed; or draws it again. */
  show(bar: SetupBar): void;
  /** Takes it away: the panel shows its device again, or says why not. */
  hide(): void;
  /** Whether Set up a device is in sight: the panel open on a platform's tab, in its room, showing it. */
  shown(): boolean;
  copy(text: string): void;
  open(target: OpenTarget): void;
  /** The panel starts a device (the room's app where its Metro listens), once iOS is ready. */
  startDevice(platform: "ios" | "android"): void;
  /** Whether the panel shows a device. */
  hasDevice(): boolean;
}

/** How often the steps are checked while shown. */
export const EVERY_MS = 5_000;
const COPIED_MS = 2_000;

export class DevSetup {
  private view: SetupView = "cards";
  /** The platforms the agent's prompt is for: those not ready, from the cards; the one shown, from its steps. */
  private agentFor: Platform[] = ["ios", "android"];
  private facts: Facts | null = null;
  private timer: NodeJS.Timeout | null = null;
  private copied: string | null = null;
  private copiedTimer: NodeJS.Timeout | null = null;
  private checking = false;
  private checkedAt = 0;
  private active = false;

  constructor(private readonly hooks: SetupHooks, private readonly every = EVERY_MS, private readonly now: () => number = Date.now) {}

  /** Whether it is shown. */
  get isActive(): boolean { return this.active; }
  /** What was read last, for a test. */
  get read(): Facts | null { return this.facts; }

  /** Shows Set up a device, on a screen (the cards, or one platform's steps), and checks at once and then every few seconds. */
  open(view: SetupView = "cards"): void {
    this.view = view;
    if (view === "agent") this.agentFor = ["ios", "android"];
    this.active = true;
    this.draw();
    void this.check();
  }

  /** Seen again (a platform's tab chosen, or the panel back in its room): checks at once, and goes on checking. */
  resume(): void { if (this.active && this.timer === null) void this.check(); }

  /** Takes it away and stops checking. */
  close(): void {
    if (!this.active) return;
    this.active = false;
    this.stop();
    this.hooks.hide();
  }

  /** The panel closed, or moved on: no more checking, nothing drawn. */
  forget(): void {
    this.active = false;
    this.stop();
  }

  /** A press in the bar: a screen, a step's copy or open, Check now, Back, or Start. Anything else does nothing. */
  act(action: string): void {
    if (!this.active) return;
    if (action === "setup-ios" || action === "setup-android" || action === "setup-cards") {
      this.view = action === "setup-ios" ? "ios" : action === "setup-android" ? "android" : "cards";
      this.draw();
    } else if (action === "setup-agent") {
      // From a platform's steps, the prompt is for that platform; from the cards, for each that is not ready.
      this.agentFor = this.view === "ios" || this.view === "android" ? [this.view] : this.notReady();
      this.view = "agent";
      this.draw();
    } else if (action === "setup-check") void this.check();
    else if (action === "setup-close") this.close();
    else if (action === "setup-start" || action === "setup-start-android") {
      // Start, on a platform's card once it is ready (0.11.0: Android's too): that platform's tab, and its device.
      const platform = action === "setup-start" ? "ios" : "android";
      if (this.facts && platformView(platform, this.facts).ready) { this.close(); this.hooks.startDevice(platform); }
    }
    else if (action === "setup-copy-agent") { if (this.facts) this.copy(agentPrompt(this.facts, this.agentFor), "agent"); }
    else if (action.startsWith("copy:") || action.startsWith("open:")) {
      const id = action.slice(5);
      if (!isStepId(id) || !this.facts) return;
      const step = stepOf(id, this.facts);
      if (!step) return;
      if (action.startsWith("copy:") && step.command) this.copy(step.command, id);
      if (action.startsWith("open:") && step.open) this.hooks.open(step.open);
    }
  }

  /** Asks every check once and draws what it read; the next check follows a few seconds later while it is shown. */
  async check(): Promise<void> {
    if (!this.active || this.checking) return;
    this.stop();
    // Out of sight (the panel on Browser, or stepped aside), the checks pause: a timer set before it went out of sight asks
    // nothing, and resume() asks again when it is seen. The first check, on opening, is made whatever.
    if (this.facts !== null && !this.hooks.shown()) return;
    this.checking = true;
    try { this.facts = await this.hooks.probe(); this.checkedAt = this.now(); } catch { /* the next check asks again */ }
    finally { this.checking = false; }
    if (!this.active) return;
    this.draw();
    if (!this.hooks.shown()) return;
    this.timer = setTimeout(() => { void this.check(); }, this.every);
    this.timer.unref?.();
  }

  private notReady(): Platform[] {
    if (!this.facts) return ["ios", "android"];
    const left = (["ios", "android"] as const).filter((p) => !platformView(p, this.facts as Facts).ready);
    return left.length > 0 ? left : ["ios", "android"];
  }

  private copy(text: string, what: string): void {
    this.hooks.copy(text);
    this.copied = what;
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => { this.copied = null; if (this.active) this.draw(); }, COPIED_MS);
    this.copiedTimer.unref?.();
    this.draw();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The bar's state now. Before the first check is back, every step reads as not done, and the bar says it is checking. */
  bar(): SetupBar {
    const f = this.facts ?? EMPTY;
    const counts = promptCounts(f, this.agentFor);
    return {
      view: this.view,
      ios: platformView("ios", f),
      android: platformView("android", f),
      prompt: agentPrompt(f, this.agentFor),
      left: counts.left,
      mine: counts.mine,
      checked: this.facts === null ? "Checking…" : checkedWords(this.now() - this.checkedAt),
      copied: this.copied,
      back: this.hooks.hasDevice(),
    };
  }

  private draw(): void { if (this.active) this.hooks.show(this.bar()); }
}

/** How long ago the last check was, as the bar says it. */
export function checkedWords(ms: number): string {
  return ms < 10_000 ? "Checked a moment ago" : ms < 60_000 ? `Checked ${Math.floor(ms / 1000)} seconds ago` : "Checked a while ago";
}

const EMPTY: Facts = {
  ios: { xcode: null, ready: false, runtime: null, iphone: false, iphoneType: null },
  android: { studio: false, sdk: null, tools: false, licences: false, api: null, image: false, avd: false, cmdline: false, brew: false },
};
