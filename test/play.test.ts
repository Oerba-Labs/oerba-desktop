import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  findMoonlight, fromRow, gamesRowOf, isPaired, moonlightArgs, play, PlayPace, playEventJs, PLAY_WORDS, realRun, realSpawn, usableTitle,
  MOONLIGHT_BUNDLE, type Finder, type GamesRow, type PlayDeps, type Run,
} from "../src/play/play";

const UUID = "72717268-C163-9C2B-741C-B9D3369DCA6E";
const tmp = (): string => mkdtempSync(path.join(tmpdir(), "play-test-"));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean): Promise<void> => { for (let i = 0; i < 100 && !f(); i++) await sleep(50); };

const row = (over: Partial<GamesRow> = {}): GamesRow => ({ state: "awake", uuid: UUID, apps: [{ id: 7, title: "Desktop" }, { id: 12, title: "Halo \"MCC\" 'x'" }], ...over });
const now = (games: unknown, extra: Record<string, unknown> = {}): unknown => ({ machines: { adventure: { state: {} }, box: { state: { games } }, ...extra } });

test("the one machine whose state carries games is its row; none or two is no row", () => {
  assert.deepEqual(gamesRowOf(now({ state: "awake", uuid: UUID, apps: [{ id: 3, title: "A" }, { id: "x", title: "B" }, { id: 4 }] })), { state: "awake", uuid: UUID, apps: [{ id: 3, title: "A" }] });
  assert.equal(gamesRowOf({ machines: { a: { state: {} } } }), null);
  assert.equal(gamesRowOf(now({ state: "awake" }, { other: { state: { games: { state: "awake" } } } })), null);
  for (const odd of [null, 3, "x", [], { machines: [] }]) assert.equal(gamesRowOf(odd), null);
});

test("a title is usable as plain text only, and a refused one is not cleaned into another", () => {
  for (const t of ["Desktop", "Halo \"MCC\"", "--4K", "quit", "日本語のゲーム", "a b  c"]) assert.equal(usableTitle(t), true, t);
  for (const t of ["", "   ", "a\nb", "a\u0000b", "a‮b", "x".repeat(201), "a b", "\ud800", null, 5]) assert.equal(usableTitle(t), false, String(t));
});

test("the row alone decides asleep and unknown", () => {
  assert.deepEqual(fromRow(row(), "7"), { uuid: UUID, title: "Desktop" });
  assert.deepEqual(fromRow(row({ state: "playing" }), "12"), { uuid: UUID, title: "Halo \"MCC\" 'x'" });
  for (const state of ["asleep", "refused", "error", "no-apollo", "", "waking"]) assert.deepEqual(fromRow(row({ state }), "7"), { word: "asleep" }, state);
  assert.deepEqual(fromRow(row(), "8"), { word: "unknown" }, "an id not in apps");
  assert.deepEqual(fromRow(row({ uuid: null }), "7"), { word: "unknown" });
  assert.deepEqual(fromRow(row({ uuid: "{" + UUID + "}" }), "7"), { word: "unknown" });
  assert.deepEqual(fromRow(row({ uuid: UUID + "0" }), "7"), { word: "unknown" });
  assert.deepEqual(fromRow(row({ apps: [{ id: 7, title: "a\nb" }] }), "7"), { word: "unplayable" });
  assert.deepEqual(fromRow(row({ apps: [{ id: 7, title: "" }] }), "7"), { word: "unplayable" });
  for (const t of ["-reverse", "-qmljsdebugger=port:1,block", "--4K", "-v", "-"]) assert.deepEqual(fromRow(row({ apps: [{ id: 7, title: t }] }), "7"), { word: "unplayable" }, t);
  for (const t of ["Half-Life", " -x", " --4K"]) assert.deepEqual(fromRow(row({ apps: [{ id: 7, title: t }] }), "7"), { uuid: UUID, title: t }, t);
  assert.deepEqual(fromRow(row({ state: "asleep", apps: [{ id: 7, title: "-v" }] }), "7"), { word: "asleep" }, "asleep first");
  assert.deepEqual(fromRow(row({ uuid: null, apps: [{ id: 7, title: "-v" }] }), "7"), { word: "unknown" }, "no uuid is unknown first");
  assert.deepEqual(fromRow(null, "7"), { word: "unknown" });
  assert.deepEqual(fromRow(row(), "x"), { word: "unknown" });
  assert.deepEqual(fromRow(row({ state: "asleep", uuid: null }), "7"), { word: "asleep" }, "asleep is said before the rest");
});

test("the arguments: stream, then --, then the uuid and the title, each one element whatever the title holds", () => {
  for (const t of ["Two Words", "say \"hi\"", "it's", "-v", "--4K", "-- x", "quit", "list", "stream", "日本語 ゲーム", "a;b|c$(d)`e`", "*", "~", "$HOME"]) {
    assert.deepEqual(moonlightArgs(UUID, t), ["stream", "--", UUID, t], t);
  }
});

const finderIn = (home: string, ids: Record<string, string | null>): Finder => ({
  dirs: [path.join(home, "A"), path.join(home, "B")],
  bundleId: async (plist) => ids[path.dirname(path.dirname(plist))] ?? null,
  isFile: (f) => existsSync(f) && lstatSync(f).isFile(),
});

test("Moonlight is found in /Applications or ~/Applications by its bundle identifier, with its program a regular file", async () => {
  const home = tmp();
  try {
    for (const d of ["A", "B"]) mkdirSync(path.join(home, d, "Moonlight.app", "Contents", "MacOS"), { recursive: true });
    const a = path.join(home, "A", "Moonlight.app"), b = path.join(home, "B", "Moonlight.app");
    writeFileSync(path.join(b, "Contents", "MacOS", "Moonlight"), "x");
    assert.equal(await findMoonlight(finderIn(home, { [b]: MOONLIGHT_BUNDLE })), path.join(b, "Contents", "MacOS", "Moonlight"), "the second folder");
    assert.equal(await findMoonlight(finderIn(home, { [a]: MOONLIGHT_BUNDLE })), null, "no program there");
    assert.equal(await findMoonlight(finderIn(home, { [b]: "com.example.Other" })), null, "another bundle called Moonlight.app");
    assert.equal(await findMoonlight(finderIn(home, { [b]: null })), null, "no identifier");
    writeFileSync(path.join(a, "Contents", "MacOS", "real"), "x");
    symlinkSync(path.join(a, "Contents", "MacOS", "real"), path.join(a, "Contents", "MacOS", "Moonlight"));
    assert.equal(await findMoonlight(finderIn(home, { [a]: MOONLIGHT_BUNDLE })), null, "a link is not a regular file");
    assert.equal(await findMoonlight(finderIn(home, { [a]: MOONLIGHT_BUNDLE, [b]: MOONLIGHT_BUNDLE })), path.join(b, "Contents", "MacOS", "Moonlight"), "the first that holds");
    mkdirSync(path.join(home, "A2", "Moonlight.app", "Contents", "MacOS", "Moonlight"), { recursive: true });
    assert.equal(await findMoonlight({ ...finderIn(home, { [path.join(home, "A2", "Moonlight.app")]: MOONLIGHT_BUNDLE }), dirs: [path.join(home, "A2")] }), null, "a directory is not a file");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

/** A stand-in for /usr/bin/defaults: a program that answers `read <domain> <key>` from a table, and records every call. */
function fakeDefaults(dir: string, table: Record<string, string>, fail = false): { file: string; calls: () => string[][] } {
  const file = path.join(dir, "defaults"), log = path.join(dir, "defaults.log");
  writeFileSync(file, `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const table = ${JSON.stringify(table)};
const [verb, domain, key] = process.argv.slice(2);
if (${fail} || verb !== "read" || process.argv.length !== 5 || !(key in table)) { console.error("no"); process.exit(1); }
console.log(table[key]);
`);
  chmodSync(file, 0o755);
  return { file, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : []) };
}
const CERT = "{length = 1038, bytes = 0x2d2d2d2d2d424547 ... 2d2d2d0a}";

test("paired: a host of the uuid with a certificate, case aside; read key by key, never the whole domain", async () => {
  const dir = tmp();
  try {
    const t = { "hosts.size": "2", "hosts.1.uuid": "11111111-1111-1111-1111-111111111111", "hosts.1.srvcert": CERT, "hosts.2.uuid": UUID.toLowerCase(), "hosts.2.srvcert": CERT };
    const d = fakeDefaults(dir, t);
    assert.equal(await isPaired(realRun, UUID, d.file), true, "a lower-case host, an upper-case ask");
    assert.equal(await isPaired(realRun, UUID.toLowerCase(), d.file), true);
    for (const c of d.calls()) {
      assert.equal(c.length, 3);
      assert.equal(c[0], "read");
      assert.equal(c[1], "com.moonlight-stream.Moonlight");
      assert.match(c[2]!, /^hosts\.(size|\d+\.(uuid|srvcert))$/, "only these keys");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("not paired: no host of the uuid, an empty or missing certificate, nothing in the list, a failing defaults", async () => {
  const dir = tmp();
  try {
    const other = { "hosts.size": "1", "hosts.1.uuid": "11111111-1111-1111-1111-111111111111", "hosts.1.srvcert": CERT };
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, other).file), false, "another host");
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, { "hosts.size": "1", "hosts.1.uuid": UUID, "hosts.1.srvcert": "{length = 0, bytes = 0x}" }).file), false, "an empty certificate");
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, { "hosts.size": "1", "hosts.1.uuid": UUID, "hosts.1.srvcert": "" }).file), false, "a blank one");
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, { "hosts.size": "1", "hosts.1.uuid": UUID }).file), false, "none");
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, { "hosts.size": "0" }).file), false, "no hosts");
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, { "hosts.size": "x" }).file), false, "a size that is not a number");
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, { "hosts.size": "1", "hosts.1.uuid": UUID, "hosts.1.srvcert": CERT }, true).file), false, "defaults failing");
    assert.equal(await isPaired(realRun, UUID, path.join(dir, "absent")), false, "no defaults at all");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a list longer than sixteen is read to sixteen, and a host past them is not looked at", async () => {
  const dir = tmp();
  try {
    const t: Record<string, string> = { "hosts.size": "40" };
    for (let i = 1; i <= 40; i++) { t[`hosts.${i}.uuid`] = i === 17 ? UUID : "11111111-1111-1111-1111-111111111111"; t[`hosts.${i}.srvcert`] = CERT; }
    const d = fakeDefaults(dir, t);
    assert.equal(await isPaired(realRun, UUID, d.file), false);
    assert.equal(d.calls().length, 1 + 16, "the size, and sixteen uuids (no certificate, no host matched)");
    t["hosts.16.uuid"] = UUID;
    assert.equal(await isPaired(realRun, UUID, fakeDefaults(dir, t).file), true, "the sixteenth is read");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the pace: one start in ten seconds, the second refused and the next after it let go", () => {
  const p = new PlayPace(10_000);
  assert.equal(p.take(1000), true);
  assert.equal(p.take(1001), false);
  assert.equal(p.take(10_999), false);
  assert.equal(p.take(11_000), true);
  assert.equal(p.take(11_500), false);
  assert.equal(p.take(5000), true, "a clock that went back lets the next one go");
});

test("a real spawn: each title arrives as exactly one argument, no shell, and the stand-in runs on its own", async () => {
  const dir = tmp();
  try {
    const out = path.join(dir, "argv.json");
    const prog = path.join(dir, "Moonlight");
    writeFileSync(prog, `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(out)} + ".tmp", JSON.stringify(process.argv.slice(2)));\nrequire("node:fs").renameSync(${JSON.stringify(out)} + ".tmp", ${JSON.stringify(out)});\n`);
    chmodSync(prog, 0o755);
    const titles = ["Two Words", "say \"hi\"", "it's", "-v", "--4K", "quit", "list", "stream", "日本語 ゲーム", "a;touch " + path.join(dir, "pwned") + ";b", "$(touch " + path.join(dir, "pwned") + ")", "`touch " + path.join(dir, "pwned") + "`", "*", "  padded  "];
    for (const t of titles) {
      rmSync(out, { force: true });
      assert.equal(await realSpawn(prog, moonlightArgs(UUID, t)), true, t);
      await until(() => existsSync(out));
      assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), ["stream", "--", UUID, t], t);
    }
    assert.equal(existsSync(path.join(dir, "pwned")), false, "no shell read a title");
    assert.equal(await realSpawn(path.join(dir, "absent"), ["stream"]), false, "a program that is not there is failed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function deps(over: Partial<PlayDeps> = {}, spawned: [string, string[]][] = []): PlayDeps {
  return {
    readNow: async () => now({ state: "awake", uuid: UUID, apps: [{ id: 7, title: "Desktop" }, { id: 9, title: "--4K" }, { id: 10, title: "-reverse" }, { id: 11, title: " -x" }] }),
    finder: { dirs: ["/x"], bundleId: async () => MOONLIGHT_BUNDLE, isFile: () => true },
    run: (async (_f: string, a: string[]) => ({ "hosts.size": "1", "hosts.1.uuid": UUID.toLowerCase(), "hosts.1.srvcert": CERT })[a[2]!] ?? null) as Run,
    spawn: async (f, a) => { spawned.push([f, a]); return true; },
    pace: new PlayPace(),
    now: () => 50_000,
    ...over,
  };
}

test("a press: each word, and nothing started on any refusal", async () => {
  let s: [string, string[]][] = [];
  const go = async (over: Partial<PlayDeps>, game = "7"): Promise<string | null> => { s = []; return play(game, deps(over, s)); };
  assert.equal(await go({}), "started");
  assert.deepEqual(s, [["/x/Moonlight.app/Contents/MacOS/Moonlight", ["stream", "--", UUID, "Desktop"]]]);
  assert.equal(await go({}, "11"), "started");
  assert.deepEqual(s[0]![1], ["stream", "--", UUID, " -x"], "the row's title, a space and then a dash");
  assert.equal(await go({}, "9"), "unplayable");
  assert.equal(await go({}, "10"), "unplayable");
  assert.deepEqual(s, [], "nothing spawned for a dash-led title");
  assert.equal(await go({ readNow: async () => now({ state: "asleep", uuid: null, apps: null }) }), "asleep");
  assert.equal(await go({ readNow: async () => null }), "unknown", "no answer from the platform");
  assert.equal(await go({ readNow: async () => ({ machines: {} }) }), "unknown");
  assert.equal(await go({}, "8"), "unknown");
  assert.equal(await go({}, "abc"), "unknown");
  assert.equal(await go({ finder: { dirs: ["/x"], bundleId: async () => null, isFile: () => true } }), "no-moonlight");
  assert.equal(await go({ run: async () => null }), "not-paired");
  assert.equal(await go({ spawn: async () => false }), "failed");
  assert.equal(await go({ readNow: async () => { throw new Error("x"); } }).catch(() => "threw"), "threw", "a failing read is the caller's to catch");
  assert.deepEqual(s, [], "none of those refusals started anything");
});

test("a second press inside ten seconds starts nothing and is told nothing; a refusal does not use the pace up", async () => {
  const s: [string, string[]][] = [];
  const pace = new PlayPace();
  assert.equal(await play("7", deps({ pace, now: () => 1000 }, s)), "started");
  assert.equal(await play("7", deps({ pace, now: () => 5000 }, s)), null);
  assert.equal(await play("11", deps({ pace, now: () => 5000 }, s)), null);
  assert.equal(s.length, 1);
  assert.equal(await play("8", deps({ pace, now: () => 5000 }, s)), "unknown", "a refusal is still answered");
  assert.equal(await play("7", deps({ pace, now: () => 11_000 }, s)), "started");
  const p2 = new PlayPace();
  assert.equal(await play("7", deps({ pace: p2, run: async () => null }, s)), "not-paired");
  assert.equal(await play("7", deps({ pace: p2 }, s)), "started", "after a refusal the pace is free");
});

test("the event script is built from the fixed words and the id's digits, and refuses anything else", () => {
  for (const w of PLAY_WORDS) assert.equal(playEventJs(w, "7"), `window.dispatchEvent(new CustomEvent("oerba-desktop", { detail: { play: "${w}", game: 7 } }))`);
  for (const w of ["", "Started", "started\"", "x", "started\n", "'; alert(1); '"]) assert.throws(() => playEventJs(w, "7"), /not a word/, w);
  for (const g of ["", "x", "1234567890123", "7)", "-1", "7\n", "1e3", " 7"]) assert.throws(() => playEventJs("started", g), /not a game/, g);
});
