/* The forwards that are running, one for each (owner, workspace, port). The menu starts and stops them; the poll of /api/now
   stops those whose workspace is no longer started; quitting stops all. */

import { Forward, LIMITS } from "./forward";
import { upstreamName, type Upstream } from "./rules";
import { isStarted } from "../present/now";
import { ASK_PORT } from "../present/ask";
import { DRIVE_PORT } from "../present/drive";
import { SWIFT_PORT } from "../sim/decide";

export interface ForwardInfo { id: string; owner: string; name: string; remote: number; local: number }
export interface Started { owner: string; name: string; status: string }

/** The ports the menu offers for a workspace: the ones a dev server usually has (web servers, Metro, Expo). */
export const COMMON_PORTS: readonly number[] = [3000, 5173, 8000, 8080, 8081, 19000, 19006];   // web ports first, then Metro's and Expo's (policy/browser.ts)
export const MAX_FORWARDS = 16;

export const forwardId = (owner: string, name: string, remote: number): string => `${owner.toLowerCase()}/${name.toLowerCase()}:${remote}`;

export class RelayManager {
  private readonly running = new Map<string, { info: ForwardInfo; fw: Forward }>();
  private readonly starting = new Set<string>();

  /** The cookie names each workspace's forwards have set, by owner and workspace. In memory only: gone when the app quits. */
  private readonly jars = new Map<string, Set<string>>();

  constructor(private readonly upstream: Upstream, private readonly changed: () => void = () => undefined, private readonly limits: Partial<typeof LIMITS> = {}) {}

  /** What a forward's server allows at once (the tests read it). */
  connectionLimit(id: string): number | undefined { return this.running.get(id)?.fw.connectionLimit(); }

  list(): ForwardInfo[] { return [...this.running.values()].map((r) => r.info); }

  /** Starts a forward of a workspace's port, on the same number here where it is free. Returns it, or null when the
      name is not one a forward may dial, one is already running (it is returned), or no number near was free. */
  async start(owner: string, name: string, remote: number): Promise<ForwardInfo | null> {
    const r = await this.tryStart(owner, name, remote);
    return "info" in r ? r.info : null;
  }

  /** As start, saying in a few plain words why it did not; `fresh` is false for a forward that was already running. */
  async tryStart(owner: string, name: string, remote: number): Promise<{ info: ForwardInfo; fresh: boolean } | { why: string }> {
    const host = upstreamName(remote, name, owner);
    if (host === null) return { why: "this workspace's name cannot be reached from here" };
    // The asking port is the workspace's request to this app (src/present/ask.ts), never a dev server: a forward of it would let a
    // page on this Mac answer the request in the person's place.
    if (remote === ASK_PORT) return { why: "it is the port a workspace asks this app on, not a dev server" };
    // 0.13.0: a workspace's Swift project is served there to this app alone; a forward would hand its files to any page on this Mac.
    if (remote === SWIFT_PORT) return { why: "it is the port a workspace serves its Swift project to this app on, not a dev server" };
    // 0.14.0: a workspace's agent is asked for its next action there, by this app alone; a forward would let a page on this Mac read
    // what the agent asks, and answer in the person's place.
    if (remote === DRIVE_PORT) return { why: "it is the port a workspace's agent is driven through by this app, not a dev server" };
    const id = forwardId(owner, name, remote);
    const have = this.running.get(id);
    if (have) return { info: have.info, fresh: false };
    if (this.starting.has(id)) return { why: "it is already starting" };
    if (this.running.size + this.starting.size >= MAX_FORWARDS) return { why: "too many ports are open" };
    this.starting.add(id);
    try {
      const ws = `${owner.toLowerCase()}/${name.toLowerCase()}`;
      let jar = this.jars.get(ws);
      if (!jar) { jar = new Set(); this.jars.set(ws, jar); }
      // A page of one forward may call another of the same owner and workspace, and of no other.
      const sibling = (n: number): boolean => [...this.running.values()].some((r) => r.info.local === n && `${r.info.owner.toLowerCase()}/${r.info.name.toLowerCase()}` === ws);
      const fw = new Forward({ name: host, port: remote, upstream: this.upstream, sibling, cookies: jar, limits: this.limits });
      const taken = (n: number): boolean => [...this.running.values()].some((r) => r.info.local === n);
      let local: number;
      try { local = await fw.listen(remote, taken); } catch { await fw.close(); return { why: "no free port was found near it" }; }
      const info: ForwardInfo = { id, owner, name, remote, local };
      this.running.set(id, { info, fw });
      this.changed();
      return { info, fresh: true };
    } finally {
      this.starting.delete(id);
    }
  }

  async stop(id: string): Promise<void> {
    const r = this.running.get(id);
    if (!r) return;
    this.running.delete(id);
    // Said at once, before the listener has closed: the dev panel's Browser tab then stops reaching that number, which another
    // forward could take as soon as it is free.
    this.changed();
    await r.fw.close();
  }

  /** Called with each read of /api/now: a forward whose workspace is not among the started ones is stopped. */
  async reconcile(workspaces: readonly Started[]): Promise<void> {
    const live = new Set(workspaces.filter((w) => isStarted(w.status)).map((w) => `${w.owner.toLowerCase()}/${w.name.toLowerCase()}`));
    for (const r of [...this.running.values()]) {
      if (!live.has(`${r.info.owner.toLowerCase()}/${r.info.name.toLowerCase()}`)) await this.stop(r.info.id);
    }
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
    this.jars.clear();
  }
}
