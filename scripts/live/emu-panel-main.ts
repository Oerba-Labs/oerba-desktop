/* A live run of the Android dev panel on this Mac, without Oerba's page: scripts/emu-panel-live.mjs builds and starts it. With the
   app's own code (src/sim/android-run.ts, src/sim/panel.ts, its Android helper and the app's hardening) it makes the emulator ready,
   booting it with no window if it is not running, opens the panel for it, then checks: the picture draws; a click in it is a tap on
   the device and keys typed reach it; the helper's cookie is in the panel's session alone; the preview reaches nothing else; the
   helper stopping by itself takes the preview with it; closing the panel stops the helper and scrcpy's server on the device. With
   EMU_LIVE_EXPOGO=1 it then runs the whole press against a port of this run's own: the port mapped into the emulator, Expo Go put in
   (the carried APK, fetched once into the run's folder and checked) where it is missing or another SDK's, and the address opened in
   it. An emulator this run started is stopped at the end. Prints one line a check. */

import { app, BrowserWindow, session, webContents, type WebContents } from "electron";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { SETUP_URL, SIMBAR_URL, UPDATE_URL } from "../../src/policy/bundled";
import type { NavPolicy } from "../../src/policy/navigation";
import { declareBundledScheme, serveBundled } from "../../src/shell/protocol";
import { installHardening, refusals } from "../../src/shell/hardening";
import { avdId, describeAndroid } from "../../src/sim/android";
import { openOnEmulator, readyEmulator, realAndroid, startedCount, stopStarted } from "../../src/sim/android-run";
import { installAndroid, readSdk, type FetchBytes, type FetchManifest } from "../../src/sim/expogo-get";
import { SIM_PARTITION, SimPanel } from "../../src/sim/panel";

const avd = process.env["EMU_LIVE_AVD"] ?? "";
const out = process.env["EMU_LIVE_OUT"] ?? "";
const expoGo = process.env["EMU_LIVE_EXPOGO"] === "1";
const SAFE = { contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false };
let failed = 0;
const say = (ok: boolean, what: string): void => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let adbPath = "";
let serial = "";
const adb = (...args: string[]): string => execFileSync(adbPath, ["-s", serial, ...args], { encoding: "utf8", timeout: 30_000 });
const resumed = (): string => /(?:topResumedActivity|mResumedActivity)[^\n]*?u0 ([A-Za-z0-9_.]+)\//.exec(adb("shell", "dumpsys", "activity", "activities"))?.[1] ?? "none";
const screen = (name: string): Buffer => { const png = execFileSync(adbPath, ["-s", serial, "exec-out", "screencap", "-p"], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }); writeFileSync(path.join(out, name), png); return png; };
const scrcpyRunning = (): boolean => adb("shell", "ps", "-A", "-o", "ARGS").includes("com.genymobile.scrcpy.Server");
const onScreen = (): string => { adb("shell", "uiautomator", "dump", "/sdcard/oerba-live.xml"); const xml = adb("shell", "cat", "/sdcard/oerba-live.xml"); adb("shell", "rm", "-f", "/sdcard/oerba-live.xml"); return xml; };

app.enableSandbox();
declareBundledScheme();
app.whenReady().then(async () => {
  serveBundled(__dirname);
  mkdirSync(out, { recursive: true });
  const policy: NavPolicy = { oerbaOrigin: "https://app.oerba.dev", setupUrl: SETUP_URL, updateUrl: UPDATE_URL, simbarUrl: SIMBAR_URL, simOrigin: null, browserPorts: [] };
  installHardening(policy);
  const win = new BrowserWindow({ width: 1100, height: 900, show: false, title: "Android dev panel live run", webPreferences: { ...SAFE } });
  // Above the person's other windows without taking their keyboard: a covered window's pages are hidden to Chromium, and send no taps.
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.showInactive();
  const panel = new SimPanel(policy, SAFE, { window: () => win, relayout: () => undefined, choose: () => undefined, changed: () => undefined, refuse: () => null, browse: () => undefined, ports: () => undefined, deviceTab: () => undefined, forwards: () => [], setup: () => undefined, setupSeen: () => undefined, setupGone: () => undefined, stopDrive: () => undefined });
  try {
    await checks(panel, policy);
  } catch (e) {
    say(false, `the run stopped: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  } finally {
    await panel.close();
    say(!panel.emu.alive && policy.simOrigin === null, "closing the panel stopped the helper and forgot its origin");
    if (serial) { await wait(1500); say(!scrcpyRunning(), "and scrcpy's server is no longer running on the device"); }
    const mine = startedCount();
    const stopped = await stopStarted(realAndroid);
    if (mine > 0) say(stopped === mine, `the emulator this run started was stopped (${stopped} of ${mine})`);
    console.log(failed === 0 ? "emu-panel-live: all passed" : `emu-panel-live: ${failed} failed`);
    app.exit(failed === 0 ? 0 : 1);
  }
});

async function shoot(preview: WebContents, name: string): Promise<Buffer | null> {
  for (let i = 0; i < 10; i++) {
    try {
      const png = (await preview.capturePage()).toPNG();
      if (png.length > 0) { writeFileSync(path.join(out, name), png); return png; }
    } catch (e) { if (String(e).includes("display surface not available")) return null; }
    await wait(500);
  }
  return null;
}

async function checks(panel: SimPanel, policy: NavPolicy): Promise<void> {
  const sdk = await realAndroid.sdk();
  say(sdk !== null, `Android's SDK found where Set up a device finds it: ${sdk?.root ?? "nowhere"}`);
  if (!sdk) return;
  adbPath = sdk.adb;
  const t0 = Date.now();
  const ready = await readyEmulator(realAndroid, avd || null);
  if (ready.kind !== "ready") { say(false, `the emulator is not ready: ${describeAndroid(ready.kind === "boot-failed" ? ready : { kind: "failed" }).body}`); return; }
  serial = ready.emulator.serial;
  say(true, `${ready.emulator.name} ${ready.booted ? `booted with no window in ${Math.round((Date.now() - t0) / 1000)} s` : "was running and was used"}, as ${serial}`);
  // Started by this run, it draws on the Mac's GPU, not the CPU's SwiftShader (0.10.1); one already running was started with whatever.
  const gles = (adb("shell", "dumpsys", "SurfaceFlinger").match(/^GLES: .*$/m)?.[0] ?? "").slice(0, 160);
  if (ready.booted) say(gles !== "" && !/SwiftShader/i.test(gles) && /OpenGL ES 3\.[1-9]/.test(gles), `it draws on the Mac's GPU, OpenGL ES 3.1 or later: ${gles}`);
  else console.log(`note it was running already, so how it draws is as it was started: ${gles}`);
  adb("shell", "input", "keyevent", "KEYCODE_HOME");
  await wait(1500);

  const id = avdId(ready.emulator.avd)!;
  const t1 = Date.now();
  await panel.show(id, ready.emulator.name, null, serial);
  const running = panel.emu.running;
  say(running !== null && running.serial === serial, `the helper started for ${serial} in ${Date.now() - t1} ms, on ${running?.origin ?? `nothing (the bar says: ${panel.status.status})`}`);
  if (!running) return;
  let preview: WebContents | undefined;
  for (let i = 0; i < 100 && !preview; i++) { preview = webContents.getAllWebContents().find((w) => w.getURL().startsWith(running.origin)); if (!preview) await wait(100); }
  say(preview !== undefined, "the preview loaded the helper's page");
  if (!preview) return;
  const p = preview;
  for (let i = 0; i < 100 && (p.isLoading() || p.getURL().includes("token=")); i++) await wait(100);
  say(!p.getURL().includes("token="), "the token is not left in the preview's address");
  // The picture: a canvas the size of the device's screen, drawn once frames arrive.
  let rect: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 60; i++) {
    rect = (await p.executeJavaScript(`(() => { const c = document.querySelector("canvas"); if (!c) return [0,0,0,0]; const r = c.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`)) as typeof rect;
    if (rect[2] > 100 && rect[3] > 100) break;
    await wait(250);
  }
  say(rect[2] > 100 && rect[3] > 100, `the page drew the device's screen, ${Math.round(rect[2])} by ${Math.round(rect[3])}`);
  await wait(3000);
  const shot1 = await shoot(p, "panel-1.png");
  if (shot1 === null) console.log("note the Mac's screen is locked or the window is on no display: the panel's own picture is skipped");
  else say(shot1.length > 1000, "the preview drew, panel-1.png");
  say(scrcpyRunning(), "scrcpy's server runs on the device while the panel shows it");
  const scrcpyArgs = adb("shell", "ps", "-A", "-o", "ARGS").split("\n").find((l) => l.includes("com.genymobile.scrcpy.Server")) ?? "";
  say(/\bmax_fps=60\b/.test(scrcpyArgs), `  asked for 60 frames a second (${scrcpyArgs.match(/max_fps=\S+/)?.[0] ?? "no max_fps"})`);
  const visible = (await p.executeJavaScript("document.visibilityState")) as string;
  if (visible === "hidden") console.log("note the page is hidden, so taps and keys are skipped: run this again with the screen unlocked");
  else {
    // A click on the home screen's Phone icon (a fraction of the device's own screen, where the launcher puts it on this phone).
    const click = async (fx: number, fy: number): Promise<void> => {
      const x = Math.round(rect[0] + rect[2] * fx), y = Math.round(rect[1] + rect[3] * fy);
      p.sendInputEvent({ type: "mouseMove", x, y });
      p.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      await wait(80);
      p.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
      await wait(2500);
    };
    const before = resumed();
    screen("device-1.png");
    await click(0.145, 0.834);
    const after = resumed();
    screen("device-2.png");
    say(after !== before && /dialer/.test(after), `a click on the Phone icon in the panel opened it on the device (${before} -> ${after}), device-2.png`);
    // Keys: the dial pad opened by adb, then digits typed into the panel's page.
    adb("shell", "am", "start", "-a", "android.intent.action.DIAL");
    await wait(2500);
    await click(0.5, 0.12);
    p.focus();
    // What the page's own listeners see, said if the digits do not arrive.
    await p.executeJavaScript(`window.__keys = []; window.addEventListener("keydown", (e) => window.__keys.push([e.key, e.code, document.activeElement && (document.activeElement.getAttribute("aria-label") || document.activeElement.tagName)].join(" ")), true); 0`);
    for (const ch of ["4", "2", "7"]) {
      p.sendInputEvent({ type: "keyDown", keyCode: ch });
      p.sendInputEvent({ type: "char", keyCode: ch });
      p.sendInputEvent({ type: "keyUp", keyCode: ch });
      await wait(400);
    }
    await wait(2000);
    screen("device-3.png");
    const xml = onScreen();
    const typed = /text="[^"]*4[^"]*2[^"]*7[^"]*"/.test(xml);
    if (!typed) console.log(`note the page saw these keys: ${((await p.executeJavaScript("window.__keys")) as string[]).join(" | ") || "none"}; it had the focus: ${String(await p.executeJavaScript("document.hasFocus()"))}`);
    say(typed, "keys typed in the panel reached the device: 427 is on the dial pad, device-3.png");
    adb("shell", "input", "keyevent", "KEYCODE_HOME");
  }
  const jar = await session.fromPartition(SIM_PARTITION).cookies.get({});
  const main = await session.defaultSession.cookies.get({});
  say(jar.some((c) => c.name === "oerba_emu" && c.httpOnly), "the helper's cookie is in the panel's session, HttpOnly");
  say(!main.some((c) => c.name === "oerba_emu"), "and not in the default session");
  console.log(`note refused before the isolation checks: ${refusals.list.filter((x) => x.startsWith("panel-request:") || x.startsWith("emu-front:")).join(" ") || "nothing"}`);
  // The preview reaches the helper alone: a request from its page to another port on this Mac is refused before it is sent.
  let hits = 0;
  const other = http.createServer((_q, r) => { hits++; r.end("x"); });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const otherPort = (other.address() as { port: number }).port;
  const sent = (await p.executeJavaScript(`fetch("http://127.0.0.1:${otherPort}/", { mode: "no-cors" }).then(() => "through", () => "refused")`)) as string;
  other.close();
  say(sent === "refused" && hits === 0, `a request from the preview to another port was refused and never arrived (${sent}, ${hits})`);
  // And what the helper refuses, asked from its own page: serve-emu's install, and another device.
  const asked = (await p.executeJavaScript(`Promise.all([fetch("/vendor/serve-emu/api/apps/install", { method: "POST" }).then((r) => r.status), fetch("/vendor/serve-emu/api/foreground?device=emulator-5600").then((r) => r.status)]).then((s) => s.join(" "))`)) as string;
  say(asked === "403 403", `from its own page, installing an app and asking another device are refused (${asked})`);
  const before = refusals.total;
  await p.executeJavaScript("location.href = 'https://example.com/'; 1").catch(() => undefined);
  await wait(1000);
  say(p.getURL().startsWith(running.origin) && refusals.total > before, "the preview cannot be sent to another site");

  // The helper stopping by itself: the process listening on its port, once seen to be this run's own utility process, is killed,
  // and the panel must drop the preview and forget the origin it allowed.
  const pid = Number(execFileSync("/usr/sbin/lsof", ["-t", `-iTCP:${running.port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n")[0]);
  const parent = Number(execFileSync("/bin/ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim());
  if (!(pid > 0) || parent !== process.pid) { say(false, `the process on ${running.port} is not this run's own (${pid}, parent ${parent})`); return; }
  process.kill(pid, "SIGKILL");
  for (let i = 0; i < 100 && (panel.emu.alive || !p.isDestroyed()); i++) await wait(100);
  say(!panel.emu.alive && p.isDestroyed(), "when the helper stopped by itself, the panel dropped its preview");
  say(policy.simOrigin === null, "and forgot the origin it allowed");

  if (!expoGo) { console.log("note Expo Go's press is skipped: EMU_LIVE_EXPOGO=1 runs it (it fetches the carried APK, 224 MB, once)"); return; }
  // The whole press, against a port of this run's own standing in for the forward: no Metro answers it, so Expo Go opens and says it
  // could not reach the project, which is the press done.
  const forward = http.createServer((_q, r) => { r.statusCode = 404; r.end(); });
  await new Promise<void>((r) => forward.listen(0, "127.0.0.1", r));
  const port = (forward.address() as { port: number }).port;
  const fetchBytes: FetchBytes = (url, init) => fetch(url, init) as unknown as ReturnType<FetchBytes>;
  const fetchManifest: FetchManifest = (url, init) => fetch(url, init) as unknown as ReturnType<FetchManifest>;
  const said: string[] = [];
  const t2 = Date.now();
  const outcome = await openOnEmulator(port, realAndroid, {
    avd: ready.emulator.avd,
    expo: { sdk: async (q) => (await readSdk(q, fetchManifest, "android")) ?? 58, install: (s, a, b, progress) => installAndroid(s, a, b, { dir: path.join(out, "expo-go"), fetchFn: fetchBytes, run: realAndroid.run }, progress) },
    said: (t) => { if (!/Downloading/.test(t) || said.length === 0 || !/Downloading/.test(said.at(-1) ?? "")) said.push(t); },
  });
  forward.close();
  console.log(`note the press said: ${said.join(" / ") || "nothing"}`);
  say(outcome.kind === "opened", `the press opened exp://127.0.0.1:${port} in Expo Go in ${Math.round((Date.now() - t2) / 1000)} s (${outcome.kind}${outcome.kind === "opened" && outcome.put ? `, Expo Go ${outcome.put} put in` : ""})`);
  await wait(4000);
  screen("device-4.png");
  say(resumed() === "host.exp.exponent", `Expo Go is in front on the device, device-4.png`);
  say(adb("reverse", "--list").includes(`tcp:${port} tcp:${port}`), "the emulator's own port is mapped to the forward's");
  adb("reverse", "--remove", `tcp:${port}`);
  adb("shell", "input", "keyevent", "KEYCODE_HOME");
}
