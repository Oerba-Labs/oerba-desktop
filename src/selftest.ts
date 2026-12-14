/* The Electron smoke run (npm run smoke). It is reached only from main.ts, only when config.ts found an unpackaged app
   given --selftest. It asserts from the main process, prints one line a check and exits with a status. */

import dgram from "node:dgram";
import http from "node:http";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { app, autoUpdater as squirrel, BrowserWindow, ipcMain, nativeImage, nativeTheme, session, webContents, WebContentsView, type WebPreferences } from "electron";
import type { Config } from "./config";
import type { NavPolicy } from "./policy/navigation";
import type { Presence } from "./present/presence";
import type { RelayManager } from "./relay/manager";
import type { Engine, Updater } from "./update/updater";
import type { Idle } from "./update/decide";
import type { UpdateWindow } from "./update/window";
import { agentAsk, consent, sink } from "./present/presence";
import { AskMemory, ASK_PORT } from "./present/ask";
import { DRIVE_PORT } from "./present/drive";
import type { DriveIo } from "./present/session";
import type { Acted } from "./sim/emu-rules";
import { scaleShot } from "./sim/shot";
import type { Item } from "./present/notify";
import { desktop, external, refusals, setRole } from "./shell/hardening";
import { simulator, type Runner } from "./sim/run";
import { SWIFT_PORT } from "./sim/decide";
import { swiftTools } from "./sim/swiftbuild";
import { sha256 } from "./present/swift";
import { android, type AndroidDeps } from "./sim/android-run";
import type { SimPanel } from "./sim/panel";
import type { DevSetup } from "./devsetup/controller";
import { mac } from "./devsetup/mac";
import { clampWidth, DEVICE_WIDTH, evenWidth, GRIP, MIN_PANEL } from "./sim/split";
import { WEB_BAR_HEIGHT } from "./sim/browse";
import { BAR_HEIGHT } from "./sim/serve";

export interface Hooks {
  config: Config;
  policy: NavPolicy;
  getWin(): BrowserWindow | null;
  getSetup(): WebContentsView | null;
  getOerba(): WebContentsView | null;
  getPresence(): Presence | null;
  getUpdater(): Updater;
  getRelay(): RelayManager;
  openPalette(): void;
  getUpdateWindow(): UpdateWindow | null;
  setEngine(e: Engine): void;
  setIdle(i: Idle | null): void;
  SAFE: WebPreferences;
  fit(view: WebContentsView): void;
  getPanel(): SimPanel | null;
  /** Set up a device's controller (0.9.0). */
  getDevSetup(): DevSetup | null;
  /** The run's scratch folder, where the panel keeps its widths and the device memory its file. */
  getScratch(): string | null;
  /** Removes the run's scratch folder (the device memory's): app.exit skips will-quit. */
  dropScratch(): void;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** The Device tab's width, never dragged: a phone's, as before 0.7.1 (src/sim/split.ts). */
const deviceW = (w: number): number => Math.min(DEVICE_WIDTH, Math.floor(w / 2));

async function until<T>(what: string, f: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await f(); if (v) return v as NonNullable<T>; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

export async function runSelftest(h: Hooks): Promise<void> {
  // Nothing of a run reaches the person's clipboard, the App Store, or Expo's downloads (0.9.0): the copy and open of Set up a device
  // are recorded, and Expo Go's helper reads no manifest and fetches nothing, as if no SDK could be read.
  const setupCopied: string[] = [];
  const setupOpened: string[] = [];
  mac.copy = (text) => { setupCopied.push(text); };
  mac.open = (target) => { setupOpened.push(target); };
  simulator.expo = { sdk: async () => null, home: "/nonexistent-selftest-home", install: async () => ({ why: "the self-test installs nothing" }) };
  // And no Android SDK (0.10.0), unless a check gives it a stand-in: nothing of a run asks this Mac's adb or starts its emulators.
  const noAndroid: AndroidDeps = { run: async () => ({ code: 1, stdout: "" }), start: () => false, sdk: async () => null, env: {}, sleep: async () => undefined };
  android.deps = noAndroid;
  android.expo = { sdk: async () => null, install: async () => ({ why: "the self-test installs nothing" }) };
  let failed = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
    if (!ok) failed++;
  };
  // Notifications are recorded and never shown, in this run alone.
  const notes: Item[] = [];
  const noteClicks = new Map<Item, () => void>();
  sink.show = (item, onClick) => { notes.push(item); noteClicks.set(item, onClick); };
  // What Oerba's page asks of the app by its own scheme is recorded, never acted on, in this run alone: acted on, it would boot a
  // simulator of this Mac's. The presence's own entry point is checked with stand-ins, in 4g.
  const desktopAsks: unknown[] = [];
  desktop.devPanel = (workspace) => { desktopAsks.push(workspace); };
  const playAsks: string[] = [];
  desktop.play = (game) => { playAsks.push(game); };
  // The person's answer before a workspace's code first runs in the simulator: recorded, and Open unless a check says otherwise.
  const consentAsks: string[] = [];
  let consentAnswer = true;
  let duringAsk: (() => void) | null = null;
  consent.ask = async (owner, name) => { consentAsks.push(`${owner}/${name}`); duringAsk?.(); return consentAnswer; };
  // The panel's bar: the newest one alive. A bar closed a moment ago is destroyed a moment later, and until then it is still listed,
  // unloading, and answers nothing; the first found by its address was sometimes that one, and a wait on it never ended.
  const newestBar = (): Electron.WebContents | undefined => webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL() === h.policy.simbarUrl).sort((x, y) => y.id - x.id)[0];
  const watchdog = setTimeout(() => { console.log("FAIL smoke run timed out"); h.dropScratch(); app.exit(1); }, 90_000);
  try {
    const other = h.config.otherOrigin;
    if (!other) throw new Error("--other-origin is needed");

    // 1. The setup screen showed, with its five steps drawn by the bundled script, and the bridge only there.
    const setup = await until("the setup view", () => h.getSetup());
    const steps = await until("the steps drawn", () => setup.webContents.executeJavaScript("document.querySelectorAll('#steps li').length === 5"));
    check("setup screen showed its five steps", steps === true);
    check("setup page is the bundled file", setup.webContents.getURL() === h.policy.setupUrl, setup.webContents.getURL());
    const bridge = await setup.webContents.executeJavaScript("Object.keys(window.oerbaSetup || {}).sort().join(',')");
    check("setup page has exactly its three calls", bridge === "act,getState,onState", String(bridge));
    const leak = await setup.webContents.executeJavaScript("typeof require + typeof process + typeof ipcRenderer");
    check("setup page has no Node", leak === "undefinedundefinedundefined", String(leak));
    // Where this Mac has Tailscale running and the stand-in Oerba is silent, the third step offers this Mac's key, and Copy copies it.
    const keyShown = String(await until("the first look", () => setup.webContents.executeJavaScript("document.querySelector('#steps')?.textContent.includes('Checking…') ? null : (document.querySelector('#steps code.key')?.textContent ?? 'none')")));
    if (keyShown === "none") check("with no Tailscale running here, no key is offered", await setup.webContents.executeJavaScript("document.querySelectorAll('#steps code').length === 0") === true);
    else {
      check("the third step shows this Mac's key", /^nodekey:[0-9a-f]{64}$/.test(keyShown));
      await setup.webContents.executeJavaScript("[...document.querySelectorAll('#steps button')].find((b) => b.textContent === \"Copy this Mac's key\").click(); 1");
      await until("the key copied", () => (setupCopied.length > 0 ? true : null));
      check("Copy this Mac's key copies it, with what it is", setupCopied.join("|") === `This Mac's key for Oerba: ${keyShown}`);
      setupCopied.length = 0;
    }

    // 2. A page of another origin, in a view like Oerba's (no preload), gets no bridge and its device asks are refused.
    const stranger = new BrowserWindow({ show: false, webPreferences: { ...h.SAFE } });
    setRole(stranger.webContents, "other");
    await stranger.loadURL(`${other}/`);
    const seen = await stranger.webContents.executeJavaScript("JSON.stringify([typeof window.oerbaSetup, typeof require, typeof process])");
    check("a page of another origin got no bridge", seen === '["undefined","undefined","undefined"]', String(seen));
    const serial = await stranger.webContents.executeJavaScript("navigator.serial.requestPort().then(() => 'granted', (e) => 'refused ' + e.name)", true);
    check("a serial device request was refused", String(serial).startsWith("refused"), String(serial));
    const geo = await stranger.webContents.executeJavaScript("new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('granted'), (e) => r('refused ' + e.code)))", true);
    check("a geolocation request was refused", String(geo).startsWith("refused"), String(geo));
    check("the refusals were seen by the handlers", refusals.has("serial") && refusals.has("geolocation"), refusals.list.join(" "));
    const media = await stranger.webContents.executeJavaScript("navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'granted', (e) => 'refused ' + e.name)", true);
    check("a screen-recording request was refused", String(media).startsWith("refused"), String(media));
    stranger.destroy();

    // 3. Oerba answers, and the setup screen lets the person in by itself.
    const flip = await fetch(`${h.policy.oerbaOrigin}/__open`, { method: "POST" });
    check("the stand-in was told to answer", flip.status === 204);
    const oerba = await until("Oerba's view", () => h.getOerba());
    await until("Oerba's page loaded", () => !oerba.webContents.isLoading() && oerba.webContents.getURL().startsWith(h.policy.oerbaOrigin));
    check("Oerba's page loaded in place of the setup screen", oerba.webContents.getURL() === `${h.policy.oerbaOrigin}/` && h.getSetup() === null);
    const none = await oerba.webContents.executeJavaScript("typeof window.oerbaSetup + typeof require");
    check("Oerba's page has no bridge", none === "undefinedundefined", String(none));

    // 4. Oerba's page cannot be sent to another origin.
    const before = refusals.total;
    void oerba.webContents.executeJavaScript(`location.href = ${JSON.stringify(`${other}/away`)}`);
    await until("the navigation refused", () => refusals.total > before);
    await sleep(300);
    check("a navigation out of Oerba's page was refused", oerba.webContents.getURL() === `${h.policy.oerbaOrigin}/` && refusals.has("navigate:main"), oerba.webContents.getURL());

    // 4b. The menu bar item, the badge and the notifications, read from the stand-in's /api/now.
    const presence = await until("the presence", () => h.getPresence());
    await until("the first read of /api/now", () => presence.now !== null);
    const labels = presence.labels();
    const wanted = ["Open Oerba", "Workspaces", "  demo", "Waiting on you (1)", "New chat", "Switch workspace…", "Open at login", "Quit Oerba"];
    check("the menu bar item has its items", wanted.every((l) => labels.includes(l)), labels.join(" | "));
    check("it lists the person's started workspace and not another's", !labels.includes("  other"));
    check("the dock badge counts what waits on the owner", app.dock?.getBadge() === "1", String(app.dock?.getBadge()));
    check("the first read made no notification", notes.length === 0, String(notes.length));
    // 4d. The localhost relay, against a stand-in on loopback (--relay-upstream): a forward of alice's running workspace
    // answers on this Mac, says what it was sent, and stops when the poll no longer shows its workspace running.
    const relay = h.getRelay();
    const fwd = await relay.start("alice", "demo", 8081);
    check("a forward started on a loopback number", fwd !== null && fwd.local > 0, JSON.stringify(fwd));
    if (fwd) {
      const seen = (await (await fetch(`http://127.0.0.1:${fwd.local}/status?access_token=x`, { headers: { cookie: "a=b; ondemand_session_token=zz", authorization: "Bearer Zz0000000z-Zz0000000000000000000z" } })).json()) as { host: string; url: string; headers: Record<string, string> };
      check("the stand-in was reached by the workspace port's own name, with a cookie the workspace never set, and the browser's headers and an On-Demand key as a bearer, left out", seen.host === "8081--main--demo--alice.ondemand.oerba.dev" && seen.url === "/status" && !("cookie" in seen.headers) && !("authorization" in seen.headers), JSON.stringify(seen));
      const own = (await (await fetch(`http://127.0.0.1:${fwd.local}/status`, { headers: { authorization: "Bearer the-app's.own" } })).json()) as { headers: Record<string, string> };
      check("the app's own bearer reaches it through the forward unchanged", own.headers["authorization"] === "Bearer the-app's.own", JSON.stringify(own.headers));
      // fetch will not set Host; node's http will.
      const bad = await new Promise<number>((resolve) => { const r = http.request({ host: "127.0.0.1", port: fwd.local, path: "/", headers: { host: `evil.example:${fwd.local}` }, agent: false }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }); r.on("error", () => resolve(0)); r.end(); });
      check("a wrong Host was refused", bad === 421, String(bad));
      await relay.reconcile([{ owner: "alice", name: "demo", status: "stopped" }]);
      const after = await fetch(`http://127.0.0.1:${fwd.local}/`).then((r) => r.status, () => 0);
      check("the forward stopped when its workspace did", after === 0 && relay.list().length === 0, String(after));
    }

    // 4e. The press that starts a forward: a web port opens the browser at the number it took, Metro's says where it is, and a
    // failure says why; the Dock menu carries the same Workspaces. The browser is a recorder, so nothing real opens.
    {
      const opened2: string[] = [];
      const realOpen2 = external.open;
      external.open = (u) => { opened2.push(u); };
      try {
        const n0 = notes.length;
        await presence.startForward("alice", "demo", 8000);
        const web = h.getRelay().list().find((f) => f.remote === 8000);
        check("a web port's press opened the browser at the number it took, and said nothing", !!web && opened2.length === 1 && opened2[0] === `http://localhost:${web.local}/` && notes.length === n0, `${opened2.join(" ")} ${notes.length - n0}`);
        await presence.startForward("alice", "demo", 8000);
        check("a second press of a running forward opened nothing more", opened2.length === 1);
        await presence.startForward("alice", "demo", 8081);
        const metro = h.getRelay().list().find((f) => f.remote === 8081);
        check("Metro's port notified and opened no browser", !!metro && opened2.length === 1 && notes.length === n0 + 1 && notes[notes.length - 1]!.body.startsWith(`localhost:${metro.local}`) && notes[notes.length - 1]!.body.endsWith("→ demo's 8081"), notes.map((n) => n.body).join("|"));
        await presence.startForward("alice", "a.b", 8081);
        check("a forward that could not start said why and opened nothing", notes.length === n0 + 2 && notes[notes.length - 1]!.title === "Could not open the port" && opened2.length === 1, notes.map((n) => n.body).join("|"));
        const dock = presence.dockLabels();
        check("the Dock menu has Open Oerba, Workspaces with the forwards, and New chat, and no Quit", dock.includes("Open Oerba") && dock.includes("New chat") && dock.some((l) => l.includes("(stop)")) && !dock.includes("Quit Oerba"), dock.join(" | "));
        const labels2 = presence.labels();
        check("the menu offers the Simulator on Metro's ports and on no web port", labels2.includes("    Open 8081 in Dev Panel") && labels2.includes("    Open 19000 in Dev Panel") && !labels2.some((l) => /Open (3000|5173|8000|8080|19006) in Dev Panel/.test(l)), labels2.join(" | "));
        check("the Dock menu offers it too", presence.dockLabels().includes("    Open 8081 in Dev Panel"));
        await h.getRelay().stopAll();
        notes.length = 0;
      } finally {
        external.open = realOpen2;
      }
    }

    await fetch(`${h.policy.oerbaOrigin}/__now`, { method: "POST", body: "second" });
    await until("the second read", async () => { await presence.refresh(); return notes.length > 0; });
    check("a new need, a failed deploy and a failed workspace made one notification each, and a good deploy none", notes.length === 3 && notes.map((n) => n.title).sort().join("|") === "A deploy failed|A workspace failed|Waiting on you", notes.map((n) => n.title).join("|"));
    check("the failed workspace's notification opens its page", notes.some((n) => n.route === "#/ws/alice/demo"));
    check("the badge follows", app.dock?.getBadge() === "2", String(app.dock?.getBadge()));
    await presence.refresh();
    check("reading the same answer again made none more", notes.length === 3);
    // From here alice's workspace is running again, as it is when its app is opened: the presence's own cycle (every 400 ms) would
    // otherwise stop its forwards between a press and a check, rightly, for a workspace that failed.
    await fetch(`${h.policy.oerbaOrigin}/__now/running`, { method: "POST" });
    await presence.refresh();

    // 4f. "Open in Dev Panel": offered on Metro's ports and on no web port; a press starts the forward, runs the sequence at the
    // number the forward took and says what it did once; a second press while one runs is ignored. The runner is a recorder that
    // answers like an Xcode with one booted iPhone and no Expo Go, so nothing on this Mac is touched.
    {
      const calls: string[] = [];
      let gate: (() => void) | null = null;
      const realRun = simulator.run;
      const SIM = "5E5E5E5E-0000-4000-8000-5E5E5E5E5E5E";
      const fake: Runner = async (file, args) => {
        calls.push([file, ...args].join(" "));
        const a = args.join(" ");
        if (a === "simctl list devices --json") {
          if (gate === null) await new Promise<void>((r) => { gate = r; });
          return { code: 0, stdout: JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ udid: SIM, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro", state: "Booted", name: "iPhone 17 Pro" }] } }) };
        }
        return { code: a.startsWith("simctl get_app_container") ? 1 : 0, stdout: "" };
      };
      simulator.run = fake;
      try {
        const first = presence.openInSimulator("alice", "demo", 8081);
        await until("the sequence reached the device list", () => calls.length >= 3);
        const second = presence.openInSimulator("alice", "demo", 8081);   // while the first waits: ignored
        await second;
        const f = h.getRelay().list().find((x) => x.remote === 8081);
        check("the press started the forward", !!f);
        check("a second press while one runs ran nothing", calls.filter((c) => c.endsWith("list devices --json")).length === 1, calls.join(" | "));
        (gate as (() => void) | null)?.();
        await first;
        check("a booted device was used and nothing booted, and Device Hub was not opened (the panel shows the phone)", !!f && !calls.some((c) => c.startsWith("/usr/bin/open ")) && calls.includes(`/usr/bin/xcrun simctl get_app_container ${SIM} host.exp.Exponent`) && !calls.some((c) => c.includes("simctl boot")), calls.join(" | "));
        check("Expo Go missing: the address was not opened", !!f && !calls.some((c) => c.includes("openurl")), calls.join(" | "));   // what is said is the unit tests': the limiter here has no room left
        // The press opened the panel at once (0.6.2), and the panel, not a notification, says why the app was not opened; no serve-sim
        // was started for it, since nothing was opened. Closed here, for 4g's own press.
        const said = h.getPanel()?.status;
        check("the press opened the panel at once, which says Expo Go is missing", h.getPanel()?.open === true && said?.loading === false && /Expo Go/.test(said?.status ?? ""), JSON.stringify(said));
        await h.getPanel()?.close();
        const c0 = calls.length;
        await presence.openInSimulator("alice", "demo", 8000);
        check("a press for a web port ran nothing and started no forward", calls.length === c0 && !h.getRelay().list().some((x) => x.remote === 8000));
        await h.getRelay().stopAll();
        notes.length = 0;
      } finally {
        simulator.run = realRun;
      }
    }

    // 4g. The dev panel, with Expo Go there: the press opens the address and then the panel beside Oerba's page, never Device Hub;
    // its bar names the device and the app, and its picker moves the app to another device, which the next press uses.
    // serve-sim is a stand-in that starts nothing and says why, so the panel shows its bar and the reason, and no preview.
    {
      const panel = h.getPanel();
      const win = h.getWin();
      const oerba = h.getOerba();
      const calls: string[] = [];
      const realRun = simulator.run;
      const SIM = "5E5E5E5E-0000-4000-8000-5E5E5E5E5E5E";
      const SIM2 = "6F6F6F6F-0000-4000-8000-6F6F6F6F6F6F";
      // While `hold` is set, the device list waits for it: a press is caught under way, to see the panel's loading state.
      let hold: Promise<void> | null = null;
      simulator.run = async (file, args) => {
        if (hold && args.join(" ") === "simctl list devices --json") await hold;
        calls.push([file, ...args].join(" "));
        if (args.join(" ") === "simctl list devices --json") return { code: 0, stdout: JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ udid: SIM, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro", state: "Booted", name: "iPhone 17 Pro" }, { udid: SIM2, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17", state: "Shutdown", name: "iPhone 17" }] } }) };
        return { code: 0, stdout: "" };
      };
      const realServer = panel?.server;
      const started: string[] = [];
      if (panel) panel.server = { running: null, alive: false, start: async (udid) => { started.push(udid); return { why: "a stand-in starts nothing" }; }, stop: async () => undefined };
      try {
        if (!panel || !win || !oerba) throw new Error("no panel, window or Oerba view");
        const [W = 0] = win.getContentSize();
        const before = oerba.getBounds().width;
        await presence.openInSimulator("alice", "demo", 8081);
        check("with Expo Go there, the address was opened and Device Hub was not", calls.includes(`/usr/bin/xcrun simctl openurl ${SIM} exp://127.0.0.1:${h.getRelay().list().find((x) => x.remote === 8081)?.local ?? 0}`) && !calls.some((c) => c.startsWith("/usr/bin/open ")), calls.join(" | "));
        check("the panel opened for that device", panel.open && started.join() === SIM, started.join());
        check("Oerba's page gave the panel its width, and no more", oerba.getBounds().width === W - deviceW(W) && before === W, `${before} -> ${oerba.getBounds().width} of ${W}`);
        const bar = await until("the panel's bar", () => newestBar());
        const said = await until("the bar's words", async () => { const t = String(await bar.executeJavaScript("document.getElementById('status').textContent")); return t.includes("stand-in") ? t : null; });
        check("the bar says why the panel could not start, and offers no Pop out", said.includes("a stand-in starts nothing") && !said.includes("Pop out"), said);
        check("the bar names the device and the workspace's app", await bar.executeJavaScript("document.getElementById('name').textContent + '|' + document.getElementById('app').textContent") === "iPhone 17 Pro|demo · Metro 8081");
        const items = await presence.deviceMenu();
        const listed = (items ?? []).filter((m) => m.kind !== "separator").map((m) => `${m.label}${m.checked ? " (ticked)" : ""}`).join("|");
        check("on iOS, the picker lists the running device, ticked, then the others by runtime, and Set up iOS… last", listed === "Running|iPhone 17 Pro  iOS 26.5 (ticked)|iOS 26.5|iPhone 17|Set up iOS…", listed);
        // The bar's button asks the main process for the picker; a stand-in answers here, since a real menu waits for a click.
        let asked = 0;
        const realChoose = presence.chooseDevice;
        presence.chooseDevice = async () => { asked++; };
        await bar.executeJavaScript("document.getElementById('device').click(); 1");
        await until("the picker asked for", () => asked > 0);
        presence.chooseDevice = realChoose;
        check("the bar's device button asks for the picker", asked === 1, String(asked));
        // The forward's port is not compared here: the presence's own cycle may stop and start the forward between a press and a
        // check (the stand-in Oerba says the workspace failed), and the check above ties the address to the forward already.
        const opened = (c: string, udid: string): boolean => new RegExp(`^/usr/bin/xcrun simctl openurl ${udid} exp://127\\.0\\.0\\.1:\\d+$`).test(c);
        const c1 = calls.length;
        await presence.pickDevice("99999999-0000-4000-8000-999999999999");
        check("a device the picker did not list is not opened", calls.length === c1, calls.slice(c1).join(" | "));
        await presence.pickDevice(SIM2);
        check("a device chosen in the picker is booted, the app opened there, and the panel moved to it", calls.includes(`/usr/bin/xcrun simctl boot ${SIM2}`) && calls.slice(c1).some((c) => opened(c, SIM2)) && started[started.length - 1] === SIM2 && panel.device === SIM2, `${String(panel.device)} ${started.join()} ${calls.slice(c1).join(" | ")}`);
        const c2 = calls.length;
        await presence.openInSimulator("alice", "demo", 8081);
        check("the next press for that workspace uses the device it was last opened on", calls.slice(c2).some((c) => opened(c, SIM2)), calls.slice(c2).join(" | "));
        // Drawn as Oerba's room bar beside it (0.11.0): as tall, and set in Geist, its faces loaded from the app's own scheme past the
        // bar's policy (a face the Mac has installed would say yes to document.fonts.check, so each face's own status is asked).
        const look = String(await bar.executeJavaScript("document.fonts.ready.then(() => document.querySelector('header').offsetHeight + ',' + [...document.fonts].filter((f) => f.family.replace(/\"/g, '') === 'Geist' && f.status === 'loaded').map((f) => f.weight).sort().join(' '))"));
        check("the bar is as tall as Oerba's room bar, and set in Geist, loaded from the app's own files", look.startsWith(`${BAR_HEIGHT},`) && look.split(",")[1]!.split(" ").length >= 2, look);
        const buttons = String(await bar.executeJavaScript("(document.getElementById('popout') === null) + ':' + [...document.querySelectorAll('button')].map((b) => b.id).join()"));
        check("the bar's buttons are its three tabs, the device, Stop (while an agent drives), the Browser tab's, and Close, and no Pop out", buttons === "true:tab-ios,tab-android,tab-browser,device,stopdrive,port,held,expand,close,size-phone,size-tablet,size-desktop,size-fill,reload,devtools", buttons);
        check("no preview was made, and none may be loaded", h.policy.simOrigin === null && !webContents.getAllWebContents().some((w) => w.getURL().startsWith("http://127.0.0.1:3200")));
        check("the bar has a bridge, and Oerba's page still has none", await bar.executeJavaScript("typeof window.oerbaSimbar === 'object'") === true && await oerba.webContents.executeJavaScript("typeof window.oerbaSimbar") === "undefined");
        await bar.executeJavaScript("document.getElementById('close').click(); 1");
        await until("the panel closed", () => !panel.open);
        check("Close gave Oerba's page its width back", oerba.getBounds().width === W, String(oerba.getBounds().width));
        // The dev panel on its own (0.6.1): the menus' Dev Panel opens it on the device it last showed, with no app; the picker
        // moves it with nothing opened; a press then opens the app on the device the panel shows; Dev Panel again closes it.
        const devTick = (): boolean | undefined => presence.menu.find((m) => m.label === "Dev Panel")?.checked;
        await until("the menu redrawn", () => devTick() === false);
        check("the menu and the Dock menu have Dev Panel, unticked while the panel is closed", devTick() === false && presence.dockLabels().includes("Dev Panel"), presence.dockLabels().join(" | "));
        const c3 = calls.length;
        const s3 = started.length;
        await presence.toggleDevPanel();
        check("Dev Panel opened the panel on the device it last showed, with no app, and opened nothing in it", panel.open && panel.device === SIM2 && panel.context === null && started.slice(s3).join() === SIM2 && !calls.slice(c3).some((c) => c.includes(" openurl ") || c.includes(" get_app_container ")), `${started.slice(s3).join()} ${calls.slice(c3).join(" | ")}`);
        check("and Dev Panel is ticked", devTick() === true);
        // A new bar, loaded: a closed one may still be going away, with the same address, and would never run a script.
        const seenBars = new Set<number>([bar.id]);
        const nextBar = async (what: string): Promise<Electron.WebContents> => {
          const b = await until(what, () => webContents.getAllWebContents().find((w) => !seenBars.has(w.id) && !w.isDestroyed() && !w.isLoading() && w.getURL() === h.policy.simbarUrl));
          seenBars.add(b.id);
          return b;
        };
        const bar2 = await nextBar("the panel's bar again");
        check("the bar names the device and no app", await bar2.executeJavaScript("document.getElementById('name').textContent + '|' + document.getElementById('app').textContent") === "iPhone 17|");
        const items2 = await presence.deviceMenu();
        check("the picker works with no app", (items2 ?? []).some((m) => m.checked === true && m.label.startsWith("iPhone 17")), (items2 ?? []).map((m) => `${m.label}${m.checked ? " (ticked)" : ""}`).join(" | "));
        const c4 = calls.length;
        await presence.pickDevice(SIM);
        check("a device chosen with no app is shown, and nothing opened in it", panel.device === SIM && panel.context === null && !calls.slice(c4).some((c) => c.includes(" openurl ")), calls.slice(c4).join(" | "));
        const c5 = calls.length;
        await presence.openInSimulator("alice", "demo", 8081);
        check("a press opens the app on the device the panel shows", calls.slice(c5).some((c) => opened(c, SIM)) && panel.context?.name === "demo", calls.slice(c5).join(" | "));
        await presence.toggleDevPanel();
        check("Dev Panel again closed the panel, and is unticked", !panel.open && devTick() === false && oerba.getBounds().width === W);
        // The loading state (0.6.2): the panel opens at once, before the device is ready, its bar filling the column with what is under
        // way, and gives way to why when it cannot start. Oerba's page is told the panel's state by the app's fixed event.
        await oerba.webContents.executeJavaScript("window.__dp = []; window.addEventListener('oerba-desktop', (e) => window.__dp.push(e.detail.devPanel)); 1");
        let release: () => void = () => undefined;
        hold = new Promise<void>((r) => { release = r; });
        const opening = presence.toggleDevPanel();
        await until("the panel opened at once", () => panel.open);
        const bar3 = await nextBar("the loading panel's bar");
        await until("its loading state drawn", async () => (await bar3.executeJavaScript("document.body.classList.contains('loading')")) === true);
        const [, H = 0] = win.getContentSize();
        const loadingSays = await bar3.executeJavaScript("document.getElementById('note').textContent + '|' + innerHeight + '|' + getComputedStyle(document.querySelector('.spin')).display");
        check("the panel opened at once, before the device was ready, in its loading state, its bar filling the column", loadingSays === `Starting iPhone 17 Pro…|${H}|block`, String(loadingSays));
        release();
        hold = null;
        await opening;
        await until("the loading state gave way", async () => (await bar3.executeJavaScript("document.body.classList.contains('loading')")) === false);
        check("unable to start, the loading state gave way to why", await bar3.executeJavaScript("document.getElementById('note').textContent") === "Could not start: a stand-in starts nothing.");
        check("Oerba's page was told the panel is open", JSON.stringify(await oerba.webContents.executeJavaScript("window.__dp")) === "[true]", JSON.stringify(await oerba.webContents.executeJavaScript("window.__dp")));
        await presence.devPanelFrom(null);
        check("Oerba's Dev Panel button closes an open panel, and the page was told", !panel.open && JSON.stringify(await oerba.webContents.executeJavaScript("window.__dp")) === "[true,false]");
        // The button in a workspace's room: that workspace's app when its Metro listens; the panel alone when it does not, or when the
        // workspace is not one of the person's own running ones.
        presence.listening = new Map([["alice/demo", [8081]], ["bob/other", [8081]]]);
        const c6 = calls.length;
        await presence.devPanelFrom({ owner: "alice", name: "demo" });
        check("the button in a room whose Metro listens opened that app in the panel", panel.open && panel.context?.name === "demo" && calls.slice(c6).some((c) => opened(c, SIM)), calls.slice(c6).join(" | "));
        await presence.devPanelFrom({ owner: "alice", name: "demo" });
        const c7 = calls.length;
        await presence.devPanelFrom({ owner: "bob", name: "other" });
        check("for a workspace not the person's, the panel alone, nothing opened in it", panel.open && panel.context === null && !calls.slice(c7).some((c) => c.includes(" openurl ")), calls.slice(c7).join(" | "));
        const c7b = calls.length;
        await presence.devPanelFrom({ owner: "alice", name: "demo" });
        check("the panel open with no app, the button in a room whose Metro listens opens that app there, rather than closing it", panel.open && panel.context?.name === "demo" && calls.slice(c7b).some((c) => opened(c, SIM)), calls.slice(c7b).join(" | "));
        await presence.devPanelFrom(null);
        presence.listening = new Map();
        const c8 = calls.length;
        await presence.devPanelFrom({ owner: "alice", name: "demo" });
        check("for a room whose Metro is not listening, the panel alone", panel.open && panel.context === null && !calls.slice(c8).some((c) => c.includes(" openurl ")), calls.slice(c8).join(" | "));
        await presence.devPanelFrom(null);
        check("and closed again", !panel.open);
        // Asked once for each workspace before its code first runs in the simulator (0.6.3), where it can read the Mac's files:
        // alice/demo at its first open, and never since; Not Now starts nothing, not even the forward; Open is kept; Forget asks again.
        check("alice/demo was asked once, before its first open, and not again", consentAsks.filter((k) => k === "alice/demo").length === 1, consentAsks.join(" "));
        consentAnswer = false;
        const c9 = calls.length;
        const forwards = h.getRelay().list().length;
        await presence.openInSimulator("carol", "fresh", 8081);
        check("a workspace not yet allowed is asked first, and Not Now starts nothing: no forward, no simulator, no panel",
          consentAsks[consentAsks.length - 1] === "carol/fresh" && calls.length === c9 && h.getRelay().list().length === forwards && !panel.open, `${consentAsks.join(" ")} | ${calls.slice(c9).join(" | ")}`);
        await presence.openInSimulator("carol", "fresh", 8081);
        check("  and the next press asks again", consentAsks.filter((k) => k === "carol/fresh").length === 2);
        const c9b = calls.length;
        const asks9b = consentAsks.length;
        await presence.openInSimulator("alice@github", "demo", 8081);
        check("a name no forward takes is refused before the person is asked, and nothing runs",
          consentAsks.length === asks9b && calls.length === c9b && h.getRelay().list().length === forwards, `${consentAsks.join(" ")} | ${calls.slice(c9b).join(" | ")}`);
        consentAnswer = true;
        await presence.openInSimulator("alice", "demo", 8081);
        check("alice/demo, still allowed, opens without a question", panel.open && panel.context?.name === "demo" && consentAsks.length === asks9b);
        const c10 = calls.length;
        await presence.forgetAllowed();
        check("Forget stops what was let run: the panel closed, and Expo Go quit on the booted simulator and no other",
          !panel.open && calls.slice(c10).includes(`/usr/bin/xcrun simctl terminate ${SIM} host.exp.Exponent`) && !calls.slice(c10).some((c) => c.includes(`terminate ${SIM2}`)), calls.slice(c10).join(" | "));
        const askedBefore = consentAsks.length;
        await presence.openInSimulator("alice", "demo", 8081);
        check("Forget lets every yes go: alice/demo is asked again, and Open opens it", consentAsks.length === askedBefore + 1 && consentAsks[askedBefore] === "alice/demo" && panel.open && panel.context?.name === "demo", consentAsks.join(" "));
        await presence.openInSimulator("alice", "demo", 8081);
        check("  and its yes is kept again", consentAsks.length === askedBefore + 1);
        // Forget pressed while the question is open, then Open: the later word wins, and nothing is kept or opened.
        let forgot: Promise<void> | null = null;
        duringAsk = () => { forgot = presence.forgetAllowed(); };
        const c11 = calls.length;
        await presence.openInSimulator("dave", "late", 8081);
        duringAsk = null;
        await forgot;
        check("Open answered after a Forget pressed while the question was open opens nothing",
          !calls.slice(c11).some((c) => c.includes(" openurl ")) && !panel.open, calls.slice(c11).join(" | "));
        consentAnswer = false;
        const asks12 = consentAsks.length;
        await presence.openInSimulator("dave", "late", 8081);
        check("  and keeps no yes: the next press asks again", consentAsks.length === asks12 + 1 && consentAsks[asks12] === "dave/late", consentAsks.join(" "));
        consentAnswer = true;
        await presence.devPanelFrom(null);
        // The panel is a room's (0.6.4): opened from the menu bar away from the room, the page is taken there; leaving the room, the
        // panel steps aside, Oerba's page taking the width and nothing stopped; coming back, it is there as it was; another room's
        // button moves it there; and the page is told which room it belongs to.
        const go = async (hash: string, aside: boolean): Promise<void> => {
          await oerba.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}; 1`);
          await until(`the page at ${hash}, the panel ${aside ? "aside" : "shown"}`, () => panel.aside === aside);
        };
        const hashNow = async (): Promise<string> => String(await oerba.webContents.executeJavaScript("location.hash"));
        await oerba.webContents.executeJavaScript("window.__dpw = []; window.addEventListener('oerba-desktop', (e) => window.__dpw.push(e.detail.workspace)); 1");
        await go("#/", false);
        await presence.openInSimulator("alice", "demo", 8081);
        await until("the page taken to alice/demo's room, and the panel shown there", async () => (await hashNow()) === "#/ws/alice/demo" && !panel.aside);
        check("an app opened from the menu bar, away from its room, takes Oerba's page there, and the panel shows beside it",
          panel.open && !panel.aside && panel.room === "alice/demo" && oerba.getBounds().width === W - deviceW(W), `${await hashNow()} ${panel.room} ${oerba.getBounds().width}`);
        check("  and the page is told the panel is alice/demo's", (await oerba.webContents.executeJavaScript("window.__dpw")).includes("alice/demo"), JSON.stringify(await oerba.webContents.executeJavaScript("window.__dpw")));
        const startedBefore = started.length;
        await go("#/", true);
        check("leaving the room, the panel steps aside: still open, Oerba's page has the whole width", panel.open && panel.context?.name === "demo" && oerba.getBounds().width === W, String(oerba.getBounds().width));
        await go("#/ws/alice/demo/editor", false);
        check("back in the room, at a door too, the panel is there as it was, nothing started again",
          panel.open && panel.context?.name === "demo" && oerba.getBounds().width === W - deviceW(W) && started.length === startedBefore, `${started.length} ${startedBefore}`);
        await go("#/ws/bob/other", true);
        check("in another room the panel is aside, still alice/demo's", panel.room === "alice/demo");
        await presence.devPanelFrom({ owner: "bob", name: "other" });
        check("that room's button moves the panel there, with no app in it",
          panel.open && !panel.aside && panel.room === "bob/other" && panel.context === null && oerba.getBounds().width === W - deviceW(W), `${panel.room} ${panel.aside}`);
        check("  and the page is told it is bob/other's now", (await oerba.webContents.executeJavaScript("window.__dpw")).at(-1) === "bob/other", JSON.stringify(await oerba.webContents.executeJavaScript("window.__dpw")));
        await go("#/ws/alice/demo", true);
        check("so in alice/demo's room it is aside", panel.open && panel.aside && oerba.getBounds().width === W);
        await presence.devPanelFrom(null);
        check("and closed, the page has its width", !panel.open && oerba.getBounds().width === W);
        await presence.toggleDevPanel();
        check("the menus' Dev Panel, pressed in a room, gives the panel to that room", panel.open && panel.room === "alice/demo" && !panel.aside, String(panel.room));
        // 0.10.1: the panel closes with its workspace, by the rule that ends its forwards; a running one's is let be.
        await presence.refresh();
        check("a read with its workspace running leaves the panel open", panel.open && panel.room === "alice/demo", String(panel.room));
        await fetch(`${h.policy.oerbaOrigin}/__now/stopped`, { method: "POST" });
        await presence.refresh();
        check("its workspace stopped, the panel closes at that read", !panel.open);
        await fetch(`${h.policy.oerbaOrigin}/__now/running`, { method: "POST" });
        await presence.refresh();
        await presence.toggleDevPanel();
        check("  and opens in its room again once the workspace runs", panel.open && panel.room === "alice/demo", String(panel.room));
        // 0.12.1: On-Demand's own word comes first. The console still says running (its machine reports every two minutes), and
        // On-Demand, asked for the ports, says the workspace is stopping: the panel closes at that read.
        const realPorts = presence.ports;
        try {
          presence.ports = async (owner, name) => (owner === "alice" && name === "demo" ? "stopped" : null);
          await presence.refresh();
          check("On-Demand saying its workspace is stopping closes the panel at that read, before the console has heard", !panel.open, String(panel.room));
          check("  and the menu lists it no more, as a stopped workspace's", !presence.labels().some((l) => /^\s*alice\/demo\b|^\s*demo\b/.test(l)), presence.labels().join(" | "));
          // Running again with no Metro: a Metro here would earn the offer that 4h counts, and its cooldown with it.
          presence.ports = async (owner, name) => (owner === "alice" && name === "demo" ? [3000] : null);
          await presence.refresh();
          await presence.toggleDevPanel();
          check("  and once On-Demand says it runs again, the panel opens in its room as before", panel.open && panel.room === "alice/demo", String(panel.room));
        } finally { presence.ports = realPorts; presence.listening = new Map(); }
        await presence.toggleDevPanel();
        await go("#/", false);
        await presence.toggleDevPanel();
        await go("#/ws/bob/other", false);
        check("pressed outside any room, it belongs to none and follows the page", panel.open && panel.room === null && !panel.aside && oerba.getBounds().width === W - deviceW(W));
        await presence.toggleDevPanel();
        check("  and closes", !panel.open);
        // 4g''. Android (0.10.0; its own tab since 0.11.0), against a stand-in SDK with one emulator running and a stand-in helper:
        // each platform's picker lists its own; the bar's Android tab takes the simulator away and shows the emulator by the serial adb
        // gave; a press asks first, as for the simulator (its code reaches what this Mac reaches as the person), Not Now running
        // nothing on it, then opens the app there through the forward; while a press runs the other platform's tab waits; with no
        // SDK, Android's steps show on its tab; and the iOS tab, chosen, shows a simulator again.
        {
          const AVD = "Selftest_Phone";
          const ID = `avd:${AVD}`;
          const SERIAL = "emulator-5554";
          const SDK = { root: "/nonexistent-selftest-sdk", adb: "/nonexistent-selftest-sdk/platform-tools/adb", emulator: "/nonexistent-selftest-sdk/emulator/emulator" };
          const adb: string[] = [];
          const booted: string[] = [];
          let haveSdk = true;
          android.deps = {
            env: {}, sleep: async () => undefined, sdk: async () => (haveSdk ? SDK : null),
            start: (file, args) => { booted.push([file, ...args].join(" ")); return false; },
            run: async (file, args) => {
              const said = args.join(" ");
              adb.push(`${file === SDK.adb ? "adb" : file === SDK.emulator ? "emulator" : file} ${said}`);
              if (file === SDK.emulator && said === "-list-avds") return { code: 0, stdout: `${AVD}\n` };
              if (file !== SDK.adb) return { code: 1, stdout: "" };
              if (said === "devices") return { code: 0, stdout: `List of devices attached\n${SERIAL}\tdevice\n` };
              if (said === `-s ${SERIAL} emu avd name`) return { code: 0, stdout: `${AVD}\nOK\n` };
              if (said === `-s ${SERIAL} shell pm list packages host.exp.exponent`) return { code: 0, stdout: "package:host.exp.exponent\n" };
              if (said === `-s ${SERIAL} shell dumpsys package host.exp.exponent`) return { code: 0, stdout: "    versionName=58.0.6\n" };
              if (said.startsWith(`-s ${SERIAL} shell am start `)) return { code: 0, stdout: "Starting: Intent { act=android.intent.action.VIEW }\n" };
              return { code: 0, stdout: "" };
            },
          };
          android.expo = { sdk: async () => 58, install: async () => ({ why: "the self-test installs nothing" }) };
          const realEmu = panel.emu;
          // Set up a device, shown below, checks a Mac with nothing on it, as 4i's does: it keeps what it last found, and nothing of
          // this Mac's own disk is read.
          const realDisk = mac.disk;
          mac.disk = { isDir: async () => false, isFile: async () => false, list: async () => [] };
          const emuStarted: string[] = [];
          panel.emu = { running: null, alive: false, start: async (id, serial) => { emuStarted.push(`${id} ${serial ?? ""}`); return { why: "a stand-in starts nothing" }; }, stop: async () => undefined };
          try {
            await presence.toggleDevPanel();
            const labels = async (): Promise<string[]> => ((await presence.deviceMenu()) ?? []).filter((m) => m.kind !== "separator").map((m) => m.label);
            const iosMenu = await labels();
            check("on iOS, the picker lists the Mac's simulators alone, and sets up iOS", panel.tab === "ios" && iosMenu.includes("iPhone 17") && !iosMenu.some((l) => l.startsWith("Selftest Phone")) && iosMenu.at(-1) === "Set up iOS…", iosMenu.join(" | "));
            // The bar's own Android tab (0.11.0): the simulator's picture goes, and the Mac's running emulator is shown, by the serial adb gave.
            const barA = await until("the panel's bar", () => newestBar());
            const simShown = panel.device;
            await barA.executeJavaScript("document.getElementById('tab-android').click(); 1");
            await until("the Android tab's emulator", () => panel.device === ID);
            check("Android, chosen in the bar, takes the simulator away and shows the Mac's running emulator, starting none",
              simShown === SIM && panel.tab === "android" && panel.device === ID && emuStarted.at(-1) === `${ID} ${SERIAL}` && booted.length === 0, `${String(simShown)} ${panel.tab} ${String(panel.device)} ${emuStarted.join()} ${booted.join()}`);
            const androidMenu = await labels();
            check("  and its picker lists the Mac's emulators alone, the running one marked, and sets up Android", androidMenu.join(" | ") === "Selftest Phone  running | Set up Android…", androidMenu.join(" | "));
            const tabs = String(await barA.executeJavaScript("['ios','android','browser'].map((t) => document.getElementById('tab-' + t).getAttribute('aria-selected')).join()"));
            check("  and the bar says Android is the tab shown", tabs === "false,true,false", tabs);
            await presence.pickDevice(ID);
            check("an emulator chosen in its picker is shown, and none is started that runs already", panel.device === ID && emuStarted.at(-1) === `${ID} ${SERIAL}` && booted.length === 0, `${String(panel.device)} ${emuStarted.join()} ${booted.join()}`);
            consentAnswer = false;
            const asks = consentAsks.length;
            const a00 = adb.length;
            await presence.openInSimulator("carol", "fresh", 8081);
            check("a press on the Android tab for a workspace not yet allowed asks first, and Not Now runs nothing on the emulator",
              consentAsks.slice(asks).join() === "carol/fresh" && adb.length === a00 && !h.getRelay().list().some((f) => f.owner === "carol"), `${consentAsks.slice(asks).join()} ${adb.slice(a00).join(" | ")}`);
            consentAnswer = true;
            const a0 = adb.length;
            await presence.openInSimulator("carol", "fresh", 8081);
            const local = h.getRelay().list().find((f) => f.owner === "carol" && f.remote === 8081)?.local ?? 0;
            const ran = adb.slice(a0);
            check("  and Open maps the forward's port into it and opens the address in Expo Go there",
              consentAsks.slice(asks).join() === "carol/fresh,carol/fresh" && local > 0 && ran.includes(`adb -s ${SERIAL} reverse tcp:${local} tcp:${local}`) && ran.includes(`adb -s ${SERIAL} shell am start -a android.intent.action.VIEW -d exp://127.0.0.1:${local} host.exp.exponent`),
              `${consentAsks.slice(asks).join()} ${local} ${ran.join(" | ")}`);
            check("  and the panel shows the app on that emulator", panel.device === ID && panel.context?.name === "fresh" && emuStarted.at(-1) === `${ID} ${SERIAL}`, `${String(panel.device)} ${panel.context?.name}`);
            check("  and nothing was put in: Expo Go there is the SDK's", !ran.some((c) => c.includes(" install ")), ran.join(" | "));
            // While a device press runs, the other platform's tab waits: the bar holds it, and the panel refuses it.
            panel.pressing(true);
            const held = await until("the iOS tab held", async () => (await barA.executeJavaScript("document.getElementById('tab-ios').disabled")) === true ? true : null);
            panel.setTab("ios");
            check("while a device press runs, the other platform's tab is held in the bar and refused", held === true && panel.tab === "android" && panel.device === ID, `${panel.tab} ${String(panel.device)}`);
            panel.pressing(false);
            haveSdk = false;
            await presence.openInSimulator("carol", "fresh", 8081);
            await until("Android's steps", () => panel.status.setup?.view === "android");
            check("with no Android SDK, a press on the Android tab shows Android's steps there", panel.status.setup?.view === "android" && panel.tab === "android");
            // iOS, chosen: Android's steps make way, and the iOS tab shows its own device again.
            haveSdk = true;
            await barA.executeJavaScript("document.getElementById('tab-ios').click(); 1");
            await until("the iOS tab's simulator", () => (panel.tab === "ios" && panel.device !== null && !panel.status.pressing ? true : null));
            check("iOS, chosen, closes Android's steps and shows a simulator again", panel.status.setup === null && panel.device !== null && panel.device !== ID, `${String(panel.device)} ${panel.status.setup?.view}`);
            // The panel's device back to the first simulator, as the checks after these left it.
            await presence.deviceMenu();
            await presence.pickDevice(SIM);
            check("a simulator chosen after the emulator is shown", panel.device === SIM && panel.tab === "ios", String(panel.device));
            await presence.toggleDevPanel();
          } finally {
            panel.emu = realEmu;
            mac.disk = realDisk;
            android.deps = noAndroid;
            android.expo = { sdk: async () => null, install: async () => ({ why: "the self-test installs nothing" }) };
            await h.getRelay().stopAll();
          }
          check("  and the panel is closed", !panel.open);
        }
        // 4g'. The Browser tab (0.7.0): a workspace's web page through its forward, at a phone's, a tablet's and a desktop's size, with
        // Reload and DevTools. It is a stranger: in a session of its own workspace's, kept in memory, with no bridge; it reaches that
        // workspace's forwards alone, its frames and its navigation held to them, every permission and download refused. Leaving the
        // room, the page goes; its forward stopped, it goes; closed on Browser, the panel opens there again and starts no simulator.
        {
          await go("#/ws/alice/demo", false);
          presence.listening = new Map([["alice/demo", [5173, 8081]]]);
          await presence.toggleDevPanel();
          const barW = await nextBar("the panel's bar, for the Browser tab");
          const s0 = started.length;
          const k0 = calls.length;
          await barW.executeJavaScript("document.getElementById('tab-browser').click(); 1");
          const page = await until("the Browser tab's page", () => { const c = panel.web.contents; return c && !c.isLoading() && /^http:\/\/localhost:\d+\/$/.test(c.getURL()) ? c : null; });
          const web = h.getRelay().list().find((f) => f.owner === "alice" && f.remote === 5173);
          check("the Browser tab opened the workspace's web port, on its own forward, and started nothing of the simulator's", !!web && page.getURL() === `http://localhost:${web.local}/` && panel.tab === "browser" && started.length === s0 && calls.length === k0, `${page.getURL()} ${JSON.stringify(web)} ${calls.slice(k0).join(" | ")}`);
          const words = String(await barW.executeJavaScript("document.getElementById('portname').textContent + '|' + document.getElementById('tab-browser').getAttribute('aria-selected') + '|' + document.getElementById('reload').disabled + '|' + innerHeight"));
          const [, H2 = 0] = win.getContentSize();
          check("the bar names the workspace and port, Browser selected, Reload ready, and fills the column behind the page", words === `demo · 5173|true|false|${H2}`, words);
          const pb = panel.web.contents ? (panel.web as unknown as { view: WebContentsView }).view.getBounds() : null;
          const sized = async (): Promise<string> => String(await page.executeJavaScript("innerWidth"));
          check("at a phone's size, the page lays out 390 wide, below the bar's two rows, inside the column", await sized() === "390" && !!pb && pb.y === WEB_BAR_HEIGHT && pb.x >= W - evenWidth(W) + GRIP && panel.width(W) === evenWidth(W) && pb.x + pb.width <= W, `${await sized()} ${JSON.stringify(pb)}`);
          await barW.executeJavaScript("document.getElementById('size-tablet').click(); 1");
          await until("a tablet's size", async () => (await sized()) === "820");
          await barW.executeJavaScript("document.getElementById('size-desktop').click(); 1");
          await until("a desktop's size", async () => (await sized()) === "1280");
          check("Tablet lays it out 820 wide and Desktop 1280, the pressed size shown in the bar", await barW.executeJavaScript("document.getElementById('size-desktop').getAttribute('aria-pressed')") === "true");
          await page.executeJavaScript("window.__mark = 1; 1");
          await barW.executeJavaScript("document.getElementById('reload').click(); 1");
          await until("the page reloaded", async () => !page.isLoading() && (await page.executeJavaScript("typeof window.__mark")) === "undefined");
          check("Reload loads the page again, at the size it was", await sized() === "1280");
          await barW.executeJavaScript("document.getElementById('size-phone').click(); 1");
          await until("a phone's size again", async () => (await sized()) === "390");
          // 0.7.1: the person sizes the panel. Fill lays the page out at the column's own width, at life size; the grip, dragged, moves
          // the panel's edge, and the tab keeps that width in the app's own file; the Device tab keeps its own; a double-click swaps it
          // with an even split, and the arrow keys step it; Expand gives the page the window, by the button or the person's ⇧⌘↩, and
          // Esc in the bar brings Oerba's page back. The page can reach none of it.
          {
            const ow = (): number => oerba.getBounds().width;
            const gripShown = async (): Promise<boolean> => (await barW.executeJavaScript("getComputedStyle(document.getElementById('grip')).display")) !== "none";
            check("the Browser tab opened at half the window, its grip at the panel's edge", panel.width(W) === evenWidth(W) && ow() === W - evenWidth(W) && await gripShown(), `${panel.width(W)} ${ow()} of ${W}`);
            await barW.executeJavaScript("document.getElementById('size-fill').click(); 1");
            await until("Fill's size", async () => (await sized()) === String(evenWidth(W) - GRIP));
            check("Fill lays the page out at the column's own width, less the grip, at life size", page.getZoomFactor() === 1 && await barW.executeJavaScript("document.getElementById('size-fill').getAttribute('aria-pressed')") === "true");
            const target = clampWidth(W, Math.round(W * 0.6));
            const cx = win.getContentBounds().x;
            const sx = cx + W - target + 3;
            await barW.executeJavaScript(`(() => { const g = document.getElementById('grip'); const at = (t, x) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, button: 0, pointerId: 1, isPrimary: true, clientX: 3, screenX: x })); at('pointerdown', ${cx + W - evenWidth(W) + 3}); at('pointermove', ${sx - 40}); at('pointermove', ${sx}); at('pointerup', ${sx}); return 1; })()`);
            await until("the grip dragged", () => panel.width(W) === target && ow() === W - target);
            await until("the page following the column", async () => (await sized()) === String(target - GRIP));
            const file = path.join(h.getScratch() ?? "", "panel.json");
            const keptNow = (): { kept: Record<string, number> } | null => { try { return JSON.parse(readFileSync(file, "utf8")) as { kept: Record<string, number> }; } catch { return null; } };
            const kept = await until("the width kept", () => (keptNow()?.kept.browser === target ? keptNow() : null));
            check("dragged, the panel's edge follows the pointer, Oerba's page and the Filled page with it, and the Browser tab keeps its width in the app's own file", kept.kept.browser === target && kept.kept.device === undefined, `${panel.width(W)} ${ow()} ${await sized()} ${JSON.stringify(kept)}`);
            // At its narrowest, neither of the bar's rows is clipped, and they are the height the page's view is placed below.
            const dragTo = (x: number): Promise<unknown> => barW.executeJavaScript(`(() => { const g = document.getElementById('grip'); const at = (t, x) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, button: 0, pointerId: 1, isPrimary: true, clientX: 3, screenX: x })); at('pointerdown', 0); at('pointermove', ${x}); at('pointerup', ${x}); return 1; })()`);
            await dragTo(cx + W);
            await until("the panel at its narrowest", () => panel.width(W) === MIN_PANEL);
            await sleep(200);
            const rows = String(await barW.executeJavaScript("(() => { const n = document.querySelector('nav'), h = document.querySelector('header'); return [innerWidth, n.scrollWidth <= n.clientWidth, h.scrollWidth <= h.clientWidth, h.offsetHeight + n.offsetHeight].join(); })()"));
            check("at the panel's narrowest, neither of the bar's rows is clipped, and the two are the height the page is placed below", rows === `${MIN_PANEL},true,true,${WEB_BAR_HEIGHT}`, rows);
            await dragTo(sx);
            await until("the panel at its kept width again", () => panel.width(W) === target);
            panel.setTab("ios", true);
            const deviceWidth = panel.width(W);
            const deviceOerba = ow();
            panel.setTab("browser", true);
            check("the iOS tab keeps a phone's width, and the Browser tab comes back at its kept one", deviceWidth === deviceW(W) && deviceOerba === W - deviceW(W) && panel.width(W) === target && ow() === W - target, `${deviceWidth} ${deviceOerba} ${panel.width(W)}`);
            await barW.executeJavaScript("document.getElementById('grip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); 1");
            await until("an even split", () => panel.width(W) === evenWidth(W) && ow() === W - evenWidth(W));
            await barW.executeJavaScript("document.getElementById('grip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); 1");
            await until("the kept width again", () => panel.width(W) === target);
            check("a double-click on the grip swaps the kept width with an even split, and back", true);
            await barW.executeJavaScript("document.getElementById('grip').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); 1");
            await until("a step wider", () => panel.width(W) === target + 16);
            await barW.executeJavaScript("document.getElementById('grip').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); 1");
            await until("a step back", () => panel.width(W) === target);
            await sleep(600);
            check("the arrow keys step the grip, the width kept", keptNow()?.kept.browser === target, JSON.stringify(keptNow()));
            // The page has no bridge to the grip, and a message as if from it is not the bar's; nor is a key the page makes up.
            const fake = { sender: page, senderFrame: page.mainFrame } as unknown as Electron.IpcMainEvent;
            ipcMain.emit("simbar:resize", fake, "start", 3);
            ipcMain.emit("simbar:resize", fake, "end", cx + 10);
            await page.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, shiftKey: true, bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, shiftKey: true })); 1");
            await sleep(200);
            check("the page can move neither the grip nor Expand: a message from it is not the bar's, and a key it makes up is its own", panel.width(W) === target && !panel.expanded && ow() === W - target, `${panel.width(W)} ${panel.expanded}`);
            await barW.executeJavaScript("document.getElementById('expand').click(); 1");
            await until("expanded", () => panel.expanded && ow() === 0 && panel.width(W) === W);
            await until("the page across the window", async () => (await sized()) === String(W));
            const eb = (panel.web as unknown as { view: WebContentsView }).view.getBounds();
            const eWords = String(await barW.executeJavaScript("document.getElementById('expand').textContent + '|' + document.getElementById('expand').getAttribute('aria-pressed') + '|' + innerWidth"));
            check("Expand gives the page the whole window below the bar, with no grip, Oerba's page hidden, and the button says Restore", eb.x === 0 && eb.width === W && eb.y === WEB_BAR_HEIGHT && !(await gripShown()) && !oerba.getVisible() && eWords === `Restore|true|${W}`, `${JSON.stringify(eb)} ${eWords} ${oerba.getVisible()}`);
            page.focus();
            page.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers: ["shift", "meta"] });
            await until("restored by the key in the page", () => !panel.expanded && panel.width(W) === target && ow() === W - target && oerba.getVisible());
            page.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers: ["shift", "meta"] });
            await until("expanded by the key in the page", () => panel.expanded && ow() === 0);
            barW.focus();
            barW.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
            await until("restored by Esc in the bar", () => !panel.expanded && panel.width(W) === target);
            page.focus();
            page.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
            await sleep(150);
            check("the person's ⇧⌘↩ in the page expands it and brings Oerba back; Esc in the bar brings it back; Esc in the page is the page's", !panel.expanded && panel.width(W) === target);
            await barW.executeJavaScript("document.getElementById('size-phone').click(); 1");
            await until("a phone's size once more", async () => (await sized()) === "390");
          }
          // 0.7.2: the app wears Oerba's look. A palette chosen in Oerba's page is worn by the bar and the window's ground, and the app
          // is light or dark as Oerba is, so the Browser tab's page is asked for that scheme; a palette that is not #RRGGBB throughout
          // leaves the bar its own colours; what Oerba's page does in its own world does not change what is read; System follows the Mac.
          {
            const ow = oerba.webContents;
            const duskCss = "--ground: #13101D; --surface: #1A1627; --sunk: #221D33; --rule: #2F2943; --ink: #F3F1F9; --ink2: #D0CBE0; --muted: #A8A1C1; --accent: #B99DF2; --onacc: #13101D; --accent-soft: #2B2246; --done: #6FD29B; --done-soft: #12271D; --warn: #EBB35E; --warn-soft: #2A2112;";
            const lightCss = "--ground: #F6F7F9; --surface: #FFFFFF; --sunk: #EEF0F3; --rule: #E3E6EB; --ink: #12141A; --ink2: #3A4150; --muted: #596071; --accent: #3451D1; --onacc: #FFFFFF; --accent-soft: #E9EDFC; --done: #17703F; --done-soft: #E6F4EC; --warn: #8A5200; --warn-soft: #FCF0DA;";
            await ow.executeJavaScript(`(() => { const s = document.createElement("style"); s.id = "look-test"; s.textContent = ':root[data-theme="dusk"] { ${duskCss} } :root[data-theme="light"] { ${lightCss} } :root[data-theme="matrix"] { ${duskCss.replace("#13101D;", "red;")} }'; document.head.appendChild(s); return 1; })()`);
            const barLook = async (): Promise<string> => String(await barW.executeJavaScript("[getComputedStyle(document.documentElement).getPropertyValue('--ground').trim(), getComputedStyle(document.body).backgroundColor, document.documentElement.style.getPropertyValue('--ground')].join('|')"));
            const theme = (t: string | null): Promise<unknown> => ow.executeJavaScript(t === null ? "document.documentElement.removeAttribute('data-theme'); 1" : `document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}); 1`);
            const asksDark = async (): Promise<boolean> => (await page.executeJavaScript("matchMedia('(prefers-color-scheme: dark)').matches")) === true;
            await theme("dusk");
            await until("dusk worn", async () => nativeTheme.themeSource === "dark" && (await barLook()).startsWith("#13101D|"));
            const dl = await barLook();
            check("chosen in Oerba, dusk is worn: the bar in its colours, the window's ground its own, the app dark, the Browser tab's page asked for dark", dl === "#13101D|rgb(26, 22, 39)|#13101D" && win.getBackgroundColor().toUpperCase() === "#13101D" && await asksDark(), `${dl} ${win.getBackgroundColor()} ${nativeTheme.themeSource}`);
            // The page's own world cannot change what the app reads in its own.
            await ow.executeJavaScript("window.__keep = [window.getComputedStyle, Element.prototype.getAttribute]; window.getComputedStyle = () => ({ getPropertyValue: () => '#000000' }); Element.prototype.getAttribute = () => 'matrix'; 1");
            await theme("light");
            await until("light worn", async () => nativeTheme.themeSource === "light" && (await barLook()).startsWith("#F6F7F9|"));
            check("changed to Light in Oerba, with no reload, the app is light and the bar Light's, whatever the page's own scripts say", !(await asksDark()) && win.getBackgroundColor().toUpperCase() === "#F6F7F9", `${await barLook()} ${win.getBackgroundColor()}`);
            await ow.executeJavaScript("window.getComputedStyle = window.__keep[0]; Element.prototype.getAttribute = window.__keep[1]; delete window.__keep; 1");
            // A page that flips its theme on and on, fifty times in a second, is followed a few times, and ends on its last.
            let flips = 0;
            const flipped = (): void => { flips++; };
            nativeTheme.on("updated", flipped);
            await ow.executeJavaScript("new Promise((done) => { let i = 0; const t = setInterval(() => { document.documentElement.setAttribute('data-theme', i % 2 ? 'light' : 'dusk'); if (++i === 50) { clearInterval(t); document.documentElement.setAttribute('data-theme', 'dusk'); done(1); } }, 20); })");
            await until("the last flip worn", async () => nativeTheme.themeSource === "dark" && (await barLook()).startsWith("#13101D|"));
            await sleep(600);
            nativeTheme.off("updated", flipped);
            check("a page that flips its theme fifty times in a second is followed a few times, and ends on its last", flips <= 12 && nativeTheme.themeSource === "dark" && (await barLook()).startsWith("#13101D|"), `${flips} changes of the app's scheme`);
            await theme("matrix");
            await until("matrix's scheme", () => nativeTheme.themeSource === "dark");
            await sleep(300);
            const ml = await barLook();
            check("a palette with a colour that is not #RRGGBB is not worn: the bar keeps its own colours, in the dark Oerba asks for", ml === "#0C0E12|rgb(20, 23, 28)|" && win.getBackgroundColor().toUpperCase() === "#0C0E12", `${ml} ${win.getBackgroundColor()}`);
            await theme(null);
            await until("System again", () => nativeTheme.themeSource === "system");
            await ow.executeJavaScript("document.getElementById('look-test')?.remove(); 1");
            check("under System the app follows the Mac again, the bar in its own colours", (await barLook()).endsWith("|"), await barLook());
          }
          // A stranger: no bridge, its workspace's own session in memory, nothing of it in Oerba's or another workspace's.
          check("the page has no bridge and no Node", await page.executeJavaScript("[typeof window.oerbaSimbar, typeof window.oerbaSetup, typeof require, typeof process].join()") === "undefined,undefined,undefined,undefined");
          const own = session.fromPartition("oerba-browser:alice/demo");
          check("its session is in memory alone, and not Oerba's", !page.session.isPersistent() && page.session !== session.defaultSession);
          await page.executeJavaScript("document.cookie = 'kept=1; path=/'; localStorage.setItem('kept', '1'); 1");
          const origin = `http://localhost:${web?.local ?? 0}`;
          const cookieHere = (await own.cookies.get({ url: origin })).some((c) => c.name === "kept");
          const cookieElsewhere = (await session.defaultSession.cookies.get({ url: origin })).length + (await session.fromPartition("oerba-browser:alice/other").cookies.get({ url: origin })).length;
          const elsewhere = new WebContentsView({ webPreferences: { ...h.SAFE, partition: "oerba-browser:alice/other" } });
          await elsewhere.webContents.loadURL(`${origin}/`).catch(() => undefined);
          const storedElsewhere = await elsewhere.webContents.executeJavaScript("localStorage.getItem('kept')").catch(() => "unread");
          elsewhere.webContents.close();
          check("what the page keeps stays in its workspace's own session: neither Oerba's nor another workspace's sees it", cookieHere && cookieElsewhere === 0 && storedElsewhere === null, `${cookieHere} ${cookieElsewhere} ${String(storedElsewhere)}`);
          // Every permission refused, and every download.
          const r0 = refusals.total;
          const asks = String(await page.executeJavaScript(`Promise.all([
            new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('granted'), () => r('refused'))),
            Notification.requestPermission(),
            navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted', () => 'refused'),
            navigator.clipboard.readText().then(() => 'granted', () => 'refused'),
          ]).then((a) => a.join())`, true));
          const newRefusals = (): string[] => refusals.list.slice(-Math.min(refusals.list.length, refusals.total - r0));
          check("its asks for the location, notifications, the microphone and the clipboard were each refused", asks === "refused,denied,refused,refused" && newRefusals().some((x) => x.includes("geolocation")) && newRefusals().some((x) => x.includes("media")), `${asks} | ${newRefusals().join(" ")}`);
          // Nor may it take the screen or the pointer, each asked with a press of its own.
          const f0 = refusals.total;
          const within = (p: string): string => `Promise.race([${p}, new Promise((r) => setTimeout(() => r('no answer'), 2000))])`;
          page.focus();
          const full = String(await page.executeJavaScript(within("document.documentElement.requestFullscreen().then(() => 'entered', (e) => 'refused ' + e.name)"), true));
          const lock = String(await page.executeJavaScript(within("Promise.resolve().then(() => document.body.requestPointerLock()).then(() => new Promise((r) => setTimeout(r, 300))).then(() => (document.pointerLockElement ? 'locked' : 'refused'), (e) => 'refused ' + e.name)"), true));
          await sleep(300);
          const taken = String(await page.executeJavaScript("[!!document.fullscreenElement, !!document.pointerLockElement].join()"));
          const fullAsks = refusals.list.slice(-Math.min(refusals.list.length, refusals.total - f0)).join(" ");
          // Chromium leaves a refused fullscreen's promise unanswered; what holds is that the app refused it and nothing was taken.
          check("it may not take the screen or the pointer: fullscreen and the pointer's lock refused", full !== "entered" && lock !== "locked" && /permission:fullscreen/.test(fullAsks) && taken === "false,false" && !win.isFullScreen(), `${full} ${lock} ${taken} ${win.isFullScreen()} | ${fullAsks}`);
          if (win.isFullScreen()) win.setFullScreen(false);
          await page.executeJavaScript("if (document.fullscreenElement) document.exitFullscreen(); document.exitPointerLock(); 1").catch(() => undefined);
          // WebRTC sends nothing to an address the page names (a STUN server's over UDP, a TURN server's over TCP): it is not a request,
          // and the filter never sees it. Chromium's default, with no fence, set for a moment, shows the stand-ins would have heard it.
          const udp = dgram.createSocket("udp4");
          let udpHeard = 0;
          udp.on("message", () => { udpHeard++; });
          await new Promise<void>((r) => udp.bind(0, "127.0.0.1", () => r()));
          const turnConns: string[] = [];
          const turn = http.createServer();
          turn.on("connection", () => { turnConns.push("tcp"); });
          await new Promise<void>((r) => turn.listen(0, "127.0.0.1", () => r()));
          const rtc = `(async () => { const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }, { urls: "turn:127.0.0.1:${(turn.address() as { port: number }).port}?transport=tcp", username: "u", credential: "p" }] }); pc.createDataChannel("x"); await pc.setLocalDescription(await pc.createOffer()); await new Promise((r) => setTimeout(r, 2500)); pc.close(); return 1; })()`;
          const rtcPolicy = page.getWebRTCIPHandlingPolicy();
          page.setWebRTCIPHandlingPolicy("default");
          await own.setProxy({ mode: "direct" });
          await page.executeJavaScript(rtc);
          const udpControl = udpHeard;
          const tcpControl = turnConns.length;
          page.setWebRTCIPHandlingPolicy(rtcPolicy as Parameters<typeof page.setWebRTCIPHandlingPolicy>[0]);
          panel.web.forwardsChanged();
          await panel.web.fenced;
          await page.executeJavaScript(rtc);
          check("its WebRTC sent nothing to an address it named, by UDP or TCP, where Chromium's default would have", rtcPolicy === "disable_non_proxied_udp" && udpControl > 0 && tcpControl > 0 && udpHeard === udpControl && turnConns.length === tcpControl, `${rtcPolicy} udp ${udpControl} then ${udpHeard - udpControl}; tcp ${tcpControl} then ${turnConns.length - tcpControl}`);
          udp.close();
          turn.close();
          // Nor WebTransport (QUIC, over UDP) to an address it names; with no fence, for a moment, the stand-in shows whether it would.
          const quic = dgram.createSocket("udp4");
          let quicHeard = 0;
          quic.on("message", () => { quicHeard++; });
          await new Promise<void>((r) => quic.bind(0, "127.0.0.1", () => r()));
          const wt = `(async () => { try { const t = new WebTransport("https://127.0.0.1:${quic.address().port}/x"); t.closed.catch(() => {}); const how = await Promise.race([t.ready.then(() => 'ready', (e) => 'failed ' + e.name), new Promise((r) => setTimeout(() => r('no answer'), 2500))]); try { t.close(); } catch {} return how; } catch (e) { return 'refused ' + e.name; } })()`;
          const q0 = refusals.total;
          const wtFenced = String(await page.executeJavaScript(wt));
          const quicFenced = quicHeard;
          await own.setProxy({ mode: "direct" });
          const wtOpen = String(await page.executeJavaScript(wt));
          const quicOpen = quicHeard - quicFenced;
          panel.web.forwardsChanged();
          await panel.web.fenced;
          check("its WebTransport sent nothing to an address it named", quicFenced === 0, `fenced: ${wtFenced}, heard ${quicFenced}; unfenced: ${wtOpen}, heard ${quicOpen} | ${refusals.list.slice(-Math.min(refusals.list.length, refusals.total - q0)).join(" ")}`);
          quic.close();
          const d0 = refusals.total;
          page.downloadURL(`${origin}/file`);
          await until("its download refused", () => refusals.total > d0 && refusals.list.slice(-3).includes("download"));
          check("its download was cancelled", true);
          // It reaches its own workspace's forwards alone.
          // Started as the relay's own, not by the menu's press, which would open the system browser at it.
          const api = await h.getRelay().start("alice", "demo", 8000);
          const fetched = String(await page.executeJavaScript(`Promise.all([
            fetch('http://localhost:${api?.local ?? 0}/x', { mode: 'no-cors' }).then(() => 'reached', () => 'refused'),
            fetch(${JSON.stringify(`${h.policy.oerbaOrigin}/api/now`)}, { mode: 'no-cors' }).then(() => 'reached', () => 'refused'),
            fetch('https://example.invalid/x', { mode: 'no-cors' }).then(() => 'reached', () => 'refused'),
            fetch('http://localhost:1/x', { mode: 'no-cors' }).then(() => 'reached', () => 'refused'),
          ]).then((a) => a.join())`, true));
          check("it reaches another of its workspace's forwards, and not Oerba, the internet or another port of this Mac", fetched === "reached,refused,refused,refused" && refusals.list.some((x) => x.startsWith("browser-request:https://example.invalid")), fetched);
          await until("the bar's count of what was refused", async () => /refused$/.test(String(await barW.executeJavaScript("document.getElementById('webstatus').textContent"))));
          check("the bar says how many of its requests were refused", true);
          const frames = page.mainFrame.frames.map((f) => f.url).join(" ");
          check("its frame of its own dev server loaded, and a frame from elsewhere did not", page.mainFrame.frames.some((f) => f.url === `${origin}/frame`) && !page.mainFrame.frames.some((f) => f.url.startsWith("https://example.invalid")), frames);
          const n0 = refusals.total;
          void page.executeJavaScript(`location.href = ${JSON.stringify(`${h.policy.oerbaOrigin}/`)}; 1`).catch(() => undefined);
          await until("the navigation refused", () => refusals.total > n0);
          await sleep(300);
          check("it cannot be sent to a page outside its workspace's forwards", page.getURL() === `${origin}/`, page.getURL());
          // DevTools, in a window of its own, and closed again. The source maps it fetches are held as the page's requests are: one of
          // its own dev server's is fetched, and one elsewhere on this Mac is not.
          const farMaps: string[] = [];
          const far = http.createServer((req, res) => { farMaps.push(String(req.url)); res.writeHead(200, { "content-type": "application/json" }).end('{"version":3,"sources":[],"names":[],"mappings":""}'); });
          await new Promise<void>((r) => far.listen(0, "127.0.0.1", () => r()));
          const farMap = `http://127.0.0.1:${(far.address() as { port: number }).port}/far.js.map`;
          await page.executeJavaScript(`for (const [n, u] of [["own", ${JSON.stringify(`${origin}/own.js.map`)}], ["far", ${JSON.stringify(farMap)}]]) { const s = document.createElement("script"); s.text = "window.__" + n + " = 1;\\n//# sourceMappingURL=" + u; document.head.append(s); } 1`);
          await barW.executeJavaScript("document.getElementById('devtools').click(); 1");
          const tools = await until("DevTools open", () => (page.isDevToolsOpened() && page.devToolsWebContents && !page.devToolsWebContents.isLoading() ? page.devToolsWebContents : null));
          check("DevTools opened for the page, and the bar shows it pressed", tools.getURL().startsWith("devtools://") && await until("the bar told", async () => (await barW.executeJavaScript("document.getElementById('devtools').getAttribute('aria-pressed')")) === "true"), tools.getURL().slice(0, 40));
          await until("DevTools fetched the page's own source map", async () => Number(await page.executeJavaScript("fetch('/maps-seen').then((r) => r.text())")) > 0);
          await sleep(1500);
          check("DevTools fetched the page's own source map, and not one elsewhere on this Mac", farMaps.length === 0, `${farMaps.join(" ")} | ${refusals.list.filter((x) => x.includes("far.js.map")).join(" ")}`);
          far.close();
          await barW.executeJavaScript("document.getElementById('devtools').click(); 1");
          await until("DevTools closed", () => !page.isDevToolsOpened());
          check("pressed again, DevTools closed", true);
          // Moved to another room, the page goes, and the tab says why; back, it is shown again on the port last shown. Expanded when
          // it left, Oerba's page has the window back.
          await barW.executeJavaScript("document.getElementById('expand').click(); 1");
          await until("expanded before leaving", () => panel.expanded);
          await go("#/ws/bob/other", true);
          check("in another room the panel is aside, the page hidden and kept, and Expand let go", panel.aside && panel.web.target?.name === "demo" && !panel.expanded && oerba.getBounds().width === W);
          await presence.devPanelFrom({ owner: "bob", name: "other" });
          await until("the page gone", () => panel.web.target === null);
          const why = String(await barW.executeJavaScript("document.getElementById('note').textContent"));
          check("moved to a room that is not one of the person's running workspaces, the page went, and the tab says why", h.policy.browserPorts.length === 0 && why.startsWith("other is not running"), why);
          await go("#/ws/alice/demo", true);
          await presence.devPanelFrom({ owner: "alice", name: "demo" });
          await until("alice/demo's page again", () => panel.web.target?.name === "demo" && !!panel.web.contents);
          check("moved back, it shows alice/demo's page on the port last shown, beside Oerba's page at the width it was left at", panel.web.target?.remote === 5173 && panel.tab === "browser" && !panel.expanded && oerba.getBounds().width === W - panel.width(W) && panel.width(W) > deviceW(W));
          // Its forward stopped, the page goes.
          const fid = h.getRelay().list().find((f) => f.owner === "alice" && f.remote === 5173)?.id ?? "";
          await h.getRelay().stop(fid);
          await until("the page gone with its forward", () => panel.web.target === null);
          check("its forward stopped, the page went, and the tab says so", h.policy.browserPorts.length === 0 && String(await barW.executeJavaScript("document.getElementById('note').textContent")).includes("no longer open"));
          // Closed on Browser, Dev Panel opens there again, on the port last shown, and starts no simulator.
          await presence.toggleDevPanel();
          check("closed, the page and its bar went", !panel.open && panel.web.contents === null);
          const s1 = started.length;
          const k1 = calls.length;
          await presence.toggleDevPanel();
          await until("the Browser tab's page again", () => panel.web.contents && !panel.web.contents.isLoading() ? panel.web.contents : null);
          check("Dev Panel, left on Browser, opened there on the port last shown, and started no simulator", panel.open && panel.tab === "browser" && panel.web.target?.remote === 5173 && started.length === s1 && calls.length === k1, calls.slice(k1).join(" | "));
          // iOS, chosen with no device shown, starts one (the stand-in, which starts nothing and says why).
          presence.listening = new Map([["alice/demo", [5173]]]);
          const barW2 = await nextBar("the reopened panel's bar");
          await barW2.executeJavaScript("document.getElementById('tab-ios').click(); 1");
          await until("a device started for the iOS tab", () => started.length > s1);
          check("iOS, chosen with no device shown, starts one, and the page is hidden", panel.tab === "ios" && started.length === s1 + 1 && !(panel.web as unknown as { view: WebContentsView | null }).view?.getVisible());
          await presence.toggleDevPanel();
          check("  and Dev Panel closes it", !panel.open);
          // Left on Browser for 5's links out, where presses reach the window.
          panel.setTab("browser", true);
          presence.listening = new Map();
        }
        await h.getRelay().stopAll();
        notes.length = 0;
      } finally {
        simulator.run = realRun;
        if (panel && realServer) panel.server = realServer;
      }
    }

    // 4h. The ports a workspace listens on, from a stand-in for On-Demand: the menu offers those alone, and Metro starting earns one
    // offer to open the app, never on the first read, on the device last used for it (4g left iPhone 17 Pro). The presence's own cycle
    // reads too (every 400 ms here), so offers are counted, whichever read earned them. Offers have a budget of their own, so the
    // offer's notification is shown although the others' is full; clicked once Metro has stopped, it runs nothing.
    {
      await fetch(`${h.policy.oerbaOrigin}/__now/running`, { method: "POST" });
      await presence.refresh();
      let listening: number[] = [3000];
      const asked = new Set<string>();
      const n0 = presence.offerCount;
      const notes0 = notes.length;
      presence.ports = async (owner, name) => { asked.add(`${owner}/${name}`); return owner === "alice" && name === "demo" ? listening : null; };
      await presence.refresh();
      check("only the person's running workspace was asked about", [...asked].join() === "alice/demo", [...asked].join());
      check("the first read earned no offer", presence.offerCount === n0, String(presence.offerCount - n0));
      listening = [3000, 8081];
      await presence.refresh();
      check("Metro starting earned one offer, for its workspace and port", presence.offerCount === n0 + 1 && JSON.stringify(presence.lastOffer) === JSON.stringify({ owner: "alice", name: "demo", port: 8081 }), `${presence.offerCount - n0} ${JSON.stringify(presence.lastOffer)}`);
      await presence.refresh();
      await new Promise((r) => setTimeout(r, 500));
      check("Metro still listening earned none more", presence.offerCount === n0 + 1, String(presence.offerCount - n0));
      const offerNote = notes.slice(notes0).find((n) => n.title === "demo's app is running");
      check("the offer was notified, naming the device last used for that workspace", offerNote?.body === "Open it on iPhone 17 Pro", notes.slice(notes0).map((n) => `${n.title}: ${n.body}`).join(" | "));
      const labels3 = presence.labels();
      check("the menu offers the ports the workspace listens on, and no other", labels3.includes("    Open on localhost:3000") && labels3.includes("    Open 8081 in Dev Panel") && !labels3.includes("    Open on localhost:5173") && !labels3.includes("    Open 19000 in Dev Panel"), labels3.join(" | "));
      listening = [3000];
      await presence.refresh();
      const realRun = simulator.run;
      const ran: string[] = [];
      simulator.run = async (file, args) => { ran.push([file, ...args].join(" ")); return { code: 0, stdout: "" }; };
      try {
        const click = offerNote ? noteClicks.get(offerNote) : undefined;
        if (click) click();
        await new Promise((r) => setTimeout(r, 300));
        check("the offer clicked after Metro stopped ran nothing", !!click && ran.length === 0, ran.join(" | "));
      } finally { simulator.run = realRun; }
      presence.ports = null;
    }

    // 4h'. A workspace's request to open its app (0.12.0), read from a stand-in for its asking port's door; the question and the press
    // are recorders (4g'' proves a press on an emulator), so nothing reaches On-Demand or a device. Each request is asked about once;
    // Open is this once and Always keeps the workspace's yes; with the yes it is still asked away from the workspace's page, and opened
    // unasked at it with the panel free; Not now quietens the workspace; iOS is refused unasked; a request for a port Metro is not on
    // fails; one of another shape is not read; the asking port is offered nowhere; a workspace asking again within its gap, or past
    // the hour's most questions, is declined unasked; and a request gone by the time the person answers opens nothing. The walk runs
    // with no gap between a workspace's requests, so that each step is its own; the gap and the hour's most have checks of their own.
    {
      await fetch(`${h.policy.oerbaOrigin}/__now/running`, { method: "POST" });
      const realRun = simulator.run;
      const realOpen = presence.openInSimulator;
      const realIo = presence.askIo;
      const realAsk = agentAsk.ask;
      const realAsks = presence.asks;
      const panel = h.getPanel();
      const opens: string[] = [];
      const prompts: string[] = [];
      const answers: Record<string, unknown>[] = [];
      let reply: "open" | "always" | "not-now" = "open";
      let request: Record<string, unknown> | null = null;
      let ports = [3000, 8081, ASK_PORT];
      const at = async (hash: string, room: string | null): Promise<void> => {
        await oerba.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}; 1`);
        await until(`the page at ${hash}`, () => (panel?.here ?? null) === room);
      };
      try {
        // From no yes at all: Forget, its programs a stand-in that runs nothing.
        simulator.run = async () => ({ code: 0, stdout: "" });
        await presence.forgetAllowed();
        presence.asks = new AskMemory(0);
        presence.ports = async (owner, name) => (owner === "alice" && name === "demo" ? ports : null);
        presence.askIo = { read: async () => request, answer: async (_o, _n, body) => { answers.push(JSON.parse(body) as Record<string, unknown>); return true; } };
        agentAsk.ask = async (by, owner, name, device, allowed) => { prompts.push(`${by} ${owner}/${name} ${device} ${allowed}`); return reply; };
        presence.openInSimulator = async (owner, name, port, udid, opts) => {
          opens.push(`${owner}/${name}:${port} ${udid ?? "-"} ${opts?.platform ?? "-"} ${String(opts?.granted ?? "-")}`);
          return { kind: "opened", device: "Selftest Phone" };
        };
        const ask = async (id: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
          request = { v: 1, id, ask: "open", platform: "android", port: 8081, by: "OpenCode", ...extra };
          const n = answers.length;
          await presence.refresh();
          return await until(`the answer to ${id}`, () => answers[n], 5000);
        };
        await at("#/", null);
        const p1 = prompts.length, o1 = opens.length;
        const a1 = await ask("00000000000000a1");
        check("a workspace's request with no yes is asked about, naming who asks and the workspace, and Open opens it on Android, this once",
          prompts.length === p1 + 1 && prompts[p1]!.startsWith("OpenCode alice/demo ") && prompts[p1]!.endsWith(" false") && opens.slice(o1).join() === "alice/demo:8081 - android true"
          && a1.answer === "opened" && a1.device === "Selftest Phone" && a1.id === "00000000000000a1" && a1.v === 1,
          `${prompts.slice(p1).join(" | ")} || ${opens.slice(o1).join(" | ")} || ${JSON.stringify(a1)}`);
        const a2 = await ask("00000000000000a2");
        check("  and keeps no yes: the next request is asked about again", prompts.length === p1 + 2 && prompts.at(-1)!.endsWith(" false") && a2.answer === "opened", prompts.join(" | "));
        const pSame = prompts.length, aSame = answers.length;
        request = { v: 1, id: "00000000000000a2", ask: "open", platform: "android", port: 8081, by: "OpenCode" };
        await presence.refresh();
        await sleep(600);
        check("a request already answered is never asked about again", prompts.length === pSame && answers.length === aSame, `${prompts.length - pSame} ${answers.length - aSame}`);
        reply = "always";
        const a3 = await ask("00000000000000a3");
        reply = "open";
        const p4 = prompts.length;
        const a4 = await ask("00000000000000a4");
        check("Always opens it and keeps the yes: away from the workspace's page it is still asked, offering no Always",
          a3.answer === "opened" && prompts.length === p4 + 1 && prompts.at(-1)!.endsWith(" true") && a4.answer === "opened", `${JSON.stringify(a3)} ${prompts.slice(p4).join(" | ")}`);
        if (panel?.open) await panel.close();
        await at("#/ws/alice/demo", "alice/demo");
        const p5 = prompts.length, o5 = opens.length;
        const a5 = await ask("00000000000000a5");
        check("  and at its page, the panel closed, it opens with no question, on the yes kept rather than a new one",
          prompts.length === p5 && a5.answer === "opened" && opens.slice(o5).join() === "alice/demo:8081 - android false", `${prompts.slice(p5).join(" | ")} || ${opens.slice(o5).join(" | ")}`);
        await at("#/", null);
        reply = "not-now";
        const p6 = prompts.length, o6 = opens.length;
        const a6 = await ask("00000000000000a6");
        const a7 = await ask("00000000000000a7");
        check("Not now opens nothing, and quietens the workspace: its next request is declined with no question",
          prompts.length === p6 + 1 && opens.length === o6 && a6.answer === "declined" && a7.answer === "declined" && /not now/i.test(String(a7.why)), `${JSON.stringify(a6)} ${JSON.stringify(a7)}`);
        check("  and a request the person did not let in names no emulator in its answer", a6.device === "" && a7.device === "", `${JSON.stringify(a6)} ${JSON.stringify(a7)}`);
        const a8 = await ask("00000000000000a8", { platform: "ios" });
        check("a request for the iOS Simulator is refused with no question, saying why", prompts.length === p6 + 1 && a8.answer === "refused" && /iOS Simulator/.test(String(a8.why)), JSON.stringify(a8));
        ports = [3000, ASK_PORT];
        const a9 = await ask("00000000000000a9");
        check("a request while Metro is not listening on its port fails, saying so", a9.answer === "failed" && /not listening/.test(String(a9.why)) && opens.length === o6, JSON.stringify(a9));
        ports = [3000, 8081, ASK_PORT];
        const nBad = answers.length, pBad = prompts.length;
        request = { v: 1, id: "00000000000000b1", ask: "open", platform: "android", port: 3000, by: "OpenCode" };
        await presence.refresh();
        await sleep(600);
        check("a request not of version 1's shape is not read, and nothing answers it", answers.length === nBad && prompts.length === pBad);
        const labels = presence.labels();
        check("the asking port is offered nowhere in the menu", !labels.some((l) => l.includes(String(ASK_PORT))) && labels.includes("    Open 8081 in Dev Panel"), labels.join(" | "));
        // The gap: a workspace's second request within a minute of one that reached the person is declined, unasked and unopened.
        presence.asks = new AskMemory(60_000);
        reply = "open";
        const pGap = prompts.length, oGap = opens.length;
        const c1 = await ask("00000000000000c1");
        const c2 = await ask("00000000000000c2");
        check("a workspace asking again within a minute of its last request is declined, unasked and unopened",
          c1.answer === "opened" && c2.answer === "declined" && /under a minute/.test(String(c2.why)) && prompts.length === pGap + 1 && opens.length === oGap + 1,
          `${JSON.stringify(c1)} ${JSON.stringify(c2)}`);
        // The hour's most: past it, a request that would be a question is declined unasked.
        presence.asks = new AskMemory(0, 1);
        const pCap = prompts.length;
        const d1 = await ask("00000000000000d1");
        const d2 = await ask("00000000000000d2");
        check("past the hour's most questions, a request is declined with no question",
          d1.answer === "opened" && d2.answer === "declined" && /this hour/.test(String(d2.why)) && prompts.length === pCap + 1, `${JSON.stringify(d1)} ${JSON.stringify(d2)}`);
        // Gone by the answer: the workspace stopped waiting while the question was open, so nothing opens and nothing is sent.
        presence.asks = new AskMemory(0);
        agentAsk.ask = async (by, owner, name, device, allowed) => { prompts.push(`${by} ${owner}/${name} ${device} ${allowed}`); request = null; return "open"; };
        const pGone = prompts.length, oGone = opens.length, nGone = answers.length;
        request = { v: 1, id: "00000000000000e1", ask: "open", platform: "android", port: 8081, by: "OpenCode" };
        await presence.refresh();
        await until("the question about a request that will be gone", () => prompts.length === pGone + 1, 5000);
        await sleep(600);
        check("a request gone by the time the person answers Open opens nothing and is answered nothing",
          opens.length === oGone && answers.length === nGone, `${opens.slice(oGone).join(" | ")} ${JSON.stringify(answers.slice(nGone))}`);
      } finally {
        request = null;
        presence.openInSimulator = realOpen;
        presence.askIo = realIo;
        agentAsk.ask = realAsk;
        presence.asks = realAsks;
        presence.ports = null;
        presence.listening = new Map();
        simulator.run = realRun;
      }
    }

    // 4h'''. A workspace's agent driving its app (0.14.0), against stand-ins for its driving port's door and the Android helper: nothing
    // reaches a workspace or an emulator. While the panel shows the workspace's app on an emulator, and only then, a session starts at the
    // read that lists the driving port, which is offered nowhere; its first action makes the bar say who drives, with Stop; a look comes
    // back a JPEG at most 540 wide, with its size; an action outside the list, of the wrong shape, a swipe from the edge, is answered not
    // done and reaches no helper; Stop answers the action waiting, clears the bar, lets go of the logs, and holds the workspace off until
    // its app is opened on a device again by a press or a question's Open, which a standing yes is not; the port leaving the list, and the
    // panel moving to a simulator, end a session; and a simulator is never driven.
    {
      await fetch(`${h.policy.oerbaOrigin}/__now/running`, { method: "POST" });
      const panel = h.getPanel();
      if (panel) {
        const AVD = "Selftest_Phone";
        const ID = `avd:${AVD}`;
        const SERIAL = "emulator-5554";
        const SIM = "6F6F6F6F-0000-4000-8000-6F6F6F6F6F6F";
        const realEmu = panel.emu;
        const realServer = panel.server;
        const realIo = presence.driveIo;
        const realTimings = presence.driveTimings;
        const acted: string[] = [];
        const watched: boolean[] = [];
        const done: Record<string, unknown>[] = [];
        const queue: Record<string, unknown>[] = [];
        let asks = 0;
        let hang = false;
        let unhang: () => void = () => undefined;
        let ports = [3000, 8081, DRIVE_PORT];
        const png = nativeImage.createFromBitmap(Buffer.alloc(1080 * 600 * 4, 0x80), { width: 1080, height: 600 }).toPNG();
        const started = { origin: "http://127.0.0.1:9", port: 9, token: "t".repeat(43), udid: ID, serial: SERIAL };
        panel.emu = {
          running: started, alive: true, start: async () => started, stop: async () => undefined,
          act: async (a): Promise<Acted | null> => {
            acted.push(a.act);
            if (hang) await new Promise<void>((r) => { unhang = r; });
            return a.act === "look" ? { n: 1, ok: true, why: "", png: new Uint8Array(png) } : a.act === "logs" ? { n: 1, ok: true, why: "", lines: ["a line"] } : { n: 1, ok: true, why: "" };
          },
          watch: (on) => { watched.push(on); },
        };
        panel.server = { running: null, alive: false, start: async () => ({ why: "a stand-in starts nothing" }), stop: async () => undefined };
        const io: DriveIo = {
          next: (_o, _n, signal) => new Promise((resolve) => {
            asks++;
            const q = queue.shift();
            if (q) { resolve({ kind: "body", body: q }); return; }
            const t = setTimeout(() => resolve({ kind: "none" }), 30);
            signal.addEventListener("abort", () => { clearTimeout(t); resolve({ kind: "failed" }); });
          }),
          done: async (_o, _n, body) => { done.push(JSON.parse(body) as Record<string, unknown>); return true; },
        };
        presence.driveIo = io;
        presence.driveTimings = { showingMs: 50, idleMs: 5, failMs: 5 };
        presence.ports = async (owner, name) => (owner === "alice" && name === "demo" ? ports : null);
        const act = (id: string, rest: Record<string, unknown>): void => { queue.push({ v: 1, id: id.padStart(16, "0"), by: "OpenCode", ...rest }); };
        const answer = async (id: string): Promise<Record<string, unknown>> => until(`the answer to ${id}`, () => done.find((d) => d["id"] === id.padStart(16, "0")), 5000);
        // Whether a read of the ports, and a quarter of a second, bring no ask of the workspace: no session runs.
        const quiet = async (): Promise<boolean> => { const n = asks; await presence.refresh(); await sleep(250); return asks === n; };
        // The press that opens the app again finds no Android SDK, and Set up a device checks a Mac with nothing on it, as 4g'' does: no
        // program is run and no disk of this Mac's is read.
        const SDK = { root: "/nonexistent-selftest-sdk", adb: "/nonexistent-selftest-sdk/platform-tools/adb", emulator: "/nonexistent-selftest-sdk/emulator/emulator" };
        const realDeps = android.deps;
        const realExpo = android.expo;
        const realConsent = consent.ask;
        android.deps = {
          env: {}, sleep: async () => undefined, sdk: async () => SDK, start: () => false,
          run: async (file, args) => {
            const said = args.join(" ");
            if (file === SDK.emulator && said === "-list-avds") return { code: 0, stdout: `${AVD}\n` };
            if (file !== SDK.adb) return { code: 1, stdout: "" };
            if (said === "devices") return { code: 0, stdout: `List of devices attached\n${SERIAL}\tdevice\n` };
            if (said === `-s ${SERIAL} emu avd name`) return { code: 0, stdout: `${AVD}\nOK\n` };
            if (said === `-s ${SERIAL} shell pm list packages host.exp.exponent`) return { code: 0, stdout: "package:host.exp.exponent\n" };
            if (said === `-s ${SERIAL} shell dumpsys package host.exp.exponent`) return { code: 0, stdout: "    versionName=58.0.6\n" };
            if (said.startsWith(`-s ${SERIAL} shell am start `)) return { code: 0, stdout: "Starting: Intent { act=android.intent.action.VIEW }\n" };
            return { code: 0, stdout: "" };
          },
        };
        android.expo = { sdk: async () => 58, install: async () => ({ why: "the self-test installs nothing" }) };
        consent.ask = async () => true;
        const realRun = simulator.run;
        const realDisk = mac.disk;
        simulator.run = async () => ({ code: 1, stdout: "" });
        mac.disk = { isDir: async () => false, isFile: async () => false, list: async () => [] };
        const at = (): Promise<void> => panel.show(ID, "Selftest Phone", { owner: "alice", name: "demo", remote: 8081 }, SERIAL);
        try {
          await presence.forgetAllowed();
          await oerba.webContents.executeJavaScript(`location.hash = "#/ws/alice/demo"; 1`);
          await until("the page at alice's room", () => ((panel.here ?? null) === "alice/demo" ? true : null));
          await at();
          check("the panel shows the workspace's app on an emulator, and nothing drives it before the driving port is listed", panel.device === ID && panel.context?.remote === 8081 && asks === 0 && panel.status.driving === null);
          await presence.refresh();
          await until("the session's first ask", () => (asks > 0 ? true : null));
          check("the driving port listed, a session starts: it asks the workspace for an action and has the app's logs kept; the bar says no one drives yet", watched.at(-1) === true && panel.status.driving === null, JSON.stringify({ watched, driving: panel.status.driving }));
          check("  and the driving port is offered nowhere in the menu or the ports the workspace is said to listen on", !presence.labels().some((l) => l.includes(String(DRIVE_PORT))) && !(presence.listening.get("alice/demo") ?? []).includes(DRIVE_PORT), presence.labels().join(" | "));

          act("f1", { act: "look" });
          const look = await answer("f1");
          check("a look is answered with a JPEG at most 540 pixels wide, and its width and height", look["ok"] === true && look["width"] === 540 && look["height"] === 300 && typeof look["image"] === "string" && String(look["image"]).startsWith("/9j/"), JSON.stringify({ ...look, image: String(look["image"]).slice(0, 8) }));
          check("  and from that first action the bar says who is driving, with Stop", panel.status.driving === "\u201cOpenCode\u201d in demo");
          const bar = await until("the panel's bar", () => newestBar());
          const said = await until("the bar's words", async () => ((await bar.executeJavaScript("document.getElementById('drivingby').textContent")) === "\u201cOpenCode\u201d in demo is driving" ? true : null), 5000).catch(() => false);
          const stopShown = await bar.executeJavaScript("document.getElementById('stopdrive').getBoundingClientRect().width > 0 && document.getElementById('stopdrive').textContent === 'Stop'");
          check("  in the bar's own page: \"“OpenCode” in demo is driving\", and a Stop that can be pressed", said === true && stopShown === true, `${String(said)} ${String(stopShown)}`);

          const before = acted.length;
          act("f2", { act: "install" });
          act("f3", { act: "tap", x: 1, y: 0.5 });
          act("f4", { act: "swipe", x1: 0.5, y1: 0.01, x2: 0.5, y2: 0.5, ms: 300 });
          act("f5", { act: "key", key: "power" });
          const refused = await Promise.all(["f2", "f3", "f4", "f5"].map(answer));
          check("an action outside the list, of the wrong shape, a swipe from the edge, a key not in the list: each answered not done, and none reaches the helper", refused.every((d) => d["ok"] === false) && acted.length === before, JSON.stringify(refused));
          act("f6", { act: "tap", x: 0.5, y: 0.5 });
          act("f7", { act: "logs", lines: 5 });
          const [tapped, logged] = await Promise.all([answer("f6"), answer("f7")]);
          check("a tap and the logs reach the helper, and the logs come back as lines", tapped["ok"] === true && logged["ok"] === true && JSON.stringify(logged["lines"]) === '["a line"]' && acted.slice(before).join() === "tap,logs", `${acted.join()} ${JSON.stringify(logged)}`);

          // Stop, with an action waiting on the helper.
          hang = true;
          act("e1", { act: "tap", x: 0.2, y: 0.2 });
          await until("an action waiting on the helper", () => (acted.length === before + 3 ? true : null));
          await bar.executeJavaScript("document.getElementById('stopdrive').click(); 1");
          const stopped = await answer("e1");
          hang = false;
          unhang();
          await until("the bar cleared", () => (panel.status.driving === null ? true : null));
          check("Stop answers the action waiting \"the person pressed Stop\", clears the bar and lets go of the logs", stopped["ok"] === false && stopped["why"] === "the person pressed Stop" && watched.at(-1) === false, JSON.stringify({ stopped, watched }));
          check("  and the workspace is not driven again by the next read, though its port is still listed", await quiet());
          check("  and the late answer of the helper was not sent", done.filter((d) => d["id"] === "00000000000000e1").length === 1);

          // The release-4 question path knows Stop too: a request to open, while stopped, is declined without a question, saying why.
          const realAskIo = presence.askIo;
          const realAskFn = agentAsk.ask;
          const realAsks = presence.asks;
          const replies: Record<string, unknown>[] = [];
          let prompted = 0;
          presence.asks = new AskMemory(0);
          presence.askIo = { read: async () => ({ v: 1, id: "00000000000000c9", ask: "open", platform: "android", port: 8081, by: "OpenCode" }), answer: async (_o, _n, body) => { replies.push(JSON.parse(body) as Record<string, unknown>); return true; } };
          agentAsk.ask = async () => { prompted++; return "open"; };
          ports = [3000, 8081, DRIVE_PORT, ASK_PORT];
          try {
            await presence.refresh();
            await until("the answer to a request while stopped", () => replies[0]);
          } finally { presence.askIo = realAskIo; agentAsk.ask = realAskFn; presence.asks = realAsks; ports = [3000, 8081, DRIVE_PORT]; }
          check("a request to open while the workspace is stopped is declined with no question, saying why", prompted === 0 && replies[0]!["answer"] === "declined" && /pressed Stop on this workspace's agent/.test(String(replies[0]!["why"])), JSON.stringify(replies));

          // Opened again: a standing yes is not a press, a press (or a question's Open) is.
          const quietOpen = await presence.openInSimulator("alice", "demo", 8081, null, { platform: "android", granted: false });
          await at();
          check("the app opened again by a standing yes alone does not let the workspace drive again", quietOpen.kind === "opened" && presence.d_stopped("alice", "demo") && await quiet(), JSON.stringify(quietOpen));
          const pressed = await presence.openInSimulator("alice", "demo", 8081, null, { platform: "android", granted: true });
          check("  and the hold is lifted only once a press or an answered question has opened it", pressed.kind === "opened" && !presence.d_stopped("alice", "demo"), JSON.stringify(pressed));
          await at();
          const n1 = asks;
          await presence.refresh();
          await until("a new session's ask", () => (asks > n1 ? true : null));
          check("  and opened again by a press or an answered question, it may", watched.at(-1) === true);

          // The Browser tab shows neither who drives nor Stop: leaving the Android tab ends the session, coming back starts one.
          panel.setTab("browser", true);
          await until("the session to end", () => (watched.at(-1) === false ? true : null));
          check("a session ends when the panel is on the Browser tab, where its bar cannot show who drives or Stop", watched.at(-1) === false && panel.status.driving === null);
          panel.setTab("android", true);
          const nb = asks;
          await presence.refresh();
          await until("a session's ask", () => (asks > nb ? true : null));
          check("  and starts again when the person comes back to the Android tab", watched.at(-1) === true);

          // The port leaves the list.
          ports = [3000, 8081];
          await presence.refresh();
          await until("the session to end", () => (watched.at(-1) === false ? true : null));
          check("a session ends when the driving port leaves the workspace's ports, and holds nothing", watched.at(-1) === false && panel.status.driving === null);

          // A simulator is never driven.
          ports = [3000, 8081, DRIVE_PORT];
          await panel.show(SIM, "iPhone 17", { owner: "alice", name: "demo", remote: 8081 });
          check("the panel showing the workspace's app on an iPhone simulator is never driven, though its port is listed", await quiet());

          // The panel moving away from the emulator, or closing, ends a session.
          await at();
          const n2 = asks;
          await presence.refresh();
          await until("a session's ask", () => (asks > n2 ? true : null));
          await panel.show(SIM, "iPhone 17", { owner: "alice", name: "demo", remote: 8081 });
          await until("the session to end", () => (watched.at(-1) === false ? true : null));
          check("a session ends when the panel moves to another device", watched.at(-1) === false && panel.status.driving === null);
          await at();
          const n3 = asks;
          await presence.refresh();
          await until("a session's ask", () => (asks > n3 ? true : null));
          await panel.close();
          await until("the session to end", () => (watched.at(-1) === false ? true : null));
          const n4 = asks;
          await sleep(250);
          check("  and when the panel closes, which leaves nothing asking", watched.at(-1) === false && asks === n4, `${asks} ${n4}`);
        } finally {
          android.deps = realDeps;
          android.expo = realExpo;
          consent.ask = realConsent;
          simulator.run = realRun;
          mac.disk = realDisk;
          presence.driveIo = realIo;
          presence.driveTimings = realTimings;
          panel.emu = realEmu;
          panel.server = realServer;
          presence.ports = null;
          presence.listening = new Map();
          if (panel.open) await panel.close();
          await h.getRelay().stopAll();
        }
      }
      // The look's scaling, which the panel does with Electron's own images.
      const wide = nativeImage.createFromBitmap(Buffer.alloc(1080 * 2400 * 4, 0x40), { width: 1080, height: 2400 }).toPNG();
      const tall = scaleShot(new Uint8Array(wide));
      const small = scaleShot(new Uint8Array(nativeImage.createFromBitmap(Buffer.alloc(300 * 200 * 4, 0x40), { width: 300, height: 200 }).toPNG()));
      // A look over the limit is encoded again, lower, until it is under; one that cannot be is none.
      const noise = Buffer.alloc(1080 * 2400 * 4);
      for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
      const noisy = scaleShot(new Uint8Array(nativeImage.createFromBitmap(noise, { width: 1080, height: 2400 }).toPNG()), 150_000);
      check("a look over the limit is encoded again, lower, until it is under it; one that cannot be made so is none",
        noisy !== null && noisy.jpeg.length <= 150_000 && scaleShot(new Uint8Array(wide), 10) === null, String(noisy?.jpeg.length));
      check("a screen of 1080 by 2400 is made 540 by 1200, a JPEG; a smaller one is not enlarged; a thing that is not a PNG is none",
        tall?.width === 540 && tall.height === 1200 && tall.jpeg[0] === 0xff && tall.jpeg[1] === 0xd8 && small?.width === 300 && small.height === 200 && scaleShot(new Uint8Array(40)) === null,
        JSON.stringify({ tall: tall && [tall.width, tall.height], small: small && [small.width, small.height] }));
    }

    // 4h''. Build in Dev Panel (0.13.0). A workspace serving its Swift project (`lab ios`; here a stand-in for its door) is offered the
    // press, and its port as no forward. The press asks the once-per-workspace question, copies the files into the app's own folder,
    // builds with fixed words (xcodebuild a stand-in that makes an empty app), installs and launches it on the panel's iPhone, shows it
    // as the workspace's Swift app, and sends the outcome back. A save settled over two reads rebuilds, fetching only what changed; a
    // build that fails is said in the panel and sent back with the project's own paths; Forget quits the app it launched and ends the
    // watch. Nothing reaches a workspace, Xcode or a simulator.
    {
      await fetch(`${h.policy.oerbaOrigin}/__now/running`, { method: "POST" });
      const panel = h.getPanel();
      const realRun = simulator.run;
      const realBuild = swiftTools.build;
      const realIo = presence.swiftIo;
      const realServer = panel?.server;
      const realWatch = presence.swiftWatchMs;
      const SIM = "5E5E5E5E-0000-4000-8000-5E5E5E5E5E5E";
      const ran: string[] = [];
      const builds: string[][] = [];
      const fetched: string[] = [];
      const results: Record<string, unknown>[] = [];
      let fail = false;
      let serving = true;
      let badFile = false;
      // While `hold` is set, a build (not -list) waits for it, and `building` says one is waiting: a rebuild caught under way.
      let hold: Promise<void> | null = null;
      let building = false;
      let stoppedBuilds = 0;
      const bodies: Record<string, string> = { "Demo.xcodeproj/project.pbxproj": "// pbx", "Demo/App.swift": "import SwiftUI", "scripts/phase.sh": "#!/bin/sh\n" };
      const listOf = (): { v: number; digest: string; files: { path: string; size: number; sha256: string; exec: boolean }[] } => {
        const files = Object.keys(bodies).sort().map((p) => ({ path: p, size: Buffer.byteLength(bodies[p]!), sha256: sha256(Buffer.from(bodies[p]!)), exec: p.endsWith(".sh") }));
        return { v: 1, digest: sha256(Buffer.from(JSON.stringify(files))), files };
      };
      const builtOnly = (): string[][] => builds.filter((b) => b.at(-1) === "build");
      // 0.13.1: the workspace's ports forwarded for its app. The browser is a recorder: a Swift build's forward opens none.
      const relay = h.getRelay();
      const demoFw = (n: number) => relay.list().find((f) => f.owner === "alice" && f.name === "demo" && f.remote === n);
      const swiftOpened: string[] = [];
      const realOpenSwift = external.open;
      let forwardAtBuild: boolean | null = null;
      try {
        external.open = (u) => { swiftOpened.push(u); };
        for (const n of [3000, 4000]) { const f = demoFw(n); if (f) await relay.stop(f.id); }
        presence.swiftWatchMs = 3_600_000;   // the watch's reads are made by hand below
        simulator.run = async (file, args) => {
          ran.push([file, ...args].join(" "));
          const a = args.join(" ");
          if (a === "simctl list devices --json") return { code: 0, stdout: JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ udid: SIM, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro", state: "Booted", name: "iPhone 17 Pro" }] } }) };
          if (file === "/usr/bin/plutil") return { code: 0, stdout: "dev.example.demo\n" };
          return { code: 0, stdout: "" };
        };
        swiftTools.build = async (file, args, _timeoutMs, signal) => {
          builds.push([file, ...args]);
          if (!args.includes("-list") && forwardAtBuild === null) forwardAtBuild = demoFw(3000) !== undefined;
          if (args.includes("-list")) { const j = JSON.stringify({ project: { schemes: ["Demo"] } }); return { code: 0, out: `${j}\nUserInfo={a}`, stdout: j }; }
          const dd = args[args.indexOf("-derivedDataPath") + 1]!;
          if (hold) {
            building = true;
            await Promise.race([hold, new Promise<void>((r) => signal?.addEventListener("abort", () => r()))]);
            building = false;
            if (signal?.aborted) { stoppedBuilds++; return { code: null, out: "", stdout: "" }; }
          }
          if (fail) return { code: 65, out: `${path.dirname(dd)}/src/Demo/App.swift:1:8: error: no such module 'Nope'\n** BUILD FAILED **`, stdout: "" };
          mkdirSync(path.join(dd, "Build", "Products", "Debug-iphonesimulator", "Demo.app"), { recursive: true });
          return { code: 0, out: "", stdout: "" };
        };
        presence.swiftIo = {
          summary: async () => {
            if (!serving) return null;
            const l = listOf();
            return { v: 1, project: "Demo.xcodeproj", scheme: null, files: l.files.length, bytes: l.files.reduce((n, f) => n + f.size, 0), digest: l.digest };
          },
          list: async () => (serving ? listOf() : null),
          file: async (_o, _n, f) => { fetched.push(f.path); return Buffer.from(badFile ? "not the list's" : bodies[f.path] ?? ""); },
          result: async (_o, _n, body) => { results.push(JSON.parse(body) as Record<string, unknown>); return true; },
        };
        if (panel) panel.server = { running: null, alive: false, start: async () => ({ why: "a stand-in starts nothing" }), stop: async () => undefined };
        presence.ports = async (owner, name) => (owner === "alice" && name === "demo" ? [3000, SWIFT_PORT] : null);
        await presence.forgetAllowed();   // from no yes
        await presence.refresh();
        const labels = presence.labels();
        check("a workspace serving its Swift project is offered Build in Dev Panel, and its port as no forward", labels.includes("    Build in Dev Panel") && !labels.some((l) => l.includes(String(SWIFT_PORT))), labels.join(" | "));

        // No to the question: nothing is fetched or built.
        consentAnswer = false;
        const c0 = consentAsks.length;
        await presence.buildSwift("alice", "demo");
        check("the press asks the once-per-workspace question first, and a no fetches and builds nothing", consentAsks.length === c0 + 1 && fetched.length === 0 && builds.length === 0, `${consentAsks.slice(c0).join()} ${fetched.join()} ${builds.length}`);
        consentAnswer = true;

        // Yes: copied, built, installed, launched, shown and sent back.
        await presence.buildSwift("alice", "demo");
        const words = builtOnly()[0] ?? [];
        const dd = words[words.indexOf("-derivedDataPath") + 1] ?? "";
        const dir = path.dirname(dd);
        check("  a yes copies every file into the app's own folder for the workspace, keeping a script's execute bit",
          fetched.slice().sort().join() === Object.keys(bodies).sort().join() && dir.endsWith(path.join("swift", "alice--demo")) && dir.includes("oerba-selftest-")
          && readFileSync(path.join(dir, "src", "Demo", "App.swift"), "utf8") === "import SwiftUI" && (statSync(path.join(dir, "src", "scripts", "phase.sh")).mode & 0o100) !== 0,
          `${fetched.join()} ${dir}`);
        check("  and builds it with fixed words: the copy's project, its one scheme, the iPhone by its UDID, its own DerivedData, signed to run locally",
          JSON.stringify(words) === JSON.stringify(["/usr/bin/xcrun", "xcodebuild", "-project", path.join(dir, "src", "Demo.xcodeproj"), "-scheme", "Demo", "-destination", `id=${SIM}`, "-derivedDataPath", dd, "-configuration", "Debug", "-quiet", "CODE_SIGN_STYLE=Manual", "CODE_SIGN_IDENTITY=-", "DEVELOPMENT_TEAM=", "PROVISIONING_PROFILE_SPECIFIER=", "PROVISIONING_PROFILE=", "OTHER_CODE_SIGN_FLAGS=", "build"]),
          JSON.stringify(words));
        const app = path.join(dd, "Build", "Products", "Debug-iphonesimulator", "Demo.app");
        check("  then installs and launches the app it built on that iPhone", ran.includes(`/usr/bin/xcrun simctl install ${SIM} ${app}`) && ran.includes(`/usr/bin/xcrun simctl launch --terminate-running-process ${SIM} dev.example.demo`), ran.join(" | "));
        const ctx = panel?.context;
        check("  and shows it in the panel as the workspace's Swift app", panel?.open === true && ctx?.remote === SWIFT_PORT && ctx.owner === "alice" && ctx.name === "demo" && panel.status.app === "demo · Swift", JSON.stringify({ ctx, app: panel?.status.app }));
        const r1 = await until("the outcome sent back", () => results[0]);
        check("  and sends lab ios its outcome: the digest built, and that it built", JSON.stringify(r1) === JSON.stringify({ v: 1, digest: listOf().digest, ok: true, lines: [] }), JSON.stringify(r1));
        const fw3000 = demoFw(3000);
        check("  and forwards the port the workspace listens on to this Mac's localhost before Xcode builds, opening no browser, said in the bar (0.13.1)",
          !!fw3000 && forwardAtBuild === true && swiftOpened.length === 0 && (panel?.status.status ?? "").includes("demo's 3000"), JSON.stringify({ fw3000, forwardAtBuild, swiftOpened, status: panel?.status.status }));

        // A port the workspace starts listening on while its app is shown is forwarded at the next read of the ports, and said.
        presence.ports = async (owner, name) => (owner === "alice" && name === "demo" ? [3000, 4000, SWIFT_PORT] : null);
        await presence.refresh();
        const fw4000 = await until("the new port forwarded", () => demoFw(4000)).catch(() => undefined);
        await until("the bar's word of it", () => ((panel?.status.status ?? "").includes("demo's 4000") ? true : null)).catch(() => undefined);
        check("  a port the workspace begins to listen on while its app is shown is forwarded too, and said in the bar",
          !!fw4000 && swiftOpened.length === 0 && (panel?.status.status ?? "").includes("demo's 4000"), JSON.stringify({ fw4000, status: panel?.status.status }));
        // Stopped by the person from the menu: neither the next read of the ports nor a rebuild starts it again.
        if (fw3000) await relay.stop(fw3000.id);
        await presence.refresh();
        await sleep(300);
        check("  and one the person stopped is not started again by the next read of the ports", demoFw(3000) === undefined, JSON.stringify(relay.list()));

        // A save: the first read sees the new digest, the second sees it held, and the build follows, fetching the one file changed.
        bodies["Demo/App.swift"] = "import SwiftUI // saved";
        fetched.length = 0;
        const b1 = builtOnly().length;
        await presence.swiftTick();
        check("a save is not built on the read that first sees it", builtOnly().length === b1 && fetched.length === 0, String(builtOnly().length - b1));
        await presence.swiftTick();
        check("  and is built once it has held for one more read, fetching only the file that changed", builtOnly().length === b1 + 1 && fetched.join() === "Demo/App.swift"
          && readFileSync(path.join(dir, "src", "Demo", "App.swift"), "utf8") === "import SwiftUI // saved", `${builtOnly().length - b1} ${fetched.join()}`);
        await presence.swiftTick();
        check("  and not again while nothing changes", builtOnly().length === b1 + 1);
        check("  and the rebuild did not start again the forward the person stopped", demoFw(3000) === undefined && demoFw(4000) !== undefined, JSON.stringify(relay.list()));
        check("  with no further question (the no and the yes were the two)", consentAsks.length === c0 + 2, String(consentAsks.length - c0));

        // A save that does not build: said in the panel, and sent back with the project's own path alone.
        fail = true;
        bodies["Demo/App.swift"] = "import Nope";
        const n2 = results.length;
        await presence.swiftTick();
        await presence.swiftTick();
        const r2 = await until("the failure sent back", () => results[n2]);
        check("a build that fails sends lab ios its errors, each path the project's own", r2.ok === false && JSON.stringify(r2.lines) === JSON.stringify(["Demo/App.swift:1:8: error: no such module 'Nope'"]) && r2.digest === listOf().digest, JSON.stringify(r2));
        check("  and the panel says it did not build", /did not build: Demo\/App\.swift:1:8: error: no such module 'Nope'/.test(panel?.status.status ?? ""), panel?.status.status);
        fail = false;

        // A rebuild under way when the person turns the panel to the Browser tab: built, but neither installed nor shown, and the
        // panel left where they took it; the save is built once the panel is back on the iOS tab.
        const installs = (): number => ran.filter((c) => c.includes("simctl install")).length;
        let release: () => void = () => undefined;
        hold = new Promise<void>((r) => { release = r; });
        bodies["Demo/App.swift"] = "import SwiftUI // turned away";
        await presence.swiftTick();
        const i0 = installs();
        const turned = presence.swiftTick();
        await until("the rebuild under way", () => building);
        panel?.setTab("browser", true);
        hold = null;
        release();
        await turned;
        check("a rebuild under way when the panel is turned to another tab builds on, but is neither installed nor shown there", installs() === i0 && panel?.tab === "browser" && stoppedBuilds === 0, `${installs() - i0} ${panel?.tab} ${stoppedBuilds}`);
        // The watch waits while the panel is on another tab, reading and building nothing; it does not end.
        await presence.swiftTick();
        await presence.swiftTick();
        check("  and the watch waits while the panel is on the Browser tab, building nothing", installs() === i0, String(installs() - i0));
        panel?.setTab("ios", true);
        await presence.swiftTick();
        check("  and is built once the panel is back on the iOS tab", installs() === i0 + 1, String(installs() - i0));

        // Forget pressed while a rebuild builds: the yes is taken back, so nothing is installed or launched after it; the app
        // launched before is quit, the panel closed, and no save is built after.
        // And a forward the person starts from the menu meanwhile (as Open on localhost does), which Forget leaves (0.13.1).
        await relay.start("alice", "demo", 3000);
        hold = new Promise<void>((r) => { release = r; });
        bodies["Demo/App.swift"] = "import SwiftUI // forgotten";
        await presence.swiftTick();
        const forgetting = presence.swiftTick();
        await until("the rebuild under way", () => building);
        ran.length = 0;
        const forgot = presence.forgetAllowed();
        await until("the build under way stopped", () => stoppedBuilds > 0, 5000).catch(() => false);
        hold = null;
        release();
        await forgetting;
        await forgot;
        check("Forget pressed while a rebuild builds stops Xcode there and then", stoppedBuilds === 1, String(stoppedBuilds));
        check("  and nothing is installed or launched after it", !ran.some((c) => c.includes("simctl install") || c.includes("simctl launch")), ran.join(" | "));
        check("  and the Swift app launched before is quit, by its bundle id, and the panel closed", ran.includes(`/usr/bin/xcrun simctl terminate ${SIM} dev.example.demo`) && panel?.open === false, ran.join(" | "));
        bodies["Demo/App.swift"] = "import SwiftUI // after";
        const b3 = builds.length;
        await presence.swiftTick();
        await presence.swiftTick();
        check("  and ends the watch: a save after it builds nothing", builds.length === b3, String(builds.length - b3));
        check("  and stops the forwards the build started under the yes, leaving the one the person started from the menu (0.13.1)",
          demoFw(4000) === undefined && demoFw(3000) !== undefined, JSON.stringify(relay.list()));

        // A press whose copy fails before the build reaches its forwards: a read of the ports meanwhile forwards nothing (0.13.1).
        badFile = true;
        await presence.buildSwift("alice", "demo");
        badFile = false;
        await presence.refresh();
        await sleep(300);
        check("a press that stopped before its forwards (a copy that failed) leaves a read of the ports forwarding nothing",
          demoFw(4000) === undefined && /could not be fetched|changed while it was copied/.test(panel?.status.status ?? ""), JSON.stringify({ fw: relay.list(), status: panel?.status.status }));

        // A workspace that stopped serving: the press says so, and builds nothing.
        serving = false;
        const b4 = builds.length;
        await presence.buildSwift("alice", "demo");
        check("a press while the workspace serves no Swift project says so, and builds nothing", builds.length === b4 && /not serving a Swift project/.test(panel?.status.status ?? ""), panel?.status.status);
      } finally {
        consentAnswer = true;
        external.open = realOpenSwift;
        for (const n of [3000, 4000]) { const f = demoFw(n); if (f) await relay.stop(f.id); }
        simulator.run = realRun;
        swiftTools.build = realBuild;
        presence.swiftIo = realIo;
        presence.swiftWatchMs = realWatch;
        if (panel && realServer) panel.server = realServer;
        if (panel?.open) await panel.close();
        presence.ports = null;
        presence.listening = new Map();
        presence.swiftReady = new Set();
      }
      // Every bar this section closed is gone before the next opens its own: a closed bar's page is torn down a moment later, and
      // one still going is no bar to find.
      const t0 = Date.now();
      const left = await until("the section's bars torn down", () => webContents.getAllWebContents().every((w) => w.isDestroyed() || w.getURL() !== h.policy.simbarUrl) ? "gone" : null).catch(() => "still there");
      console.log(`note the Swift section's bars: ${left} after ${Date.now() - t0} ms`);
    }

    // 4i. Set up a device (0.9.0). With no Xcode, Dev Panel shows Set up a device rather than a line; its checks ask fixed programs
    // alone (here a stand-in for each, and an empty disk); the bar's presses move between its screens, open a step's own target and
    // copy only what the app made, a word the bar's bridge does not know reaching nothing; closing the panel takes it away.
    {
      const panel = h.getPanel();
      const setup = h.getDevSetup();
      const realRun = simulator.run;
      const realDisk = mac.disk;
      const ran: string[] = [];
      simulator.run = async (file, args) => { ran.push([file, ...args].join(" ")); return { code: 1, stdout: "" }; };
      mac.disk = { isDir: async () => false, isFile: async () => false, list: async () => [] };
      setupCopied.length = 0;
      setupOpened.length = 0;
      try {
        if (!panel || !setup) throw new Error("no panel or setup");
        if (panel.open) await panel.close();
        panel.setTab("ios", true);
        await presence.toggleDevPanel(null);
        await until("Set up a device, checked", () => panel.status.setup !== null && panel.status.setup.checked !== "Checking…");
        const s0 = panel.status.setup;
        check("no Xcode: the iOS tab shows iOS's steps of Set up a device, with no device, Xcode next", panel.open && panel.tab === "ios" && s0?.view === "ios" && panel.device === null && s0.ios.next === "Xcode" && s0.ios.total === 4, `${panel.tab} ${s0?.view} ${JSON.stringify(s0?.ios.next)}`);
        check("its checks asked xcode-select alone, which said no, and nothing more", ran.length > 0 && ran.every((c) => c === "/usr/bin/xcode-select -p"), ran.join(" | "));
        const bar = await until("the panel's bar", () => newestBar());
        // Its back link leads to the cards, both platforms and the agent's.
        await until("the back link", async () => (await bar.executeJavaScript("!!document.querySelector('[data-act=\"setup-cards\"]')")) === true ? true : null);
        await bar.executeJavaScript("document.querySelector('[data-act=\"setup-cards\"]').click(); 1");
        await until("the cards", () => panel.status.setup?.view === "cards");
        const heading = await until("the bar's Set up", async () => String(await bar.executeJavaScript("document.querySelector('#setup h1')?.textContent ?? ''")) || null);
        const cards = Number(await bar.executeJavaScript("document.querySelectorAll('#setup .pcard').length"));
        const hidden = String(await bar.executeJavaScript("getComputedStyle(document.getElementById('device')).display + '|' + getComputedStyle(document.getElementById('body')).display"));
        // Drawn on the screen, not only in the page: the section is laid out below the bar with a height of its own (a class of the
        // body's once matched the section's hiding rule, and the whole bar drew nothing).
        const laid = Number(await bar.executeJavaScript("Math.round(document.getElementById('setup').getBoundingClientRect().height)"));
        check("the bar draws it: its heading, iOS, Android and the agent's card, laid out, the device button and the note hidden", heading === "Set up a device" && cards === 3 && hidden === "none|none" && laid > 300, `${heading} ${cards} ${hidden} ${laid}`);
        await bar.executeJavaScript("document.querySelector('[data-act=\"setup-ios\"]').click(); 1");
        await until("iOS's steps", () => panel.status.setup?.view === "ios");
        const drawn = await until("the steps drawn", async () => { const n = Number(await bar.executeJavaScript("document.querySelectorAll('#setup .step').length")); return n === 5 ? n : null; });
        check("iOS's screen draws its five rows, the next one open", drawn === 5 && (await bar.executeJavaScript("document.querySelectorAll('#setup .step.next').length")) === 1);
        await bar.executeJavaScript("document.querySelector('[data-act=\"open:xcode\"]').click(); 1");
        await until("the App Store setupOpened", () => setupOpened.length > 0);
        check("Xcode's step opens the App Store, by the app's own name for it", setupOpened.join() === "app-store-xcode", setupOpened.join());
        // Words the bridge does not know reach nothing; Xcode's own step has no command, so its copy copies nothing.
        await bar.executeJavaScript("window.oerbaSimbar.act('copy:../etc'); window.oerbaSimbar.act('open:https://example.com'); window.oerbaSimbar.act('copy:xcode'); window.oerbaSimbar.act('setup-start'); 1");
        await bar.executeJavaScript("document.querySelector('[data-act=\"setup-agent\"]').click(); 1");
        await until("the agent's screen", () => panel.status.setup?.view === "agent");
        await bar.executeJavaScript("document.querySelector('[data-act=\"setup-copy-agent\"]').click(); 1");
        await until("the prompt setupCopied", () => setupCopied.length > 0);
        await sleep(200);
        const prompt = setupCopied[0] ?? "";
        check("Copy for your agent copied iOS's prompt, the person's own steps marked first", setupCopied.length === 1 && /^Set up this Mac/.test(prompt) && /\n1\. MINE: Xcode\./.test(prompt) && !/\nAndroid\n/.test(prompt) && /Never use sudo/.test(prompt), prompt.slice(0, 200));
        check("nothing else was copied or opened, and Start did nothing with iOS not ready", setupOpened.length === 1 && panel.open && setup.isActive && panel.device === null, `${setupOpened.join()} ${panel.device}`);
        // On the Browser tab it is out of sight, and its checks pause; the iOS tab again resumes them.
        panel.setTab("browser", true);
        await sleep(300);
        const paused = ran.length;
        // Its words are not taken while it is out of sight: the bar may send them, and nothing moves.
        await bar.executeJavaScript("window.oerbaSimbar.act('setup-ios'); window.oerbaSimbar.act('copy:ios-platform'); 1");
        await sleep(5_600);
        check("out of sight, the checks paused", ran.length === paused, `${ran.length - paused} more`);
        check("out of sight, its words do nothing", panel.status.setup?.view === "agent" && setupCopied.length === 1, `${panel.status.setup?.view} ${setupCopied.length}`);
        panel.setTab("ios");
        await until("the checks resumed", () => ran.length > paused);
        check("back on iOS, Set up a device is shown again, as it was left", panel.status.setup?.view === "agent");
        await panel.close();
        check("closing the panel takes Set up a device with it", !panel.open && panel.status.setup === null && !setup.isActive);
        panel.setTab("browser", true);
      } finally {
        simulator.run = realRun;
        mac.disk = realDisk;
      }
    }

    // 4c. An update, offered by a stand-in for electron-updater: downloaded by itself, said once, then the menu, the window and Restart.
    const calls: string[] = [];
    const handlers: Record<string, (x?: unknown) => void> = {};
    const fake: Engine = {
      checkForUpdates: async () => { calls.push("check"); handlers["update-available"]?.({ version: "9.9.9", releaseNotes: "<h2>What\u2019s new</h2><ul><li>One &amp; two</li></ul><script>alert(1)</script><img src=x onerror=alert(2)>" }); },
      downloadUpdate: async () => { calls.push("download"); handlers["download-progress"]?.({ percent: 50 }); handlers["update-downloaded"]?.(); },
      quitAndInstall: () => { calls.push("install"); },
      stage: async () => { calls.push("stage"); },
      on: ((event: string, cb: (x?: unknown) => void) => { handlers[event] = cb; }) as Engine["on"],
    };
    h.setEngine(fake);
    const n0u = notes.length;
    await h.getUpdater().check();
    check("an update found was downloaded, checked and handed to the installer at once, and not installed", calls.join() === "check,download,stage" && h.getUpdater().state.phase === "ready", `${calls.join()} ${h.getUpdater().state.phase}`);
    await until("the restart item in the menu", () => presence.labels().includes("Restart to Update to 9.9.9"));
    const item = presence.menu.find((m) => m.label === "Restart to Update to 9.9.9");
    check("the menu offers 'Restart to Update to 9.9.9', which restarts", item?.action?.type === "restart", JSON.stringify(item?.action));
    const said = notes.slice(n0u);
    check("one notification said it is ready", said.length === 1 && said[0]!.title === "Oerba 9.9.9 is ready", said.map((n) => n.title).join("|"));
    h.getUpdateWindow()?.show();
    const uw = await until("the update window", () => h.getUpdateWindow()?.window);
    await until("the update page", () => !uw.webContents.isLoading() && uw.webContents.getURL() === h.policy.updateUrl);
    const shown = (await until("the update text", () => uw.webContents.executeJavaScript("document.getElementById('notes').textContent"))) as string;
    check("the notes show as plain text, with no markup run", shown.includes("• One & two") && !shown.includes("<") && !shown.includes("alert"), JSON.stringify(shown));
    const made = await uw.webContents.executeJavaScript("document.querySelectorAll('img').length + ',' + document.querySelectorAll('script').length");
    check("the update page holds no element made from the notes", made === "0,1", String(made));   // its own script tag alone
    await until("Restart now offered", () => uw.webContents.executeJavaScript("document.getElementById('primary').textContent === 'Restart now'"));
    await uw.webContents.executeJavaScript("document.getElementById('primary').click()", true);
    await until("the install", () => calls.includes("install"));
    check("Restart now installed, after its own press", calls.join() === "check,download,stage,install", calls.join());
    uw.close();

    // 4c'. Restarting by itself: only a day after the update was ready, only when macOS says the person is away, the clock and
    // the presence said by the test. (The panel's part of the rule is the unit tests'.)
    const upd = h.getUpdater();
    const installs = (): number => calls.filter((c) => c === "install").length;
    const i0 = installs();
    upd.readyAt = Date.now() - 25 * 3600_000;
    h.setIdle("active");
    check("a day after, with the person at the Mac, it did not restart", !(await upd.restartIfAway()) && installs() === i0);
    upd.readyAt = Date.now() - 3600_000;
    h.setIdle("idle");
    check("an hour after, with the person away, it did not restart", !(await upd.restartIfAway()) && installs() === i0);
    upd.readyAt = Date.now() - 25 * 3600_000;
    h.setIdle("locked");
    check("a day after, with the screen locked, it restarted", (await upd.restartIfAway()) && installs() === i0 + 1, calls.join());
    check("and, the restart not having ended this run, it does not try again until a day later", !(await upd.restartIfAway()) && installs() === i0 + 1, calls.join());
    h.setIdle(null);

    // 5. Links out. Opening the browser is replaced by a recorder, so nothing real opens.
    const opened: string[] = [];
    const realOpen = external.open;
    external.open = (url) => { opened.push(url); };
    try {
      // The frame inside the page may try to send the page away while it loads, which aborts that load's promise: the page is read, not the promise.
      await oerba.webContents.loadURL(`${h.policy.oerbaOrigin}/gate`).catch(() => undefined);
      await until("the gate page", () => oerba.webContents.getURL() === `${h.policy.oerbaOrigin}/gate`);
      await sleep(1500);   // the frame inside the page tries window.open and window.top.location, three times each
      check("a frame inside Oerba's page opened nothing in the browser", opened.length === 0, opened.join(" "));
      check("nor asked anything of the app by its own scheme, though it took the focus first: it has not the key", desktopAsks.length === 0 && refusals.has("desktop:key"), refusals.list.slice(-8).join(" "));
      check("and its attempts were recorded as refused", refusals.has("linkout:origin") || refusals.has("navigate:main"), refusals.list.slice(-6).join(" "));

      const before2 = opened.length;
      await sleep(2200);   // let any press of earlier be stale: a script's call with no press is refused for want of one
      await oerba.webContents.executeJavaScript("window.open('https://example.invalid/no-press')");
      await sleep(300);
      check("a call of Oerba's own page with no press opened nothing", opened.length === before2, opened.join(" "));

      // The shortcut's way of opening the palette: the key reaches Oerba's own document, not the frame inside it, and is no press.
      h.openPalette();
      await sleep(400);
      const keys = await oerba.webContents.executeJavaScript("window.__k || 0");
      const inner = oerba.webContents.mainFrame.frames[0];
      const innerKeys = inner ? await inner.executeJavaScript("window.__k || 0") : -1;
      check("the shortcut's key reached Oerba's own page and not the frame inside it", keys === 1 && innerKeys === 0, `${String(keys)} ${String(innerKeys)}`);
      const afterKey = opened.length;
      await oerba.webContents.executeJavaScript("window.open('https://example.invalid/after-palette')");
      await sleep(300);
      check("the shortcut is not a press: a link-out right after it was refused", opened.length === afterKey && refusals.has("linkout:gesture"), opened.join(" "));

      h.getWin()?.show(); h.getWin()?.focus();   // synthetic presses are not delivered to a window that was never shown
      oerba.webContents.focus();
      await sleep(500);
      const click = async (id: string): Promise<void> => {
        const r = (await oerba.webContents.executeJavaScript(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)]; })()`)) as [number, number];
        const [x, y] = r;
        oerba.webContents.sendInputEvent({ type: "mouseMove", x, y });
        oerba.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        oerba.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
        await sleep(500);
      };
      await click("blank");
      check("a click on a new-window link in Oerba's own page opened the browser", opened.includes("https://example.invalid/click-blank"), opened.join(" ") + " | " + refusals.list.slice(-4).join(" "));
      await click("same");
      check("a click on a link out of Oerba's own page opened the browser, and the page stayed", opened.includes("https://example.invalid/click-same") && oerba.webContents.getURL() === `${h.policy.oerbaOrigin}/gate`, opened.join(" "));
      check("each press opened one link", opened.length === 2, String(opened.length));
      // Oerba's Dev Panel button: a press on it in Oerba's own page asks the app, once, naming the room's workspace; it opens nothing
      // in the browser. A script's ask with no press, and an ask not of the shape, are refused.
      await click("devpanel");
      check("a press on Oerba's Dev Panel button asked the app, naming the workspace, and opened nothing in the browser", JSON.stringify(desktopAsks) === JSON.stringify([{ owner: "alice", name: "demo" }]) && opened.length === 2, JSON.stringify(desktopAsks));
      check("Oerba's top frame was given the app's key when it loaded", await oerba.webContents.executeJavaScript("window.__key") === desktop.key);
      // Play (0.8.0): a press on Oerba's Play button asks the app for that game's number alone, which the page never gave a title for.
      await click("play");
      check("a press on Oerba's Play button asked the app for the game's number, and nothing else", JSON.stringify(playAsks) === JSON.stringify(["7"]) && desktopAsks.length === 1, JSON.stringify(playAsks));
      await sleep(2200);
      await oerba.webContents.executeJavaScript("window.open('oerba-desktop:play?game=7&key=' + window.__key)");
      await oerba.webContents.executeJavaScript("window.open('oerba-desktop:play?game=7&title=x&key=' + window.__key)");
      await sleep(300);
      check("a Play ask with no press, and one with a title in it, started nothing", playAsks.length === 1, JSON.stringify(playAsks));
      await oerba.webContents.executeJavaScript("window.open('oerba-desktop:dev-panel?key=' + window.__key)");
      await oerba.webContents.executeJavaScript("window.open('oerba-desktop:dev-panel?workspace=..%2Fx&key=' + window.__key)");
      await sleep(300);
      check("an ask with no press, and one not of the shape, were refused", desktopAsks.length === 1 && refusals.has("desktop:gesture") && refusals.has("desktop:refused"), refusals.list.slice(-6).join(" "));
      check("Oerba's page sees the app's name in its User-Agent", /\bOerbaDesktop\/\d+\.\d+\.\d+\b/.test(String(await oerba.webContents.executeJavaScript("navigator.userAgent"))));
      // The Browser tab's links (0.7.0), here where presses reach the window: a press on a link out of its page opens nothing, and
      // the bar holds it by its host, the page staying; a press there opens it in the system browser; a script's, with no press, is
      // held the same; a link of its own dev server is followed in the tab.
      {
        const panelB = h.getPanel();
        if (!panelB) throw new Error("no panel");
        presence.listening = new Map([["alice/demo", [5173]]]);
        await oerba.webContents.executeJavaScript(`location.hash = "#/ws/alice/demo"; 1`);
        await until("Oerba's page in alice/demo's room", () => panelB.here === "alice/demo");
        await presence.toggleDevPanel();
        const page = await until("the Browser tab's page, for its links", () => { const c = panelB.web.contents; return c && !c.isLoading() && /^http:\/\/localhost:\d+\/$/.test(c.getURL()) ? c : null; });
        check("Dev Panel opened on the Browser tab it was left on, and started no simulator", panelB.tab === "browser" && panelB.device === null && panelB.web.target?.remote === 5173);
        const at = page.getURL();
        page.focus();
        await sleep(400);
        const clickIn = async (id: string): Promise<void> => {
          const z = page.getZoomFactor();
          const [cx, cy] = (await page.executeJavaScript(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`)) as [number, number];
          const x = Math.round(cx * z), y = Math.round(cy * z);
          page.sendInputEvent({ type: "mouseMove", x, y });
          page.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
          page.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
          await sleep(500);
        };
        const barB = (panelB as unknown as { bar: WebContentsView | null }).bar?.webContents;
        if (!barB) throw new Error("no bar");
        const held = async (): Promise<string> => String(await barB.executeJavaScript("(() => { const b = document.getElementById('held'); return b.hidden ? '' : b.textContent + '|' + b.title; })()"));
        const o0 = opened.length;
        await clickIn("out");
        await until("the link held in the bar", async () => (await held()) !== "");
        const h1 = await held();
        check("a press on a link out of the Browser tab's page opened nothing, the bar holds it by its host, and the page stayed", opened.length === o0 && h1.startsWith("\u2197 example.invalid|") && h1.includes("https://example.invalid/from-browser") && page.getURL() === at, `${h1} ${opened.slice(o0).join(" ")} ${page.getURL()}`);
        // A press on it at once opens nothing: the bar must have shown it for a second.
        await barB.executeJavaScript("document.getElementById('held').click(); 1");
        await sleep(200);
        check("a press in the bar the moment the link appears opens nothing", opened.length === o0, opened.slice(o0).join(" "));
        await sleep(1000);
        await barB.executeJavaScript("document.getElementById('held').click(); 1");
        await until("the held link opened", () => opened.length > o0);
        await until("the bar let it go", async () => (await held()) === "");
        check("pressed in the bar, the held link opened in the system browser, once", opened.slice(o0).join() === "https://example.invalid/from-browser", opened.slice(o0).join(" "));
        await page.executeJavaScript("location.href = 'https://example.invalid/browser-no-press'; 1").catch(() => undefined);
        await until("the script's link held", async () => (await held()) !== "");
        await sleep(300);
        check("a script's link out of it, with no press, opened nothing, and is held the same", opened.length === o0 + 1 && page.getURL() === at && (await held()).includes("browser-no-press"), opened.slice(o0).join(" "));
        // Swapped for another as the pointer goes to the bar, a press opens neither.
        await sleep(1100);
        await page.executeJavaScript("location.href = 'https://example.invalid/swapped'; 1").catch(() => undefined);
        await barB.executeJavaScript("document.getElementById('held').click(); 1");
        await sleep(400);
        check("a link swapped just before a press in the bar opens nothing, the old or the new", opened.length === o0 + 1, opened.slice(o0).join(" "));
        // A long host is shown by its end.
        await page.executeJavaScript("location.href = 'https://accounts.example.com.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.evil.example/x'; 1").catch(() => undefined);
        await until("the long link held", async () => (await held()).includes("evil.example/x"));
        check("a long host is shown by its end, where its own domain is", (await held()).startsWith("\u2197 \u2026") && (await held()).split("|")[0]!.endsWith("aaa.evil.example"), await held());
        // Its own navigation lets the held link go.
        page.reload();
        // Pressed only once the page has loaded again: a press while it loads finds the old page's link, or none.
        await until("the held link let go on reload, and the page loaded", async () => (await held()) === "" && !page.isLoading());
        check("reloaded, the page's held link is let go", true);
        await clickIn("own");
        await until("its own link followed", () => page.getURL() === `${at}two` && !page.isLoading());
        check("a link of its own dev server is followed in the tab, at the size it was", String(await page.executeJavaScript("innerWidth")) === "390");
        await presence.toggleDevPanel();
        await h.getRelay().stopAll();
        presence.listening = new Map();
      }
    } finally {
      external.open = realOpen;
    }

    // 6. A download is cancelled.
    const dl = refusals.total;
    oerba.webContents.downloadURL(`${h.policy.oerbaOrigin}/file`);
    await until("the download refused", () => refusals.total > dl && refusals.has("download"));
    check("a download was cancelled", true);

    // 7. Last, since it closes every window: Electron's own quitAndInstall, which closes the windows before it quits and quits only
    // once all are closed. The main window must close, not hide, or a restart for an update stops there. Nothing is downloaded
    // in this run, so Electron then says there is nothing to install, and the app stays.
    const gone: string[] = [];
    squirrel.once("error", (e) => { gone.push(String(e.message)); });
    squirrel.quitAndInstall();
    await until("the restart's end", () => gone.length > 0 || h.getWin() === null, 5000).catch(() => undefined);
    await sleep(300);
    check("Electron's restart for an update closed the main window rather than hiding it", h.getWin() === null, h.getWin() === null ? "" : h.getWin()?.isVisible() ? "still visible" : "hidden, and the app still running");
    check("and, with no update downloaded, it said so and quit nothing", gone.some((m) => /no update available/i.test(m)), gone.join("|"));
  } catch (e) {
    console.log(`FAIL ${(e as Error).message}`);
    failed++;
  }
  clearTimeout(watchdog);
  console.log(failed === 0 ? "smoke: all passed" : `smoke: ${failed} failed`);
  h.dropScratch();
  app.exit(failed === 0 ? 0 : 1);
}
