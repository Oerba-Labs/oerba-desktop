/* The setup screen's checks. Every one only reads: it looks for a file, asks Tailscale for its state, or asks Oerba who
   is asking. The things that touch the system are passed in, so a test stands in for them. */

import type { Probes, TailscaleState } from "./state";
import { readWho, type Who } from "./who";

export const TAILSCALE_APP = "/Applications/Tailscale.app";
export const TAILSCALE_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
/** The one set of arguments ever given to Tailscale: it reports, and changes nothing. */
export const TAILSCALE_ARGS: readonly string[] = ["status", "--json"];
/** What makes Tailscale's one program answer as its command line. Without it, and without a terminal's own variables, which an
    app opened from the Finder has not got, it tries to open its window instead and says "The Tailscale GUI failed to start". */
export const TAILSCALE_ENV: Readonly<Record<string, string>> = { TAILSCALE_BE_CLI: "1" };

/** Takes the program's standard output, or null where it could not be run or gave nothing. Run without a shell, with `env`
    added to the app's own environment. */
export type RunStatus = (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Promise<string | null>;

/** What is kept of `tailscale status --json`: its backend state, and this device's own node key, which is public. */
export interface TailscaleSeen { state: TailscaleState; deviceKey: string | null }

const asObject = (stdout: string | null): Record<string, unknown> | null => {
  if (stdout === null) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { return null; }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
};

/** This device's node key, the public half of what it proves itself with on its tailnet, or null for anything of another shape. */
export function parseDeviceKey(stdout: string | null): string | null {
  const self = asObject(stdout)?.["Self"];
  if (typeof self !== "object" || self === null) return null;
  const key = (self as Record<string, unknown>)["PublicKey"];
  return typeof key === "string" && /^nodekey:[0-9a-f]{64}$/.test(key) ? key : null;
}

/** Reads the backend state from `tailscale status --json`. */
export function parseBackendState(stdout: string | null): TailscaleState {
  const parsed = asObject(stdout);
  if (parsed === null) return "unreadable";
  const state = parsed["BackendState"];
  if (typeof state !== "string") return "unreadable";
  if (state === "Running") return "running";
  if (state === "NeedsLogin") return "needs-login";
  if (state === "Stopped") return "stopped";
  return "other";
}

export async function probeTailscale(run: RunStatus): Promise<TailscaleSeen> {
  let out: string | null = null;
  try { out = await run(TAILSCALE_CLI, TAILSCALE_ARGS, TAILSCALE_ENV); } catch { out = null; }
  return { state: parseBackendState(out), deviceKey: parseDeviceKey(out) };
}

const MAX_BODY = 100_000;

export interface OerbaAnswer { answered: boolean; who: Who | null }
export type FetchLike = (url: string, init: { signal: AbortSignal; redirect: "manual"; headers: Record<string, string> }) => Promise<{ status: number; text(): Promise<string> }>;

/** Oerba answers when /api/who returns 200 and a JSON object. Anything else (no route, a timeout, a refusal) is no answer. */
export async function probeOerba(fetchFn: FetchLike, origin: string, timeoutMs = 6000): Promise<OerbaAnswer> {
  try {
    const res = await fetchFn(`${origin}/api/who`, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual", headers: { accept: "application/json" } });
    if (res.status !== 200) return { answered: false, who: null };
    const text = await res.text();
    if (text.length > MAX_BODY) return { answered: false, who: null };
    const who = readWho(JSON.parse(text));
    return who === null ? { answered: false, who: null } : { answered: true, who };
  } catch {
    return { answered: false, who: null };
  }
}

export interface ProbeDeps {
  exists: (path: string) => boolean;
  run: RunStatus;
  fetchFn: FetchLike;
  oerbaOrigin: string;
  timeoutMs?: number;
}

export async function probeAll(d: ProbeDeps): Promise<Probes> {
  const tailscaleInstalled = d.exists(TAILSCALE_APP);
  const [seen, oerba] = await Promise.all([
    tailscaleInstalled ? probeTailscale(d.run) : Promise.resolve<TailscaleSeen>({ state: "unreadable", deviceKey: null }),
    probeOerba(d.fetchFn, d.oerbaOrigin, d.timeoutMs),
  ]);
  // The key is of use only where Oerba did not answer, so it is dropped where it did.
  return { tailscaleInstalled, tailscale: seen.state, deviceKey: oerba.answered ? null : seen.deviceKey, oerba };
}
