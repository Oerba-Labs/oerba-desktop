import { test } from "node:test";
import assert from "node:assert/strict";
import { browserFrame, browserPartition, browserRequestAllowed, defaultWebPort, devtoolsOwnRequest, fenceRules, isForwardPage, MIN_ZOOM, NOWHERE, SIZES, webLabel, webPorts, type Size } from "../src/sim/browse";
import { navigationAllowed, type NavPolicy } from "../src/policy/navigation";

const column = { x: 760, y: 68, width: 440, height: 700 };

test("each size lays the page out at its own width in CSS pixels, drawn as large as fits and no larger than life", () => {
  for (const size of ["phone", "tablet", "desktop"] as Size[]) {
    for (const col of [column, { x: 320, y: 68, width: 320, height: 412 }, { x: 0, y: 68, width: 2000, height: 1400 }]) {
      const f = browserFrame(size, col);
      assert.ok(f.zoom >= MIN_ZOOM && f.zoom <= 1, `${size} ${f.zoom}`);
      // The page's width in CSS pixels, the drawn width over the zoom, rounds to the size's own.
      assert.equal(Math.round(f.width / f.zoom), SIZES[size].width, `${size} at ${col.width}: ${f.width} / ${f.zoom}`);
      assert.ok(f.x >= col.x && f.x + f.width <= col.x + col.width && f.y === col.y && f.height <= col.height, JSON.stringify(f));
    }
  }
  const phone = browserFrame("phone", column);
  assert.ok(phone.height <= 700 && phone.width < 440, JSON.stringify(phone));
  assert.equal(phone.x, column.x + Math.floor((440 - phone.width) / 2));   // centred across
  const desk = browserFrame("desktop", column);
  assert.equal(desk.width, 440);
  assert.equal(desk.height, 700);   // a desktop's page takes the column's height, and scrolls down as it would
  const big = browserFrame("phone", { x: 0, y: 0, width: 2000, height: 2000 });
  assert.equal(big.zoom, 1);
  assert.equal(big.width, 390);
  assert.equal(big.height, 844);
  assert.deepEqual(browserFrame("tablet", { x: 5, y: 6, width: 0, height: 500 }), { x: 5, y: 6, width: 0, height: 0, zoom: 1 });
});

test("Fill lays the page out at the column's own size, at life size, however wide the column is dragged", () => {
  for (const col of [column, { x: 320, y: 68, width: 320, height: 412 }, { x: 0, y: 68, width: 2000, height: 1400 }]) {
    assert.deepEqual(browserFrame("fill", col), { ...col, zoom: 1 });
  }
  assert.deepEqual(browserFrame("fill", { x: 5, y: 6, width: 0, height: 500 }), { x: 5, y: 6, width: 0, height: 0, zoom: 1 });
});

test("the Browser tab's page may be a page of its workspace's own forwards and nothing else", () => {
  const ports = [5173, 8000];
  for (const ok of ["http://localhost:5173/", "http://localhost:5173/a/b?c=1#d", "http://127.0.0.1:8000/", "http://[::1]:5173/x"]) assert.equal(isForwardPage(ok, ports), true, ok);
  for (const bad of [
    "http://localhost:3000/", "https://localhost:5173/", "ws://localhost:5173/", "http://user:pw@localhost:5173/", "http://localhost.evil.example:5173/",
    "http://10.0.0.129:5173/", "http://app.oerba.dev:5173/", "http://localhost/", "http://localhost:80/", "file:///etc/hosts", "data:text/html,hi",
    "javascript:alert(1)", "about:blank", "oerba-app://app/simbar/simbar.html", "not a url", "",
  ]) assert.equal(isForwardPage(bad, ports), false, bad);
  assert.equal(isForwardPage("http://localhost:5173/", []), false);
});

test("its requests may reach its workspace's own forwards over http and ws, a blob of them, or a data: URL, and nothing else", () => {
  const ports = [5173, 8000];
  for (const ok of ["http://localhost:5173/src/main.ts", "ws://localhost:5173/", "http://127.0.0.1:8000/api", "ws://[::1]:8000/hmr", "blob:http://localhost:5173/0a1b", "data:image/png;base64,AA"]) {
    assert.equal(browserRequestAllowed(ok, ports), true, ok);
  }
  for (const bad of [
    "http://localhost:3200/", "http://127.0.0.1:1/", "https://fonts.googleapis.com/css", "https://app.oerba.dev/api/now", "http://100.64.0.1:5173/",
    "http://10.0.0.129:8000/", "wss://localhost:5173/", "https://localhost:5173/", "http://user@localhost:5173/", "blob:https://evil.example/0a1b",
    "blob:http://localhost:3000/0a1b", "file:///etc/hosts", "ftp://localhost:5173/", "devtools://devtools/bundled/devtools_app.html", "not a url",
  ]) assert.equal(browserRequestAllowed(bad, ports), false, bad);
  assert.equal(browserRequestAllowed("http://localhost:5173/", []), false);
});

test("DevTools' own frontend is let through, and never a page's ask for it", () => {
  assert.equal(devtoolsOwnRequest("devtools://devtools/bundled/devtools_app.html?remoteBase=x", false), true);
  assert.equal(devtoolsOwnRequest("devtools://devtools/bundled/devtools_app.html", true), false);
  for (const bad of ["devtools://other/x", "devtools://devtools/../x", "https://chrome-devtools-frontend.appspot.com/x", "http://localhost:5173/"]) assert.equal(devtoolsOwnRequest(bad, false), false, bad);
});

test("a workspace's session sends what is not a request of its page's nowhere, but to its own forwards, loopback included", () => {
  assert.deepEqual(fenceRules([5173, 8000]), { mode: "fixed_servers", proxyRules: NOWHERE, proxyBypassRules: "<-loopback>,localhost:5173,127.0.0.1:5173,[::1]:5173,localhost:8000,127.0.0.1:8000,[::1]:8000" });
  assert.deepEqual(fenceRules([]), { mode: "fixed_servers", proxyRules: "127.0.0.1:1", proxyBypassRules: "<-loopback>" });
  assert.equal(fenceRules([0, 70000, 1.5, 3000]).proxyBypassRules, "<-loopback>,localhost:3000,127.0.0.1:3000,[::1]:3000");
});

test("the navigation policy holds the Browser tab, and its frames, to the shown workspace's forwards", () => {
  const policy: NavPolicy = { oerbaOrigin: "https://app.oerba.dev", setupUrl: "oerba-app://app/setup/setup.html", updateUrl: "oerba-app://app/update/update.html", simbarUrl: "oerba-app://app/simbar/simbar.html", simOrigin: null, browserPorts: [5173] };
  assert.equal(navigationAllowed("http://localhost:5173/", true, "browser", policy), true);
  assert.equal(navigationAllowed("http://localhost:5173/iframe.html", false, "browser", policy), true);
  for (const bad of ["https://app.oerba.dev/", "https://x.oerba.dev/", "http://localhost:3000/", "https://example.com/"]) {
    assert.equal(navigationAllowed(bad, true, "browser", policy), false, bad);
    assert.equal(navigationAllowed(bad, false, "browser", policy), false, bad);
  }
  // No other view may show a forward's page, and the Browser tab nothing once its page has gone.
  for (const role of ["oerba", "setup", "update", "simbar", "simulator", "other"] as const) assert.equal(navigationAllowed("http://localhost:5173/", true, role, policy), false, role);
  assert.equal(navigationAllowed("http://localhost:5173/", true, "browser", { ...policy, browserPorts: [] }), false);
});

test("the ports offered put web servers first, Metro's last, and say the usual ones where On-Demand has not", () => {
  assert.deepEqual(webPorts([8081, 4000, 5173, 3000]), [3000, 5173, 4000, 8081]);
  assert.deepEqual(webPorts([19006, 8081, 19000]), [19006, 8081, 19000]);
  assert.deepEqual(webPorts([]), []);
  assert.deepEqual(webPorts(null), [3000, 5173, 8000, 8080, 8081]);
  assert.deepEqual(webPorts([5173, 5173]), [5173]);
});

test("the port opened on its own: the last shown while offered, else the first listening, and nothing guessed", () => {
  assert.equal(defaultWebPort([3000, 5173], true, 5173), 5173);
  assert.equal(defaultWebPort([3000], true, 5173), 3000);
  assert.equal(defaultWebPort([3000, 5173], true, undefined), 3000);
  assert.equal(defaultWebPort([], true, undefined), null);
  assert.equal(defaultWebPort([3000, 5173, 8000, 8080, 8081], false, undefined), null);
  assert.equal(defaultWebPort([3000, 5173, 8000, 8080, 8081], false, 8000), 8000);
});

test("each workspace's pages are kept in a session of its own, in memory, named by its strict key", () => {
  assert.equal(browserPartition("Alice", "Demo"), "oerba-browser:alice/demo");
  assert.notEqual(browserPartition("alice", "demo"), browserPartition("alice", "other"));
  assert.ok(!browserPartition("alice", "demo")!.startsWith("persist:"));
  for (const [o, n] of [["alice", "a.b"], ["alice/x", "demo"], ["", "demo"], ["alice", "demo--x"], ["persist:alice", "demo"]]) assert.equal(browserPartition(o!, n!), null, `${o}/${n}`);
  assert.equal(webLabel("demo", 5173), "demo · 5173");
});
