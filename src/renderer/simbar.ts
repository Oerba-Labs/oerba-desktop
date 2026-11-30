/* The dev panel's bar: its two tabs, Device and Browser (0.7.0); on Device, the device button (it asks the main process for the
   device picker, which the main process makes from simctl's own list; no device is named from here), the workspace and app it
   shows and what the panel is doing; on Browser, the port button (the main process makes its picker from what the workspace
   listens on; no port is named from here), a link out of the page held for a press (its host, the address in its title),
   the sizes, Reload, DevTools and Expand; and Close. Down its left edge, the grip (0.7.1), dragged to share the window with Oerba's
   page, double-clicked for an even split, or moved by the arrow keys; it says only where the pointer is, and the main process
   decides the width (src/sim/split.ts). Every word from the main process is set with textContent. */

type Tab = "device" | "browser";
type Size = "phone" | "tablet" | "desktop" | "fill";
interface WebState { label: string; size: Size; status: string; loading: boolean; shown: boolean; devtools: boolean; refused: number; held: string }
interface BarState { device: string; app: string; status: string; loading: boolean; tab: Tab; web: Partial<WebState>; filled: boolean; expanded: boolean; look: unknown }
type Action = "devices" | "close" | "tab-device" | "tab-browser" | "ports" | "reload" | "devtools" | "size-phone" | "size-tablet" | "size-desktop" | "size-fill" | "open-link" | "split" | "expand";
type Phase = "start" | "move" | "end" | "nudge";
interface Bridge {
  getState(): Promise<unknown>;
  onState(cb: (state: unknown) => void): void;
  act(action: Action): Promise<void>;
  resize(phase: Phase, x: number): void;
}

const bridge = (window as unknown as { oerbaSimbar?: Bridge }).oerbaSimbar;
const el = (id: string): HTMLElement => document.getElementById(id)!;
const SIZES: readonly Size[] = ["phone", "tablet", "desktop", "fill"];
// Oerba's palette (0.7.2, src/present/look.ts): the colours the bar wears, by the names its stylesheet uses. Every one #RRGGBB, or the
// bar keeps its own.
const LOOK: readonly string[] = ["ground", "surface", "sunk", "rule", "ink", "ink2", "muted", "accent", "onacc", "accent-soft", "done", "done-soft", "warn", "warn-soft"];
const HEX = /^#[0-9A-Fa-f]{6}$/;

function wear(raw: unknown): void {
  const p = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  const ok = p !== null && LOOK.every((n) => typeof p[n] === "string" && HEX.test(p[n] as string));
  const root = document.documentElement.style;
  for (const n of LOOK) {
    if (ok) root.setProperty(`--${n}`, p[n] as string);
    else root.removeProperty(`--${n}`);
  }
}

function draw(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const s = raw as Partial<BarState>;
  const web = (typeof s.web === "object" && s.web !== null ? s.web : {}) as Partial<WebState>;
  const tab: Tab = s.tab === "browser" ? "browser" : "device";
  wear(s.look);
  document.body.classList.toggle("web", tab === "browser");
  document.body.classList.toggle("filled", s.filled !== false);
  const expanded = tab === "browser" && s.expanded === true;
  document.body.classList.toggle("expanded", expanded);
  el("expand").textContent = expanded ? "Restore" : "Expand";
  el("expand").setAttribute("aria-pressed", String(expanded));
  el("expand").title = expanded ? "Bring Oerba's page back (\u21E7\u2318\u21A9, or Esc here)" : "Give the page the whole window (\u21E7\u2318\u21A9)";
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
  on("expand", "expand");

  // The grip. A press says where in the grip it was taken; each move after it, once a frame, where the pointer is on the screen
  // (the bar moves under it as the panel widens); letting go, where it ended. The pointer is held by the grip while it is pressed,
  // so the drag goes on over Oerba's page.
  const grip = el("grip");
  let dragging = false;
  let lastX = 0;
  let frame = 0;
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    lastX = e.screenX;
    try { grip.setPointerCapture(e.pointerId); } catch { /* the drag still follows while the pointer is over the grip */ }
    document.body.classList.add("dragging");
    bridge.resize("start", e.clientX);
  });
  grip.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    lastX = e.screenX;
    if (frame === 0) frame = requestAnimationFrame(() => { frame = 0; if (dragging) bridge.resize("move", lastX); });
  });
  const end = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    if (frame !== 0) { cancelAnimationFrame(frame); frame = 0; }
    if (e.type === "pointerup") lastX = e.screenX;
    document.body.classList.remove("dragging");
    bridge.resize("end", lastX);
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  grip.addEventListener("lostpointercapture", end);
  grip.addEventListener("dblclick", () => { void bridge.act("split"); });
  // The arrow keys move the grip: left widens the panel, right narrows it; with Shift, a long step.
  grip.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 64 : 16;
    bridge.resize("nudge", e.key === "ArrowLeft" ? step : -step);
  });
}
