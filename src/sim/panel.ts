/* The dev panel (the iPhone panel until 0.6.0): a column at the right of Oerba's window, drawn by the app beside Oerba's page, which
   it does not touch. Its bar is a bundled page (the device button, which opens the device picker, the workspace and app it shows,
   and Close); below it, serve-sim's own preview of the simulator, where a click is a
   tap and typing types. The preview is a view of its own:
   - its role ("simulator") lets its top frame be serve-sim's page at the one origin running now, and nothing else, and it may
     make no frames;
   - its session is its own and in memory alone, so serve-sim's cookie never meets Oerba's and is gone when the app quits;
   - it gets no preload, and every permission, download and window is refused, as for every view (src/shell/hardening.ts).
   - its requests may reach serve-sim's origin alone (previewRequestAllowed).
   It is opened only by the person, from the app's own menus: after "Open in Dev Panel" has opened the workspace's app in Expo
   Go, or by Dev Panel (0.6.1), with no app. Closing it,
   closing (hiding) the window, quitting and restarting for an update each stop serve-sim. It has had no Pop out (to Device
   Hub) since 0.5.2: the owner had it taken off, the panel being where the phone is shown.
   Since 0.7.0 it has two tabs: Device, the simulator as above, and Browser, a workspace's web page through its forward
   (src/sim/webview.ts). It opens on the tab it was left on; on Browser it starts no simulator until Device is chosen.
   Since 0.7.1 the person sizes it (src/sim/split.ts): the bar's grip, its left edge, is dragged to share the window between Oerba's
   page and the panel, each tab keeping its own width, a double-click swapping it with an even split; and the Browser tab's Expand
   gives the panel the whole window. The grip and Expand are the bar's, whose messages are checked to come from it; the workspace's
   page in the Browser tab has no way to either.
   Since 0.9.0 the Device tab (since 0.11.0 each platform's) shows Set up a device (src/devsetup/) where that platform's tools or a
   device is missing, or from the device picker:
   the bar's own page, over the device, the device's picture hidden meanwhile. Its presses are the bar's, a word of a fixed list
   (src/devsetup/steps.ts, isSetupAction), handed to its controller.
   Since 0.10.0 the Device tab shows an Android emulator too (an id `avd:<name>`), drawn and driven by Expo's serve-emu behind Oerba's
   own front (src/sim/emu-front.ts, run by src/sim/emu-server.ts), in the same preview, role and session, at that front's origin. One
   helper runs at a time: showing an emulator stops serve-sim, and showing a simulator stops the front.
   Since 0.11.0 the bar's tabs are iOS, Android and Browser (the owner: "I want to be able to Choose Between iOS, Android and
   Browser"), as Expo's own CLI offers i, a and w: each platform's tab shows that platform's device alone, the one its tab last showed,
   and leaving it for the other platform takes its picture away and stops its helper, the device left running. While a device press
   runs, the other platform's tab waits for it, so that no press lands on a tab it was not begun for. */

import { BrowserWindow, ipcMain, session, WebContentsView, type IpcMainEvent, type IpcMainInvokeEvent, type Menu, type WebPreferences } from "electron";
import path from "node:path";
import { isSimbarSender, type NavPolicy } from "../policy/navigation";
import { refusals, setRole } from "../shell/hardening";
import { SIZE_NAMES, WEB_BAR_HEIGHT } from "./browse";
import { appLabel } from "./decide";
import { workspaceKey } from "./remember";
import { BAR_HEIGHT, previewRequestAllowed, previewUrl } from "./serve";
import { clampWidth, columnWidth, dragWidth, GRIP, grabOffset, isExpandKey, LONG_NUDGE, MIN_PAGE, MIN_PANEL, NUDGE, SplitMemory, type SplitState, type SplitTab } from "./split";
import { SimServer, type SimServing } from "./server";
import { avdOf, platformOf, type Platform } from "./android";
import { android } from "./android-run";
import { EmuServer } from "./emu-server";
import { freshWebState, PanelBrowser, type WebState, type WebTarget } from "./webview";
import type { Palette } from "../present/look";
import type { DriveAction } from "../present/drive";
import type { Acted } from "./emu-rules";
import type { SetupBar } from "../devsetup/controller";
import { isSetupAction } from "../devsetup/steps";

/** The preview's session: named, so that every preview shares one, and without "persist:", so it is kept in memory alone. */
export const SIM_PARTITION = "oerba-iphone-panel";

export interface PanelHooks {
  window(): BrowserWindow | null;
  /** Oerba's own view is laid out again: the panel took, or gave back, its width. */
  relayout(): void;
  /** The bar's device button was pressed: the device picker is made (from simctl's own list, in the main process) and popped. */
  choose(): void;
  /** The panel opened or closed: the menus' Dev Panel item follows. */
  changed(): void;
  /** Why the panel may not start here, or null. A packed app outside Applications (run from its disk image, or moved by macOS to
      a random place) is refused: serve-sim names a library inside the app to the simulator, and a path that does not last could
      later hold something else, were serve-sim to stop without taking it out. */
  refuse(): string | null;
  /** The Browser tab wants a page: the presence chooses the workspace's port and shows it, or says why not (0.7.0). */
  browse(): void;
  /** The bar's port button was pressed: the port picker is made (from what the workspace listens on) and popped. */
  ports(): void;
  /** A platform's tab was chosen while no device of it is shown: the presence starts that platform's, with the room's app where its
      Metro listens. */
  deviceTab(): void;
  /** The numbers a workspace's forwards took on this Mac now. */
  forwards(owner: string, name: string): number[];
  /** A press in Set up a device (0.9.0), one of isSetupAction's words: its controller's (src/devsetup/controller.ts). */
  setup(action: string): void;
  /** The bar's Stop was pressed while a workspace's agent drives (0.14.0): the presence ends the session and holds that workspace off. */
  stopDrive(): void;
  /** Set up a device came into sight again (a platform's tab chosen, the panel back in its room): its checks resume. */
  setupSeen(): void;
  /** The panel closed: Set up a device stops. */
  setupGone(): void;
}

/** What the panel shows: a workspace's Metro port, by the workspace's owner and name and the port's number in the workspace. */
export interface PanelContext { owner: string; name: string; remote: number }

/** The bar's tabs (0.11.0): a platform's, its device; or Browser, a workspace's web page. */
export type Tab = Platform | "browser";

export interface BarState {
  device: string; app: string; status: string; loading: boolean; tab: Tab; web: WebState;
  /** The platform shown, or last shown while on Browser: the one Open in Dev Panel opens on. */
  platform: Platform;
  /** Whether a device press runs (a device starting, an app opening): the other platform's tab waits for it. */
  pressing: boolean;
  /** Whether the bar's view fills the column with nothing over it but the Browser tab's page: it then says what is under way below
      its rows; under the phone's picture it is a strip, and says it in its own row. */
  filled: boolean;
  /** Whether the Browser tab has the whole window. */
  expanded: boolean;
  /** Oerba's palette, which the bar wears (src/present/look.ts), or none: its own colours, following the app's scheme. */
  look: Palette | null;
  /** Set up a device, while it is shown on a platform's tab (0.9.0); null otherwise. */
  setup: SetupBar | null;
  /** Who is driving the app (0.14.0; src/present/session.ts): a plain name, from the first action a workspace's agent asks until the
      session ends; the bar then says "<name> is driving" with Stop. Null otherwise. */
  driving: string | null;
}

/** What the bar says while the panel shows a device and no app (it was opened on its own, from the menus' Dev Panel). */
export const NO_APP = "Start Metro in a workspace to open its app here";

export class SimPanel {
  private bar: WebContentsView | null = null;
  private preview: WebContentsView | null = null;
  private udid: string | null = null;
  private ctx: PanelContext | null = null;
  private state: BarState = { device: "", app: "", status: "", loading: false, tab: "ios", platform: "ios", pressing: false, web: freshWebState(), filled: true, expanded: false, look: null, setup: null, driving: null };
  /** How the window is shared with Oerba's page (src/sim/split.ts): each tab's dragged width, its even split, and Expand. */
  private split: SplitState;
  /** Where in the grip a drag was taken, while one is under way. */
  private grabbed: number | null = null;
  /** The tab shown, kept when the panel closes: it opens on the tab it was left on, while the app runs. */
  private tabNow: Tab = "ios";
  /** The platform whose tab was shown last: Browser's way back, and where an app opened from Browser is seen. */
  private lastPlatform: Platform = "ios";
  /** Whether a device press runs (the presence's, src/sim/run.ts OnePress). */
  private pressingNow = false;
  /** The Browser tab's page. */
  readonly web: PanelBrowser;
  /** Whether serve-sim's page has loaded in the preview: until it has, the bar fills the column and says what is happening. */
  private previewReady = false;
  /** Each load of the preview's, so that only the latest reveals it; and its ten seconds' timer. */
  private loads = 0;
  private revealTimer: NodeJS.Timeout | null = null;
  /** The workspace room the panel belongs to (0.6.4), `owner/name` in lower case: the room of the app it shows, else the room it
      was opened in. Null, opened outside any room, it belongs to none and follows the page, as every panel did before. */
  private roomKey: string | null = null;
  /** The room Oerba's page is at now (src/present/routes.ts, roomOf), or null: Home, another page, or not Oerba's page. */
  private page: string | null = null;

  /** What the bar says now: its device's name, the workspace and app, and what the panel is doing or why it is not showing it. */
  get status(): BarState { return this.state; }
  /** The workspace and port the panel shows, while it is open with an app; null with none, or closed. */
  get context(): PanelContext | null { return this.ctx; }
  /** The device it shows, while it is open. */
  get device(): string | null { return this.udid; }
  /** serve-sim. Replaced only by the self-test, with one that starts nothing. */
  server: SimServing = new SimServer();
  /** The Android helper (0.10.0). Replaced only by the self-test. */
  emu: SimServing = new EmuServer(() => android.deps.sdk());

  constructor(private readonly policy: NavPolicy, private readonly safe: WebPreferences, private readonly hooks: PanelHooks, private readonly memory: SplitMemory = new SplitMemory(null)) {
    this.split = { kept: { ...memory.kept }, even: {}, expanded: false };
    this.web = new PanelBrowser(policy, safe, { window: () => hooks.window(), forwards: (o, n) => hooks.forwards(o, n), changed: (w) => this.putWeb(w), key: (i) => this.key(i, false) });
    this.server.onGone = () => this.lost();
    this.emu.onGone = () => this.lost();
    // The preview's session reaches serve-sim's origin and nothing else (previewRequestAllowed).
    session.fromPartition(SIM_PARTITION).webRequest.onBeforeRequest((details, callback) => {
      const ok = previewRequestAllowed(details.url, this.policy.simOrigin);
      if (!ok) refusals.push(`panel-request:${details.url.slice(0, 80)}`);
      callback({ cancel: !ok });
    });
    const from = (e: IpcMainInvokeEvent | IpcMainEvent): boolean =>
      this.bar !== null && e.sender === this.bar.webContents && isSimbarSender(e.senderFrame?.url, e.senderFrame === e.sender.mainFrame, this.policy);
    // The grip's drag: where in the grip it was taken, then the pointer's place on the screen, many times a second; or an arrow key's
    // step, while the grip has the keyboard.
    ipcMain.on("simbar:resize", (e, phase: unknown, x: unknown) => { if (from(e)) this.resize(phase, x); });
    ipcMain.handle("simbar:get", (e) => (from(e) ? this.state : null));
    ipcMain.handle("simbar:act", async (e, action: unknown) => {
      if (!from(e)) return;
      if (action === "close") await this.close();
      else if (action === "devices") this.hooks.choose();
      else if (action === "tab-ios") this.setTab("ios");
      else if (action === "tab-android") this.setTab("android");
      else if (action === "tab-browser") this.setTab("browser");
      else if (action === "ports") { if (this.tabNow === "browser" && !this.aside) this.hooks.ports(); }
      else if (action === "stop-drive") { if (this.state.driving !== null) this.hooks.stopDrive(); }
      else if (action === "reload") this.web.reload();
      else if (action === "devtools") this.web.devtools();
      else if (action === "open-link") this.web.openHeld();
      else if (action === "split") this.evenSplit();
      else if (action === "expand") this.expand(!this.split.expanded);
      // Set up's words only while its screen is in sight: on a platform's tab, the panel in its room. Out of sight it cannot be pressed.
      else if (isSetupAction(action)) { if (this.setupInSight) this.hooks.setup(action); }
      else if (typeof action === "string" && action.startsWith("size-")) {
        const size = SIZE_NAMES.find((n) => `size-${n}` === action);
        if (size) this.web.setSize(size);
      }
    });
  }

  /** The tab shown. */
  get tab(): Tab { return this.tabNow; }

  /** The bar says who is driving, with Stop, or (null) that no one is (0.14.0). */
  setDriving(by: string | null): void {
    if (by === this.state.driving) return;
    this.put({ driving: by });
  }

  /** Has the Android helper carry out one action a workspace's agent asked for (0.14.0); null where there is none, or it did not answer. */
  act(action: DriveAction, signal?: AbortSignal): Promise<Acted | null> {
    return this.emu.act?.(action, undefined, signal) ?? Promise.resolve(null);
  }

  /** Has the Android helper keep the app's logs, or let them go, while a driving session runs (0.14.0). */
  watch(on: boolean): void { this.emu.watch?.(on); }

  /** Whether the bar is where the person can see it and press Stop: the panel is open and not stepped aside. */
  get seen(): boolean { return this.open && !this.aside; }

  /** The platform shown, or, on Browser, the one last shown. */
  get platform(): Platform { return this.tabNow === "browser" ? this.lastPlatform : this.tabNow; }

  /** Which of the split's two columns the tab is: both platforms' is a phone's (src/sim/split.ts). */
  private get column(): SplitTab { return this.tabNow === "browser" ? "browser" : "device"; }

  /** A device press began or ended: while one runs, the other platform's tab waits for it. */
  pressing(on: boolean): void {
    if (on === this.pressingNow) return;
    this.pressingNow = on;
    this.put({});
  }

  /** The workspace the Browser tab is for: the panel's room, or, belonging to none, the room Oerba's page is at; null outside any. */
  get browseKey(): string | null { return this.roomKey ?? this.page; }

  /** Shows a tab. Browser asks the presence for a page where it shows none; a platform's, where none of its devices is shown, asks it
      to start one, the other platform's device leaving the panel first. `quiet`, the presence's own, asks nothing: it is under way
      already. The person's choice of the other platform waits while a device press runs. */
  setTab(tab: Tab, quiet = false): void {
    if (tab === this.tabNow) return;
    if (!quiet && tab !== "browser" && tab !== this.lastPlatform && this.pressingNow) return;
    this.tabNow = tab;
    if (tab !== "browser") this.lastPlatform = tab;
    // A platform's tab never has the whole window: a phone needs none of it.
    if (tab !== "browser") this.split = { ...this.split, expanded: false };
    this.grabbed = null;
    // Closed, the tab is only remembered: the panel opens on it.
    if (!this.open) return;
    if (tab !== "browser" && this.udid !== null && platformOf(this.udid) !== tab) this.leaveDevice();
    // Each column has its own width, so Oerba's page is laid out again with the panel.
    this.hooks.relayout();
    this.put({});
    if (quiet || this.aside) return;
    if (tab === "browser") { if (!this.web.target) this.hooks.browse(); return; }
    const setup = this.state.setup;
    if (setup !== null && (setup.view === tab || setup.view === "cards" || setup.view === "agent")) { this.hooks.setupSeen(); return; }
    // The other platform's steps make way: this platform's device is started, or its own steps shown.
    if (setup !== null) this.hooks.setup("setup-close");
    // Back on the platform a press is starting a device for, that press shows it.
    if (this.udid === null && !this.pressingNow) this.hooks.deviceTab();
  }

  /** The device shown leaves the panel for the other platform's tab: its picture goes and its helper stops; the device runs on, for
      its tab to show again. */
  private leaveDevice(): void {
    const emulator = avdOf(this.udid) !== null;
    this.udid = null;
    this.ctx = null;
    this.dropPreview();
    this.layout();
    void (emulator ? this.emu : this.server).stop().catch(() => undefined);
    this.put({ device: "", status: "", loading: false });
  }

  /** Opens the panel on the Browser tab, starting no simulator: what Dev Panel does when the panel was left on Browser. */
  openWeb(): void {
    const win = this.hooks.window();
    if (!win) return;
    this.tabNow = "browser";
    this.state = { ...this.state, tab: "browser", status: "", loading: false };
    this.openBar(win);
    this.put({ tab: "browser" });
    if (!this.web.target) this.hooks.browse();
  }

  /** Shows a workspace's port in the Browser tab. */
  showWeb(t: WebTarget): void {
    if (!this.open) return;
    if (workspaceKey(t.owner, t.name) !== this.browseKey) return;
    this.web.show(t);
    this.layout();
  }

  /** Says in the Browser tab why it shows nothing, or what is under way; with a label, the port button reads it. */
  sayWeb(status: string, loading = false, label?: string): void {
    if (!this.open) return;
    this.putWeb({ status, loading, ...(label !== undefined ? { label } : {}) });
  }

  /** The relay's forwards changed: the Browser tab's page may reach what its workspace has open now. */
  forwardsChanged(): void { this.web.forwardsChanged(); }

  /** The workspace the Browser tab is for may have changed (the panel moved to another room, or, belonging to none, the page did):
      a page of another workspace goes, and the tab, if shown, asks for this one's. */
  private browseMoved(): void {
    if (!this.open) return;
    const t = this.web.target;
    if (t && workspaceKey(t.owner, t.name) === this.browseKey) return;
    if (t) this.web.drop();
    if (this.tabNow === "browser" && !this.aside) this.hooks.browse();
  }

  /** Whether the panel is open: shown, or stepped aside while Oerba's page is away from its room. */
  get open(): boolean { return this.bar !== null; }

  /** The room the panel belongs to, or null for none. */
  get room(): string | null { return this.roomKey; }
  /** The room Oerba's page is at, as last told. */
  get here(): string | null { return this.page; }
  /** Open but stepped aside: its room is not the page's. Its views are hidden and Oerba's page has the width; serve-sim and the
      device go on, so that coming back shows it at once, as it was. */
  get aside(): boolean { return this.open && this.roomKey !== null && this.page !== this.roomKey; }

  /** The panel belongs to this room now (or none); Oerba's page is told, so each room's button reads as it should. */
  belongTo(room: string | null): void {
    if (room === this.roomKey) return;
    const was = this.aside;
    // Moved to another room, the panel shows another workspace's page: Oerba's page comes back first.
    const wasExpanded = this.unexpand();
    this.roomKey = room;
    this.settle(was);
    if (wasExpanded) this.restored();
    if (this.open) this.hooks.changed();
    this.browseMoved();
  }

  /** Oerba's page is at this room now (or none): the panel steps aside, or comes back. */
  at(room: string | null): void {
    if (room === this.page) return;
    const was = this.aside;
    // Oerba's page went somewhere else (a sign-in among them, while the panel belongs to no room): it is shown again.
    const wasExpanded = this.unexpand();
    this.page = room;
    this.settle(was);
    if (wasExpanded) this.restored();
    // Belonging to no room, the Browser tab follows the page; coming back to its room, a tab that asked for nothing while aside asks now.
    if (this.roomKey === null || (was && !this.aside && this.tabNow === "browser" && !this.web.target)) this.browseMoved();
  }

  /** Open in another room, with no app: the device stays, serve-sim with it, and the bar says how to open an app here. */
  adopt(room: string | null): void {
    if (!this.bar) return;
    this.ctx = null;
    this.belongTo(room);
    this.put({ status: NO_APP, loading: false });
  }

  private settle(was: boolean): void {
    if (this.aside === was) return;
    if (!this.aside && this.state.setup !== null && this.tabNow !== "browser") this.hooks.setupSeen();
    // Stepping aside gives Oerba's page back the window, Expand or not.
    if (this.aside) this.unexpand();
    this.layout();
    this.hooks.relayout();
  }

  /** Expand let go, without laying anything out; true if it was on. */
  private unexpand(): boolean {
    const was = this.split.expanded;
    this.split = { ...this.split, expanded: false };
    this.grabbed = null;
    return was;
  }

  /** Oerba's page laid out again beside the panel after Expand was let go, and the bar told. */
  private restored(): void {
    this.hooks.relayout();
    this.put({});
  }

  /** The width the panel takes from the window now: none while it is closed or stepped aside; its tab's own while it is open, the
      whole window while the Browser tab is expanded (src/sim/split.ts). */
  width(windowWidth: number): number { return this.open && !this.aside ? columnWidth(windowWidth, this.column, this.split) : 0; }

  /** Whether the Browser tab has the whole window. */
  get expanded(): boolean { return this.split.expanded; }

  /** The bar wears Oerba's palette, or its own colours; kept while the panel is closed, for its next opening. */
  wear(palette: Palette | null): void { this.put({ look: palette }); }

  /** The Browser tab expanded to the whole window, its bar with it, or back beside Oerba's page. Only on the Browser tab, in its room. */
  expand(on: boolean): void {
    if (on && (this.tabNow !== "browser" || this.aside || !this.open)) return;
    if (on === this.split.expanded) return;
    this.split = { ...this.split, expanded: on };
    this.grabbed = null;
    this.hooks.relayout();
    this.put({});
    // Expanded, Oerba's page is hidden (src/main.ts, fit), so the keyboard goes to what is shown: the page, else the bar.
    if (on) {
      const wc = this.web.contents ?? this.bar?.webContents;
      if (wc && !wc.isDestroyed()) wc.focus();
    }
  }

  /** The grip double-clicked: the tab's column swaps between its own width and an even split. */
  private evenSplit(): void {
    if (this.split.expanded || this.aside) return;
    const t = this.column;
    this.split = { ...this.split, even: { ...this.split.even, [t]: !this.split.even[t] } };
    this.hooks.relayout();
  }

  /** The grip dragged: "start" with where in the grip it was taken, then "move" and "end" with the pointer's place on the screen;
      or "nudge", an arrow key's step (positive widens the panel). The tab keeps the width it was left at, in the app's own file,
      once the drag ends or the step is taken. */
  private resize(phase: unknown, x: unknown): void {
    const win = this.hooks.window();
    if (!win || !this.bar || this.aside || this.split.expanded || typeof x !== "number" || !Number.isFinite(x)) return;
    if (phase === "start") { this.grabbed = grabOffset(x); return; }
    const [width = 0] = win.getContentSize();
    // A window too narrow for both is halved whatever is asked, so a drag there changes nothing, and nothing is kept.
    if (width < MIN_PAGE + MIN_PANEL) { if (phase !== "move") this.grabbed = null; return; }
    let w: number;
    if (phase === "nudge") {
      if (Math.abs(x) !== NUDGE && Math.abs(x) !== LONG_NUDGE) return;
      w = clampWidth(width, this.width(width) + x);
    } else {
      if (this.grabbed === null || (phase !== "move" && phase !== "end")) return;
      w = dragWidth(width, x - win.getContentBounds().x, this.grabbed);
    }
    const t = this.column;
    this.split = { ...this.split, kept: { ...this.split.kept, [t]: w }, even: { ...this.split.even, [t]: false } };
    this.hooks.relayout();
    if (phase !== "move") { this.grabbed = null; this.memory.keep(t, w); }
  }

  /** A key the person pressed in the bar or the Browser tab's page, before either has it: ⇧⌘↩ expands the Browser tab or brings
      Oerba's page back, and Esc in the bar brings it back too. Esc in the page is the page's own. True when the panel took it. */
  private key(input: Electron.Input, inBar: boolean): boolean {
    if (this.aside || this.tabNow !== "browser") return false;
    if (isExpandKey(input)) { this.expand(!this.split.expanded); return true; }
    if (inBar && this.split.expanded && input.type === "keyDown" && input.key === "Escape") { this.expand(false); return true; }
    return false;
  }

  /** Shows the panel for this device and this workspace's app (none, opened on its own), and starts its helper: serve-sim for a
      simulator, the Android front for an emulator, by the serial adb listed it by; a panel already open for another device moves to
      this one, and one already showing this device keeps its helper and preview. */
  async show(udid: string, name: string, ctx: PanelContext | null, serial?: string): Promise<void> {
    const win = this.hooks.window();
    if (!win) return;
    this.udid = udid;
    this.ctx = ctx;
    // An app's panel is its workspace's room's; with none, it stays where it was put (Presence, toggleDevPanel and adopt). A device is
    // shown on its platform's tab, an app opened from Browser included; a device alone, started while on Browser, waits there for it.
    if (ctx) this.belongTo(workspaceKey(ctx.owner, ctx.name));
    if (ctx || this.tabNow !== "browser") this.setTab(platformOf(udid), true);
    else this.lastPlatform = platformOf(udid);
    // An app opened, or a device chosen, is what the person wants to see: Set up a device makes way for it.
    if (this.state.setup !== null) this.hooks.setup("setup-close");
    const idle = ctx ? "" : NO_APP;
    const emulator = avdOf(udid) !== null;
    const server = emulator ? this.emu : this.server;
    const same = server.running?.udid === udid && (!emulator || server.running.serial === serial);
    if (this.bar && this.preview && this.previewReady && server.alive && same) { this.put({ device: name, status: idle, loading: false }); return; }
    // A preview of another device, or of a helper no longer running, goes first: its origin is allowed no longer.
    if (!same) { this.dropPreview(); this.layout(); }
    // serve-sim's rule alone (it names a library inside the app to the simulator): an emulator's helper hands the device nothing of the app's.
    const refused = emulator ? null : this.hooks.refuse();
    this.put({ device: name, status: refused ?? "Starting the panel…", loading: refused === null });
    this.openBar(win);
    if (refused !== null) return;
    // One helper at a time: the other platform's stops first.
    await (emulator ? this.server : this.emu).stop();
    const started = await server.start(udid, serial);
    // Closed while it started: whatever started is stopped, so that nothing runs, or stays armed in the simulator, without a panel.
    if (this.udid !== udid || !this.bar) { await server.stop(); return; }
    if ("why" in started) {
      this.dropPreview();
      this.layout();
      this.put({ device: name, status: `Could not start: ${started.why}.`, loading: false });
      return;
    }
    this.policy.simOrigin = started.origin;
    if (!this.preview) {
      // No preload: serve-sim's page gets no bridge of any kind.
      this.preview = new WebContentsView({ webPreferences: { ...this.safe, partition: SIM_PARTITION } });
      setRole(this.preview.webContents, "simulator");
      win.contentView.addChildView(this.preview);
    }
    // Hidden until its page has loaded (or ten seconds have passed), the bar's loading state showing meanwhile; a page that did not
    // load stays hidden, and the bar says so. Only this load's events count: an earlier show's are let go.
    const preview = this.preview;
    const load = ++this.loads;
    this.previewReady = false;
    this.layout();
    this.put({ device: name, status: "Loading the phone…", loading: true });
    let failed = false;
    const current = (): boolean => this.preview === preview && this.loads === load;
    const reveal = (): void => {
      if (!current() || failed || this.previewReady) return;
      this.clearReveal();
      this.previewReady = true;
      this.layout();
      this.put({ device: name, status: idle, loading: false });
    };
    const fail = (_e: unknown, code: number, _what: string, _url: string, mainFrame: boolean): void => {
      if (!current() || !mainFrame || code === -3) return;   // -3: a load given up for another, which says nothing
      failed = true;
      // The preview goes, and its origin with it, rather than waiting hidden for the panel to close.
      this.dropPreview();
      this.layout();
      this.put({ device: name, status: "Could not load the phone's picture. Close the panel and open it again.", loading: false });
    };
    preview.webContents.once("did-finish-load", reveal);
    preview.webContents.once("did-fail-load", fail);
    this.clearReveal();
    this.revealTimer = setTimeout(reveal, 10_000);
    this.revealTimer.unref?.();
    void preview.webContents.loadURL(previewUrl(started.port, started.token)).catch(() => undefined);
  }

  /** Opens the column, if it is not open, with the bar alone, which fills it until a preview has loaded. */
  private openBar(win: BrowserWindow): void {
    const opening = this.bar === null;
    if (!this.bar) {
      this.bar = new WebContentsView({ webPreferences: { ...this.safe, preload: path.join(__dirname, "preload-simbar.js") } });
      setRole(this.bar.webContents, "simbar");
      const bar = this.bar;
      bar.webContents.on("before-input-event", (e, input) => { if (this.bar === bar && this.key(input, true)) e.preventDefault(); });
      win.contentView.addChildView(this.bar);
      void this.bar.webContents.loadURL(this.policy.simbarUrl);
    }
    this.layout();
    this.hooks.relayout();
    if (opening) this.hooks.changed();
  }

  /** Opens the panel at once, if it is not open, saying what is under way (a simulator starting, an app opening) with the loading
      state, before the device is ready; show() follows, or say() with why not. */
  loading(status: string, device: string | null = null): void {
    const win = this.hooks.window();
    if (!win) return;
    this.openBar(win);
    this.put({ ...(device ? { device } : {}), status, loading: true });
  }

  /** Lays the bar and the preview, or the Browser tab's page, out in the right-hand column of the window. */
  layout(): void {
    const win = this.hooks.window();
    if (!win || !this.bar) return;
    // Stepped aside, nothing of it is shown; its bounds are left as they were, for coming back.
    const away = this.aside;
    this.bar.setVisible(!away);
    if (away) { this.preview?.setVisible(false); this.web.layout(null); return; }
    const [width = 0, height = 0] = win.getContentSize();
    const w = this.width(width);
    // The bar's view takes the column's whole height, its grip at its left edge (src/sim/split.ts), and what it shows below its
    // rows is left of the grip; expanded, there is no grip.
    const g = this.split.expanded ? 0 : GRIP;
    this.bar.setBounds({ x: width - w, y: 0, width: w, height });
    if (this.tabNow === "browser") {
      // The bar fills the column behind the page, so that its own ground is what shows beside and below a phone's or a tablet's
      // page, and its words are seen while there is none; the simulator's picture is hidden, serve-sim going on.
      this.preview?.setVisible(false);
      this.web.layout({ x: width - w + g, y: WEB_BAR_HEIGHT, width: Math.max(0, w - g), height: Math.max(0, height - WEB_BAR_HEIGHT) });
    } else {
      this.web.layout(null);
      // The bar fills the column until a preview has loaded: its page then shows the loading state, or why the panel is empty.
      this.preview?.setBounds({ x: width - w + g, y: BAR_HEIGHT, width: Math.max(0, w - g), height: Math.max(0, height - BAR_HEIGHT) });
      this.preview?.setVisible(this.previewReady && this.state.setup === null);
    }
    if (this.filled !== this.state.filled) this.put({});
  }

  /** Whether nothing but the Browser tab's page lies over the bar's view below its rows: on Browser, or before the phone's picture. */
  private get filled(): boolean { return this.tabNow === "browser" || this.state.setup !== null || !(this.preview !== null && this.previewReady); }

  /** Shows Set up a device on a platform's tab, over the device, whose picture is hidden meanwhile: a platform's steps on its own tab,
      the cards on the platform's tab shown or last shown; opens the panel there if it is closed. Drawn again with each check. */
  showSetup(bar: SetupBar): void {
    const win = this.hooks.window();
    if (!win) return;
    const first = this.state.setup === null;
    const p = bar.view === "ios" || bar.view === "android" ? bar.view : null;
    // Only a new screen moves the tab: a check drawn again while the person is on Browser leaves them there.
    if (p !== null && (first || this.state.setup?.view !== bar.view)) this.setTab(p, true);
    else if (!this.bar && this.tabNow === "browser") this.setTab(this.lastPlatform, true);
    this.state = { ...this.state, setup: bar };
    this.openBar(win);
    if (first) this.layout();
    this.put({});
  }

  /** Takes Set up a device away: the device's picture shows again, or the bar says why there is none. */
  hideSetup(): void {
    if (this.state.setup === null) return;
    this.state = { ...this.state, setup: null };
    this.layout();
    this.put({});
  }

  /** Whether Set up a device is in sight: open on a platform's tab, in its room, showing it. */
  get setupInSight(): boolean { return this.open && !this.aside && this.tabNow !== "browser" && this.state.setup !== null; }

  /** Says what the panel is doing (a device starting) or why it did not, in the bar. Nothing while it is closed. */
  say(s: Partial<BarState>): void {
    if (!this.bar) return;
    this.put({ loading: false, ...s });
  }

  /** Pops the device picker just under the bar's device button, or the port picker under the port button. */
  popup(menu: Menu): void {
    const win = this.hooks.window();
    if (!win || !this.bar || this.aside) return;
    const [width = 0] = win.getContentSize();
    menu.popup({ window: win, x: width - this.width(width) + GRIP + 8, y: BAR_HEIGHT });
  }

  /** Closes the panel and stops serve-sim. */
  async close(): Promise<void> {
    const win = this.hooks.window();
    this.state = { ...this.state, driving: null };
    if (this.state.setup !== null) { this.state = { ...this.state, setup: null }; this.hooks.setupGone(); }
    this.udid = null;
    this.ctx = null;
    this.roomKey = null;
    this.split = { ...this.split, expanded: false };
    this.grabbed = null;
    this.web.drop();
    this.dropPreview();
    const bar = this.bar;
    this.bar = null;
    if (bar) {
      if (win && !win.isDestroyed()) win.contentView.removeChildView(bar);
      if (!bar.webContents.isDestroyed()) bar.webContents.close();
    }
    this.hooks.relayout();
    if (bar) this.hooks.changed();
    await this.server.stop();
    await this.emu.stop();
  }

  private clearReveal(): void {
    if (this.revealTimer) clearTimeout(this.revealTimer);
    this.revealTimer = null;
  }

  /** The preview goes, and with it the origin it was allowed. */
  private dropPreview(): void {
    this.clearReveal();
    this.policy.simOrigin = null;
    this.previewReady = false;
    const v = this.preview;
    this.preview = null;
    if (!v) return;
    const win = this.hooks.window();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(v);
    if (!v.webContents.isDestroyed()) v.webContents.close();
  }

  /** serve-sim stopped by itself: the preview goes, and with it the origin it was allowed, so that nothing which later answers on
      that port is shown; the bar stays and says so. */
  private lost(): void {
    this.dropPreview();
    this.layout();
    if (this.bar) this.put({ loading: false, status: this.ctx ? "The panel's helper stopped. Open the app on the device again to start it." : "The panel's helper stopped. Close the panel and choose Dev Panel to start it again." });
  }

  /** Records what the bar says, the workspace and app always from the panel's context, and sends it to the bar if it is there. */
  private put(s: Partial<BarState>): void {
    this.state = { ...this.state, ...s, app: this.ctx ? appLabel(this.ctx.name, this.ctx.remote) : "", tab: this.tabNow, platform: this.lastPlatform, pressing: this.pressingNow, web: { ...this.state.web, size: this.web.size }, filled: this.filled, expanded: this.split.expanded };
    if (this.bar && !this.bar.webContents.isDestroyed()) this.bar.webContents.send("simbar:state", this.state);
  }

  private putWeb(w: Partial<WebState>): void {
    this.state = { ...this.state, web: { ...this.state.web, ...w } };
    this.put({});
  }
}
