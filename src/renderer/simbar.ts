/* The dev panel's bar: its two tabs, Device and Browser (0.7.0); on Device, the device button (it asks the main process for the
   device picker, which the main process makes from simctl's own list; no device is named from here), the workspace and app it
   shows and what the panel is doing; on Browser, the port button (the main process makes its picker from what the workspace
   listens on; no port is named from here), a link out of the page held for a press (its host, the address in its title),
   the sizes, Reload and DevTools; and Close. Every word from the main process is set with
   textContent. */

type Tab = "device" | "browser";
type Size = "phone" | "tablet" | "desktop";
interface WebState { label: string; size: Size; status: string; loading: boolean; shown: boolean; devtools: boolean; refused: number; held: string }
interface BarState { device: string; app: string; status: string; loading: boolean; tab: Tab; web: Partial<WebState> }
type Action = "devices" | "close" | "tab-device" | "tab-browser" | "ports" | "reload" | "devtools" | "size-phone" | "size-tablet" | "size-desktop" | "open-link";
interface Bridge {
  getState(): Promise<unknown>;
  onState(cb: (state: unknown) => void): void;
  act(action: Action): Promise<void>;
}

const bridge = (window as unknown as { oerbaSimbar?: Bridge }).oerbaSimbar;
const el = (id: string): HTMLElement => document.getElementById(id)!;
const SIZES: readonly Size[] = ["phone", "tablet", "desktop"];

function draw(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const s = raw as Partial<BarState>;
  const web = (typeof s.web === "object" && s.web !== null ? s.web : {}) as Partial<WebState>;
  const tab: Tab = s.tab === "browser" ? "browser" : "device";
  document.body.classList.toggle("web", tab === "browser");
  el("tab-device").setAttribute("aria-selected", String(tab === "device"));
  el("tab-browser").setAttribute("aria-selected", String(tab === "browser"));

  if (typeof s.device === "string") el("name").textContent = s.device.slice(0, 60);
  el("app").textContent = typeof s.app === "string" ? s.app.slice(0, 80) : "";
  const said = typeof s.status === "string" ? s.status : "";
  el("status").textContent = said.slice(0, 120);

  el("portname").textContent = typeof web.label === "string" ? web.label.slice(0, 80) : "";
  const size: Size = SIZES.includes(web.size as Size) ? (web.size as Size) : "phone";
  for (const n of SIZES) el(`size-${n}`).setAttribute("aria-pressed", String(n === size));
  el("devtools").setAttribute("aria-pressed", String(web.devtools === true));
  const shown = web.shown === true;
  (el("reload") as HTMLButtonElement).disabled = !shown;
  (el("devtools") as HTMLButtonElement).disabled = !shown;
  const webSaid = typeof web.status === "string" ? web.status : "";
  const refused = typeof web.refused === "number" && web.refused > 0 ? Math.floor(web.refused) : 0;
  // While a page is shown, the bar's own line says it is loading, or how many of its requests reached outside its workspace.
  el("webstatus").textContent = shown ? (web.loading === true ? "Loading…" : refused > 0 ? `${refused} refused` : "") : "";
  el("webstatus").title = refused > 0 ? `${refused} of this page's requests were refused: it may reach its own workspace's forwards alone. DevTools names them.` : "";
  // A link out of the page, held: its host, opened in the system browser only by a press here.
  const held = shown && typeof web.held === "string" ? web.held.slice(0, 2048) : "";
  let host = "";
  try { host = held === "" ? "" : new URL(held).host; } catch { host = ""; }
  const heldEl = el("held") as HTMLButtonElement;
  heldEl.hidden = host === "";
  // A long host is shown by its end, where its own domain is: `accounts.example.com.<filler>.evil.example` shows `…evil.example`.
  heldEl.textContent = host === "" ? "" : `\u2197 ${host.length > 24 ? `\u2026${host.slice(-23)}` : host}`;
  heldEl.title = host === "" ? "" : `The page asked to open ${held.slice(0, 300)}. Press to open it in your browser.`;

  // Below the bar, while there is no picture of the phone, or no page: what is under way, or why not, with a spinner while it is.
  const note = tab === "browser" ? (shown ? "" : webSaid) : said;
  el("note").textContent = note.slice(0, 240);
  document.querySelector("header")?.classList.toggle("busy", tab === "device" && said !== "");
  document.body.classList.toggle("loading", tab === "browser" ? web.loading === true && !shown : s.loading === true);
}

if (bridge) {
  bridge.onState(draw);
  void bridge.getState().then(draw);
  const on = (id: string, action: Action): void => { el(id).addEventListener("click", () => { void bridge.act(action); }); };
  on("device", "devices");
  on("close", "close");
  on("tab-device", "tab-device");
  on("tab-browser", "tab-browser");
  on("port", "ports");
  on("reload", "reload");
  on("devtools", "devtools");
  on("held", "open-link");
  for (const n of SIZES) on(`size-${n}`, `size-${n}`);
}
