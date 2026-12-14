/* Oerba Desktop's main process: one window that opens on the bundled setup screen and, once Oerba answers, shows
   Oerba's live pages. It deploys nothing, holds no secret and changes nothing on the computer. */

import { app, autoUpdater as squirrel, BrowserWindow, dialog, ipcMain, nativeTheme, net, powerMonitor, shell, WebContentsView, type WebPreferences } from "electron";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { SETUP_URL, SIMBAR_URL, UPDATE_URL } from "./policy/bundled";
import { declareBundledScheme, serveBundled } from "./shell/protocol";
import { configFrom, TAILSCALE_DOWNLOAD } from "./config";
import { unexpectedSwitches } from "./policy/argv";
import { isSetupSender, type NavPolicy } from "./policy/navigation";
import { probeAll, type FetchLike } from "./setup/probes";
import { runStatus } from "./setup/run";
import { checkingSetup, computeSetup, deviceKeyLine, type SetupState } from "./setup/state";
import { isOerbaPage } from "./policy/navigation";
import { roomOf, safeRoute } from "./present/routes";
import { OPEN_PALETTE_JS } from "./present/palette";
import { LOOK_NOW_JS, LOOK_WAIT_MS, LOOK_WORLD, LookPace, lookNextJs, OWN_GROUND, OWN_LOOK, parseLook, sameLook, seenOf, type Look } from "./present/look";
import { agentAsk, consent, Presence } from "./present/presence";
import { realEngine, Updater, type Engine } from "./update/updater";
import type { Idle } from "./update/decide";
import { UpdateWindow } from "./update/window";
import type { PresentFetch } from "./present/fetch";
import type { DriveAction } from "./present/drive";
import { RelayManager } from "./relay/manager";
import { loopbackUpstream, ONDEMAND } from "./relay/rules";
import { desktop, external, installHardening, setRole } from "./shell/hardening";
import { desktopToken, devPanelStateJs } from "./policy/desktoplink";
import { play, PlayPace, playEventJs, realFinder, realRun, realSpawn } from "./play/play";
import { getJsonObject } from "./present/fetch";
import { SimPanel, type Tab } from "./sim/panel";
import type { WebTarget } from "./sim/webview";
import { DeviceMemory } from "./sim/remember";
import { stopBuilds } from "./sim/swiftbuild";
import { platformOf } from "./sim/android";
import { SplitMemory } from "./sim/split";
import { onDemandPorts, wsKey } from "./present/ports";
import { DevSetup, type SetupView } from "./devsetup/controller";
import { probeAll as probeDevices } from "./devsetup/probe";
import { mac } from "./devsetup/mac";
import { simulator } from "./sim/run";
import { installAndroid, installIos, readSdk, type FetchBytes, type FetchManifest } from "./sim/expogo-get";
import { android, startedCount, stopStarted } from "./sim/android-run";

// Before anything loads: a packaged app opened with a command-line switch (a debugger port, no sandbox, no web security)
// is being asked to run loosened, and does not start. An unpackaged run is the developer's own and is unaffected.
if (app.isPackaged) {
  const bad = unexpectedSwitches(process.argv.slice(1));
  if (bad.length > 0) {
    dialog.showErrorBox("Oerba cannot start", `It was opened with options that would loosen its protections, so it will not run:\n\n${bad.join("\n").slice(0, 300)}\n\nOpen Oerba from the Applications folder or the Dock instead.`);
    app.exit(2);
  }
}

// Every renderer is sandboxed, whatever its own settings say.
app.enableSandbox();

const config = configFrom(process.argv, app.isPackaged);

// One instance. A second launch only shows the first one's window, and its arguments are never read. (The self-test runs
// beside any other copy, so it does not take the lock.)
if (!config.selftest && !app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => { showWindow(); });
// simOrigin is set by the dev panel alone, while it shows serve-sim's preview.
const policy: NavPolicy = { oerbaOrigin: config.oerbaOrigin, setupUrl: SETUP_URL, updateUrl: UPDATE_URL, simbarUrl: SIMBAR_URL, simOrigin: null, browserPorts: [] };
declareBundledScheme();

/** The settings every view gets. A remote page's has no preload, no Node and no <webview>. */
const SAFE: WebPreferences = {
  contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
  webviewTag: false, webSecurity: true, allowRunningInsecureContent: false, experimentalFeatures: false, spellcheck: false,
};

let win: BrowserWindow | null = null;
let setupView: WebContentsView | null = null;
let oerbaView: WebContentsView | null = null;
let current: SetupState | null = checkingSetup();
let timer: NodeJS.Timeout | null = null;
let polling = false;
let panel: SimPanel | null = null;
let devSetup: DevSetup | null = null;

// What the probes touch: a file's existence, one fixed program with fixed words, a fixed variable and no shell (src/setup/run.ts), and a GET.
const fetchFn: FetchLike = (url, init) => net.fetch(url, init);
const presentFetch: PresentFetch = (url, init) => net.fetch(url, init);
let quitting = false;
// Set when an update's restart begins. Electron's quitAndInstall closes every window first and quits only once all are closed,
// before any before-quit: were the main window's close still a hide here, the restart would stop at a hidden window, with the
// app running on the old version until it was quit by hand (0.4.3 and 0.5.0 were installed so). Cleared if the restart fails.
let restartingForUpdate = false;
let presence: Presence | null = null;
// electron-updater's own engine, whose feed is the one the build wrote. Only the self-test may put another in its place.
let testEngine: Engine | null = null;
// macOS's word on whether the person is away. Only the self-test may say it instead.
let testIdle: Idle | null = null;
const updater = new Updater(
  () => (testEngine ? Promise.resolve(testEngine) : realEngine()),
  () => ({ packaged: app.isPackaged || testEngine !== null, selftest: config.selftest && testEngine === null, inOerba: oerbaView !== null }),
  (s, before) => {
    presence?.setUpdate(s.phase === "none" ? null : { version: s.version, ready: s.phase === "ready" });
    updateWindow?.push();
    if (s.phase === "ready" && before.phase !== "ready") presence?.updateReady(s.version);
  },
  { now: () => Date.now(), idle: (seconds) => testIdle ?? powerMonitor.getSystemIdleState(seconds), panelOpen: () => panel?.server.alive === true, before: async () => { await panel?.close(); } },
);
/** A restart for an update asked for from the menu: the dev panel goes first, as from the update window. */
function restartForUpdate(): void { void (async () => { await panel?.close(); await updater.restart(); })(); }
let updateWindow: UpdateWindow | null = null;
// The localhost forwards. They dial On-Demand's names; only the self-test may put a loopback stand-in in their place, and
// only when config.ts found an unpackaged app given --selftest (a packaged app's config never holds one).
// Each change of them redraws the menu, and tells the dev panel's Browser tab what its page may reach now.
const relay = new RelayManager((config.relayUpstream !== null && loopbackUpstream(config.relayUpstream)) || ONDEMAND, () => { presence?.redraw(); panel?.forwardsChanged(); });

/** The setup screen or Oerba's page fills the window, less the dev panel's column at the right while it is open. */
function fit(view: WebContentsView): void {
  if (!win) return;
  const [width = 0, height = 0] = win.getContentSize();
  const w = width - (panel?.width(width) ?? 0);
  view.setBounds({ x: 0, y: 0, width: w, height });
  // With the Browser tab expanded the panel has the whole window: the page is hidden, so that keys typed go nowhere unseen.
  view.setVisible(w > 0);
}

function relayout(): void {
  if (setupView) fit(setupView);
  if (oerbaView) fit(oerbaView);
  panel?.layout();
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({ width: 1200, height: 800, minWidth: 640, minHeight: 480, show: !config.selftest, title: "Oerba", backgroundColor: ground(), webPreferences: { ...SAFE } });
  w.on("resize", relayout);
  // Closing the window hides it: the app keeps running in the menu bar until Quit or ⌘Q.
  // It also closes the dev panel, which stops serve-sim: nothing of it stays armed in the simulator behind a hidden window.
  w.on("close", (e) => { if (!quitting && !restartingForUpdate) { e.preventDefault(); w.hide(); void panel?.close(); } });
  w.on("closed", () => { stopPolling(); win = null; setupView = null; oerbaView = null; void panel?.close(); });
  return w;
}

function showSetup(): void {
  if (!win) return;
  if (oerbaView) { win.contentView.removeChildView(oerbaView); oerbaView.webContents.close(); oerbaView = null; }
  if (!setupView) {
    // The only preload in the app, and only this view has it.
    setupView = new WebContentsView({ webPreferences: { ...SAFE, preload: path.join(__dirname, "preload-setup.js") } });
    setRole(setupView.webContents, "setup");
    win.contentView.addChildView(setupView);
    fit(setupView);
    // What the window did is said on the process's own output, for whoever runs the packaged app from a terminal.
    const sv = setupView.webContents;
    sv.on("did-fail-load", (_e, code, desc) => { console.error(`oerba: the setup page failed to load (${code} ${desc})`); });
    sv.on("did-finish-load", () => {
      // The page's script draws the steps just after it loads; look for a moment before saying how many.
      const look = (left: number): void => {
        if (sv.isDestroyed()) return;
        void sv.executeJavaScript("document.querySelectorAll('#steps li').length").then((n) => {
          if (Number(n) > 0 || left === 0) console.log(`oerba: the setup screen drew ${String(n)} steps`);
          else setTimeout(() => look(left - 1), 100);
        }, () => { /* gone */ });
      };
      look(20);
    });
    void sv.loadURL(policy.setupUrl);
  }
  presence?.setOut();
  startPolling();
}

function showOerba(): void {
  if (!win || oerbaView) return;
  stopPolling();
  if (setupView) { win.contentView.removeChildView(setupView); setupView.webContents.close(); setupView = null; }
  // No preload: Oerba's pages get no bridge of any kind.
  oerbaView = new WebContentsView({ webPreferences: { ...SAFE } });
  const wc = oerbaView.webContents;
  setRole(wc, "oerba");
  // The app names itself to Oerba's page, which then draws its Dev Panel button (src/policy/desktoplink.ts).
  wc.setUserAgent(`${wc.getUserAgent()} ${desktopToken(app.getVersion())}`);
  wc.on("did-finish-load", () => { tellPage(); void followLook(wc); });
  // Where Oerba's page is, for the dev panel, which belongs to a room and steps aside elsewhere (0.6.4): a room's address is read
  // only from a page of Oerba's own; any other page is no room.
  const moved = (url: string): void => { panel?.at(isOerbaPage(url, policy) ? roomOf(url) : null); };
  wc.on("did-navigate", (_e, url) => moved(url));
  wc.on("did-navigate-in-page", (_e, url, isMainFrame) => { if (isMainFrame) moved(url); });
  win.contentView.addChildView(oerbaView);
  fit(oerbaView);
  // If Oerba cannot be reached after all (the tailnet dropped), the setup screen says what is missing.
  wc.on("did-fail-load", (_e, _code, _desc, _url, isMainFrame) => { if (isMainFrame) showSetup(); });
  void wc.loadURL(`${config.oerbaOrigin}/`);
  presence?.setIn();
}

// Oerba's look (0.7.2, src/present/look.ts): what the app wears now, and each following of it, so that only the latest page's counts.
let look: Look = OWN_LOOK;
let lookRun = 0;

/** The window's ground: the palette's, else Quiet Slate's for the scheme the app wears now. */
const ground = (): string => look.palette?.ground ?? (nativeTheme.shouldUseDarkColors ? OWN_GROUND.dark : OWN_GROUND.light);

/** Wears a look: every view asked for its scheme, the window's ground and the dev panel's bar in its palette. */
function wear(next: Look): void {
  look = next;
  if (nativeTheme.themeSource !== next.scheme) nativeTheme.themeSource = next.scheme;
  if (win && !win.isDestroyed()) win.setBackgroundColor(ground());
  panel?.wear(next.palette);
}

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms).unref?.(); });

/** Follows Oerba's look while this page of Oerba's is shown: read once, then again each time its theme changes, at the pace LookPace
    allows. A later load of the page starts another following, and this one stops; Oerba's view gone, the app wears its own look. */
async function followLook(wc: Electron.WebContents): Promise<void> {
  const run = ++lookRun;
  const pace = new LookPace();
  let js = LOOK_NOW_JS;
  for (;;) {
    if (run !== lookRun) return;
    if (wc.isDestroyed()) { wear(OWN_LOOK); return; }
    if (!isOerbaPage(wc.mainFrame.url, policy)) return;
    let raw: unknown;
    try {
      // A page that went away while the reading waited may never answer it: the app reads again after a while.
      raw = await Promise.race([wc.executeJavaScriptInIsolatedWorld(LOOK_WORLD, [{ code: js }]), pause(LOOK_WAIT_MS).then(() => undefined)]);
    } catch { return; }
    if (run !== lookRun) return;
    if (raw === undefined) { js = LOOK_NOW_JS; continue; }
    const next = parseLook(raw);
    const changed = !sameLook(next, look);
    if (changed) wear(next);
    js = lookNextJs(seenOf(raw));
    await pause(pace.after(Date.now(), changed));
  }
}

/** Tells Oerba's page whether the dev panel is open, so that its Dev Panel button shows it, and the key its asks must carry: run
    only in the top frame of a page of Oerba's own, where a workspace's frame cannot read it, and holding nothing the page or a
    workspace said. */
function tellPage(): void {
  const wc = oerbaView?.webContents;
  // Not held back while the page loads: a frame still loading would hold it back past the main frame's load, when it is first
  // needed. The main frame can only be a page of Oerba's (src/policy/navigation.ts), and is asked again here.
  if (!wc || wc.isDestroyed() || !isOerbaPage(wc.mainFrame.url, policy)) return;
  void wc.mainFrame.executeJavaScript(devPanelStateJs(panel?.open ?? false, desktop.key, panel?.room ?? null)).catch(() => undefined);
}

function showWindow(): void {
  // A window closed by a restart for an update that then failed is made again, with the setup screen that leads to Oerba.
  if (!win) { win = createWindow(); showSetup(); }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Opens the window at a route of Oerba's page, by changing only its hash where the page is already loaded, so the page and
    its kept frames are not reloaded. The route is one this app built (safeRoute), and no bridge is given to the page. */
function openRoute(route: string): void {
  showWindow();
  if (!oerbaView || !safeRoute(route)) return;
  const wc = oerbaView.webContents;
  if (!wc.isLoading() && isOerbaPage(wc.getURL(), policy)) void wc.executeJavaScript(`location.hash = ${JSON.stringify(route.slice(1))}`);
  else void wc.loadURL(`${config.oerbaOrigin}/${route}`);
}

/** Oerba's own page opens its palette on ⌘K (it toggles, so a second press closes it). The key is dispatched on Oerba's own
    document, in its top frame alone, by a fixed string (src/present/palette.ts), never by sendInputEvent. */
function openPalette(): void {
  showWindow();
  if (!oerbaView) return;
  const wc = oerbaView.webContents;
  const top = wc.mainFrame;
  if (wc.isLoading() || !isOerbaPage(top.url, policy)) return;
  wc.focus();
  void top.executeJavaScript(OPEN_PALETTE_JS);
}

async function check(): Promise<void> {
  const probes = await probeAll({ exists: existsSync, run: runStatus, fetchFn, oerbaOrigin: config.oerbaOrigin });
  current = computeSetup(probes);
  if (setupView && !setupView.webContents.isDestroyed()) setupView.webContents.send("setup:state", current);
  if (current.ready) showOerba();
}

function startPolling(): void {
  if (polling) return;
  polling = true;
  const tick = async (): Promise<void> => {
    if (!polling) return;
    try { await check(); } catch { /* the next tick asks again */ }
    if (polling) timer = setTimeout(() => { void tick(); }, config.pollMs);
  };
  void tick();
}

function stopPolling(): void {
  polling = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

// The setup page's three calls. Each is answered only to that page's own top frame, in the setup view.
function fromSetup(event: Electron.IpcMainInvokeEvent): boolean {
  return setupView !== null && event.sender === setupView.webContents &&
    isSetupSender(event.senderFrame?.url, event.senderFrame === event.sender.mainFrame, policy);
}
ipcMain.handle("setup:get", (event) => (fromSetup(event) ? current : null));
ipcMain.handle("setup:act", async (event, action: unknown) => {
  if (!fromSetup(event)) return;
  if (action === "open-tailscale-download") await shell.openExternal(TAILSCALE_DOWNLOAD);
  else if (action === "recheck") await check();
  else if (action === "copy-device-key") {
    // The key the main process itself read, never words the page hands over.
    const key = current?.steps.find((s) => s.deviceKey !== undefined)?.deviceKey;
    if (key !== undefined) mac.copy(deviceKeyLine(key));
  }
});

app.whenReady().then(() => {
  // A restart that has not ended the app within a minute (it waits at most ten seconds for serve-sim) did not happen: the window
  // goes back to hiding on close.
  squirrel.on("before-quit-for-update", () => { restartingForUpdate = true; setTimeout(() => { restartingForUpdate = false; }, 60_000).unref(); });
  squirrel.on("error", () => { restartingForUpdate = false; });
  serveBundled(__dirname);
  installHardening(policy);
  // Oerba's own page asked, by the app's own scheme, just after a press (the window handler held it to that).
  desktop.devPanel = (workspace) => { void presence?.devPanelFrom(workspace); };
  // Play (0.8.0): the same, then decided from a fresh read of the platform as the person (src/play/play.ts).
  const playPace = new PlayPace();
  desktop.play = (game) => {
    void play(game, { readNow: () => getJsonObject(presentFetch, `${config.oerbaOrigin}/api/now`, 5000), finder: realFinder(), run: realRun, spawn: realSpawn, pace: playPace, now: Date.now })
      .then((word) => {
        const wc = oerbaView?.webContents;
        if (word === null || !wc || wc.isDestroyed() || !isOerbaPage(wc.mainFrame.url, policy)) return;
        return wc.mainFrame.executeJavaScript(playEventJs(word, game));
      }).catch(() => undefined);
  };
  // Before a workspace's code first runs on this Mac's devices: in the iOS Simulator, where it can read the Mac's files, or an Android
  // emulator (0.10.0); in either it reaches what this Mac reaches as the person. One question, whichever device, so one yes is kept
  // for the workspace. The window shown first, so that a press from a notification never asks behind a hidden one. Not Now is the
  // default and Escape's answer.
  consent.ask = async (owner, name) => {
    showWindow();
    if (!win || win.isDestroyed()) return false;
    const r = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Open", "Not Now"],
      defaultId: 1,
      cancelId: 1,
      message: `Run ${name}'s code on this Mac?`,
      detail: `Opening ${owner}/${name}'s app in the iOS Simulator or an Android emulator, or building its Swift app with Xcode, runs its code on this Mac, as you. Wherever it runs, it reaches what this Mac reaches, as you: Oerba and your other workspaces, your tailnet, and what runs on this Mac. In the iOS Simulator, and while a Swift app builds, it can also read your files and send them anywhere. Open it only if you would run this workspace's code on this Mac yourself.\n\nYou are asked once for each workspace. Forget Workspaces Allowed to Run, in the menu bar item, asks again.`,
    });
    return r.response === 0;
  };
  // A workspace's request to open its app on an emulator (0.12.0; src/present/ask.ts): whoever asked, in which workspace, on which
  // device. Where the workspace has no yes yet, the question carries the consent's own words, since Open runs its code; Always keeps
  // that yes, and Open is this once. The window shown first, as for the consent. Not Now is the default and Escape's answer, so a
  // request that arrives while the person types is never answered by a stray Return. The workspace is the one asking, and the name
  // it gives its agent is only its own word, in quotes, so that no workspace can put "Oerba" or "macOS" at the head of the question.
  agentAsk.ask = async (by, owner, name, device, allowed) => {
    showWindow();
    if (!win || win.isDestroyed()) return "not-now";
    const reaches = `Its code runs on this Mac, as you, and in the emulator it reaches what this Mac reaches, as you: Oerba and your other workspaces, your tailnet, and what runs on this Mac. Open it only if you would run this workspace's code on this Mac yourself.`;
    const buttons = allowed ? ["Open", "Not Now"] : ["Open", "Always for This Workspace", "Not Now"];
    const r = await dialog.showMessageBox(win, {
      type: allowed ? "question" : "warning",
      buttons,
      defaultId: buttons.length - 1,
      cancelId: buttons.length - 1,
      message: `${name} asks to open its app on ${device}`,
      detail: (by === "An agent" ? "" : `Its agent calls itself \u201c${by}\u201d.\n\n`) + (allowed
        ? `You have let ${owner}/${name} run on this Mac. Open takes Oerba to ${name} and opens its app in the dev panel.`
        : `${reaches}\n\nOpen lets it run this once. Always for This Workspace keeps your yes for ${owner}/${name}, for its requests and your own presses, until you choose Forget Workspaces Allowed to Run in the menu bar item.`),
    });
    return r.response === 0 ? "open" : !allowed && r.response === 1 ? "always" : "not-now";
  };
  // Which device each workspace was last opened on, and the width each of the panel's tabs was dragged to: files of the app's own,
  // or, for the self-test, in a scratch folder, so that a run never touches the person's.
  const scratch = __SELFTEST__ && config.selftest ? mkdtempSync(path.join(tmpdir(), "oerba-selftest-")) : null;
  if (__SELFTEST__ && scratch) app.on("will-quit", () => { rmSync(scratch, { recursive: true, force: true }); });
  const splitMemory = new SplitMemory(path.join(scratch ?? app.getPath("userData"), "panel.json"));
  // A width kept in the moment before quitting is written then; the self-test's folder is gone by then, and is not made again.
  if (!scratch) app.on("will-quit", () => splitMemory.flush());
  // Under System and no palette of Oerba's, the window's ground follows the Mac's appearance as it changes.
  nativeTheme.on("updated", () => { if (win && !win.isDestroyed()) win.setBackgroundColor(ground()); });
  // Expo Go put into a simulator (0.9.0): the project's SDK read from its Metro through the app's own forward, and the carried build
  // fetched into the app's own folder, checked, and installed (src/sim/expogo.ts). The self-test replaces it with one that fetches nothing.
  const fetchBytes: FetchBytes = (url, init) => fetch(url, init) as unknown as ReturnType<FetchBytes>;
  const fetchManifest: FetchManifest = (url, init) => fetch(url, init) as unknown as ReturnType<FetchManifest>;
  simulator.expo = {
    sdk: (port) => readSdk(port, fetchManifest),
    home: homedir(),
    install: (udid, build, progress) => installIos(udid, build, { dir: path.join(app.getPath("userData"), "expo-go"), fetchFn: fetchBytes, run: simulator.run }, progress),
  };
  // And into an Android emulator (0.10.0): the APK, kept beside the iOS build, installed by the SDK's own adb.
  android.expo = {
    sdk: (port) => readSdk(port, fetchManifest, "android"),
    install: (serial, adb, build, progress) => installAndroid(serial, adb, build, { dir: path.join(app.getPath("userData"), "expo-go"), fetchFn: fetchBytes, run: android.deps.run }, progress),
  };
  // Set up a device (0.9.0): its checks, which only read, every few seconds while it is in sight; what it copies and opens.
  devSetup = new DevSetup({
    probe: () => probeDevices({ run: simulator.run, disk: mac.disk, home: homedir(), env: process.env }),
    show: (bar) => panel?.showSetup(bar),
    hide: () => panel?.hideSetup(),
    shown: () => panel?.setupInSight ?? false,
    copy: (text) => mac.copy(text),
    open: (target) => mac.open(target),
    startDevice: (platform) => { panel?.setTab(platform, true); void presence?.deviceTab(); },
    hasDevice: () => (panel?.device ?? null) !== null,
  });
  panel = new SimPanel(policy, SAFE, {
    window: () => win, relayout, choose: () => { void presence?.chooseDevice(); }, changed: () => { presence?.redraw(); tellPage(); },
    refuse: () => (app.isPackaged && !app.isInApplicationsFolder() ? "Move Oerba to Applications, open it from there, and press Open in Dev Panel again." : null),
    browse: () => { void presence?.browse(); },
    ports: () => { void presence?.choosePort(); },
    deviceTab: () => { void presence?.deviceTab(); },
    forwards: (owner, name) => relay.list().filter((f) => wsKey(f.owner, f.name) === wsKey(owner, name)).map((f) => f.local),
    setup: (action) => devSetup?.act(action),
    setupSeen: () => devSetup?.resume(),
    setupGone: () => devSetup?.forget(),
    stopDrive: () => presence?.stopDriving(),
  }, splitMemory);
  const memory = new DeviceMemory(path.join(scratch ?? app.getPath("userData"), "devices.json"));
  // The panel opens on the platform it last showed (0.11.0), so that a person who works on Android is not put on iOS at each start.
  const lastShown = memory.getPanel();
  if (lastShown) panel.setTab(platformOf(lastShown.udid), true);
  const devPanel = {
    show: (udid: string, name: string, ctx: { owner: string; name: string; remote: number } | null, serial?: string, raise = true) => { if (raise) showWindow(); return panel ? panel.show(udid, name, ctx, serial) : Promise.resolve(); },
    close: () => panel?.close() ?? Promise.resolve(),
    loading: (status: string, device?: string | null, raise = true) => { if (raise) showWindow(); panel?.loading(status, device ?? null); },
    isOpen: () => panel?.open ?? false,
    say: (status: string) => panel?.say({ status }),
    context: () => panel?.context ?? null,
    device: () => (panel?.device ? { udid: panel.device, name: panel.status.device } : null),
    popup: (menu: Electron.Menu) => panel?.popup(menu),
    room: () => panel?.room ?? null,
    here: () => panel?.here ?? null,
    belongTo: (room: string | null) => panel?.belongTo(room),
    adopt: (room: string | null) => panel?.adopt(room),
    tab: () => panel?.tab ?? "ios",
    platform: () => panel?.platform ?? "ios",
    pressing: (on: boolean) => panel?.pressing(on),
    useTab: (tab: Tab) => panel?.setTab(tab, true),
    openWeb: () => { showWindow(); panel?.openWeb(); },
    browseKey: () => panel?.browseKey ?? null,
    webTarget: () => panel?.web.target ?? null,
    showWeb: (t: WebTarget) => panel?.showWeb(t),
    sayWeb: (status: string, loading?: boolean, label?: string) => panel?.sayWeb(status, loading, label),
    setup: (view?: SetupView) => { showWindow(); devSetup?.open(view); },
    driving: (by: string | null) => panel?.setDriving(by),
    act: (action: DriveAction, signal?: AbortSignal) => panel?.act(action, signal) ?? Promise.resolve(null),
    watch: (on: boolean) => panel?.watch(on),
    seen: () => panel?.seen ?? false,
  };
  presence = new Presence({ oerbaOrigin: config.oerbaOrigin, fetchFn: presentFetch, intervalMs: config.presentMs, windowShown: () => !!win && win.isVisible() && !win.isMinimized(), show: showWindow, openRoute, palette: openPalette, openUpdate: () => updateWindow?.show(), restartForUpdate, onIn: () => updater.start(), quit: () => app.quit(), relay, openLocal: (u) => external.open(u), panel: devPanel, memory, ports: config.selftest ? null : onDemandPorts(presentFetch), swiftBase: scratch ?? app.getPath("userData") });
  presence.start();
  // The Mac's waking from sleep asks for an update too (a laptop asleep at the hour misses it).
  powerMonitor.on("resume", () => { void updater.check(); });
  // Before an update restarts the app, the dev panel stops serve-sim, which takes its loader out of the simulator.
  updateWindow = new UpdateWindow(policy, SAFE, updater, config.selftest, async () => { await panel?.close(); });
  win = createWindow();
  showSetup();
  if (__SELFTEST__ && config.selftest) {
    // Loaded only for an unpackaged app given --selftest (config.ts): the self-test is not in the packaged code path.
    void import("./selftest").then((m) => m.runSelftest({ config, policy, getWin: () => win, getSetup: () => setupView, getOerba: () => oerbaView, getPresence: () => presence, getUpdater: () => updater, getRelay: () => relay, openPalette, getUpdateWindow: () => updateWindow, setEngine: (e) => { testEngine = e; }, setIdle: (i) => { testIdle = i; }, SAFE, fit, getPanel: () => panel, getDevSetup: () => devSetup, getScratch: () => scratch, dropScratch: () => { if (scratch) rmSync(scratch, { recursive: true, force: true }); } }));
  }
  app.on("activate", () => { if (!win) { win = createWindow(); showSetup(); } else showWindow(); });
});

// Quitting waits for serve-sim to take its loader out of the simulator (at most its stop's ten seconds), then quits again: a loader
// left behind names a library inside this app, which apps launched later in that simulator would look for. It stops the Android
// helper too, and the emulators this app started (0.10.0): they have no window, so nothing else would close them.
let androidDone = false;
app.on("before-quit", (e) => {
  quitting = true;
  const helpers = !!panel && (panel.server.alive || panel.emu.alive);
  const emulators = !androidDone && startedCount() > 0;
  if (!helpers && !emulators) return;
  e.preventDefault();
  void (async () => {
    try { if (helpers) await panel?.close(); }
    finally {
      androidDone = true;
      await stopStarted(android.deps).catch(() => 0);
      app.quit();
    }
  })();
});
app.on("will-quit", () => { presence?.stop(); updater.stop(); void relay.stopAll(); stopBuilds(); });
app.on("window-all-closed", () => { /* the menu bar item keeps the app running */ });
