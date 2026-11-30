/* The dev panel's Browser tab (0.7.0): one view below the bar, showing a page of a workspace's web dev server through its forward on
   this Mac's localhost (so a secure context, as on the workspace's own machine), at a phone's, a tablet's or a desktop's size, with
   Reload and DevTools. Its page runs the developer's code, so it is a stranger:
   - its role ("browser") lets its top frame and its frames be pages of that workspace's own forwards alone (src/policy/navigation.ts);
     a link anywhere else is held for the bar, which shows its host, and opens in the system browser only when the person presses it
     there, once the bar has shown it unchanged for a second: a press in the page is no sign the person chose the link, since the
     page can make any click one (src/shell/hardening.ts);
   - its requests may reach that workspace's own forwards alone (browserRequestAllowed): not another program's port on this Mac, nor
     another workspace's, nor the tailnet as the person, nor the LAN, nor the internet;
   - its session is the workspace's own and in memory alone (browserPartition): its cookies and storage never meet another
     workspace's, Oerba's or the simulator's, are kept while the app runs, and are gone when it quits;
   - what its session's network does that is not a request of the page's, and so is not vetted (DevTools' own fetches, a source map
     the page names among them; WebRTC's TCP; WebTransport), goes nowhere but to its own forwards, by a proxy that fails (fenceRules),
     set before the page loads (the page is not shown if it cannot be); and WebRTC may use no UDP at all;
   - it gets no preload, and every permission (fullscreen and the pointer's lock among them), download, device and window is refused,
     as for every view (src/shell/hardening.ts).
   It is opened by the person's own choices: the Browser tab chosen, a port chosen in its picker, the panel opened on the tab it was
   left on, or, while the panel is on that tab, Oerba's page taken to another of their running workspaces' rooms. */

import { session, WebContentsView, type BrowserWindow, type WebContents, type WebPreferences } from "electron";
import { externalTarget, type NavPolicy } from "../policy/navigation";
import { browserLinks, external, refusals, setRole } from "../shell/hardening";
import { browserFrame, browserPartition, browserRequestAllowed, devtoolsOwnRequest, fenceRules, webLabel, type Rect, type Size } from "./browse";

/** What the Browser tab shows: a workspace's port, by its owner and name, and the number its forward took on this Mac. */
export interface WebTarget { owner: string; name: string; remote: number; local: number }

/** What the bar says of the Browser tab. */
export interface WebState {
  /** The port button's words: the workspace and port shown (`demo · 5173`), or what to do. */
  label: string;
  size: Size;
  /** Why nothing is shown, or what is under way; empty while a page is shown and quiet. */
  status: string;
  loading: boolean;
  /** Whether a page is shown. */
  shown: boolean;
  devtools: boolean;
  /** How many of the shown page's requests were refused for reaching outside its workspace (a font from a CDN, say). */
  refused: number;
  /** A link out of the page, held for the person's press in the bar; empty when none. */
  held: string;
}

export const CHOOSE_PORT = "Choose a port";

/** How long the bar must have shown a held link, unchanged, before a press there opens it: a page that swaps its link as the pointer
    leaves it, for the bar, gets nothing opened. */
export const HELD_SETTLE_MS = 1000;

export const freshWebState = (): WebState => ({ label: CHOOSE_PORT, size: "phone", status: "", loading: false, shown: false, devtools: false, refused: 0, held: "" });

export interface WebHooks {
  window(): BrowserWindow | null;
  /** The numbers this workspace's forwards took on this Mac now (src/relay/manager.ts). */
  forwards(owner: string, name: string): number[];
  /** What the bar says of the tab changed. */
  changed(s: Partial<WebState>): void;
  /** A key the person pressed in the page, before the page has it: true when the panel took it (Expand's, src/sim/split.ts). */
  key?(input: Electron.Input): boolean;
}

export class PanelBrowser {
  private view: WebContentsView | null = null;
  private shownTarget: WebTarget | null = null;
  private partition: string | null = null;
  private rect: Rect | null = null;
  private zoom = 1;
  private refused = 0;
  /** The latest link out of the shown page, held for the bar; and the one the bar was last told of, and when. */
  private held: string | null = null;
  private shownHeld: { url: string; at: number } | null = null;
  /** The size it draws at; kept while the app runs, for every workspace. */
  size: Size = "phone";
  /** The sessions whose requests are already vetted here: each is made once, and its filter set once. */
  private readonly filtered = new Set<string>();
  /** The last change of a session's fence: true once it has taken, false if it could not be set (the self-test's). */
  fenced: Promise<boolean> = Promise.resolve(true);

  constructor(private readonly policy: NavPolicy, private readonly safe: WebPreferences, private readonly hooks: WebHooks) {
    browserLinks.hold = (wc, url) => this.hold(wc, url);
  }

  /** The workspace and port shown, or null. */
  get target(): WebTarget | null { return this.shownTarget; }
  /** The shown page's contents (the self-test's). */
  get contents(): WebContents | null { return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null; }

  /** Shows a page of this workspace's port: the view made in the workspace's own session, or kept when it is that workspace's. */
  show(t: WebTarget): void {
    const win = this.hooks.window();
    const partition = browserPartition(t.owner, t.name);
    if (!win || partition === null) return;
    // A view whose contents has gone (closed from elsewhere) is let go, and a new one made.
    if (this.view && this.view.webContents.isDestroyed()) {
      if (!win.isDestroyed()) win.contentView.removeChildView(this.view);
      this.view = null;
    }
    // Another workspace's page goes first, with its view: a view's session is fixed when it is made.
    if (this.view && this.partition !== partition) this.drop();
    this.shownTarget = t;
    this.partition = partition;
    this.vet(partition);
    const fenced = this.allow();
    this.refused = 0;
    this.held = null;
    this.shownHeld = null;
    if (!this.view) {
      // No preload: the workspace's page gets no bridge of any kind.
      const view = new WebContentsView({ webPreferences: { ...this.safe, partition } });
      this.view = view;
      const wc = view.webContents;
      setRole(wc, "browser");
      // WebRTC uses no UDP, so the page cannot send STUN or TURN packets to an address it names (they are not requests, and the
      // filter below never sees them); its TCP goes through the session's fence (allow).
      wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      win.contentView.addChildView(view);
      const mine = (): boolean => this.view === view;
      wc.on("did-start-loading", () => { if (mine()) this.hooks.changed({ loading: true }); });
      wc.on("did-stop-loading", () => { if (mine()) this.hooks.changed({ loading: false }); });
      // The zoom is the session's for the host; it is put back after each navigation, so that 127.0.0.1 or [::1] keeps it too.
      // A navigation of its own (a reload among them) lets go of a link it held.
      wc.on("did-navigate", () => { if (mine()) { this.applyZoom(); this.letGo(); } });
      wc.on("did-fail-load", (_e, code, desc, _url, isMainFrame) => {
        if (!mine() || !isMainFrame || code === -3) return;   // -3: a load given up for another, which says nothing
        this.hooks.changed({ status: `Could not load the page (${String(desc).slice(0, 60)}).`, loading: false });
      });
      wc.on("devtools-opened", () => { if (mine()) this.hooks.changed({ devtools: true }); });
      wc.on("devtools-closed", () => { if (mine()) this.hooks.changed({ devtools: false }); });
      // Expand's key reaches the panel even while the page has the keyboard; the page never sees it.
      wc.on("before-input-event", (e, input) => { if (mine() && this.hooks.key?.(input)) e.preventDefault(); });
    }
    this.place();
    this.hooks.changed({ label: webLabel(t.name, t.remote), status: "", shown: true, loading: true, refused: 0, held: "" });
    // Loaded once the fence has taken, so that nothing of the page's session goes out before it; not at all if it could not be set.
    const view = this.view;
    void fenced.then((ok) => {
      if (this.view !== view || this.shownTarget !== t || view.webContents.isDestroyed()) return undefined;
      if (!ok) { this.unfenced(t); return undefined; }
      return view.webContents.loadURL(`http://localhost:${t.local}/`);
    }).catch(() => undefined);
  }

  /** The column's place below the bar, or null to hide the page (another tab, or the panel stepped aside). */
  layout(rect: Rect | null): void {
    this.rect = rect;
    this.place();
  }

  setSize(size: Size): void {
    this.size = size;
    this.place();
    this.hooks.changed({ size });
  }

  reload(): void {
    if (this.contents) { this.contents.reload(); return; }
    if (this.shownTarget) this.show(this.shownTarget);
  }

  /** DevTools for the shown page, in a window of its own; pressed again, closed. */
  devtools(): void {
    const wc = this.contents;
    if (!wc || !this.shownTarget) return;
    if (wc.isDevToolsOpened()) wc.closeDevTools();
    else wc.openDevTools({ mode: "detach", activate: true, title: `${webLabel(this.shownTarget.name, this.shownTarget.remote)} · DevTools` });
  }

  /** A link out of the shown page (src/shell/hardening.ts), held for the bar: the latest alone, shown there by its host. */
  hold(wc: WebContents, url: string): void {
    if (!this.shownTarget || this.contents !== wc) return;
    this.held = url.slice(0, 2048);
    this.tell();
  }

  /** The held link, pressed in the bar: opened in the system browser, once, if it is the one the bar has shown, unchanged for a
      second, and still an https address. A press on a link changed meanwhile opens nothing; the bar shows the new one. */
  openHeld(): void {
    const shown = this.shownHeld;
    if (shown === null || this.held !== shown.url || Date.now() - shown.at < HELD_SETTLE_MS) { refusals.push("linkout:unsettled"); return; }
    this.letGo();
    const target = externalTarget(shown.url);
    if (target !== null) external.open(target);
  }

  /** The held link let go, and the bar told. */
  private letGo(): void {
    if (this.held === null && this.shownHeld === null) return;
    this.held = null;
    this.shownHeld = null;
    this.hooks.changed({ held: "" });
  }

  /** The fence could not be set: the page is not shown, and the tab says so. */
  private unfenced(t: WebTarget): void {
    this.drop();
    this.hooks.changed({ label: webLabel(t.name, t.remote), status: "Could not keep this page to its workspace, so it is not shown. Choose it again above." });
  }

  /** The relay's forwards changed: the page may reach what its workspace has open now, and goes when its own forward has stopped. */
  forwardsChanged(): void {
    const t = this.shownTarget;
    if (!t) return;
    void this.allow().then((ok) => { if (!ok && this.shownTarget === t) this.unfenced(t); });
    if (this.policy.browserPorts.includes(t.local)) return;
    this.drop();
    this.hooks.changed({ label: webLabel(t.name, t.remote), status: `${t.name}'s ${t.remote} is no longer open on this Mac. Choose it again above.` });
  }

  /** The page goes, its DevTools with it, and with them what it was allowed. The workspace's session stays, in memory, for the next. */
  drop(): void {
    const v = this.view;
    const was = this.partition;
    this.view = null;
    this.shownTarget = null;
    this.partition = null;
    if (was !== null) {
      this.fenced = this.fence(was, []);
      // What the page's session still has open goes too: a fence moved does not close a connection already made.
      void session.fromPartition(was).closeAllConnections().catch(() => undefined);
    }
    this.held = null;
    this.shownHeld = null;
    this.policy.browserPorts = [];
    if (v) {
      const win = this.hooks.window();
      if (!v.webContents.isDestroyed()) {
        if (v.webContents.isDevToolsOpened()) v.webContents.closeDevTools();
        v.webContents.close();
      }
      if (win && !win.isDestroyed()) win.contentView.removeChildView(v);
    }
    this.hooks.changed({ label: CHOOSE_PORT, status: "", shown: false, loading: false, devtools: false, refused: 0, held: "" });
  }

  /** What the page may reach and go to: the numbers its workspace's forwards took on this Mac, none while nothing is shown; and its
      session's fence moved to match. */
  private allow(): Promise<boolean> {
    const t = this.shownTarget;
    this.policy.browserPorts = t ? this.hooks.forwards(t.owner, t.name) : [];
    if (this.partition !== null) this.fenced = this.fence(this.partition, this.policy.browserPorts);
    return this.fenced;
  }

  /** A workspace's session's fence: its network goes to a proxy that fails, but to these forwards (src/sim/browse.ts, fenceRules). */
  private fence(partition: string, ports: readonly number[]): Promise<boolean> {
    return session.fromPartition(partition).setProxy(fenceRules(ports)).then(() => true, () => false);
  }

  /** Every request of a workspace's session is vetted, once its session is made: only while that workspace's page is the one shown, and
      only to its own forwards. A session whose page has gone reaches nothing. */
  private vet(partition: string): void {
    if (this.filtered.has(partition)) return;
    this.filtered.add(partition);
    session.fromPartition(partition).webRequest.onBeforeRequest((details, callback) => {
      // DevTools' own frontend is served in the page's session: its requests are let through, the page's never.
      const fromPage = details.webContentsId === undefined || details.webContentsId === this.view?.webContents.id;
      if (devtoolsOwnRequest(details.url, fromPage)) { callback({ cancel: false }); return; }
      const ok = this.partition === partition && browserRequestAllowed(details.url, this.policy.browserPorts);
      if (!ok) {
        refusals.push(`browser-request:${details.url.slice(0, 80)}`);
        if (this.partition === partition) { this.refused++; this.tell(); }
      }
      callback({ cancel: !ok });
    });
  }

  /** The count of refusals and the held link, said to the bar at most four times a second: a page can ask for hundreds at once. */
  private tellTimer: NodeJS.Timeout | null = null;
  private tell(): void {
    if (this.tellTimer) return;
    this.tellTimer = setTimeout(() => {
      this.tellTimer = null;
      if (!this.shownTarget) return;
      const held = this.held ?? "";
      if (held !== (this.shownHeld?.url ?? "")) this.shownHeld = held === "" ? null : { url: held, at: Date.now() };
      this.hooks.changed({ refused: this.refused, held });
    }, 250);
    this.tellTimer.unref?.();
  }

  private place(): void {
    const v = this.view;
    if (!v) return;
    if (this.rect === null) { v.setVisible(false); return; }
    const f = browserFrame(this.size, this.rect);
    v.setBounds({ x: f.x, y: f.y, width: f.width, height: f.height });
    v.setVisible(f.width > 0 && f.height > 0);
    this.zoom = f.zoom;
    this.applyZoom();
  }

  private applyZoom(): void {
    const wc = this.contents;
    if (wc && Math.abs(wc.getZoomFactor() - this.zoom) > 0.0001) wc.setZoomFactor(this.zoom);
  }
}
