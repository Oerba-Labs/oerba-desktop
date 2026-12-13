/* The app's presence outside its window: the menu bar item, notifications, the dock badge and two global shortcuts.
   It reads /api/now and /api/who and presses nothing of Oerba's: a menu item or a click on a notification opens the window at a
   route, or does something of this app's own on this Mac (a forward, the simulator, Restart to Update, Quit). Every word from a machine passes through src/present/text.ts before it reaches a native surface. */

import { app, globalShortcut, Menu, nativeImage, Notification, Tray, type MenuItemConstructorOptions } from "electron";
import { randomBytes } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { readWho } from "../setup/who";
import { buildMenu, labelsOf, type Action, type MenuItem } from "./menu";
import { getBytes, getJsonObject, getNext, postJson, type PresentFetch } from "./fetch";
import { DRIVE_PORT, driveUrl, MAX_DRIVE_BYTES, type DriveAction } from "./drive";
import { DriveSession, type DriveIo, type SessionDeps } from "./session";
import { scaleShot } from "../sim/shot";
import type { Acted } from "../sim/emu-rules";
import { FORWARD_HEADROOM, forwardNote, MAX_LIST_BYTES, parseList, parseSummary, resultBody, SWIFT_FORWARDS, swiftForwardPorts, swiftUrl, type ForwardOutcome, type SwiftFile } from "./swift";
import { answerBody, AskMemory, askUrl, ASK_PORT, MAX_ASK_BYTES, parseAsk, type Answer, type Ask } from "./ask";
import { badgeText, decide, freshMemory, Limiter, type Item, type Memory } from "./notify";
import { approvedOpen, localAddress, WEB_PORTS } from "../policy/browser";
import { workspaceRoute } from "./routes";
import { clean } from "./text";
import { parseNow, roomStopped, type NowModel, type Workspace } from "./now";
import { MAX_FORWARDS, type ForwardInfo, type RelayManager } from "../relay/manager";
import { describe, expoHint, METRO_PORTS, pickerGroups, runtimeLabel, SWIFT_PORT } from "../sim/decide";
import { buildAndRun, copyFiles, quitSwiftApps, readSmall, swiftFolder, swiftTools, type Built } from "../sim/swiftbuild";
import { listDevices, OnePress, openInSimulator, quitExpoGo, readyDevice, simulator } from "../sim/run";
import { avdId, avdOf, describeAndroid, pickerEmulators, platformOf, type Emulator, type Platform } from "../sim/android";
import { android, listEmulators, openOnEmulator, quitExpoGoOnEmulators, readyEmulator } from "../sim/android-run";
import { upstreamName } from "../relay/rules";
import { workspaceKey, type DeviceMemory } from "../sim/remember";
import type { PanelContext, Tab } from "../sim/panel";
import type { SetupView } from "../devsetup/controller";
import { defaultWebPort, webLabel, webPorts } from "../sim/browse";
import { CHOOSE_PORT, type WebTarget } from "../sim/webview";
import { admitOffers, freshPortMemory, metroOffers, STOPPED, wsKey, type Offer, type PortsReader, type Reading } from "./ports";

/** What the presence asks of the dev panel (src/sim/panel.ts). */
export interface PanelDeps {
  /** Shows the panel for a device and a workspace's app, or no app (null), the window with it: a simulator by its UUID, or an
      emulator by its `avd:<name>` and the serial adb listed it by (0.10.0). */
  show(udid: string, name: string, ctx: PanelContext | null, serial?: string, raise?: boolean): Promise<void>;
  close(): Promise<void>;
  isOpen(): boolean;
  /** Opens the panel at once, if it is closed, saying what is under way with its loading state (the device's name, if known). With
      `raise` false (a rebuild after a save, which the person did not press), as `show`'s, the window is not brought forward. */
  loading(status: string, device?: string | null, raise?: boolean): void;
  /** Says in the bar what is happening, or why not; nothing while the panel is closed. */
  say(status: string): void;
  /** The workspace and port it shows; null with no app, or closed. */
  context(): PanelContext | null;
  /** The device it shows, while it is open. */
  device(): { udid: string; name: string } | null;
  /** Pops the device picker under the bar's device button. */
  popup(menu: Menu): void;
  /** The room the panel belongs to (`owner/name`, lower case), or null for none (src/sim/panel.ts). */
  room(): string | null;
  /** The room Oerba's page is at, as last told, or null. */
  here(): string | null;
  /** The panel belongs to this room now, or none. */
  belongTo(room: string | null): void;
  /** Open in another room, moved here with no app in it. */
  adopt(room: string | null): void;
  /** The tab shown (0.7.0; since 0.11.0 iOS, Android or Browser): a platform's device, or a workspace's web page. Kept while the
      panel is closed. */
  tab(): Tab;
  /** The platform shown, or, on Browser, the one last shown (0.11.0). */
  platform(): Platform;
  /** A device press began or ended: the bar holds the other platform's tab meanwhile. */
  pressing(on: boolean): void;
  /** Shows a tab, or, closed, makes it the one the panel opens on, asking nothing: the presence's own press is under way. */
  useTab(tab: Tab): void;
  /** Opens the panel on the Browser tab, starting no simulator. */
  openWeb(): void;
  /** The workspace the Browser tab is for (`owner/name`): the panel's room, or the page's while it belongs to none; else null. */
  browseKey(): string | null;
  /** The workspace and port the Browser tab shows, or null. */
  webTarget(): WebTarget | null;
  /** Shows a workspace's port in the Browser tab, if the tab is still that workspace's. */
  showWeb(t: WebTarget): void;
  /** Says in the Browser tab why it shows nothing, or what is under way; with a label, its port button reads it. */
  sayWeb(status: string, loading?: boolean, label?: string): void;
  /** Shows Set up a device (0.9.0), on its cards or one platform's steps (on that platform's tab), the window with it. */
  setup(view?: SetupView): void;
  /** The bar says who is driving the app, with Stop, or (null) that no one is (0.14.0). */
  driving(by: string | null): void;
  /** Has the Android helper carry out one action a workspace's agent asked for; null where it did not answer. */
  act(action: DriveAction, signal?: AbortSignal): Promise<Acted | null>;
  /** Has the Android helper keep the app's logs, or let them go. */
  watch(on: boolean): void;
  /** Whether the bar is where the person can see it: the panel is open and not stepped aside. */
  seen(): boolean;
}

export interface Deps {
  oerbaOrigin: string;
  fetchFn: PresentFetch;
  /** Overrides both intervals; the self-test's alone. */
  intervalMs: number | null;
  windowShown(): boolean;
  show(): void;
  openRoute(route: string): void;
  palette(): void;
  openUpdate(): void;
  /** Restarts into a downloaded update (the menu's Restart to Update). */
  restartForUpdate(): void;
  /** The person is in: the updater may start asking. */
  onIn(): void;
  quit(): void;
  /** The localhost forwards (src/relay/): started from the menu, stopped with their workspace. */
  relay: RelayManager;
  /** Opens an address in the system browser. Called only with one policy/browser.ts approved. */
  openLocal(address: string): void;
  /** The dev panel: absent, a press shows the device in Device Hub as before. */
  panel?: PanelDeps;
  /** Which device each workspace was last opened on (src/sim/remember.ts). */
  memory: DeviceMemory;
  /** Reads a workspace's listening ports from On-Demand (src/present/ports.ts); null reads none, and the menu offers the usual ports. */
  ports: PortsReader | null;
  /** The app's own folder for workspaces' Swift projects (0.13.0; src/sim/swiftbuild.ts), or none: then Swift is not offered. */
  swiftBase?: string;
}

/** Whether the person lets a workspace's code run on this Mac's devices: in the iOS Simulator, where it can read the Mac's files, and in
    either the simulator or (0.10.0) an Android emulator, where it reaches what the Mac reaches on the network as the person
    (SECURITY.md). Asked once for each workspace, whichever device, before anything of it is started, and kept (src/sim/remember.ts). main sets `ask` to its dialog; until it does, the
    answer is no. The self-test replaces it with a recorder. */
/** How long a Swift project's copy may take (0.13.0): a press that would take longer stops, and the next goes on from there. */
const SWIFT_COPY_MS = 15 * 60_000;

export const consent = { ask: async (_owner: string, _name: string): Promise<boolean> => false };

/** The person's answer to a workspace's request to open its app on a device (0.12.0; src/present/ask.ts): Open, this once; Always for
    this workspace, which is the once-per-workspace yes `consent` keeps; or Not now. `allowed` says the workspace has that yes already,
    so the prompt offers no Always. main sets `ask` to its dialog; until it does, the answer is Not now. The self-test replaces it with
    a recorder. */
export const agentAsk = { ask: async (_by: string, _owner: string, _name: string, _device: string, _allowed: boolean): Promise<"open" | "always" | "not-now"> => "not-now" };

/** How a press to open a workspace's app ended, for a caller that must say so: a workspace's request is answered with it. */
export type OpenResult = { kind: "opened"; device: string } | { kind: "declined" } | { kind: "failed"; why: string } | { kind: "busy" };

/** How the picker keys a device: a simulator's UUID in upper case (simctl's case varies), an emulator's id as it is (AVD names are
    case-sensitive). */
const choiceKey = (id: string): string => (avdOf(id) !== null ? id : id.toUpperCase());

/** How a notification is shown. The self-test replaces it with a recorder, and nothing else does. */
export const sink = {
  show(item: Item, onClick: () => void): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: item.title, body: item.body, silent: true });
    live.add(n);
    n.on("click", onClick);
    n.on("close", () => live.delete(n));
    n.show();
  },
};
const live = new Set<Notification>();

export class Presence {
  now: NowModel | null = null;
  inOerba = false;
  private tray: Tray | null = null;
  private mem: Memory = freshMemory();
  private readonly limiter = new Limiter(5, 60_000);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private keys = { palette: false, chat: false };
  menu: MenuItem[] = [];
  dockMenu: MenuItem[] = [];
  private update: { version: string; ready: boolean } | null = null;
  /** The device presses, one at a time; the panel is told while one runs, and holds the other platform's tab. */
  private readonly simPress = new OnePress((on) => this.d.panel?.pressing(on));
  /** The Browser tab's presses, one at a time, apart from the simulator's: a page opens while a device boots. */
  private readonly webPress = new OnePress();
  /** The ports the last port picker offered, and for which workspace: a choice is held to them. */
  private webChoices: { key: string; ports: number[] } | null = null;
  /** The port each workspace was last shown on in the Browser tab, by `owner/name`, while the app runs. */
  private readonly lastWeb = new Map<string, number>();
  private hinted = false;
  /** Counts Forgets: a question answered after one was pressed while it was open is taken as Not Now. */
  private forgets = 0;
  /** The ports each of the person's running workspaces is listening on, as On-Demand last said, by wsKey; never the asking port. */
  listening = new Map<string, number[]>();
  /** Workspaces' requests to open their apps (0.12.0): the ids seen and the Not nows, and whether one is being answered now (one at a
      time; the others wait for a later cycle). */
  /** The requests seen, and each workspace's quiet time and gap; the self-test gives one of shorter times. */
  asks = new AskMemory();
  private asking = false;
  /** The answers sent, newest last, at most twenty: the self-test reads them. */
  answered: { owner: string; name: string; answer: Answer; device: string; why: string }[] = [];
  /** How a workspace's request is read and answered: at its asking port's own door, as the person, by Deps' fetch, with the same
      timeout and no redirects as the presence's other reads, and the request at most MAX_ASK_BYTES. Replaced only by the self-test,
      so that a run never reaches On-Demand. */
  /** The workspaces serving a Swift project to this app (0.13.0; `lab ios`, src/present/swift.ts), by wsKey, as the last read of
      each said: offered Build in Dev Panel, and never a forward. */
  swiftReady = new Set<string>();
  /** Each Swift app this app launched, by its simulator and bundle id, so that Forget quits it as it quits Expo Go; kept in
      `<the app's data>/swift/launched.json` too, so that Forget quits one launched before this app last started. */
  private readonly launched = new Map<string, { udid: string; bundleId: string }>();
  private launchedWrite: Promise<void> = Promise.resolve();
  /** The workspace whose Swift app the panel is building or showing, watched for a save: the digest last built (or tried), the one
      last read, how many times a rebuild of the save now waiting (`missedFor`) could not read or copy the project, the ports
      already forwarded for it (0.13.1), which a rebuild or a port read does not start again once the person has stopped one, and
      whether a build under it has reached its own forwarding step, before which a read of the ports forwards nothing. */
  private swiftWatch: { owner: string; name: string; tried: string; last: string; misses: number; missedFor: string; forwarded: Set<number>; reached: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null;
  /** The Swift build's forwards are started one batch at a time: a press and a port read never race for the same port. */
  private swiftForwarding: Promise<unknown> = Promise.resolve();
  /** The forwards a Swift build started, which Forget stops with the yes they were started under; by the relay's own record of
      each, so that one the person stopped and then started again from the menu is theirs, and stays. */
  private readonly swiftForwardInfos = new Set<ForwardInfo>();
  /** How often the watch reads the project's digest; the self-test calls swiftTick itself. */
  swiftWatchMs = 2000;
  /** How a workspace's Swift project is read and its builds' outcomes sent: at its Swift port's own door, as the person, by Deps'
      fetch, with the same timeouts, caps and no redirects as the other reads. The self-test replaces it. */
  swiftIo = {
    summary: (owner: string, name: string): Promise<Record<string, unknown> | null> => {
      const url = swiftUrl(owner, name, "swift");
      return url === null ? Promise.resolve(null) : getJsonObject(this.d.fetchFn, url, 8000, 4096);
    },
    list: (owner: string, name: string): Promise<Record<string, unknown> | null> => {
      const url = swiftUrl(owner, name, "swift/list");
      return url === null ? Promise.resolve(null) : getJsonObject(this.d.fetchFn, url, 30_000, MAX_LIST_BYTES);
    },
    file: (owner: string, name: string, f: SwiftFile): Promise<Buffer | null> => {
      const url = swiftUrl(owner, name, { file: f.path });
      return url === null ? Promise.resolve(null) : getBytes(this.d.fetchFn, url, f.size);
    },
    result: (owner: string, name: string, body: string): Promise<boolean> => {
      const url = swiftUrl(owner, name, "swift/result");
      return url === null ? Promise.resolve(false) : postJson(this.d.fetchFn, url, body);
    },
  };

  askIo = {
    read: (owner: string, name: string): Promise<Record<string, unknown> | null> => {
      const url = askUrl(owner, name, "request");
      return url === null ? Promise.resolve(null) : getJsonObject(this.d.fetchFn, url, 8000, MAX_ASK_BYTES);
    },
    answer: (owner: string, name: string, body: string): Promise<boolean> => {
      const url = askUrl(owner, name, "answer");
      return url === null ? Promise.resolve(false) : postJson(this.d.fetchFn, url, body);
    },
  };
  /** The driving session (0.14.0; src/present/session.ts), if one runs: only for the workspace whose app the panel shows on an Android
      emulator. One at a time, as the panel shows one app. */
  private drive: { key: string; session: DriveSession } | null = null;
  /** The actions answered, by workspace, the last 16 of each, in memory: a session started after another ended still knows them. */
  private readonly driveAnswered = new Map<string, Map<string, string>>();
  private keepAnswered(key: string): Map<string, string> {
    const m = new Map<string, string>();
    this.driveAnswered.set(key, m);
    while (this.driveAnswered.size > 50) this.driveAnswered.delete(this.driveAnswered.keys().next().value as string);
    return m;
  }
  /** How a workspace's driving port is asked and answered: at its own door, as the person, by Deps' fetch, with no redirects, 25 seconds
      for a `/next` and MAX_DRIVE_BYTES of it, and 10 seconds for a `/done`. Replaced only by the self-test. */
  driveIo: DriveIo = {
    next: (owner, name, signal) => {
      const url = driveUrl(owner, name, "next");
      return url === null ? Promise.resolve({ kind: "failed" as const }) : getNext(this.d.fetchFn, url, signal, 25_000, MAX_DRIVE_BYTES);
    },
    done: (owner, name, body) => {
      const url = driveUrl(owner, name, "done");
      return url === null ? Promise.resolve(false) : postJson(this.d.fetchFn, url, body, 10_000);
    },
  };
  /** The session's own timings; the self-test gives shorter. */
  driveTimings: SessionDeps["timings"];
  private portMem = freshPortMemory();
  /** When each workspace was last offered, and the offers' own budget: a workspace's code decides when Metro listens, so its offers
      never use the room of the notifications that matter (a deploy that failed, a thing that waits). */
  private offeredAt = new Map<string, number>();
  private readonly offerLimiter = new Limiter(2, 60_000);
  /** How many offers have been made, and the last (the self-test reads them: the notifications' limiter may hold them back, and
      a refresh of the presence's own cycle may be the one that earns it). */
  offerCount = 0;
  lastOffer: Offer | null = null;
  /** The devices the last picker listed, by upper-case UDID: a pick names one of these or nothing happens. */
  private choices = new Map<string, string>();
  /** The listening ports' reader: Deps' own, replaced only by the self-test. */
  ports: PortsReader | null;

  constructor(private readonly d: Deps) { this.ports = d.ports; }

  start(): void {
    const dir = __dirname;
    const icon = nativeImage.createFromPath(path.join(dir, "trayTemplate.png"));
    icon.setTemplateImage(true);   // black with alpha: drawn in white or black to suit the menu bar
    this.tray = new Tray(icon);
    this.tray.setToolTip("Oerba");
    // Each is registered only if it is free; the menu says so when it is not.
    this.keys.palette = globalShortcut.register("Alt+Space", () => this.d.palette());
    this.keys.chat = globalShortcut.register("Alt+Shift+Space", () => this.d.openRoute("#/chat"));
    this.render();
  }

  /** Called once the person is in: only then is Oerba asked anything. */
  setIn(): void {
    if (this.inOerba) return;
    this.inOerba = true;
    this.d.onIn();
    this.render();
    this.running = true;
    void this.cycle();
  }

  /** Called if the person is put back on the setup screen. */
  setOut(): void {
    this.drive?.session.end("Oerba was put back on its setup screen");
    this.inOerba = false;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.render();
  }

  stop(): void {
    this.drive?.session.end("Oerba Desktop was quit");
    this.setOut();
    globalShortcut.unregisterAll();
    this.tray?.destroy();
    this.tray = null;
  }

  private async cycle(): Promise<void> {
    if (!this.running) return;
    try { await this.refresh(); } catch { /* the next cycle asks again */ }
    if (!this.running) return;
    const wait = this.d.intervalMs ?? (this.d.windowShown() ? 20_000 : 60_000);
    this.timer = setTimeout(() => { void this.cycle(); }, wait);
  }

  /** One read of /api/now (and of who, to know which workspaces are the person's), and what follows from it. */
  async refresh(): Promise<void> {
    const [nowBody, whoBody] = await Promise.all([
      getJsonObject(this.d.fetchFn, `${this.d.oerbaOrigin}/api/now`),
      getJsonObject(this.d.fetchFn, `${this.d.oerbaOrigin}/api/who`),
    ]);
    if (nowBody === null) return;   // no answer: what was last known stands, and nothing is said
    const who = readWho(whoBody);
    const model = parseNow(nowBody, { handle: who?.handle ?? "", github: who?.github ?? "" });
    if (model === null) return;
    const { next, items } = decide(this.mem, model);
    this.mem = next;
    const before = this.now;
    this.now = model;
    await this.d.relay.reconcile(model.workspaces);
    await this.closeStopped(before?.workspaces ?? null, model.workspaces);
    const stopped = await this.readPorts(model);
    if (stopped.size > 0) {
      // On-Demand said a workspace the console still calls running is stopping or stopped (0.12.1): the console hears it at the
      // machine's next report, up to two minutes on, and this read is the same answer sooner. So it is taken as stopping now: its
      // forwards end and its panel closes, by the rules above, and the menu says so; each read asks On-Demand again.
      const told: NowModel = { ...model, workspaces: model.workspaces.map((w) => (stopped.has(wsKey(w.owner, w.name)) ? { ...w, status: "stopping" } : w)) };
      this.now = told;
      await this.d.relay.reconcile(told.workspaces);
      await this.closeStopped(model.workspaces, told.workspaces);
    }
    for (const item of this.limiter.admit(items, Date.now())) sink.show(item, () => this.d.openRoute(item.route));
    app.dock?.setBadge(badgeText(model));
    this.render();
  }

  /** The dev panel closed once the workspace it belongs to has stopped (0.10.1), by the rule that ends that workspace's forwards at
      the same read: its app's Metro went with them. The device goes on (an emulator Oerba started still stops at quit). Not while a
      press runs: the next read closes it. */
  private async closeStopped(before: readonly Workspace[] | null, now: readonly Workspace[]): Promise<void> {
    const panel = this.d.panel;
    if (!panel?.isOpen() || this.simPress.running || !roomStopped(panel.room(), before, now)) return;
    await this.simPress.run(async () => { if (panel.isOpen() && roomStopped(panel.room(), before, now)) await panel.close(); }).catch(() => undefined);
    this.render();
  }

  /** Asks On-Demand which ports each of the person's running workspaces is listening on (at most fifteen, all at once), keeps the
      numbers for the menu, and offers to open an app whose Metro has just started on the device last used for it. A workspace
      whose read fails keeps what was known; one no longer running, or that On-Demand says is stopping or stopped, is forgotten.
      Returns the workspaces On-Demand said are stopping or stopped, by wsKey. */
  private async readPorts(model: NowModel): Promise<Set<string>> {
    const stopped = new Set<string>();
    const reader = this.ports;
    if (!reader) return stopped;
    const running = model.workspaces.filter((w) => w.status === "running").slice(0, 15);
    const readings: Reading[] = await Promise.all(running.map(async (w): Promise<Reading> => {
      const got = await reader(w.owner, w.name).catch(() => null);
      if (got !== STOPPED) return { owner: w.owner, name: w.name, ports: got };
      // Its Metro went with it: no port is known, and a Metro starting after it runs again is offered as at any start.
      stopped.add(wsKey(w.owner, w.name));
      return { owner: w.owner, name: w.name, ports: [] };
    }));
    const listening = new Map<string, number[]>();
    const asking: { owner: string; name: string }[] = [];
    const swiftReady = new Set<string>();
    for (const r of readings) {
      const k = wsKey(r.owner, r.name);
      if (stopped.has(k)) continue;
      // A workspace serving its Swift project (0.13.0): offered Build in Dev Panel; a read that failed keeps what was known.
      if (r.ports ? r.ports.includes(SWIFT_PORT) : this.swiftReady.has(k)) swiftReady.add(k);
      const known = r.ports ?? this.listening.get(k);
      if (r.ports?.includes(ASK_PORT)) asking.push({ owner: r.owner, name: r.name });
      // The asking, Swift and driving ports are requests to this app, never a dev server: they are kept out of every list a forward or a
      // page is chosen from.
      if (known) listening.set(k, known.filter((p) => p !== ASK_PORT && p !== SWIFT_PORT && p !== DRIVE_PORT));
    }
    this.listening = listening;
    this.driveSync(readings, stopped);
    this.swiftReady = swiftReady;
    // A port the workspace starts listening on while the panel shows its Swift app is forwarded too, and said in the bar (0.13.1).
    void this.swiftPortsRead().catch(() => undefined);
    // Not awaited: the person may take their time over the question, and the cycle goes on meanwhile.
    if (asking.length > 0) void this.readAsks(asking).catch(() => undefined);
    const showing = this.d.panel?.context() ?? null;
    const earned = metroOffers(this.portMem, readings, (o) => showing !== null && wsKey(showing.owner, showing.name) === wsKey(o.owner, o.name) && showing.remote === o.port);
    this.portMem = earned.next;
    const offers = admitOffers(earned.offers, this.offeredAt, Date.now());
    this.offerCount += offers.length;
    if (offers.length > 0) this.lastOffer = offers[offers.length - 1] ?? null;
    const clicks = new Map<Item, () => void>();
    const items = offers.map((o) => {
      const device = this.d.panel?.device()?.name ?? this.d.memory.get(o.owner, o.name)?.name ?? "the iPhone simulator";
      const item: Item = { title: clean(`${o.name}'s app is running`, 60), body: clean(`Open it on ${device}`, 120), route: workspaceRoute(o.owner, o.name) ?? "#/" };
      clicks.set(item, () => { void this.takeOffer(o); });
      return item;
    });
    for (const item of this.offerLimiter.admit(items, Date.now())) sink.show(item, clicks.get(item) ?? (() => this.d.openRoute(item.route)));
    return stopped;
  }

  /** What the panel shows that a workspace's agent may drive (0.14.0): a workspace's Metro app, on an Android emulator, with the bar where
      the person can see it. Null otherwise, and never for iOS or a Swift app. */
  private drivable(): { owner: string; name: string; remote: number; udid: string } | null {
    const panel = this.d.panel;
    // On the Android tab: the Browser tab's bar shows neither who drives nor Stop.
    if (!panel?.isOpen() || !panel.seen() || panel.tab() !== "android") return null;
    const ctx = panel.context();
    const dev = panel.device();
    if (ctx === null || dev === null || !METRO_PORTS.includes(ctx.remote) || avdOf(dev.udid) === null) return null;
    return { owner: ctx.owner, name: ctx.name, remote: ctx.remote, udid: dev.udid };
  }

  /** Starts, or ends, the driving session by what the ports read says: a session ends where its workspace's driving port is no longer
      listed (a failed read keeps what was known); one starts where the panel shows that workspace's app on an Android emulator, the port
      is listed, and the person has not stopped that workspace since its app was last opened on a device. */
  private driveSync(readings: readonly Reading[], stopped: ReadonlySet<string>): void {
    const listed = new Set<string>();
    const unread = new Set<string>();
    for (const r of readings) {
      const k = wsKey(r.owner, r.name);
      if (stopped.has(k)) continue;
      if (r.ports === null) unread.add(k);
      else if (r.ports.includes(DRIVE_PORT)) listed.add(k);
    }
    const cur = this.drive;
    if (cur && !listed.has(cur.key) && !unread.has(cur.key)) cur.session.end("its driving port is no longer listening");
    if (this.drive) return;
    const t = this.drivable();
    const panel = this.d.panel;
    if (t === null || !panel) return;
    const key = wsKey(t.owner, t.name);
    if (!listed.has(key) || this.d.memory.isStopped(t.owner, t.name)) return;
    // The panel must still show this very app, on this very emulator, for the session to go on.
    const same = (): boolean => { const c = this.drivable(); return c !== null && c.udid === t.udid && c.remote === t.remote && wsKey(c.owner, c.name) === key; };
    const session: DriveSession = new DriveSession({
      owner: t.owner, name: t.name, io: this.driveIo, showing: same,
      act: (a, signal) => panel.act(a, signal), scale: (png) => scaleShot(png), driving: (by) => panel.driving(by === null ? null : clean(`“${by}” in ${t.name}`, 90)),
      answered: this.driveAnswered.get(key) ?? this.keepAnswered(key), watch: (on) => panel.watch(on),
      ended: (_why, byStop) => { if (this.drive?.session === session) this.drive = null; if (byStop) this.d.memory.stop(t.owner, t.name); },
      ...(this.driveTimings ? { timings: this.driveTimings } : {}),
    });
    this.drive = { key, session };
  }

  /** Whether the person's Stop holds that workspace off (the self-test reads it). */
  d_stopped(owner: string, name: string): boolean { return this.d.memory.isStopped(owner, name); }

  /** The bar's Stop: the session ends, the waiting action is answered so, and the workspace is held off until its app is opened again. */
  stopDriving(): void { this.drive?.session.stop(); }

  /** Reads each asking workspace's request in turn and answers those not seen before, until one reaches the person (a question or
      an open); the rest wait for a later cycle. One answered with no question does not stop the round, so a workspace asking in a
      loop, declined each time, never keeps another's request from being read. */
  private async readAsks(asking: readonly { owner: string; name: string }[]): Promise<void> {
    if (this.asking) return;
    this.asking = true;
    try {
      for (const w of asking) {
        const ask = parseAsk(await this.askIo.read(w.owner, w.name).catch(() => null));
        if (ask === null || !this.asks.first(ask.id)) continue;
        if (await this.answerAsk(w.owner, w.name, ask)) return;
      }
    } finally { this.asking = false; }
  }

  /** One request answered; true where it reached the person, by a question or an open. Refused on iOS (an agent never opens the iOS
      Simulator, where a workspace's code reads this Mac's files) and with no panel; failed where Metro is not listening on the port it
      names; declined with no question within the quiet time after a Not now to that workspace, within a minute of its last request to
      reach the person, and past the hour's most questions. Opened with no question where the person has given the workspace their
      yes, Oerba's page is at that workspace and the panel is free (closed, of no room, or that workspace's), so that nothing is taken
      from them; asked everywhere else, and opened after the question only while the workspace still waits on that same request. The
      answer names the emulator only when it opened: a workspace learns nothing of this Mac from a request the person did not let in. */
  private async answerAsk(owner: string, name: string, ask: Ask): Promise<boolean> {
    const key = wsKey(owner, name);
    const send = async (answer: Answer, device: string, why: string): Promise<void> => {
      this.answered = [...this.answered, { owner, name, answer, device, why }].slice(-20);
      await this.askIo.answer(owner, name, answerBody(ask.id, answer, device, why)).catch(() => false);
    };
    const panel = this.d.panel;
    // A workspace the person stopped is not asked about: its agent is told so, which is how a Stop between actions reaches it. The hold
    // is lifted by the person's own open alone.
    if (this.d.memory.isStopped(owner, name)) { await send("declined", "", "The person pressed Stop on this workspace's agent; it drives and opens again only when they open the app themselves."); return false; }
    if (ask.platform === "ios") { await send("refused", "", "An agent never opens the iOS Simulator: a workspace's code there can read this Mac's files. Ask the person to open it."); return false; }
    if (!panel) { await send("refused", "", "This Oerba has no dev panel."); return false; }
    if (!this.listening.get(key)?.includes(ask.port)) { await send("failed", "", `Metro is not listening on ${ask.port} in ${name}: start it, then ask again.`); return false; }
    const now = Date.now();
    if (this.asks.quiet(key, now)) { await send("declined", "", "The person said not now to this workspace a few minutes ago: do not ask again until they ask for it."); return false; }
    if (this.asks.tooSoon(key, now)) { await send("declined", "", "This workspace asked under a minute ago: do not ask again in a loop; tell the person instead."); return false; }
    const room = workspaceKey(owner, name);
    const allowed = this.d.memory.isAllowed(owner, name);
    const free = !panel.isOpen() || panel.room() === null || panel.room() === room;
    const quietly = allowed && room !== null && panel.here() === room && free;
    if (!quietly && !this.asks.mayPrompt(now)) { await send("declined", "", "Oerba has asked the person as often as it will this hour: tell the person instead."); return false; }
    this.asks.answered(key, now);
    const forgets = this.forgets;
    if (!quietly) {
      this.asks.prompted(now);
      const r = await agentAsk.ask(ask.by, owner, name, this.androidDeviceName(owner, name), allowed);
      if (r === "not-now") { this.asks.declined(key, Date.now()); await send("declined", "", "The person said not now."); return true; }
      if (r === "always" && this.forgets === forgets) { this.d.memory.allow(owner, name); this.render(); }
      // A Forget pressed while the question was open is the later word: nothing opens.
      if (this.forgets !== forgets) { await send("declined", "", "The person took back every workspace's yes."); return true; }
      // The question may have stayed open a long while: the app opens only while the workspace still waits on this same request,
      // never whatever serves on Metro's port by the time the person answers. Gone, nobody waits for an answer, so none is sent.
      const still = parseAsk(await this.askIo.read(owner, name).catch(() => null));
      if (still === null || still.id !== ask.id) return true;
      if (!this.listening.get(key)?.includes(ask.port)) { await send("failed", "", `Metro stopped listening on ${ask.port} in ${name}.`); return true; }
    }
    // An answer to the question is the person's yes for this press; a quiet open rests on the yes kept, which openInSimulator reads
    // again, with nothing awaited in between.
    const out = await this.openInSimulator(owner, name, ask.port, null, { platform: "android", granted: !quietly });
    if (out.kind === "opened") {
      if (quietly) {
        const item = { title: clean(`${ask.by} opened ${name}'s app`, 60), body: clean(`On ${out.device}, in the dev panel`, 120), route: workspaceRoute(owner, name) ?? "#/" };
        for (const i of this.limiter.admit([item], Date.now())) sink.show(i, () => this.d.openRoute(i.route));
      }
      await send("opened", out.device, "");
    } else if (out.kind === "declined") await send("declined", "", "The person said not now.");
    else if (out.kind === "busy") await send("failed", "", "Oerba could not open it just now: ask again in a moment.");
    else await send("failed", "", out.why);
    return true;
  }

  /** The emulator a request would open on, as the question names it: the one the panel shows, if an emulator; else the one this
      workspace was last opened on, or the Android tab last showed, if an emulator; else Android's own choice. */
  private androidDeviceName(owner: string, name: string): string {
    const fits = (r: { udid: string; name: string } | null | undefined): string | null => (r && platformOf(r.udid) === "android" ? r.name : null);
    return fits(this.d.panel?.device()) ?? fits(this.d.memory.get(owner, name)) ?? fits(this.d.memory.getPanel("android")) ?? "an Android emulator";
  }

  /** An offer clicked, perhaps long after it was made (a notification stays in Notification Center): it opens the app only while
      that workspace is still running with Metro listening on that port, as the last read said; otherwise it says so and does nothing. */
  async takeOffer(o: Offer): Promise<void> {
    if (!this.listening.get(wsKey(o.owner, o.name))?.includes(o.port)) {
      const route = workspaceRoute(o.owner, o.name) ?? "#/";
      for (const item of this.limiter.admit([{ title: clean(`${o.name}'s app has stopped`, 60), body: clean(`Metro is no longer running on ${o.port}`, 120), route }], Date.now())) sink.show(item, () => this.d.openRoute(item.route));
      return;
    }
    await this.openInSimulator(o.owner, o.name, o.port);
  }

  private render(): void {
    this.menu = buildMenu({ inOerba: this.inOerba, now: this.now, loginItem: app.getLoginItemSettings().openAtLogin, paletteKey: this.keys.palette, chatKey: this.keys.chat, update: this.update, forwards: this.d.relay.list(), listening: this.listening, swift: this.d.panel && this.d.swiftBase ? this.swiftReady : undefined, devPanel: this.d.panel ? { open: this.d.panel.isOpen(), allowed: this.d.memory.allowedCount() } : undefined });
    this.tray?.setContextMenu(Menu.buildFromTemplate(this.menu.map((m) => this.toNative(m))));
    // The Dock icon carries the same pieces of the same menu (so a notch cannot hide them): open, workspaces with their forwards, new chat.
    // The Dock has its own Quit.
    const dockLabels = new Set(["Open Oerba", "Workspaces", "Dev Panel", "New chat"]);
    this.dockMenu = this.menu.filter((m) => dockLabels.has(m.label));
    app.dock?.setMenu(Menu.buildFromTemplate(this.dockMenu.map((m) => this.toNative(m))));
  }

  /** An update found (its version, already checked to be plain), and whether it is ready, or none. */
  setUpdate(u: { version: string; ready: boolean } | null): void { this.update = u; this.render(); }

  /** Says once, when an update has downloaded, that it is ready; a click opens the update window. */
  updateReady(version: string): void {
    sink.show({ title: `Oerba ${version} is ready`, body: "Restart to update now, or Oerba restarts itself when you are away, a day from now.", route: "" }, () => this.d.openUpdate());
  }

  labels(): string[] { return labelsOf(this.menu); }
  dockLabels(): string[] { return labelsOf(this.dockMenu); }

  private toNative(m: MenuItem): MenuItemConstructorOptions {
    if (m.kind === "separator") return { type: "separator" };
    const o: MenuItemConstructorOptions = { label: m.label, enabled: m.enabled !== false };
    if (m.kind === "checkbox") { o.type = "checkbox"; o.checked = m.checked === true; }
    if (m.submenu) o.submenu = m.submenu.map((s) => this.toNative(s));
    const action = m.action;
    if (action) o.click = (item) => this.act(action, item.checked);
    return o;
  }

  /** The press that starts a forward: a web port then opens the browser at the number it took, Metro's and Expo's say where it is,
      and a failure says why in a few words. Only a press that really started it does either; a forward already running opens nothing. */
  async startForward(owner: string, name: string, port: number): Promise<void> {
    const r = await this.d.relay.tryStart(owner, name, port);
    this.render();
    const route = workspaceRoute(owner, name) ?? "#/";
    const say = (title: string, body: string): void => {
      for (const item of this.limiter.admit([{ title, body: clean(body, 120), route }], Date.now())) sink.show(item, () => this.d.openRoute(item.route));
    };
    if ("why" in r) { say("Could not open the port", `${name}'s ${port}: ${r.why}`); return; }
    if (!r.fresh) return;
    const { local, remote } = r.info;
    if (WEB_PORTS.includes(remote)) {
      const url = approvedOpen(localAddress(local), this.d.relay.list());
      if (url !== null) this.d.openLocal(url);
    } else {
      // Metro's, Expo's, and since 0.6.0 any other port the workspace listens on: the browser is opened for the web ports alone.
      say("Oerba", `localhost:${local}${local === remote ? "" : ` (${remote} was taken)`} → ${name}'s ${remote}`);
    }
  }

  /** The press "Open in Dev Panel" on a Metro port: starts the forward if it is not running, then runs src/sim/'s sequence at the
      number the forward took, and says in one notification what it did. A press while one is running is ignored. Only the menu calls it. */
  async openInSimulator(owner: string, name: string, port: number, udid: string | null = null, opts: { platform?: Platform; granted?: boolean } = {}): Promise<OpenResult> {
    if (!METRO_PORTS.includes(port)) return { kind: "failed", why: `${port} is not Metro's port` };
    const route = workspaceRoute(owner, name) ?? "#/";
    const say = (title: string, body: string): void => {
      for (const item of this.limiter.admit([{ title: clean(title, 60), body: clean(body, 200), route }], Date.now())) sink.show(item, () => this.d.openRoute(item.route));
    };
    // With the panel, it opens at once and says how it goes, and nothing is notified but the one tip: the panel is where it is seen.
    // Without it (an app that has none), notifications say it, as before the panel.
    const panel = this.d.panel;
    const ran = await this.simPress.run(async (): Promise<OpenResult> => {
      // A name no forward takes is refused here, before the person is asked about a workspace that could not open anyway.
      if (upstreamName(port, name, owner) === null) {
        const why = `${name}'s ${port}: this workspace's name cannot be reached from here`;
        if (panel?.isOpen()) panel.say(clean(`Could not open ${why}.`, 120));
        else say("Could not open the port", why);
        return { kind: "failed", why: "this workspace's name cannot be reached from here" };
      }
      // The platform (0.11.0): the device asked for's; else the panel's, the tab shown or, on Browser, the one last shown; with no
      // panel, iOS, as before it. Then the device: the one asked for; else the one the panel shows, where the app is looked at; else
      // the one last used for this workspace, or last shown on that platform's tab, if it is that platform's; else that platform's own
      // choice (a booted iPhone or the newest; a running emulator or the first).
      // A workspace's request (0.12.0) names Android, whatever the panel shows.
      const platform: Platform = udid !== null ? platformOf(udid) : opts.platform ?? (panel ? panel.platform() : "ios");
      if (platform === "android" && !panel) return { kind: "failed", why: "an emulator opens only in the dev panel" };
      const fits = (r: { udid: string; name: string } | null | undefined): { udid: string; name: string } | null => (r && platformOf(r.udid) === platform ? r : null);
      const pick = udid !== null ? { udid, name: this.choices.get(choiceKey(udid)) ?? null } : fits(panel?.device()) ?? fits(this.d.memory.get(owner, name)) ?? fits(this.d.memory.getPanel(platform));
      const preferred = pick?.udid ?? null;
      const deviceName = pick?.name ?? null;
      // An Android emulator (0.10.0), only ever in the panel.
      const onAndroid = panel !== null && platform === "android";
      // In the iOS Simulator its code runs on this Mac, as the person, and can read their files; there and in an emulator (a virtual
      // machine, whose connections still leave through this Mac) it reaches what the Mac reaches as the person. Asked once for each
      // workspace, whichever device, before any of it starts, the forward included. Not now opens nothing and says nothing; the next
      // press asks again.
      // `granted`: the person has just said Open to a workspace's request, whose question says the same (src/main.ts, agentAsk).
      if (!this.d.memory.isAllowed(owner, name) && !opts.granted) {
        const forgets = this.forgets;
        // Open after a Forget pressed while the question was open is not kept, and opens nothing: the later word wins.
        if (!(await consent.ask(owner, name)) || this.forgets !== forgets) return { kind: "declined" };
        this.d.memory.allow(owner, name);
        this.render();
      }
      // An app opened is seen on its platform's tab, the panel left on Browser included.
      panel?.useTab(platform);
      // The panel is the workspace room's (0.6.4). Opened from the menu bar or an offer, away from that room, Oerba's page is taken
      // there first, so that the app does not open into a panel that at once steps aside.
      const room = workspaceKey(owner, name);
      if (panel && room !== null) {
        // The page says where it went (main.ts, roomOf): until it does, the panel waits aside rather than guess, so a route that
        // could not be taken, or a page that went elsewhere, never leaves it beside the wrong page.
        if (panel.here() !== room) this.d.openRoute(route);
        panel.belongTo(room);
      }
      panel?.loading(clean(`Opening ${name}'s app${deviceName ? ` on ${deviceName}` : ""}…`, 120), deviceName);
      const f = await this.d.relay.tryStart(owner, name, port);
      this.render();
      if ("why" in f) {
        if (panel) panel.say(clean(`Could not open ${name}'s ${port}: ${f.why}.`, 120));
        else say("Could not open the port", `${name}'s ${port}: ${f.why}`);
        return { kind: "failed", why: f.why };
      }
      if (panel && onAndroid) return await this.openOnAndroid(owner, name, port, f.info.local, avdOf(preferred), deviceName, panel, say);
      // Expo Go is put in where the device has none for the project's SDK (0.9.0), the panel saying how it goes.
      const outcome = await openInSimulator(f.info.local, simulator.run, { window: !panel, udid: preferred, expo: simulator.expo, said: (t) => panel?.loading(clean(t, 120), deviceName) });
      // No Xcode, or no iPhone: the panel shows what is missing, step by step, rather than a line.
      if (panel && (outcome.kind === "no-xcode" || outcome.kind === "no-iphone")) { panel.setup("ios"); return { kind: "failed", why: "Xcode or an iPhone simulator is not set up on this Mac" }; }
      if (outcome.kind === "opened") {
        const seen = { udid: outcome.udid, name: clean(outcome.name, 60) || "iPhone" };
        this.d.memory.set(owner, name, seen);
        if (this.d.panel) { this.d.memory.setPanel(seen); await this.d.panel.show(outcome.udid, seen.name, { owner, name, remote: port }); }
      }
      const words = describe(outcome);
      if (panel) { if (outcome.kind !== "opened") panel.say(clean(`${words.title}. ${words.body}`, 200)); }
      else say(words.title, words.body);
      if (outcome.kind === "opened" && !this.hinted) {
        this.hinted = true;
        const h = expoHint();
        say(h.title, h.body);
      }
      return outcome.kind === "opened" ? { kind: "opened", device: clean(outcome.name, 60) || "iPhone" } : { kind: "failed", why: words.title };
    });
    const result: OpenResult = ran.ran ? ran.value : { kind: "busy" };
    // The app opened on a device again, by the person's press or the Open of a question, lets a workspace the person stopped drive again
    // (0.14.0), once it has opened. A standing yes opening it for the workspace's own request (granted false) is no one's press.
    if (result.kind === "opened" && opts.granted !== false) this.d.memory.release(owner, name);
    return result;
  }

  /** An Android press (0.10.0), within the simulator press: the emulator ready, its localhost the forward's, Expo Go put in where it
      has none for the project's SDK, the app opened and shown in the panel. No SDK or no emulator shows Android's steps. */
  private async openOnAndroid(owner: string, name: string, port: number, local: number, avd: string | null, deviceName: string | null, panel: PanelDeps, say: (title: string, body: string) => void): Promise<OpenResult> {
    const outcome = await openOnEmulator(local, android.deps, { avd, expo: android.expo, said: (t) => panel.loading(clean(t, 120), deviceName) });
    if (outcome.kind === "no-sdk" || outcome.kind === "no-emulator") { panel.setup("android"); return { kind: "failed", why: "Android's emulator is not set up on this Mac" }; }
    if (outcome.kind === "opened") {
      const id = avdId(outcome.avd);
      if (id !== null) {
        const seen = { udid: id, name: clean(outcome.name, 60) || "Android emulator" };
        this.d.memory.set(owner, name, seen);
        this.d.memory.setPanel(seen);
        await panel.show(id, seen.name, { owner, name, remote: port }, outcome.serial);
      }
      if (!this.hinted) { this.hinted = true; const h = expoHint(); say(h.title, h.body); }
      return { kind: "opened", device: clean(outcome.name, 60) || "Android emulator" };
    }
    const words = describeAndroid(outcome);
    panel.say(clean(`${words.title}. ${words.body}`, 200));
    return { kind: "failed", why: words.title };
  }

  /** An emulator alone, with no app: started if it must be (with no window; the panel shows it) and shown. Within the simulator press. */
  private async showEmulator(panel: PanelDeps, avd: string | null): Promise<void> {
    const r = await readyEmulator(android.deps, avd);
    if (r.kind === "no-sdk" || r.kind === "no-emulator") { panel.setup("android"); return; }
    if (r.kind !== "ready") { const w = describeAndroid(r.kind === "boot-failed" || r.kind === "gone" ? r : { kind: "failed" }); panel.say(clean(`${w.title}. ${w.body}`, 200)); return; }
    const id = avdId(r.emulator.avd);
    if (id === null) return;
    const seen = { udid: id, name: clean(r.emulator.name, 60) || "Android emulator" };
    this.d.memory.setPanel(seen);
    await panel.show(id, seen.name, null, r.emulator.serial);
  }

  /** This Mac's Android emulators for the picker, or null where Android's SDK is not here or would not list them. */
  private async androidList(): Promise<Emulator[] | null> {
    const sdk = await android.deps.sdk().catch(() => null);
    return sdk === null ? null : await listEmulators(android.deps.run, sdk).catch(() => null);
  }

  /** The dev panel's device picker, of the platform its tab shows (0.11.0): this Mac's simulators, from simctl's own list read here,
      or its Android emulators, from the SDK's own (no device is named by the bar or any page), the running ones first and the one
      shown ticked. Null while the panel is closed, or when that platform's tools could not be asked: its steps of Set up a device then
      show, or the bar says why. */
  async deviceMenu(): Promise<MenuItem[] | null> {
    if (!this.d.panel?.isOpen()) return null;
    const platform = this.d.panel.platform();
    const [listed, emus] = platform === "ios" ? [await listDevices(simulator.run), null] : [null, await this.androidList()];
    if (platform === "ios" && listed !== null && listed.kind !== "ok") {
      if (listed.kind === "no-xcode") this.d.panel.setup("ios");
      else this.d.panel.say(`${describe({ kind: listed.kind }).title}.`);
      return null;
    }
    if (platform === "android" && emus === null) { this.d.panel.setup("android"); return null; }
    const shownId = this.d.panel.device()?.udid ?? null;
    const current = shownId === null ? null : choiceKey(shownId);
    this.choices = new Map();
    const items: MenuItem[] = [];
    if (listed?.kind === "ok") {
      for (const d of listed.devices) this.choices.set(choiceKey(d.udid), clean(d.name, 60) || "Simulator");
      for (const g of pickerGroups(listed.devices)) {
        if (items.length > 0) items.push({ label: "", kind: "separator" });
        items.push({ label: g.title, enabled: false });
        for (const d of g.devices) {
          const label = this.choices.get(choiceKey(d.udid)) ?? "Simulator";
          items.push({ label: g.title === "Running" ? `${label}  ${runtimeLabel(d.runtime)}` : label, kind: "checkbox", checked: choiceKey(d.udid) === current, action: { type: "device", udid: d.udid } });
        }
      }
    }
    if (emus !== null && emus.length > 0) {
      for (const e of pickerEmulators(emus)) {
        const id = avdId(e.avd);
        if (id === null) continue;
        const label = clean(e.name, 60) || "Android emulator";
        this.choices.set(choiceKey(id), label);
        items.push({ label: e.serial !== null ? `${label}  running` : label, kind: "checkbox", checked: choiceKey(id) === current, action: { type: "device", udid: id } });
      }
    }
    if (items.length === 0) items.push({ label: platform === "ios" ? "No simulators yet" : "No emulators yet", enabled: false });
    // Set up a device (0.9.0): what the platform still needs, and the commands for it.
    items.push({ label: "", kind: "separator" }, { label: platform === "ios" ? "Set up iOS…" : "Set up Android…", action: { type: "setup", view: platform } });
    return items;
  }

  /** The bar's device button: the picker, popped under it. */
  async chooseDevice(): Promise<void> {
    const items = await this.deviceMenu();
    if (items === null || !this.d.panel) return;
    this.d.panel.popup(Menu.buildFromTemplate(items.map((m) => this.toNative(m))));
  }

  /** A device chosen in the picker: one the last picker listed, for the workspace and app the panel shows, or nothing. */
  async pickDevice(udid: string): Promise<void> {
    const panel = this.d.panel;
    if (!panel?.isOpen() || !this.choices.has(choiceKey(udid))) return;
    const ctx = panel.context();
    // A Swift app (0.13.0) is built again for the iPhone chosen; it runs on no emulator.
    if (ctx?.remote === SWIFT_PORT) {
      if (platformOf(udid) === "ios") await this.buildSwift(ctx.owner, ctx.name, udid);
      else panel.say("A Swift app runs on an iPhone simulator alone.");
      return;
    }
    if (ctx) { await this.openInSimulator(ctx.owner, ctx.name, ctx.remote, udid); return; }
    // No app in the panel: the device alone, booted if it must be, and shown.
    await this.simPress.run(async () => {
      const chosen = this.choices.get(choiceKey(udid)) ?? null;
      panel.loading(`Starting ${chosen ?? "that device"}…`, chosen);
      const avd = avdOf(udid);
      if (avd !== null) { await this.showEmulator(panel, avd); return; }
      const r = await readyDevice(simulator.run, udid);
      if (r.kind === "no-xcode" || r.kind === "no-iphone") { panel.setup("ios"); return; }
      if (r.kind !== "ready") { panel.say(`${describe({ kind: r.kind }).title}.`); return; }
      if (r.device.udid.toUpperCase() !== udid.toUpperCase()) { panel.say("That device is no longer on this Mac."); return; }
      const seen = { udid: r.device.udid, name: clean(r.device.name, 60) || "Simulator" };
      this.d.memory.setPanel(seen);
      await panel.show(seen.udid, seen.name, null);
    });
  }

  /** The menus' Dev Panel: closes the panel while it is open; otherwise opens it on its own, on the device it last showed if this
      Mac still has it, else a booted iPhone, else the first iPhone of the newest runtime, booted (readyDevice). It opens no app. */
  /** The panel alone, opened or closed. Opened, it belongs to `room`, or, not given (the menus' Dev Panel), to the room Oerba's
      page is at, none outside one. */
  async toggleDevPanel(room?: string | null): Promise<void> {
    const panel = this.d.panel;
    if (!panel) return;
    if (panel.isOpen()) { await panel.close(); this.render(); return; }
    panel.belongTo(room === undefined ? panel.here() : room);
    // Left on the Browser tab, it opens there and starts no device: a platform's tab starts one when it is chosen.
    if (panel.tab() === "browser") { panel.openWeb(); this.render(); return; }
    await this.simPress.run(() => this.startDevice(panel));
    this.render();
  }

  /** The device the panel's platform last showed (0.11.0), else that platform's own choice: on iOS a booted iPhone, else the first
      iPhone of the newest runtime, booted; on Android a running emulator, else the first, started. Shown with no app. The panel opens
      at once, saying what is under way; a boot can take a minute. Run within a simulator press. */
  private async startDevice(panel: PanelDeps): Promise<void> {
    const platform = panel.platform();
    const last = this.d.memory.getPanel(platform);
    panel.loading(`Starting ${last?.name ?? (platform === "ios" ? "a simulator" : "an emulator")}…`, last?.name ?? null);
    if (platform === "android") { await this.showEmulator(panel, avdOf(last?.udid)); return; }
    const r = await readyDevice(simulator.run, last?.udid ?? null);
    if (r.kind === "no-xcode" || r.kind === "no-iphone") { panel.setup("ios"); return; }
    if (r.kind !== "ready") { const words = describe({ kind: r.kind }); panel.say(clean(`${words.title}. ${words.body}`, 200)); return; }
    const seen = { udid: r.device.udid, name: clean(r.device.name, 60) || "iPhone" };
    this.d.memory.setPanel(seen);
    await panel.show(seen.udid, seen.name, null);
  }

  /** The person's running workspace of a key (`owner/name`), as /api/now last said. */
  private runningOf(key: string | null): { owner: string; name: string; status: string } | undefined {
    return key === null ? undefined : this.now?.workspaces.find((x) => x.status === "running" && workspaceKey(x.owner, x.name) === key);
  }

  /** A platform's tab chosen while the panel shows none of its devices (0.11.0: it was on the other platform's, or on Browser): the
      room's app on that platform where its Metro listens, as the room's Dev Panel button opens it, else a device alone, as Dev Panel
      opens one. */
  async deviceTab(): Promise<void> {
    const panel = this.d.panel;
    const platform = panel?.tab();
    if (!panel?.isOpen() || (platform !== "ios" && platform !== "android") || panel.device() !== null) return;
    const w = this.runningOf(panel.browseKey());
    const port = w ? METRO_PORTS.find((p) => this.listening.get(wsKey(w.owner, w.name))?.includes(p)) : undefined;
    if (w && port !== undefined) await this.openInSimulator(w.owner, w.name, port);
    // A workspace serving its Swift project and no Metro (0.13.0): on iOS, its app is built and shown, as Metro's is opened.
    else if (w && platform === "ios" && this.d.swiftBase && this.swiftReady.has(wsKey(w.owner, w.name))) await this.buildSwift(w.owner, w.name);
    else await this.simPress.run(() => this.startDevice(panel));
    // Not Now to running the workspace's code here: nothing started, and the bar says what may be done.
    if (panel.isOpen() && panel.tab() === platform && panel.device() === null && !this.simPress.running) panel.say("Choose a device above to start one.");
    this.render();
  }

  /** The Browser tab wants a page: the workspace it is for (the panel's room), on the port last shown for it, else the first web
      port it listens on, its forward started and its page shown; or why not, in the tab. The person is not asked first, as before the
      simulator: the page runs in a view of its own that reaches its workspace's forwards alone, and nothing of this Mac's. */
  async browse(): Promise<void> {
    const panel = this.d.panel;
    if (!panel?.isOpen() || panel.tab() !== "browser" || panel.webTarget() !== null) return;
    const key = panel.browseKey();
    if (key === null) { panel.sayWeb("Open a workspace's room in Oerba to see its web pages here.", false, CHOOSE_PORT); return; }
    const w = this.runningOf(key);
    if (!w) { panel.sayWeb(clean(`${key.split("/")[1] ?? key} is not running. Start it in Oerba, then choose its port above.`, 200), false, CHOOSE_PORT); return; }
    const known = this.listening.get(wsKey(w.owner, w.name));
    const offered = webPorts(known ?? null).filter((p) => upstreamName(p, w.name, w.owner) !== null);
    const port = defaultWebPort(offered, known !== undefined, this.lastWeb.get(key));
    if (port === null) {
      panel.sayWeb(clean(known !== undefined ? `Nothing in ${w.name} is listening for a browser yet. Start its dev server (npm run dev, say), then choose its port above.` : `Choose ${w.name}'s port above.`, 200), false, CHOOSE_PORT);
      return;
    }
    await this.openWeb(w.owner, w.name, port);
  }

  /** Shows a workspace's port in the Browser tab: its forward started where it is not running, then its page. A press while one is
      under way is let go. */
  async openWeb(owner: string, name: string, remote: number): Promise<void> {
    const panel = this.d.panel;
    const key = workspaceKey(owner, name);
    if (!panel || key === null) return;
    const done = await this.webPress.run(async () => {
      if (!panel.isOpen() || panel.browseKey() !== key) return;
      panel.sayWeb(clean(`Opening ${name}'s ${remote}…`, 120), true, webLabel(name, remote));
      const f = await this.d.relay.tryStart(owner, name, remote);
      this.render();
      // Closed, or moved to another workspace, meanwhile: the forward stays, as Open on localhost leaves it, and nothing is shown.
      if (!panel.isOpen() || panel.browseKey() !== key) return;
      if ("why" in f) { panel.sayWeb(clean(`Could not open ${name}'s ${remote}: ${f.why}.`, 200), false, webLabel(name, remote)); return; }
      this.lastWeb.set(key, remote);
      panel.showWeb({ owner, name, remote, local: f.info.local });
    });
    // Moved to another room while this press ran, whose own ask was let go meanwhile: that room's page is shown now.
    if (done.ran && panel.isOpen() && panel.tab() === "browser" && panel.webTarget() === null && panel.browseKey() !== key) await this.browse();
  }

  /** The Browser tab's port picker: the ports its workspace listens on, web servers first (src/sim/browse.ts, webPorts), the one shown
      ticked; the usual ones where On-Demand has not said. Popped under the bar's port button. */
  async choosePort(): Promise<void> {
    const panel = this.d.panel;
    if (!panel?.isOpen() || panel.tab() !== "browser") return;
    const key = panel.browseKey();
    const w = this.runningOf(key);
    const items: MenuItem[] = [];
    this.webChoices = null;
    if (!w || key === null) items.push({ label: key === null ? "Open a workspace's room in Oerba first" : "This workspace is not running", enabled: false });
    else {
      const known = this.listening.get(wsKey(w.owner, w.name));
      const offered = webPorts(known ?? null).filter((p) => upstreamName(p, w.name, w.owner) !== null);
      this.webChoices = { key, ports: offered };
      const shown = panel.webTarget();
      items.push({ label: clean(known !== undefined ? `Listening in ${w.name}` : `Usual ports (${w.name} has not said what listens)`, 80), enabled: false });
      for (const p of offered) {
        const ticked = shown !== null && shown.remote === p && workspaceKey(shown.owner, shown.name) === key;
        items.push({ label: METRO_PORTS.includes(p) ? `${p}  Metro` : String(p), kind: "checkbox", checked: ticked, action: { type: "web-port", owner: w.owner, name: w.name, port: p } });
      }
      if (offered.length === 0) items.push({ label: "Nothing is listening yet: start its dev server", enabled: false });
    }
    panel.popup(Menu.buildFromTemplate(items.map((m) => this.toNative(m))));
  }

  /** A port chosen in the Browser tab's picker: one the last picker offered, for the workspace the tab is for, or nothing. */
  async pickWebPort(owner: string, name: string, port: number): Promise<void> {
    const panel = this.d.panel;
    const key = workspaceKey(owner, name);
    if (!panel?.isOpen() || key === null || panel.browseKey() !== key || this.webChoices?.key !== key || !this.webChoices.ports.includes(port)) return;
    await this.openWeb(owner, name, port);
  }

  /** The Dev Panel button of Oerba's page (src/policy/desktoplink.ts), pressed in a workspace's room or elsewhere: closes the panel
      while it is open; otherwise opens, in the panel, the app of the workspace named, when it is one of the person's own running
      workspaces and its Metro was listening at the last read, and else the panel alone, as the menus' Dev Panel does. */
  async devPanelFrom(ws: { owner: string; name: string } | null): Promise<void> {
    const panel = this.d.panel;
    if (!panel) return;
    const w = ws ? this.now?.workspaces.find((x) => x.status === "running" && wsKey(x.owner, x.name) === wsKey(ws.owner, ws.name)) : undefined;
    const port = w ? METRO_PORTS.find((p) => this.listening.get(wsKey(w.owner, w.name))?.includes(p)) : undefined;
    const mine = ws ? workspaceKey(ws.owner, ws.name) : null;
    // The panel is a room's (0.6.4). In its own room, or anywhere while it belongs to none: open with no app in it, a press in a
    // room whose Metro listens opens that app there (0.6.3: it closed the panel, and a second press was needed); open with an app,
    // a press closes it. In another room, a press moves it here: that room's app, where its Metro listens; else the device alone.
    // A press that names no room (no room's button sends one) is the panel's own, wherever it is.
    // The panel keeps the tab it was left on (0.7.0). On a platform's tab (0.11.0), as above, on that platform. On Browser, a press in
    // its own room closes it, and in another room moves it there, to that room's web page; closed, it opens there, starting no device
    // (toggleDevPanel).
    const onDevice = panel.tab() !== "browser";
    // A workspace serving its Swift project and no Metro (0.13.0): its app is built and shown, as Metro's is opened.
    const swift = !!w && port === undefined && !!this.d.swiftBase && this.swiftReady.has(wsKey(w.owner, w.name));
    const ours = panel.isOpen() && (mine === null || panel.room() === null || panel.room() === mine);
    if (ours && !(onDevice && w && (port !== undefined || swift) && panel.context() === null)) { await panel.close(); this.render(); return; }
    if (onDevice && w && port !== undefined) { await this.openInSimulator(w.owner, w.name, port); return; }
    if (onDevice && w && swift) { await this.buildSwift(w.owner, w.name); return; }
    // Not while a press runs: its app, arriving after, would take the panel back to its own room behind the person's back.
    if (panel.isOpen()) { if (this.simPress.running) return; panel.adopt(mine); this.render(); return; }
    await this.toggleDevPanel(mine);
  }

  /** Build in Dev Panel (0.13.0): a workspace's Swift project, served by its `lab ios`, read at its door, copied into the app's own
      folder, built with Xcode for the panel's iPhone, installed, launched and shown in the panel; its outcome sent back to `lab ios`.
      Asked once for each workspace first, as a press of Open in Dev Panel is: the app and its build's own code run on this Mac, as the
      person. `quiet` is the watch's rebuild after a save, which asks nothing (without the yes, Forget pressed since, the watch ends)
      and never brings the window forward. One press at a time, as every device press.
      It runs the workspace's code only while that may go on (`mayRun`): no Forget since it began, the workspace's yes still held,
      the panel still open; asked before the copy's every file, before Xcode first runs, and every second while Xcode runs, which
      stops it. It takes the panel only while it is still wanted there (`wanted`): also in the workspace's room on the iOS tab; for
      the watch's rebuild, still showing that workspace's Swift app, or nothing, with Oerba's page at its room; asked before what
      it shows, before the install and before the launch. It speaks only to that room's iOS tab, whose bar is the one it wrote to,
      never to the Browser tab or another room's. The copy has a quarter of an hour. Whether the press ran (another holding the
      slot, it did not). */
  async buildSwift(owner: string, name: string, udid: string | null = null, opts: { quiet?: boolean } = {}): Promise<boolean> {
    const panel = this.d.panel;
    const base = this.d.swiftBase;
    if (!panel || !base || upstreamName(SWIFT_PORT, name, owner) === null) return false;
    const route = workspaceRoute(owner, name) ?? "#/";
    const room = workspaceKey(owner, name);
    const forgets = this.forgets;
    const quiet = opts.quiet === true;
    const mayRun = (): boolean => this.forgets === forgets && this.d.memory.isAllowed(owner, name) && panel.isOpen();
    const ownTab = (): boolean => panel.isOpen() && panel.tab() === "ios" && (room === null || panel.room() === room);
    const wanted = (): boolean => mayRun() && (quiet ? this.swiftShowing(owner, name) : ownTab());
    // The watch's rebuild speaks only while the panel shows that app, or nothing; the person's press, to its room's iOS tab.
    const tell = (status: string): void => { if (ownTab() && (!quiet || this.swiftShowing(owner, name, true))) panel.say(clean(status, 200)); };
    // This workspace's watch, if it is the one watched; its save left for it to build again: once the panel shows the app again,
    // or, after a read or copy of the project that failed, at its next reads, three times at most for one save (a list too big to
    // read, or a file the workspace never gives, is not fetched every two seconds).
    const watched = (): NonNullable<Presence["swiftWatch"]> | null => { const w = this.swiftWatch; return w && wsKey(w.owner, w.name) === wsKey(owner, name) ? w : null; };
    const again = (): void => { const w = watched(); if (w) w.tried = ""; };
    const readFailed = (): void => { const w = watched(); if (w && ++w.misses < 3) w.tried = ""; };
    // Stopped once it had said it was under way: the save left to the watch, and the bar told, if it is still this press's.
    const untried = (): void => { again(); tell(`${name}'s build stopped.`); };
    const done = await this.simPress.run(async () => {
      if (!this.d.memory.isAllowed(owner, name)) {
        if (quiet) { this.stopSwiftWatch(); return; }
        if (!(await consent.ask(owner, name)) || this.forgets !== forgets) return;
        this.d.memory.allow(owner, name);
        this.render();
      }
      // The watch's rebuild finds the panel elsewhere: the save waits for it, and nothing is said.
      if (quiet && !wanted()) { again(); return; }
      panel.useTab("ios");
      if (room !== null) {
        if (panel.here() !== room) this.d.openRoute(route);
        panel.belongTo(room);
      }
      // The device: the one chosen; else the one the panel shows, else the one last used for this workspace or on the iOS tab, if an
      // iPhone; else iOS's own choice.
      const fits = (r: { udid: string; name: string } | null | undefined): { udid: string; name: string } | null => (r && platformOf(r.udid) === "ios" ? r : null);
      const pick = udid !== null ? { udid, name: this.choices.get(choiceKey(udid)) ?? null } : fits(panel.device()) ?? fits(this.d.memory.get(owner, name)) ?? fits(this.d.memory.getPanel("ios"));
      const deviceName = pick?.name ?? null;
      panel.loading(clean(`Reading ${name}'s Swift project…`, 120), deviceName, !quiet);
      const rawSummary = await this.swiftIo.summary(owner, name).catch(() => null);
      if (rawSummary === null) { readFailed(); tell(`${name} is not serving a Swift project now: run lab ios in its project's folder, then press again.`); return; }
      const summary = parseSummary(rawSummary);
      if (summary === null) { tell(`${name}'s lab ios serves a project this Mac cannot use: see what it says in the workspace.`); return; }
      const rawList = await this.swiftIo.list(owner, name).catch(() => null);
      if (rawList === null) { readFailed(); tell(`${name}'s list of files could not be read: press again.`); return; }
      const list = parseList(rawList);
      // Read, and refused: most often two files that differ only in case, which a Mac's disk cannot hold both of (lab ios names them).
      if (list === null) { tell(`${name}'s list of files could not be used on this Mac: see what lab ios says in the workspace.`); return; }
      if (!list.files.some((f) => f.path.startsWith(`${summary.project}/`))) { tell(`${summary.project} is not among the files ${name} serves.`); return; }
      if (!wanted()) { untried(); return; }
      this.watchSwift(owner, name, list.digest);
      const dir = swiftFolder(base, owner, name);
      const until = Date.now() + SWIFT_COPY_MS;
      const progress = (n: number, of: number): void => { if (wanted()) panel.loading(clean(`Copying ${name}'s files… ${n} of ${of}`, 120), panel.device()?.name ?? deviceName, !quiet); };
      const copied = await copyFiles(dir, list, (f) => this.swiftIo.file(owner, name, f), progress, () => mayRun() && Date.now() < until)
        .catch(() => ({ ok: false as const, why: "its files could not be written on this Mac", again: false }));
      if (!copied.ok && "stopped" in copied) {
        if (mayRun()) tell(`${name}: its files took more than a quarter of an hour to copy. Press again to go on from there.`);
        else untried();
        return;
      }
      if (!copied.ok) {
        // A file that changed while it was copied, or could not be fetched, is tried again at the watch's next reads, three times.
        if (copied.again) readFailed();
        tell(`${name}: ${copied.why}${copied.again ? "; copying again" : ""}.`);
        return;
      }
      if (!wanted()) { untried(); return; }
      const ready = await readyDevice(simulator.run, pick?.udid ?? null);
      if (!wanted()) { untried(); return; }
      if (ready.kind === "no-xcode" || ready.kind === "no-iphone") {
        // The person pressed: the steps are shown. The watch's rebuild only says why, and opens nothing.
        if (quiet) tell(`${name} was not built again: ${describe({ kind: ready.kind }).title}.`);
        else panel.setup("ios");
        return;
      }
      if (ready.kind !== "ready") { tell(`${describe({ kind: ready.kind }).title}.`); return; }
      const seen = { udid: ready.device.udid, name: clean(ready.device.name, 60) || "iPhone" };
      // The workspace's ports on this Mac's localhost before its app runs, so that the app's first request finds its server (0.13.1).
      const forwarded = await this.startSwiftForwards(owner, name, { press: !quiet, build: true });
      if (!wanted()) { untried(); return; }
      panel.loading(clean(`Building ${name} for ${seen.name}…`, 120), seen.name, !quiet);
      const built = await buildAndRun(simulator.run, swiftTools.build, { dir, project: summary.project, scheme: summary.scheme, udid: seen.udid, home: homedir(), go: { start: quiet ? wanted : mayRun, keep: mayRun, install: wanted } })
        .catch((): Built => ({ ok: false, why: "the build could not be run", lines: [] }));
      // Stopped before Xcode ran, or while it ran: nothing built, and the panel is the person's, wherever they took it.
      if (!built.ok && (built.stopped === "before-build" || built.stopped === "during-build")) { untried(); return; }
      // The outcome goes back to lab ios, where the person or their agent reads it; not awaited, and its failure is nothing here. A
      // build stopped before its install or launch built: that is what is sent.
      void this.swiftIo.result(owner, name, resultBody(list.digest, built.ok || built.stopped === "before-install", built.ok || built.stopped ? [] : built.lines.length > 0 ? built.lines : [built.why])).catch(() => false);
      if (!built.ok && built.stopped) { untried(); return; }
      if (!built.ok) { tell(`${name} did not build: ${built.why}`); return; }
      const launched = { udid: seen.udid, bundleId: built.bundleId };
      // Forget pressed while the app was launched: it is quit at once, and not kept for a Forget to come.
      if (this.forgets !== forgets) { await quitSwiftApps(simulator.run, [launched]).catch(() => undefined); return; }
      this.noteLaunched(launched);
      this.d.memory.set(owner, name, seen);
      this.d.memory.setPanel(seen);
      // Built and launched while the person looked elsewhere: it runs in the simulator, and the panel is left where they took it.
      if (!wanted()) { tell(`${name} built, and runs in ${seen.name}.`); return; }
      await panel.show(seen.udid, seen.name, { owner, name, remote: SWIFT_PORT }, undefined, !quiet);
      if (forwarded !== null) tell(forwarded);
    });
    this.render();
    return done.ran;
  }

  /** A Swift app launched: kept for Forget, here and in the app's own folder, the file written whole and in turn. */
  private noteLaunched(a: { udid: string; bundleId: string }): void {
    this.launched.set(`${a.udid} ${a.bundleId}`, a);
    this.saveLaunched();
  }

  private launchedFile(): string | null {
    return this.d.swiftBase ? path.join(this.d.swiftBase, "swift", "launched.json") : null;
  }

  private saveLaunched(): void {
    const file = this.launchedFile();
    if (file === null) return;
    const body = JSON.stringify([...this.launched.values()].slice(-200));
    this.launchedWrite = this.launchedWrite.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const part = `${file}.oerba-${randomBytes(6).toString("hex")}`;
      await writeFile(part, body, { flag: "wx", mode: 0o600 });
      await rename(part, file);
    }).catch(() => undefined);
  }

  /** Every Swift app launched that Forget quits: those kept here, and those the file kept from before this app last started. */
  private async allLaunched(): Promise<Array<{ udid: string; bundleId: string }>> {
    const all = new Map(this.launched);
    const file = this.launchedFile();
    await this.launchedWrite;
    if (file !== null) {
      try {
        const parsed: unknown = JSON.parse((await readSmall(file, 64_000)) ?? "[]");
        if (Array.isArray(parsed)) {
          for (const v of parsed.slice(0, 200)) {
            const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
            if (typeof o?.["udid"] === "string" && typeof o["bundleId"] === "string") all.set(`${o["udid"]} ${o["bundleId"]}`, { udid: o["udid"], bundleId: o["bundleId"] });
          }
        }
      } catch { /* none kept */ }
    }
    return [...all.values()];
  }

  /** Forwards the ports a watched workspace listens on to this Mac's localhost for its Swift app (swiftForwardPorts), quietly: no
      browser is opened, as the menu's press opens one for a web port, and nothing is notified. Each is an ordinary forward, listed
      under the workspace in the menu and stopped from there, or when the workspace stops, or by Forget. Only under the build's yes,
      which already runs the workspace's code on this Mac as the person, and asked again before each port: one that finished starting
      after Forget is stopped at once. A read of the ports (not `build`) forwards nothing until a build under this watch has reached
      this step. At most SWIFT_FORWARDS of the workspace's, never the relay's last FORWARD_HEADROOM places. What the bar says, or null. */
  private startSwiftForwards(owner: string, name: string, o: { press: boolean; build: boolean; still?: () => boolean }): Promise<string | null> {
    const run = this.swiftForwarding.then(async (): Promise<string | null> => {
      const w = this.swiftWatch;
      const forgets = this.forgets;
      const yes = (): boolean => this.forgets === forgets && this.d.memory.isAllowed(owner, name);
      const ok = (): boolean => yes() && this.swiftWatch === w && (o.still?.() ?? true);
      if (!w || wsKey(w.owner, w.name) !== wsKey(owner, name) || !ok()) return null;
      if (o.build) w.reached = true;
      if (!w.reached) return null;
      const all = this.d.relay.list();
      for (const info of [...this.swiftForwardInfos]) if (!all.includes(info)) this.swiftForwardInfos.delete(info);
      const mine = all.filter((f) => wsKey(f.owner, f.name) === wsKey(owner, name)).map((f) => f.remote);
      const room = Math.min(SWIFT_FORWARDS - mine.length, MAX_FORWARDS - FORWARD_HEADROOM - all.length);
      const { start, left } = swiftForwardPorts(this.listening.get(wsKey(owner, name)), mine, w.forwarded, o.press, room);
      const out: ForwardOutcome[] = [];
      for (const p of start) {
        if (!ok()) break;
        w.forwarded.add(p);
        const r = await this.d.relay.tryStart(owner, name, p);
        if ("why" in r) { out.push({ remote: p, why: r.why }); continue; }
        if (!r.fresh) continue;
        if (!yes()) { await this.d.relay.stop(r.info.id); break; }
        this.swiftForwardInfos.add(r.info);
        out.push({ remote: p, local: r.info.local });
      }
      if (out.length > 0) this.render();
      return forwardNote(name, out, o.press ? left : 0);
    });
    this.swiftForwarding = run.catch(() => undefined);
    return run;
  }

  /** After each read of the ports: a port newly listened on while the panel shows the watched workspace's Swift app is forwarded,
      and said in its bar; not while a press runs, which says what it is doing there and forwards its own. */
  private async swiftPortsRead(): Promise<void> {
    const w = this.swiftWatch;
    const showing = (): boolean => w !== null && this.swiftWatch === w && !this.simPress.running && this.swiftShowing(w.owner, w.name, true);
    if (!w || !w.reached || !showing()) return;
    const note = await this.startSwiftForwards(w.owner, w.name, { press: false, build: false, still: showing });
    if (note !== null && showing()) this.d.panel?.say(clean(note, 200));
  }

  /** Forget's part: the forwards a Swift build started, once any batch under way has finished, each still running stopped. */
  private async stopSwiftForwards(): Promise<void> {
    await this.swiftForwarding;
    const live = this.d.relay.list();
    for (const info of [...this.swiftForwardInfos]) if (live.includes(info)) await this.d.relay.stop(info.id).catch(() => undefined);
    this.swiftForwardInfos.clear();
  }

  /** Whether the panel shows a workspace's Swift app, or nothing yet, open in its room on the iOS tab with Oerba's page there: what
      the watch's rebuild may take. */
  private swiftShowing(owner: string, name: string, pageAnywhere = false): boolean {
    const panel = this.d.panel;
    const room = workspaceKey(owner, name);
    if (!panel || room === null) return false;
    const ctx = panel.context();
    return panel.isOpen() && panel.tab() === "ios" && panel.room() === room && (pageAnywhere || panel.here() === room)
      && (ctx === null || (ctx.remote === SWIFT_PORT && wsKey(ctx.owner, ctx.name) === wsKey(owner, name)));
  }

  /** Watches a workspace's Swift project for a save while the panel is that workspace's, showing its Swift app or nothing yet (a
      build that failed): its digest read every swiftWatchMs, and a new one built once it has held for one more read, so that a save
      of many files is built once. A press for another workspace's moves the watch there. */
  private watchSwift(owner: string, name: string, digest: string): void {
    const w = this.swiftWatch;
    if (w && wsKey(w.owner, w.name) === wsKey(owner, name)) { w.tried = digest; w.last = digest; return; }
    this.stopSwiftWatch();
    const next = { owner, name, tried: digest, last: digest, misses: 0, missedFor: digest, forwarded: new Set<number>(), reached: false, timer: null as ReturnType<typeof setTimeout> | null };
    this.swiftWatch = next;
    this.scheduleSwiftTick(next);
  }

  private scheduleSwiftTick(w: NonNullable<Presence["swiftWatch"]>): void {
    if (this.swiftWatch !== w) return;
    w.timer = setTimeout(() => { void this.swiftTick().catch(() => undefined).finally(() => this.scheduleSwiftTick(w)); }, this.swiftWatchMs);
  }

  /** One read of the watched project's digest, and a rebuild if a save has settled. */
  async swiftTick(): Promise<void> {
    const w = this.swiftWatch;
    const panel = this.d.panel;
    if (!w || !panel) return;
    // The panel closed, or showing another app: the watch ends, and a press starts it afresh. On another tab, in another room, or
    // with Oerba's page elsewhere, it waits, reading nothing, and builds the latest save once the panel shows the app again: a save
    // never takes the panel from what the person turned to.
    const room = workspaceKey(w.owner, w.name);
    const ctx = panel.context();
    const another = ctx !== null && !(ctx.remote === SWIFT_PORT && wsKey(ctx.owner, ctx.name) === wsKey(w.owner, w.name));
    if (!panel.isOpen() || another) { this.stopSwiftWatch(); return; }
    if (this.simPress.running || panel.tab() !== "ios" || panel.room() !== room || panel.here() !== room) return;
    const s = parseSummary(await this.swiftIo.summary(w.owner, w.name).catch(() => null));
    if (s === null || this.swiftWatch !== w) return;
    const settled = s.digest === w.last;
    w.last = s.digest;
    if (settled && s.digest !== w.tried) {
      // A new save: its own three tries.
      if (w.missedFor !== s.digest) { w.missedFor = s.digest; w.misses = 0; }
      // Tried once whatever the build says, so a list this Mac refuses is not read again every two seconds; but a rebuild that did
      // not run (another press held the slot) is tried again at the next read.
      const before = w.tried;
      w.tried = s.digest;
      const shown = panel.device();
      const ran = await this.buildSwift(w.owner, w.name, shown && platformOf(shown.udid) === "ios" ? shown.udid : null, { quiet: true });
      if (!ran && this.swiftWatch === w && w.tried === s.digest) w.tried = before;
    }
  }

  private stopSwiftWatch(): void {
    if (this.swiftWatch?.timer) clearTimeout(this.swiftWatch.timer);
    this.swiftWatch = null;
  }

  /** Every workspace's yes to run on this Mac's devices let go (the menu's Forget item): each is asked again before it next opens there.
      What was let run is stopped with it: the panel closed (its helper with it) and Expo Go quit on each booted simulator and each
      running emulator, so no app let run before goes on running and reloading. The forwards stay, as Open on localhost uses them; Stop in the menu ends
      each. Waits for a press under way, so the stop is never dropped. */
  async forgetAllowed(): Promise<void> {
    this.forgets++;
    this.stopSwiftWatch();
    const written = this.d.memory.forgetAllowed();
    this.render();
    try {
      // A press that takes the slot first (a tab chosen in the gap, 0.11.0) is waited for in turn: the stop is never dropped.
      for (;;) {
        while (this.simPress.running) await new Promise((r) => setTimeout(r, 100));
        const done = await this.simPress.run(async () => {
          try { if (this.d.panel?.isOpen()) await this.d.panel.close(); }
          finally {
            await quitExpoGo(simulator.run);
            await quitExpoGoOnEmulators(android.deps).catch(() => undefined);
            // Each Swift app this app launched (0.13.0), since it last started or before, quit as Expo Go is.
            await quitSwiftApps(simulator.run, await this.allLaunched()).catch(() => undefined);
            this.launched.clear();
            this.saveLaunched();
          }
        });
        if (done.ran) break;
      }
    } catch { /* the yes is let go whatever the stop met; the notice below still comes */ }
    // The forwards a Swift build started under the yes (0.13.1) go with it; those the person started from the menu stay.
    await this.stopSwiftForwards().catch(() => undefined);
    this.render();
    if (!written) {
      const item = { title: "Could not forget for good", body: "This app's devices.json could not be written: each workspace is asked again until it quits, and allowed again after.", route: "#/" };
      for (const i of this.limiter.admit([item], Date.now())) sink.show(i, () => this.d.openRoute(i.route));
    }
  }

  /** The relay's list changed (a forward started, stopped or ended with its workspace): the menu is drawn again. */
  redraw(): void { this.render(); }

  private act(a: Action, checked: boolean): void {
    if (a.type === "open") this.d.show();
    else if (a.type === "route") this.d.openRoute(a.route);
    else if (a.type === "palette") this.d.palette();
    else if (a.type === "update") this.d.openUpdate();
    else if (a.type === "restart") this.d.restartForUpdate();
    else if (a.type === "forward") void this.startForward(a.owner, a.name, a.port);
    else if (a.type === "simulator") void this.openInSimulator(a.owner, a.name, a.port);
    else if (a.type === "swift") void this.buildSwift(a.owner, a.name);
    else if (a.type === "device") void this.pickDevice(a.udid);
    else if (a.type === "web-port") void this.pickWebPort(a.owner, a.name, a.port);
    else if (a.type === "dev-panel") void this.toggleDevPanel();
    else if (a.type === "setup") this.d.panel?.setup(a.view ?? "cards");
    else if (a.type === "forget-allowed") void this.forgetAllowed();
    else if (a.type === "stop") void this.d.relay.stop(a.id).then(() => this.render());
    else if (a.type === "login") app.setLoginItemSettings({ openAtLogin: checked });   // only when the person ticks it
    else this.d.quit();
  }
}
