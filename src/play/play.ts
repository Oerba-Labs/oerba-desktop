/* Play (0.8.0): what Oerba's page asks by `oerba-desktop:play?game=<id>&key=<key>`, decided here and started by one fixed program.
   Pure but for the injected parts (a read of the platform's answer, a finder of Moonlight, a reader of Moonlight's preferences, a
   spawner), so every word is tested apart from Electron; src/main.ts wires the real ones.

   The decision starts nothing on any refusal and answers one word. The title that Moonlight is given is the row's own, never the
   page's: the page names only a number, and the number must be one of the row's apps. */

import { execFile, spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The only words Oerba's page is told. */
export const PLAY_WORDS = ["started", "failed", "asleep", "unknown", "no-moonlight", "not-paired", "unplayable"] as const;
export type PlayWord = (typeof PLAY_WORDS)[number];

export const MOONLIGHT_BUNDLE = "com.moonlight-stream.Moonlight";
export const MOONLIGHT_DOMAIN = "com.moonlight-stream.Moonlight";
/** One start in this long, at most. */
export const PLAY_PACE_MS = 10_000;
/** The hosts Moonlight's list is read to: sixteen at most. */
export const MAX_HOSTS = 16;

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\s\S])/;
const GAME = /^[0-9]{1,12}(?![\s\S])/;
const MAX_TITLE = 200;

/** What the decision needs of the one machine's row, and nothing else. */
export interface GamesRow { state: string; uuid: string | null; apps: { id: number; title: string }[] }

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The one machine of `api/now` whose state carries `games`: null when there is none or more than one. The row is read to the keys
    above only; an app that is not an id and a title is left out. */
export function gamesRowOf(now: unknown): GamesRow | null {
  const found: unknown[] = [];
  for (const m of Object.values(obj(obj(now)?.["machines"]) ?? {})) {
    const games = obj(obj(obj(m)?.["state"])?.["games"]);
    if (games !== null) found.push(games);
  }
  if (found.length !== 1) return null;
  const g = obj(found[0])!;
  const apps: GamesRow["apps"] = [];
  if (Array.isArray(g["apps"])) {
    for (const a of g["apps"].slice(0, 500)) {
      const o = obj(a);
      if (o !== null && typeof o["id"] === "number" && Number.isSafeInteger(o["id"]) && o["id"] >= 0 && typeof o["title"] === "string") apps.push({ id: o["id"], title: o["title"] });
    }
  }
  return { state: typeof g["state"] === "string" ? g["state"] : "", uuid: typeof g["uuid"] === "string" ? g["uuid"] : null, apps };
}

/** A title Moonlight may be given: text, not empty, not long, with no control, format, separator or lone-surrogate character. It is
    refused rather than cleaned, since Moonlight finds the game by its name and a changed name would find another or none. */
export function usableTitle(title: unknown): title is string {
  if (typeof title !== "string" || title.trim() === "" || Array.from(title).length > MAX_TITLE) return false;
  return !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/u.test(title);
}

/** A title Moonlight can be given: usable text that does not begin with a dash. `--` stops Moonlight's own parser, but Qt's framework
    options (`-reverse`, `-testability`, `-qmljsdebugger=…`) are taken before it whatever comes first, so such a title is refused. */
export const playableTitle = (title: unknown): title is string => usableTitle(title) && !title.startsWith("-");

/** What the row alone says: `asleep`, `unknown`, `unplayable` (a title Moonlight cannot be given), or the uuid and the title to go on with. */
export function fromRow(row: GamesRow | null, game: string): { word: "asleep" | "unknown" | "unplayable" } | { uuid: string; title: string } {
  if (row === null || !GAME.test(game)) return { word: "unknown" };
  if (row.state !== "awake" && row.state !== "playing") return { word: "asleep" };
  const app = row.apps.find((a) => a.id === Number(game));
  if (app === undefined || row.uuid === null || !UUID.test(row.uuid)) return { word: "unknown" };
  if (!playableTitle(app.title)) return { word: "unplayable" };
  return { uuid: row.uuid, title: app.title };
}

/** The argument list after Moonlight's program: `stream` first, which is the action whatever the title says, and `--` before the
    rest, which stops Moonlight's own parser reading what follows as options. It does not stop Qt's framework options (`-reverse`,
    `-testability`, `-qmljsdebugger=…`), which Qt takes before it whatever comes first: so a title that begins with a dash is never
    given (`playableTitle`, the word `unplayable`). One element each, whatever they hold. */
export const moonlightArgs = (uuid: string, title: string): string[] => ["stream", "--", uuid, title];

// ---- Finding Moonlight

export interface Finder {
  /** The folders searched, in order. */
  dirs: string[];
  /** CFBundleIdentifier of a bundle's Info.plist, or null. */
  bundleId(plist: string): Promise<string | null>;
  /** Whether the path is a regular file itself, not a link to one (lstat). */
  isFile(file: string): boolean;
}

export const realFinder = (home: string = homedir()): Finder => ({
  dirs: ["/Applications", path.join(home, "Applications")],
  bundleId: (plist) => new Promise((resolve) => {
    execFile("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist], { timeout: 10_000 }, (err, out) => resolve(err ? null : String(out).trim() || null));
  }),
  isFile: (file) => { try { return lstatSync(file).isFile(); } catch { return false; } },
});

/** The program inside the first `Moonlight.app` that is Moonlight's (by its bundle identifier) and whose program is a regular file. */
export async function findMoonlight(f: Finder): Promise<string | null> {
  for (const dir of f.dirs) {
    const bundle = path.join(dir, "Moonlight.app");
    const exe = path.join(bundle, "Contents", "MacOS", "Moonlight");
    if ((await f.bundleId(path.join(bundle, "Contents", "Info.plist"))) === MOONLIGHT_BUNDLE && f.isFile(exe)) return exe;
  }
  return null;
}

// ---- Whether Moonlight is paired with the box

/** Runs a program with words, no shell, and says what it printed; null when it failed. */
export type Run = (file: string, args: string[]) => Promise<string | null>;

export const realRun: Run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 5000, maxBuffer: 200_000, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout)));
});

/** A server certificate as `defaults` prints one: data as `{length = N, bytes = 0x…}`, or a string. Non-empty is all that is asked. */
function certHeld(out: string): boolean {
  const t = out.trim();
  const m = /^\{length = (\d+),/.exec(t);
  if (m !== null) return Number(m[1]) > 0;
  return t !== "" && t !== "<>" && t !== '""';
}

/** Whether Moonlight's preferences hold a host of this UUID (compared without regard to case) with a server certificate. Read key by
    key with `defaults read <domain> <key>`: never the whole domain, which holds Moonlight's own private key, and never a write. */
export async function isPaired(run: Run, uuid: string, defaults = "/usr/bin/defaults"): Promise<boolean> {
  const read = (key: string): Promise<string | null> => run(defaults, ["read", MOONLIGHT_DOMAIN, key]);
  const size = Number((await read("hosts.size"))?.trim());
  if (!Number.isInteger(size) || size < 1) return false;
  const want = uuid.toLowerCase();
  for (let i = 1; i <= Math.min(size, MAX_HOSTS); i++) {
    const got = (await read(`hosts.${i}.uuid`))?.trim().toLowerCase();
    if (got !== want) continue;
    const cert = await read(`hosts.${i}.srvcert`);
    if (cert !== null && certHeld(cert)) return true;
  }
  return false;
}

// ---- Starting it

export type Spawner = (file: string, args: string[]) => Promise<boolean>;

/** Starts a program by its path and words, with no shell, detached from the app and from its streams, and lets it go. True when the
    system made the process; false when spawn threw or reported an error at once. */
export const realSpawn: Spawner = (file, args) => new Promise((resolve) => {
  try {
    const child = spawn(file, args, { shell: false, detached: true, stdio: "ignore" });
    child.once("error", () => resolve(false));
    child.once("spawn", () => { child.unref(); resolve(true); });
  } catch { resolve(false); }
});

/** One start in PLAY_PACE_MS: `take` says whether this one may go, and notes it. */
export class PlayPace {
  private last: number | null = null;
  constructor(private readonly ms: number = PLAY_PACE_MS) {}
  take(now: number): boolean {
    if (this.last !== null && now >= this.last && now - this.last < this.ms) return false;
    this.last = now;
    return true;
  }
}

export interface PlayDeps {
  /** A fresh read of the platform's `api/now` as the person, or null. */
  readNow(): Promise<unknown>;
  finder: Finder;
  run: Run;
  spawn: Spawner;
  pace: PlayPace;
  now(): number;
}

/** A press of Play for a game: `null` when the press came inside the pace of the last start, where nothing is answered (the page's
    own line already holds the last answer, and `failed` would be false); else the word. Nothing is started on any refusal. */
export async function play(game: string, d: PlayDeps): Promise<PlayWord | null> {
  if (!GAME.test(game)) return "unknown";
  const row = gamesRowOf(await d.readNow());
  const r = fromRow(row, game);
  if ("word" in r) return r.word;
  const exe = await findMoonlight(d.finder);
  if (exe === null) return "no-moonlight";
  if (!(await isPaired(d.run, r.uuid))) return "not-paired";
  if (!d.pace.take(d.now())) return null;
  return (await d.spawn(exe, moonlightArgs(r.uuid, r.title))) ? "started" : "failed";
}

/** The script that tells Oerba's page what Play came to, as the event it already listens for. Built from the fixed words and the
    id's digits alone, and throwing on anything else. */
export function playEventJs(word: string, game: string): string {
  if (!(PLAY_WORDS as readonly string[]).includes(word)) throw new Error("not a word");
  if (!GAME.test(game)) throw new Error("not a game");
  return `window.dispatchEvent(new CustomEvent("oerba-desktop", { detail: { play: "${word}", game: ${Number(game)} } }))`;
}
