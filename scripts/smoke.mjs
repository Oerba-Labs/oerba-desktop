// The Electron smoke run: two stand-in servers on loopback, the app launched against them with --selftest, and the app's own
// main process asserts (src/selftest.ts) and exits with the status this script returns. Needs the Electron binary
// (node node_modules/electron/install.js) and a desktop session.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const electron = createRequire(import.meta.url)("electron");

let open = false;
const base = { owners: ["x"], machines: { m1: { state: { workspaces: [{ name: "demo", owner: "alice", status: "running" }, { name: "other", owner: "bob", status: "running" }] } } }, events: [] };
let nowBody = { ...base, needs_you: [{ machine: "m1", text: "first thing waits" }] };
const second = { ...base, needs_you: [{ machine: "m1", text: "first thing waits" }, { machine: "m1", text: "second thing waits" }],
  machines: { m1: { state: { workspaces: [{ name: "demo", owner: "alice", status: "failed" }] } } },
  events: [{ id: 6, kind: "deploy", subject: "app", summary: "deployed", failed: false }, { id: 5, kind: "deploy", subject: "app", summary: "tests failed", failed: true }, { id: 4, kind: "deploy", subject: "app", summary: "older console, no flag" }] };
const page = (title) => `<!doctype html><title>${title}</title><p>${title}</p>`;

const oerba = createServer((req, res) => {
  if (req.method === "POST" && req.url === "/__open") { open = true; res.writeHead(204).end(); return; }
  if (req.method === "POST" && req.url === "/__now") { nowBody = second; res.writeHead(204).end(); return; }
  // The second answer again, with alice's workspace running: what waits and the deploys are the same, so nothing new is notified.
  if (req.method === "POST" && req.url === "/__now/running") { nowBody = { ...second, machines: base.machines }; res.writeHead(204).end(); return; }
  // The same with alice's workspace stopped and bob's running: the dev panel in alice's room closes (0.10.1).
  if (req.method === "POST" && req.url === "/__now/stopped") { nowBody = { ...second, machines: { m1: { state: { workspaces: [{ name: "demo", owner: "alice", status: "stopped" }, { name: "other", owner: "bob", status: "running" }] } } } }; res.writeHead(204).end(); return; }
  if (req.url === "/api/now") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(nowBody)); return; }
  if (req.url === "/api/who") {
    if (!open) { res.writeHead(503).end("not shared yet"); return; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ known: true, handle: "alice", person: "nobody", may_act: false, github: "" }));
    return;
  }
  if (req.url === "/gate") {
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>gate</title>
<p><a id="blank" target="_blank" href="https://example.invalid/click-blank">new window</a></p>
<p><a id="same" href="https://example.invalid/click-same">same frame</a></p>
<p><button id="devpanel" type="button">Dev Panel</button> <button id="play" type="button">Play</button></p>
<iframe src="/sub" width="200" height="60"></iframe>
<script>document.addEventListener("keydown", (e) => { if (e.metaKey && e.key === "k") window.__k = (window.__k || 0) + 1; });
window.addEventListener("oerba-desktop", (e) => { window.__key = e.detail.key; });
document.getElementById("devpanel").addEventListener("click", () => window.open("oerba-desktop:dev-panel?workspace=alice%2Fdemo&key=" + window.__key));
document.getElementById("play").addEventListener("click", () => window.open("oerba-desktop:play?game=7&key=" + window.__key));</script>`);
    return;
  }
  if (req.url === "/sub") {
    // A workspace door running somebody's code: it tries to open the browser, and to send the page above it away.
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><script>
document.addEventListener("keydown", (e) => { if (e.metaKey && e.key === "k") window.__k = (window.__k || 0) + 1; });
for (let i = 0; i < 3; i++) {
  setTimeout(() => { try { window.open("https://example.invalid/sub-open"); } catch {} try { top.focus(); window.open("oerba-desktop:dev-panel?workspace=alice%2Fdemo&key=0123456789abcdef0123456789abcdef"); } catch {} try { window.top.location = "https://example.invalid/sub-top"; } catch {} }, 100 * i);
}</script>sub`);
    return;
  }
  if (req.url === "/file") { res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=x.bin" }).end("x"); return; }
  res.writeHead(200, { "content-type": "text/html" }).end(page("stand-in Oerba"));
});
const stranger = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(page("a stranger")));

// A stand-in for On-Demand, for the localhost relay: it says what it was asked. A workspace's port 5173 is a web dev server's, for
// the dev panel's Browser tab: a page with a link out, a link of its own, a frame of its own and one from elsewhere, and a download;
// and a source map of its own, which says how often DevTools fetched it.
const webPage = `<!doctype html><title>web</title>
<p><a id="out" href="https://example.invalid/from-browser">out</a> <a id="own" href="/two">own</a></p>
<iframe id="mine" src="/frame" width="120" height="40"></iframe>
<iframe id="theirs" src="https://example.invalid/frame" width="120" height="40"></iframe>`;
let mapsSeen = 0;
const upstream = createServer((req, res) => {
  if (String(req.headers.host).startsWith("5173--")) {
    const path = req.url.split("?")[0];
    if (path === "/file") { res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=x.bin" }).end("x"); return; }
    if (path === "/frame") { res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><p>frame</p>"); return; }
    if (path === "/own.js.map") { mapsSeen++; res.writeHead(200, { "content-type": "application/json" }).end('{"version":3,"sources":[],"names":[],"mappings":""}'); return; }
    if (path === "/maps-seen") { res.writeHead(200, { "content-type": "text/plain" }).end(String(mapsSeen)); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(webPage);
    return;
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ host: req.headers.host, url: req.url.split("?")[0], headers: req.headers }));
});

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const [a, b, u] = [await listen(oerba), await listen(stranger), await listen(upstream)];

// Chromium's throttling of a hidden or covered window is turned off for the run: the self-test's window is shown behind whatever the
// person is working in, and with the throttling on, a page there ran its timers and its resize late enough that the Expand check
// ("the page across the window") and the theme's pacing failed on 6 Dec in three runs of four, on main as on the branch, and passed
// every time with these two. What the run gives up is only the proof that the app behaves while Chromium throttles it, which none of
// its checks is about. And the run may take three minutes: on a Mac busy with other builds it went past two.
const child = spawn(electron, ["--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", ".", "--selftest", `--oerba-origin=http://127.0.0.1:${a}`, `--other-origin=http://127.0.0.1:${b}`, "--poll-ms=300", "--present-ms=400", `--relay-upstream=http://127.0.0.1:${u}`], { stdio: "inherit" });
const killer = setTimeout(() => { console.log("smoke: killed after 180 s"); child.kill("SIGKILL"); }, 180_000);
child.on("exit", (code) => {
  clearTimeout(killer);
  oerba.close(); stranger.close(); upstream.close();
  process.exit(code ?? 1);
});
