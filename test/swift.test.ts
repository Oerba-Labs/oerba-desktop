import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, symlinkSync, statSync, lstatSync, mkdirSync, existsSync, readdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { errorLines, FORWARD_HEADROOM, folders, forwardNote, parseList, parseSummary, plan, projectPath, relPath, resultBody, schemeName, sha256, SWIFT_FORWARDS, swiftForwardPorts, swiftUrl, MAX_FILE_BYTES, type SwiftFile, type SwiftList } from "../src/present/swift";
import { appLabel, SWIFT_PORT } from "../src/sim/decide";
import { buildAndRun, copyFiles, quitSwiftApps, readSmall, realBuildRunner, stopBuilds, swiftFolder, type BuildRunner } from "../src/sim/swiftbuild";
import { execFileSync } from "node:child_process";
import { RelayManager } from "../src/relay/manager";
import { buildMenu } from "../src/present/menu";
import type { Runner } from "../src/sim/run";

const D = "a".repeat(64);
const H = (s: string): string => sha256(Buffer.from(s));
const file = (p: string, body: string, exec = false): SwiftFile => ({ path: p, size: Buffer.byteLength(body), sha256: H(body), exec });

test("the Swift port is one number, offered as no forward, and the bar names a Swift app as such", async () => {
  assert.equal(SWIFT_PORT, 17358);
  assert.equal(appLabel("demo", SWIFT_PORT), "demo · Swift");
  assert.equal(appLabel("demo", 8081), "demo · Metro 8081");
  const m = new RelayManager({ target: () => { throw new Error("never dialled"); } });
  const r = await m.tryStart("alice", "demo", SWIFT_PORT);
  assert.ok("why" in r && /Swift project/.test(r.why), JSON.stringify(r));
});

test("a path is relative, plain and within the folder; a scheme can never be read as an option", () => {
  for (const ok of ["a", "Demo/ContentView.swift", "Demo.xcodeproj/project.pbxproj", "x y/z", "ünï/cødé.swift"]) assert.equal(relPath(ok), true, ok);
  for (const bad of ["", "/etc/hosts", "a//b", "./a", "a/./b", "../a", "a/..", "a/", "a\nb", "a\u007f", "x".repeat(1025), 7, null]) assert.equal(relPath(bad), false, String(bad));
  for (const ok of ["Demo", "My App", "demo-2.0_x+y"]) assert.equal(schemeName(ok), true, ok);
  for (const bad of ["-derivedDataPath", " Demo", "", "a\nb", "a;b", "x".repeat(101)]) assert.equal(schemeName(bad), false, bad);
  assert.equal(projectPath("Demo.xcodeproj"), true);
  assert.equal(projectPath("ios/App.xcworkspace"), true);
  for (const bad of ["Demo", "Demo.xcodeproj/x", "-rf.xcodeproj", "a/-b.xcworkspace"]) assert.equal(projectPath(bad), false, bad);
});

test("the summary and the list are read to version 1's shape exactly, and nothing else is", () => {
  const sum = { v: 1, project: "Demo.xcodeproj", scheme: null, files: 2, bytes: 10, digest: D };
  assert.deepEqual(parseSummary(sum), { project: "Demo.xcodeproj", scheme: null, files: 2, bytes: 10, digest: D });
  assert.equal(parseSummary({ ...sum, scheme: "Demo" })?.scheme, "Demo");
  for (const bad of [{ ...sum, v: 2 }, { ...sum, project: "/abs.xcodeproj" }, { ...sum, scheme: "-x" }, { ...sum, files: 20_001 }, { ...sum, digest: "A".repeat(64) }, { ...sum, extra: 1 }]) assert.equal(parseSummary(bad), null, JSON.stringify(bad));
  const files = [file("A.swift", "a"), file("Demo.xcodeproj/project.pbxproj", "p"), file("run.sh", "#!/bin/sh", true)];
  assert.deepEqual(parseList({ v: 1, digest: D, files }), { digest: D, files });
  const bads: unknown[] = [
    [files[1], files[0]],                                   // not sorted
    [files[0], files[0]],                                   // twice
    [file("A.swift", "a"), file("a.swift", "b")].sort((x, y) => (x.path < y.path ? -1 : 1)),   // one file on a Mac's disk
    [file("a", "x"), file("a/b", "y")],                     // a file inside a file
    [{ ...files[0], exec: "yes" }],
    [{ ...files[0], size: MAX_FILE_BYTES + 1 }],
    [{ path: "../x", size: 1, sha256: D, exec: false }],
    [{ ...files[0], mode: 755 }],
  ];
  for (const b of bads) assert.equal(parseList({ v: 1, digest: D, files: b }), null, JSON.stringify(b));
  // Sorted as Python sorts, by code point: a character beyond U+FFFF after one from U+E000, where JavaScript's < says the reverse.
  const astral = [file("a\uE000.swift", "1"), file("a\u{1F600}.swift", "2")];
  assert.notEqual(parseList({ v: 1, digest: D, files: astral }), null);
  assert.equal(parseList({ v: 1, digest: D, files: [...astral].reverse() }), null);
  assert.equal(parseList({ v: 1, digest: D, files: Array.from({ length: 20_001 }, (_, i) => file(`f${String(i).padStart(6, "0")}`, "x")) }), null);
});

test("the door's addresses are the forwards' rule's, and a file's path is encoded in its query", () => {
  assert.equal(swiftUrl("Alice", "Demo", "swift"), "https://17358--main--demo--alice.ondemand.oerba.dev/swift");
  assert.equal(swiftUrl("alice", "demo", { file: "My Dir/a+b.swift" }), "https://17358--main--demo--alice.ondemand.oerba.dev/swift/file?path=My%20Dir%2Fa%2Bb.swift");
  assert.equal(swiftUrl("alice", "demo", { file: "../x" }), null);
  assert.equal(swiftUrl("alice", "a.b", "swift"), null);
});

test("a copy fetches only what changed, and keeps the folders its files are in", () => {
  const list: SwiftList = { digest: D, files: [file("a", "1"), file("b", "2", true), file("x/y/z", "3"), file("x/w", "4")] };
  const had = new Map([["a", H("1")], ["b", H("2")], ["x/y/z", H("3")], ["x/w", H("4")], ["gone", H("x")]]);
  const p = plan(had, list);
  assert.deepEqual(p.fetch.map((f) => f.path), ["b"], "an execute bit not had is fetched again");
  assert.deepEqual([...folders(list)].sort(), ["x", "x/y"]);
});

test("error lines name the project's own paths and nothing of the Mac's", () => {
  const src = "/Users/someone/Library/Application Support/Oerba/swift/alice--demo/src";
  const out = [
    `${src}/Demo/ContentView.swift:12:5: error: cannot find 'Foo' in scope`,
    "warning: not this",
    "/Users/someone/Library/Caches/org.swift.swiftpm/x: error: package failed",
    `xcodebuild: error: Unable to find a destination\u001b[0m`,
    `${src}/Demo/ContentView.swift:12:5: error: cannot find 'Foo' in scope`,
  ].join("\n");
  const lines = errorLines(out, src, ["/Users/someone"]);
  assert.deepEqual(lines, ["Demo/ContentView.swift:12:5: error: cannot find 'Foo' in scope", "~/Library/Caches/org.swift.swiftpm/x: error: package failed", "xcodebuild: error: Unable to find a destination [0m"]);
  const body = JSON.parse(resultBody(D, false, Array.from({ length: 60 }, () => "x".repeat(400) + "\n")));
  assert.equal(body.v, 1); assert.equal(body.ok, false); assert.equal(body.lines.length, 40); assert.equal(body.lines[0].length, 300);
  assert.ok(!/[\x00-\x1f]/.test(body.lines.join("")));
});

test("the copy writes the list into the app's own folder, checks every file, keeps execute bits, and follows no link", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-test-"));
  try {
    const dir = swiftFolder(base, "Alice", "Demo");
    assert.equal(dir, path.join(base, "swift", "alice--demo"));
    const bodies: Record<string, string> = { "Demo.xcodeproj/project.pbxproj": "p", "Demo/App.swift": "app", "run.sh": "#!/bin/sh\n" };
    let fetched: string[] = [];
    const fetch = async (f: SwiftFile): Promise<Buffer | null> => { fetched.push(f.path); return Buffer.from(bodies[f.path] ?? ""); };
    const list = (): SwiftList => ({ digest: D, files: Object.keys(bodies).sort().map((p) => file(p, bodies[p]!, p.endsWith(".sh"))) });
    let r = await copyFiles(dir, list(), fetch);
    assert.deepEqual(r, { ok: true, fetched: 3, removed: 0 });
    assert.equal(readFileSync(path.join(dir, "src", "Demo", "App.swift"), "utf8"), "app");
    assert.ok((statSync(path.join(dir, "src", "run.sh")).mode & 0o100) !== 0, "the script keeps its execute bit");
    assert.ok((statSync(path.join(dir, "src", "Demo", "App.swift")).mode & 0o100) === 0);
    // Again with nothing changed: nothing fetched.
    fetched = [];
    r = await copyFiles(dir, list(), fetch);
    assert.deepEqual(r, { ok: true, fetched: 0, removed: 0 });
    // One edited, one gone, one new; and a link planted where a file goes (the build could have made one): replaced, not followed.
    const outside = path.join(base, "outside.txt");
    writeFileSync(outside, "keep");
    rmSync(path.join(dir, "src", "Demo", "App.swift"));
    symlinkSync(outside, path.join(dir, "src", "Demo", "App.swift"));
    bodies["Demo/App.swift"] = "app2";
    delete bodies["run.sh"];
    bodies["Demo/New.swift"] = "new";
    fetched = [];
    r = await copyFiles(dir, list(), fetch);
    assert.deepEqual(r, { ok: true, fetched: 2, removed: 2 }, "the link and run.sh");
    assert.deepEqual(fetched.sort(), ["Demo/App.swift", "Demo/New.swift"]);
    assert.equal(readFileSync(outside, "utf8"), "keep", "the link's target is untouched");
    assert.ok(!lstatSync(path.join(dir, "src", "Demo", "App.swift")).isSymbolicLink());
    assert.equal(readFileSync(path.join(dir, "src", "Demo", "App.swift"), "utf8"), "app2");
    assert.ok(!existsSync(path.join(dir, "src", "run.sh")));
    // A file whose bytes are not the list's stops the copy, to be made again.
    const wrong = await copyFiles(dir, { digest: D, files: [...list().files, file("Z.swift", "z")] }, async (f) => Buffer.from(f.path === "Z.swift" ? "not z" : bodies[f.path] ?? ""));
    assert.deepEqual(wrong, { ok: false, why: "Z.swift changed while it was copied", again: true });
    // A folder made into a link to elsewhere is not followed either.
    rmSync(path.join(dir, "src", "Demo"), { recursive: true });
    mkdirSync(path.join(base, "elsewhere"));
    symlinkSync(path.join(base, "elsewhere"), path.join(dir, "src", "Demo"));
    r = await copyFiles(dir, list(), fetch);
    assert.equal(r.ok, true);
    assert.ok(!existsSync(path.join(base, "elsewhere", "App.swift")), "nothing was written through the link");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the build runs fixed words with the project's scheme, finds the app in its own DerivedData, installs and launches it", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-build-"));
  const UDID = "5E5E5E5E-0000-4000-8000-5E5E5E5E5E5E";
  try {
    const dir = path.join(base, "w");
    const ran: string[][] = [];
    let fail = false;
    let schemes = ["Demo"];
    const build: BuildRunner = async (file, args) => {
      ran.push([file, ...args]);
      // As Xcode does: the JSON on stdout, and on stderr words with braces of their own.
      if (args.includes("-list")) { const j = JSON.stringify({ project: { schemes } }); return { code: 0, out: `${j}\nDVTErrorPresenter: UserInfo={a}`, stdout: j }; }
      if (fail) return { code: 65, out: `${dir}/src/Demo/App.swift:3:1: error: expected '}'\n** BUILD FAILED **`, stdout: "" };
      const products = path.join(dir, "dd", "Build", "Products", "Debug-iphonesimulator", "Demo.app");
      mkdirSync(products, { recursive: true });
      return { code: 0, out: "", stdout: "" };
    };
    const calls: string[] = [];
    const run: Runner = async (file, args) => { calls.push([file, ...args].join(" ")); return { code: 0, stdout: args[0] === "-extract" ? "dev.example.demo\n" : "" }; };
    const ok = await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: null, udid: UDID, home: "/Users/someone" });
    assert.deepEqual(ok, { ok: true, app: path.join(dir, "dd", "Build", "Products", "Debug-iphonesimulator", "Demo.app"), bundleId: "dev.example.demo" });
    const words = ran.find((a) => a.includes("build"))!;
    assert.deepEqual(words, ["/usr/bin/xcrun", "xcodebuild", "-project", path.join(dir, "src", "Demo.xcodeproj"), "-scheme", "Demo", "-destination", `id=${UDID}`, "-derivedDataPath", path.join(dir, "dd"), "-configuration", "Debug", "-quiet", "CODE_SIGN_STYLE=Manual", "CODE_SIGN_IDENTITY=-", "DEVELOPMENT_TEAM=", "PROVISIONING_PROFILE_SPECIFIER=", "PROVISIONING_PROFILE=", "OTHER_CODE_SIGN_FLAGS=", "build"]);
    assert.ok(!ran.flat().some((w) => /skip(Macro|PackagePlugin)Validation/.test(w)), "Xcode's own checks of macros and plugins are kept");
    assert.deepEqual(calls.slice(-2), [`/usr/bin/xcrun simctl install ${UDID} ${ok.ok ? ok.app : ""}`, `/usr/bin/xcrun simctl launch --terminate-running-process ${UDID} dev.example.demo`]);
    // Several schemes and none named: refused with the names; the project's own name is taken.
    schemes = ["A", "B"];
    const many = await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: null, udid: UDID, home: "/" });
    assert.ok(!many.ok && /2 schemes \(A, B\).*lab ios --scheme/.test(many.why), JSON.stringify(many));
    schemes = ["Other", "Demo"];
    assert.equal((await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: null, udid: UDID, home: "/" })).ok, true);
    // A failure: its first error, relative to the project.
    fail = true;
    const bad = await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: "Demo", udid: UDID, home: "/Users/someone" });
    assert.deepEqual(bad, { ok: false, why: "Demo/App.swift:3:1: error: expected '}'", lines: ["Demo/App.swift:3:1: error: expected '}'"] });
    // Nothing runs for a device or project not of their shapes; the workspace's -workspace is passed as such.
    assert.equal((await buildAndRun(run, build, { dir, project: "../x.xcodeproj", scheme: "Demo", udid: UDID, home: "/" })).ok, false);
    assert.equal((await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: "Demo", udid: "not-a-udid", home: "/" })).ok, false);
    fail = false;
    ran.length = 0;
    await buildAndRun(run, build, { dir, project: "ios/App.xcworkspace", scheme: "Demo", udid: UDID, home: "/" });
    assert.ok(ran.some((a) => a[2] === "-workspace" && a[3] === path.join(dir, "src", "ios", "App.xcworkspace")), JSON.stringify(ran));
    // Forget quits what was launched, by its bundle id alone.
    calls.length = 0;
    await quitSwiftApps(run, [{ udid: UDID, bundleId: "dev.example.demo" }, { udid: UDID, bundleId: "-evil" }]);
    assert.deepEqual(calls, [`/usr/bin/xcrun simctl terminate ${UDID} dev.example.demo`]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the menu offers Build in Dev Panel for a workspace serving its Swift project, and its port as no forward", () => {
  const now = { isOwner: false, workspaces: [{ owner: "alice", name: "demo", status: "running" }], needs: [], events: [] } as never;
  const items = buildMenu({ inOerba: true, now, loginItem: false, paletteKey: true, chatKey: true, update: null, listening: new Map([["alice/demo", [3000, SWIFT_PORT]]]), swift: new Set(["alice/demo"]), devPanel: { open: false } });
  const ws = items.find((m) => m.label === "Workspaces")?.submenu?.find((m) => m.label === "demo")?.submenu ?? [];
  const labels = ws.map((m) => m.label);
  assert.ok(labels.includes("Build in Dev Panel"), labels.join("|"));
  assert.ok(!labels.some((l) => l.includes(String(SWIFT_PORT))), labels.join("|"));
  const none = buildMenu({ inOerba: true, now, loginItem: false, paletteKey: true, chatKey: true, update: null, listening: new Map([["alice/demo", [3000]]]), devPanel: { open: false } });
  assert.ok(!(none.find((m) => m.label === "Workspaces")?.submenu?.find((m) => m.label === "demo")?.submenu ?? []).some((m) => m.label === "Build in Dev Panel"));
});

test("the review's answers in the reader: byte limits, parts, lone halves, left-out names, the long s, and a folder check that stays linear", () => {
  // A path's bytes, not its characters; each part's; its parts.
  const fill = (n: number): string => `${Array.from({ length: 3 }, () => "é".repeat(100)).join("/")}/${"a".repeat(n)}`;   // 603 bytes and n
  assert.equal(relPath(fill(165)), true);                     // 768 bytes, in 768 - 300 characters
  assert.equal(relPath(fill(166)), false);
  // No C1 control and neither of the line separators, which a reader takes for a new line; a no-break space is a name's own.
  for (const bad of ["a\u0085.swift", "a\u009b.swift", "a\u2028.swift", "a\u2029.swift"]) assert.equal(relPath(bad), false, JSON.stringify(bad));
  assert.equal(relPath("a\u00a0b.swift"), true);
  assert.equal(relPath(`${"a".repeat(200)}/b`), true);
  assert.equal(relPath(`${"a".repeat(201)}/b`), false);
  assert.equal(relPath(Array.from({ length: 64 }, () => "a").join("/")), true);
  assert.equal(relPath(Array.from({ length: 65 }, () => "a").join("/")), false);
  assert.equal(relPath("a\uD800.swift"), false);
  assert.equal(relPath("a\uDC00.swift"), false);
  assert.equal(relPath("a\u{1F600}.swift"), true);
  // What lab ios leaves out, file or folder, at any depth, and .git in any case: a list naming one is refused whole.
  for (const p of [".git/config", "Sub/.GIT/config", "DerivedData/x", "a/build/x", "scripts/build", ".build/x", ".swiftpm/configuration/mirrors.json", "Demo.xcodeproj/xcuserdata/x"]) {
    assert.equal(parseList({ v: 1, digest: D, files: [file(p, "x")] }), null, p);
  }
  assert.notEqual(parseList({ v: 1, digest: D, files: [file("Build/x", "x"), file("builder/y", "y")] }), null, "only the names themselves, in their own case");
  // The long s and s are one name on a Mac's disk; so are a file and a folder of those names.
  assert.equal(parseList({ v: 1, digest: D, files: [file("s.swift", "1"), file("ſ.swift", "2")] }), null);
  assert.equal(parseList({ v: 1, digest: D, files: [file("s", "1"), file("ſ/x", "2")] }), null);
  // A list built to make a square-of-the-length check slow: 4,000 paths of 63 folders and a file, each its own (750 bytes).
  const deep = Array.from({ length: 4000 }, (_, i) => file(`${String(i).padStart(4, "0")}/${Array.from({ length: 62 }, () => "abcdefghijk").join("/")}/f`, "x"));
  const t0 = Date.now();
  assert.notEqual(parseList({ v: 1, digest: D, files: deep }), null);
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
});

test("the review's answers in the copy: a dropped file the build changed is removed, never through a link, and a copy stops when asked", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-review-"));
  try {
    const dir = swiftFolder(base, "alice", "demo");
    const bodies: Record<string, string> = { "Demo/A.swift": "a", "Demo/B.swift": "b", "Lib/C.swift": "c" };
    const list = (): SwiftList => ({ digest: D, files: Object.keys(bodies).sort().map((p) => file(p, bodies[p]!)) });
    const fetch = async (f: SwiftFile): Promise<Buffer | null> => Buffer.from(bodies[f.path] ?? "");
    assert.equal((await copyFiles(dir, list(), fetch)).ok, true);
    // The build rewrites B (a formatter, a generator); the workspace then removes it: it goes all the same.
    writeFileSync(path.join(dir, "src", "Demo", "B.swift"), "b, as the build left it");
    delete bodies["Demo/B.swift"];
    const r = await copyFiles(dir, list(), fetch);
    assert.deepEqual(r, { ok: true, fetched: 0, removed: 1 });
    assert.ok(!existsSync(path.join(dir, "src", "Demo", "B.swift")));
    // The build swaps Lib for a link to a folder outside; the workspace then removes C: the file outside, of that name, stays.
    const outside = path.join(base, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "C.swift"), "the person's own");
    rmSync(path.join(dir, "src", "Lib"), { recursive: true });
    symlinkSync(outside, path.join(dir, "src", "Lib"));
    delete bodies["Lib/C.swift"];
    await copyFiles(dir, list(), fetch);
    assert.equal(readFileSync(path.join(outside, "C.swift"), "utf8"), "the person's own");
    // Asked to stop: nothing more is fetched.
    bodies["Demo/New1.swift"] = "1";
    bodies["Demo/New2.swift"] = "2";
    let asked = 0;
    const got: string[] = [];
    const stopped = await copyFiles(dir, list(), async (f) => { got.push(f.path); return fetch(f); }, undefined, () => asked++ < 0);
    assert.deepEqual(stopped, { ok: false, why: "the copy was stopped", again: false, stopped: true });
    assert.equal(got.length, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the review's answers in the build: stopped before Xcode runs, and again before the install", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-stop-"));
  const UDID = "5E5E5E5E-0000-4000-8000-5E5E5E5E5E5E";
  try {
    const dir = path.join(base, "w");
    const ran: string[] = [];
    const build: BuildRunner = async (_f, args) => {
      ran.push(args.join(" "));
      if (args.includes("-list")) { const j = JSON.stringify({ project: { schemes: ["Demo"] } }); return { code: 0, out: j, stdout: j }; }
      mkdirSync(path.join(dir, "dd", "Build", "Products", "Debug-iphonesimulator", "Demo.app"), { recursive: true });
      return { code: 0, out: "", stdout: "" };
    };
    const calls: string[] = [];
    const run: Runner = async (_f, args) => { calls.push(args.join(" ")); return { code: 0, stdout: args[0] === "-extract" ? "dev.example.demo\n" : "" }; };
    const no = (): boolean => false, yes = (): boolean => true;
    const before = await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: null, udid: UDID, home: "/", go: { start: no, keep: yes, install: yes } });
    assert.ok(!before.ok && before.stopped === "before-build", JSON.stringify(before));
    assert.equal(ran.length, 0, "not even -list, which fetches packages");
    const late = await buildAndRun(run, build, { dir, project: "Demo.xcodeproj", scheme: null, udid: UDID, home: "/", go: { start: yes, keep: yes, install: no } });
    assert.ok(!late.ok && late.stopped === "before-install", JSON.stringify(late));
    assert.ok(ran.some((a) => a.endsWith(" build")) && !calls.some((c) => c.startsWith("simctl")), calls.join(" | "));
    // Stopped while Xcode runs (Forget, the panel closed): it is told to stop, and nothing is installed.
    let stopNow = false;
    const slow: BuildRunner = async (_f, args, _t, signal) => {
      if (args.includes("-list")) { const j = JSON.stringify({ project: { schemes: ["Demo"] } }); return { code: 0, out: j, stdout: j }; }
      stopNow = true;
      await new Promise<void>((r) => { if (signal?.aborted) r(); else signal?.addEventListener("abort", () => r()); });
      return { code: null, out: "", stdout: "" };
    };
    calls.length = 0;
    const during = await buildAndRun(run, slow, { dir, project: "Demo.xcodeproj", scheme: null, udid: UDID, home: "/", go: { start: yes, keep: () => !stopNow, install: yes } });
    assert.ok(!during.ok && during.stopped === "during-build", JSON.stringify(during));
    assert.equal(calls.length, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the second review's answers in the copy: what the disk holds and the list does not name goes, a record lost or not", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-prune-"));
  try {
    const dir = swiftFolder(base, "alice", "demo");
    const bodies: Record<string, string> = { "Demo/A.swift": "a", "Demo/Sub/B.swift": "b" };
    const list = (): SwiftList => ({ digest: D, files: Object.keys(bodies).sort().map((p) => file(p, bodies[p]!)) });
    const fetch = async (f: SwiftFile): Promise<Buffer | null> => Buffer.from(bodies[f.path] ?? "");
    assert.equal((await copyFiles(dir, list(), fetch)).ok, true);
    // A file the workspace dropped, its record lost (a quit mid-copy); a part left by a write cut short; a folder holding nothing
    // listed; a link to a folder outside, where the list has no folder.
    writeFileSync(path.join(dir, "src", "Demo", "Stale.swift"), "stale");
    writeFileSync(path.join(dir, "src", "Demo", "A.swift.oerba-0123456789ab"), "half");
    mkdirSync(path.join(dir, "src", "Old", "Deeper"), { recursive: true });
    writeFileSync(path.join(dir, "src", "Old", "Deeper", "C.swift"), "c");
    const outside = path.join(base, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep.swift"), "the person's own");
    symlinkSync(outside, path.join(dir, "src", "Linked"));
    rmSync(path.join(dir, "files.json"));
    const r = await copyFiles(dir, list(), fetch);
    assert.deepEqual(r, { ok: true, fetched: 2, removed: 4 }, "the record lost: everything fetched again, and every stray removed");
    assert.deepEqual(readdirSync(path.join(dir, "src")).sort(), ["Demo"]);
    assert.deepEqual(readdirSync(path.join(dir, "src", "Demo")).sort(), ["A.swift", "Sub"]);
    assert.equal(readFileSync(path.join(outside, "keep.swift"), "utf8"), "the person's own", "the link removed, its target untouched");
    // A path that, under this Mac's folder, would pass PATH_MAX: nothing is copied, and the copy says which.
    const long = `${Array.from({ length: 3 }, () => "p".repeat(200)).join("/")}/${"q".repeat(150)}`;
    assert.equal(relPath(long), true);
    const before = readdirSync(path.join(dir, "src", "Demo")).length;
    const deepDir = swiftFolder(path.join(base, "x".repeat(200)), "alice", "demo");
    const tooLong = await copyFiles(deepDir, { digest: D, files: [file(long, "x")] }, async () => Buffer.from("x"));
    assert.ok(!tooLong.ok && /too long a path for this Mac/.test(tooLong.why), JSON.stringify(tooLong));
    assert.equal(readdirSync(path.join(dir, "src", "Demo")).length, before);
    // A file that cannot be written: the copy says so, and only once every writer has stopped; nothing more is fetched after.
    for (let i = 0; i < 30; i++) bodies[`Locked/F${String(i).padStart(2, "0")}.swift`] = `f${i}`;
    mkdirSync(path.join(dir, "src", "Locked"));
    chmodSync(path.join(dir, "src", "Locked"), 0o555);
    let calls = 0;
    const failed = await copyFiles(dir, list(), async (f) => { calls++; await new Promise((res) => setTimeout(res, 5)); return fetch(f); });
    const atReturn = calls;
    await new Promise((res) => setTimeout(res, 100));
    chmodSync(path.join(dir, "src", "Locked"), 0o755);
    assert.deepEqual(failed, { ok: false, why: "its files could not be written on this Mac", again: false });
    assert.equal(calls, atReturn, "no writer went on after the copy returned");
    assert.ok(calls < 30, `${calls} fetched before the copy stopped`);
    assert.ok(!readdirSync(path.join(dir, "src", "Locked")).some((n) => n.includes(".oerba-")), "no part left behind");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the second review's answers in the build: a stop reaches the build's whole group, and a process it left holding the pipe holds nothing", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-run-"));
  const alive = (pgid: number): boolean => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
  const pgidIn = (f: string): number => Number(readFileSync(f, "utf8").trim());
  try {
    // Stopped: the shell and the sleep it started in the background both go, and the runner settles within seconds.
    const f1 = path.join(base, "pid1");
    const ac = new AbortController();
    const t0 = Date.now();
    const stopped = realBuildRunner("/bin/sh", ["-c", `echo $$ > '${f1}'; sleep 60 & sleep 60`], 60_000, ac.signal);
    while (!existsSync(f1) || readFileSync(f1, "utf8").trim() === "") await new Promise((res) => setTimeout(res, 20));
    ac.abort();
    const r1 = await stopped;
    assert.equal(r1.code, null);
    assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(alive(pgidIn(f1)), false, "nothing of the group is left");
    // Its time up: the same.
    const r2 = await realBuildRunner("/bin/sh", ["-c", "sleep 60"], 300);
    assert.equal(r2.code, null);
    // Ended, leaving a process that holds its output open: settled a second after, with what it printed.
    const f3 = path.join(base, "pid3");
    const t3 = Date.now();
    const r3 = await realBuildRunner("/bin/sh", ["-c", `echo $$ > '${f3}'; sleep 30 & echo done`], 60_000);
    assert.equal(r3.code, 0);
    assert.match(r3.stdout, /done/);
    assert.ok(Date.now() - t3 < 5000, `${Date.now() - t3} ms`);
    try { process.kill(-pgidIn(f3), "SIGKILL"); } catch { /* gone */ }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the third review's answers: a FIFO or a huge file where the app keeps its own holds nothing, a fetch that failed says so, and quitting ends a build", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "oerba-swift-third-"));
  try {
    // A FIFO, a link and a file past the bound: each refused at once, never waited on.
    const fifo = path.join(base, "fifo");
    execFileSync("/usr/bin/mkfifo", [fifo]);
    const t0 = Date.now();
    assert.equal(await readSmall(fifo, 1000), null);
    assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
    writeFileSync(path.join(base, "small"), "hello");
    symlinkSync(path.join(base, "small"), path.join(base, "link"));
    assert.equal(await readSmall(path.join(base, "link"), 1000), null);
    assert.equal(await readSmall(path.join(base, "small"), 4), null);
    assert.equal(await readSmall(path.join(base, "small"), 1000), "hello");
    // The copy's record made a FIFO by the build: the copy goes on, fetching what it cannot vouch for.
    const dir = swiftFolder(base, "alice", "demo");
    const list: SwiftList = { digest: D, files: [file("Demo/A.swift", "a")] };
    assert.equal((await copyFiles(dir, list, async () => Buffer.from("a"))).ok, true);
    rmSync(path.join(dir, "files.json"));
    execFileSync("/usr/bin/mkfifo", [path.join(dir, "files.json")]);
    const t1 = Date.now();
    const r = await copyFiles(dir, list, async () => Buffer.from("a"));
    assert.ok(Date.now() - t1 < 3000, `${Date.now() - t1} ms`);
    assert.deepEqual(r, { ok: true, fetched: 1, removed: 0 });
    // A file the workspace does not give is said as such, not as changed.
    const gone = await copyFiles(dir, { digest: D, files: [...list.files, file("Demo/B.swift", "b")] }, async (f) => (f.path === "Demo/B.swift" ? null : Buffer.from("a")));
    assert.deepEqual(gone, { ok: false, why: "Demo/B.swift could not be fetched", again: true });
    // This app quitting ends a build under way, its whole group.
    const pidFile = path.join(base, "pid");
    const running = realBuildRunner("/bin/sh", ["-c", `echo $$ > '${pidFile}'; sleep 60 & sleep 60`], 60_000);
    while (!existsSync(pidFile) || readFileSync(pidFile, "utf8").trim() === "") await new Promise((res) => setTimeout(res, 20));
    stopBuilds();
    assert.equal((await running).code, null);
    await new Promise((res) => setTimeout(res, 300));
    assert.throws(() => process.kill(-Number(readFileSync(pidFile, "utf8").trim()), 0));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a Swift build forwards the ports the workspace says it listens on, once each, and a port the person stopped stays stopped until they press", () => {
  // Only what On-Demand said: a workspace that has said nothing has none forwarded, not the usual ports guessed for the menu.
  assert.deepEqual(swiftForwardPorts(undefined, [], new Set(), true, 6), { start: [], left: 0 });
  assert.deepEqual(swiftForwardPorts([], [], new Set(), true, 6), { start: [], left: 0 });
  // Each once, never the Swift port, never one already forwarded for the workspace; a dev server's usual ports first.
  assert.deepEqual(swiftForwardPorts([4000, 8000, 3000, 8000, SWIFT_PORT, 5173], [5173], new Set(), true, 6), { start: [3000, 8000, 4000], left: 0 });
  // A rebuild or a port read leaves out what this watch already tried (the person may have stopped it); the press does not.
  const tried = new Set([8000]);
  assert.deepEqual(swiftForwardPorts([8000, 3000], [], tried, false, 6).start, [3000]);
  assert.deepEqual(swiftForwardPorts([8000, 3000], [], tried, true, 6).start, [3000, 8000]);
  assert.deepEqual(swiftForwardPorts([8000], [8000], tried, true, 6).start, []);
});

test("the review's answers in the forwards: a workspace of many ports takes at most its share, the usual ones first, the rest left for later", () => {
  assert.equal(SWIFT_FORWARDS, 6);
  assert.equal(FORWARD_HEADROOM, 4);
  // Twenty ports listened on: the room given, the usual ones first, the rest counted and not tried.
  const many = Array.from({ length: 20 }, (_, i) => 1024 + i).concat([8000]);
  const r = swiftForwardPorts(many, [], new Set(), true, 6);
  assert.deepEqual(r.start, [8000, 1024, 1025, 1026, 1027, 1028]);
  assert.equal(r.left, 15);
  // No room (the workspace's share taken, or the relay's last places): nothing started, every port left for a later read.
  assert.deepEqual(swiftForwardPorts([8000, 3000], [], new Set(), true, 0), { start: [], left: 2 });
  assert.deepEqual(swiftForwardPorts([8000, 3000], [], new Set(), true, -3), { start: [], left: 2 });
});

test("the bar says what a Swift build's forwards did: a number taken here or a refusal first, else the numbers on localhost", () => {
  assert.equal(forwardNote("orpheus", []), null);
  assert.equal(forwardNote("orpheus", [{ remote: 8000, local: 8000 }]), "orpheus's 8000 is on this Mac's localhost.");
  assert.equal(forwardNote("orpheus", [{ remote: 8000, local: 8000 }, { remote: 3000, local: 3000 }]), "orpheus's 8000 and 3000 are on this Mac's localhost.");
  assert.equal(forwardNote("demo", [8000, 3000, 5173, 4000].map((n) => ({ remote: n, local: n }))), "demo's 8000, 3000, 5173 and 4000 are on this Mac's localhost.");
  assert.equal(forwardNote("demo", [8000, 3000, 5173, 4000, 9000].map((n) => ({ remote: n, local: n }))), "demo's 8000, 3000, 5173 and 2 more are on this Mac's localhost.");
  // Taken here: the app, asking its own number, will not reach the server; that is said before the rest.
  assert.equal(forwardNote("orpheus", [{ remote: 3000, local: 3000 }, { remote: 8000, local: 8001 }]), "8000 is in use on this Mac, so orpheus's 8000 is at localhost:8001.");
  assert.equal(forwardNote("orpheus", [{ remote: 8000, why: "too many ports are open" }, { remote: 3000, local: 3001 }]), "orpheus's 8000 is not on this Mac: too many ports are open (1 more in the menu).");
  // Ports the build left to the menu, said with what it forwarded, or alone when it forwarded none.
  assert.equal(forwardNote("demo", [{ remote: 8000, local: 8000 }], 3), "demo's 8000 is on this Mac's localhost; 3 more are in the menu.");
  assert.equal(forwardNote("demo", [], 1), "demo's port is not forwarded while so many are open: Open on localhost is in the menu.");
  assert.equal(forwardNote("demo", [], 2), "demo's 2 ports are not forwarded while so many are open: Open on localhost is in the menu.");
  assert.equal(forwardNote("demo", [], 0), null);
  // Each fits the bar's one line (120 characters) with a workspace name of a usual length.
  const long = forwardNote("a-workspace-name-of-usual-length", [{ remote: 65535, local: 65534 }, { remote: 8000, why: "no free port was found near it" }]) ?? "";
  assert.ok(long.length <= 120, long);
});
