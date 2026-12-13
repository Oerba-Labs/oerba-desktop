/* A workspace's request to open its app on a device (0.12.0; release 4 of the dev panel). OpenCode, or anything in a workspace, runs
   `lab device open` there, which holds one request on the asking port inside the workspace while it waits; this app, which already
   asks On-Demand each cycle which ports each of the person's running workspaces listens on, sees the asking port among them, reads
   the request at that port's own door, as the person, and answers it there. So the app dials the workspace, as its forwards do, and
   the workspace never reaches into the Mac, nor Oerba's own servers, which the wall around workspaces refuses them (the lab's plan,
   "Release 4's request, version 1", which the workspace's side is built to as well).

   Pure: the shape of what is read, held exactly, and the addresses and words of what is sent. Nothing here fetches or opens anything
   (src/present/presence.ts does), so a test can read every decision. The request names no device, no address and no command: only
   Metro's port, which the app's own forward then dials, and the app chooses the rest. */

import { upstreamName } from "../relay/rules";
import { METRO_PORTS } from "../sim/decide";

/** The asking port: four or five digits, as On-Demand's doors need, below Linux's range of given ports (TOOL_PORTS), and one
    number both sides hold. Never offered as a forward, and refused by one (src/relay/manager.ts). */
export const ASK_PORT = 17357;

/** The most bytes of a request read: the workspace's side serves well under it. */
export const MAX_ASK_BYTES = 4096;

export type AskPlatform = "android" | "ios";
export interface Ask { id: string; platform: AskPlatform; port: number; by: string }
export type Answer = "opened" | "declined" | "refused" | "failed";

/** The request's keys, every one of them and nothing else: a request of another version, or with a key this app does not know, is
    not read, rather than read in part. */
const KEYS = ["ask", "by", "id", "platform", "port", "v"] as const;

/** Who is asking, as the prompt names them: a plain name of at most 30 characters (letters, digits, spaces, `.`, `_`, `-`, starting
    with a letter or digit, no two spaces together), or "An agent". The workspace chose it, so it is only ever words in the prompt. */
export function byName(v: unknown): string {
  // A name that begins as Oerba's, macOS's or Apple's own would read as the app's or the system's words in a bar or a prompt: not taken.
  return typeof v === "string" && !/^(?:oerba|macos|apple)/i.test(v) && /^[A-Za-z0-9](?:[A-Za-z0-9._-]| (?! ))*(?![\s\S])/.test(v) && v.length <= 30 && !v.endsWith(" ") ? v : "An agent";
}

/** The request read at the asking port's `/request`, held to version 1's shape exactly; null for anything else. iOS is read, so
    that it is answered with the reason it is refused, rather than left unanswered. */
export function parseAsk(body: Record<string, unknown> | null): Ask | null {
  if (body === null) return null;
  const keys = Object.keys(body).sort();
  if (keys.length !== KEYS.length || keys.some((k, i) => k !== KEYS[i])) return null;
  const { v, id, ask, platform, port } = body;
  if (v !== 1 || ask !== "open") return null;
  if (typeof id !== "string" || !/^[0-9a-f]{16}(?![\s\S])/.test(id)) return null;
  if (platform !== "android" && platform !== "ios") return null;
  if (typeof port !== "number" || !METRO_PORTS.includes(port)) return null;
  return { id, platform, port, by: byName(body["by"]) };
}

/** The address of the asking port's route in a workspace, `https://17357--main--<workspace>--<owner>.ondemand.oerba.dev/<route>`,
    built by the forwards' own rule, or null for a name it refuses. */
export function askUrl(owner: string, name: string, route: "request" | "answer"): string | null {
  const host = upstreamName(ASK_PORT, name, owner);
  return host === null ? null : `https://${host}/${route}`;
}

/** The answer's body: version 1, the request's id, what happened, the device's name and a sentence, each cut short. */
export function answerBody(id: string, answer: Answer, device: string, why: string): string {
  const cut = (s: string, n: number): string => s.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, n);
  return JSON.stringify({ v: 1, id, answer, device: cut(device, 60), why: cut(why, 200) });
}

/** The least time after the person said Not now to a workspace before it may ask them again: until then its requests are declined
    without a prompt, saying why, so that an agent asking in a loop cannot put a question in front of the person each cycle. */
export const NOT_NOW_QUIET_MS = 5 * 60_000;

/** The least time between two requests of one workspace that reached the person, by a question or an open: a request within it is
    declined with no question, so that an agent asking in a loop can neither reopen the app on the emulator each cycle nor, once the
    person has said Open, put the question before them each cycle. A request that went no further (Metro not listening) does not
    count, so an agent that starts Metro and asks again is not held back. */
export const ASK_GAP_MS = 60_000;

/** The most questions put before the person in an hour, every workspace together; past it, requests are declined unasked. */
export const MAX_PROMPTS_AN_HOUR = 10;

/** The requests seen, by id, so that one is never asked about twice; when each workspace was last told Not now, and last reached the
    person; and when the person was last asked. In memory only: a request outliving the app is asked about again once, and a quit
    clears the quiet times, which is the safer way to be wrong than a file a workspace's answers could fill. */
export class AskMemory {
  private readonly seen = new Set<string>();
  private readonly notNow = new Map<string, number>();
  private readonly reached = new Map<string, number>();
  private prompts: number[] = [];

  /** The gap and the hour's most are the constants above; a test gives others. */
  constructor(private readonly gapMs = ASK_GAP_MS, private readonly maxPrompts = MAX_PROMPTS_AN_HOUR) {}

  /** A request of this workspace reached the person, by a question or an open, at this time. */
  answered(key: string, at: number): void { this.reached.set(key, at); }

  /** Whether this workspace's last request to reach the person was within the gap. */
  tooSoon(key: string, at: number): boolean {
    const t = this.reached.get(key);
    return t !== undefined && at - t < this.gapMs;
  }

  /** The person was asked, at this time. */
  prompted(at: number): void { this.prompts = [...this.prompts.filter((t) => at - t < 3_600_000), at]; }

  /** Whether another question may be put before the person: fewer than the hour's most in the last hour. */
  mayPrompt(at: number): boolean { return this.prompts.filter((t) => at - t < 3_600_000).length < this.maxPrompts; }

  /** True the first time an id is given (and remembers it); false after. At most 200 ids are kept, the oldest let go first. */
  first(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    while (this.seen.size > 200) this.seen.delete(this.seen.values().next().value as string);
    return true;
  }

  /** The person said Not now to this workspace, at this time. */
  declined(key: string, at: number): void { this.notNow.set(key, at); }

  /** Whether this workspace was told Not now within the quiet time; entries older than it are let go. */
  quiet(key: string, at: number, quietMs = NOT_NOW_QUIET_MS): boolean {
    const t = this.notNow.get(key);
    if (t === undefined) return false;
    if (at - t >= quietMs) { this.notNow.delete(key); return false; }
    return true;
  }
}
