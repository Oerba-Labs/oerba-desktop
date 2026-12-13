/* The dev panel's bar: its tabs, iOS, Android and Browser (0.7.0, Device and Browser; the platforms apart since 0.11.0); on a
   platform's, the device button (it asks the main process for that platform's picker, which the main process makes from simctl's or
   the SDK's own list; no device is named from here), the workspace and app it shows and what the panel is doing; on Browser, the port button (the main process makes its picker from what the workspace
   listens on; no port is named from here), a link out of the page held for a press (its host, the address in its title),
   the sizes, Reload, DevTools and Expand; and Close. Down its left edge, the grip (0.7.1), dragged to share the window with Oerba's
   page, double-clicked for an even split, or moved by the arrow keys; it says only where the pointer is, and the main process
   decides the width (src/sim/split.ts). Every word from the main process is set with textContent. */

import { COMMAND_MAX } from "../devsetup/steps";

type Tab = "ios" | "android" | "browser";
type Size = "phone" | "tablet" | "desktop" | "fill";
interface WebState { label: string; size: Size; status: string; loading: boolean; shown: boolean; devtools: boolean; refused: number; held: string }
interface BarState { device: string; app: string; status: string; loading: boolean; tab: Tab; platform: "ios" | "android"; pressing: boolean; web: Partial<WebState>; filled: boolean; expanded: boolean; look: unknown; setup: unknown; driving: unknown }
type Action = "devices" | "close" | "tab-ios" | "tab-android" | "tab-browser" | "ports" | "reload" | "devtools" | "size-phone" | "size-tablet" | "size-desktop" | "size-fill" | "open-link" | "split" | "expand" | "stop-drive";
// Set up a device (0.9.0), as the main process sends it (src/devsetup/controller.ts, SetupBar).
interface SetupStep { id: string; title: string; detail: string; who: string; status: string; command: string | null; open: string | null; openLabel: string; ticks: string }
interface SetupPlatform { platform: string; title: string; steps: SetupStep[]; done: number; total: number; ready: boolean; next: string | null }
interface SetupBar { view: string; ios: SetupPlatform; android: SetupPlatform; prompt: string; left: number; mine: number; checked: string; copied: string | null; back: boolean }
type Phase = "start" | "move" | "end" | "nudge";
interface Bridge {
  getState(): Promise<unknown>;
  onState(cb: (state: unknown) => void): void;
  act(action: Action | string): Promise<void>;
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
  const tab: Tab = s.tab === "browser" || s.tab === "android" ? s.tab : "ios";
  wear(s.look);
  document.body.classList.toggle("web", tab === "browser");
  document.body.classList.toggle("filled", s.filled !== false);
  const expanded = tab === "browser" && s.expanded === true;
  document.body.classList.toggle("expanded", expanded);
  el("expand").textContent = expanded ? "Restore" : "Expand";
  el("expand").setAttribute("aria-pressed", String(expanded));
  el("expand").title = expanded ? "Bring Oerba's page back (\u21E7\u2318\u21A9, or Esc here)" : "Give the page the whole window (\u21E7\u2318\u21A9)";
  for (const t of ["ios", "android", "browser"] as const) el(`tab-${t}`).setAttribute("aria-selected", String(tab === t));
  // While a device starts, the other platform's tab waits for it (the main process refuses it meanwhile too).
  const platform = s.platform === "android" ? "android" : "ios";
  for (const p of ["ios", "android"] as const) {
    const held = s.pressing === true && p !== platform;
    (el(`tab-${p}`) as HTMLButtonElement).disabled = held;
    el(`tab-${p}`).title = held ? "Wait for the device that is starting" : p === "ios" ? "iOS: a workspace's app on an iPhone simulator" : "Android: a workspace's app on an emulator";
  }

  // The device's name, or, with none shown, what the button does.
  const device = typeof s.device === "string" ? s.device.slice(0, 60) : "";
  el("name").textContent = device !== "" ? device : tab === "android" ? "Choose an emulator" : "Choose a simulator";
  el("name").classList.toggle("placeholder", device === "");
  el("app").textContent = typeof s.app === "string" ? s.app.slice(0, 80) : "";
  const said = typeof s.status === "string" ? s.status : "";
  // A workspace's agent driving the app (0.14.0): who, from the first action, with Stop, in the place of the app's name and the status.
  // The name is the main process's, a plain one of at most 30 characters, and only ever set as text.
  const driving = tab === "android" && typeof s.driving === "string" && s.driving !== "" ? s.driving.slice(0, 90) : null;
  document.querySelector("header")?.classList.toggle("driven", driving !== null);
  el("drivingby").textContent = driving === null ? "" : `${driving} is driving`;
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

  // Set up a device, on a platform's tab, while the main process says it is shown.
  const setup = tab !== "browser" ? asSetup(s.setup) : null;
  // The body's class is not "setup": that is the section's own, which is hidden until the body says it is shown.
  document.body.classList.toggle("setting-up", setup !== null);
  if (setup) drawSetup(setup);

  // Below the bar, while there is no picture of the phone, or no page: what is under way, or why not, with a spinner while it is.
  const note = tab === "browser" ? (shown ? "" : webSaid) : said;
  el("note").textContent = note.slice(0, 240);
  document.querySelector("header")?.classList.toggle("busy", tab !== "browser" && said !== "");
  document.body.classList.toggle("loading", tab === "browser" ? web.loading === true && !shown : s.loading === true);
}

/* Set up a device (0.9.0). Drawn from the main process's state alone, every word set with textContent; a press is a button's
   data-act, which the preload passes on only if it is one of Set up's own words (src/devsetup/steps.ts, isSetupAction). The checks
   come back every few seconds: the screen is drawn again only when something but the time of the check changed, keeping the
   keyboard's place and the scroll. */
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(99, Math.floor(v))) : 0);

function asPlatform(raw: unknown): SetupPlatform | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const steps = Array.isArray(o["steps"]) ? (o["steps"] as unknown[]).slice(0, 12) : [];
  return {
    platform: str(o["platform"], 10), title: str(o["title"], 20), done: num(o["done"]), total: num(o["total"]), ready: o["ready"] === true, next: typeof o["next"] === "string" ? o["next"].slice(0, 80) : null,
    steps: steps.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null).map((x) => ({
      id: str(x["id"], 30), title: str(x["title"], 80), detail: str(x["detail"], 300), who: str(x["who"], 10), status: str(x["status"], 10),
      // A command is shown whole or not at all: Copy copies the main process's own, which must be what was read.
    command: typeof x["command"] === "string" && x["command"].length <= COMMAND_MAX ? x["command"] : null, open: typeof x["open"] === "string" ? x["open"].slice(0, 30) : null, openLabel: str(x["openLabel"], 40), ticks: str(x["ticks"], 120),
    })),
  };
}

function asSetup(raw: unknown): SetupBar | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const ios = asPlatform(o["ios"]);
  const android = asPlatform(o["android"]);
  if (!ios || !android) return null;
  return { view: str(o["view"], 10), ios, android, prompt: str(o["prompt"], 4000), left: num(o["left"]), mine: num(o["mine"]), checked: str(o["checked"], 60), copied: typeof o["copied"] === "string" ? o["copied"].slice(0, 30) : null, back: o["back"] === true };
}

function h(tag: string, cls: string | null, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function act(label: string, action: string, cls = ""): HTMLButtonElement {
  const b = h("button", cls || null, label) as HTMLButtonElement;
  b.type = "button";
  b.dataset["act"] = action;
  return b;
}

const WHO: Record<string, string> = { you: "You", either: "You or your agent", oerba: "Oerba" };
const MARK: Record<string, string> = { done: "Done", next: "Next", waiting: "Waiting", oerba: "Oerba's" };

/** The checked line and Check now, and what else a screen's foot holds. */
function foot(s: SetupBar, more: HTMLElement[]): HTMLElement {
  const f = h("div", "sfoot");
  f.append(h("span", "checked", s.checked), act("Check now", "setup-check"), ...more);
  return f;
}

function cardsView(s: SetupBar): HTMLElement[] {
  const out: HTMLElement[] = [h("h1", null, "Set up a device"), h("p", "lede", "A workspace's app runs on a simulator on this Mac. Each needs its tools once, and every step ticks itself when Oerba sees it done.")];
  for (const p of [s.ios, s.android]) {
    const ios = p.platform === "ios";
    const card = h("div", `pcard${p.ready ? " ready" : ""}`);
    const head = h("div", "phead");
    const names = h("div", "pnames");
    names.append(h("span", "ptitle", p.title), h("span", "psub", ios ? "an iPhone simulator, with Xcode" : "an emulator, with Android Studio"));
    head.append(names, h("span", `pill${p.ready ? " ok" : ""}`, p.ready ? "Ready" : `${p.done} of ${p.total}`));
    const segs = h("div", "segs");
    segs.setAttribute("aria-hidden", "true");
    for (let i = 0; i < p.total; i++) segs.append(h("span", i < p.done ? "seg on" : "seg"));
    card.append(head, segs);
    if (p.ready) {
      card.append(h("p", "pnext", ios ? "Ready: an iPhone can run the workspace's app." : "Ready: an emulator can run the workspace's app."));
      if (!s.back) card.append(act(ios ? "Start an iPhone" : "Start an emulator", ios ? "setup-start" : "setup-start-android", "primary"));
      else card.append(act("See the steps", ios ? "setup-ios" : "setup-android"));
    } else {
      card.append(h("p", "pnext", `Next: ${p.next ?? ""}`), act(p.done > 0 ? "Continue" : "Set up", ios ? "setup-ios" : "setup-android", "primary"));
    }
    out.push(card);
  }
  const agent = h("div", "pcard sunk");
  agent.append(h("span", "ptitle", "Let your agent do it"), h("p", "pnext", "What is left, as a prompt for Claude Code, OpenCode or another agent in a terminal on this Mac."), act("Copy for your agent", "setup-agent"));
  out.push(agent, h("p", "small", "Oerba only checks. It installs nothing on this Mac."), foot(s, s.back ? [act("Back to the device", "setup-close")] : []));
  return out;
}

function stepsView(s: SetupBar, p: SetupPlatform): HTMLElement[] {
  const title = h("div", "titlerow");
  title.append(h("h1", null, p.title), h("span", "count", `${p.done} of ${p.total} done`));
  const list = h("ol", "steps");
  for (const st of p.steps) {
    const li = h("li", `step ${st.status}`);
    const mark = h("span", `mark ${st.status}`, st.status === "done" ? "✓" : "");
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", MARK[st.status] ?? "");
    const body = h("div", "sbody");
    const row = h("div", "srow");
    row.append(h("span", "stitle", st.title), h("span", `who ${st.who}`, WHO[st.who] ?? ""));
    body.append(row);
    // A detail that leads into its command ends in a colon; until the step is next, its command is not shown, so it ends in a stop.
    if (st.status !== "done") body.append(h("p", "detail", st.status === "next" ? st.detail : st.detail.replace(/:\s*$/, ".")));
    if (st.status === "next") {
      if (st.command) {
        const cmd = h("div", "cmd");
        cmd.append(h("code", null, st.command), act(s.copied === st.id ? "Copied" : "Copy", `copy:${st.id}`, "copy"));
        body.append(cmd);
      }
      const line = h("div", "sline");
      if (st.open) line.append(act(st.openLabel, `open:${st.id}`));
      line.append(h("span", "ticks", st.ticks));
      body.append(line);
    }
    li.append(mark, body);
    list.append(li);
  }
  return [act("‹ Set up a device", "setup-cards", "backlink"), title, list, foot(s, [act("Copy for your agent", "setup-agent")])];
}

function agentView(s: SetupBar): HTMLElement[] {
  const box = h("div", "promptbox");
  const head = h("div", "prompthead");
  head.append(h("span", "count", s.left === 0 ? "Nothing left" : `${s.left} ${s.left === 1 ? "step" : "steps"} left, ${s.mine} of them yours`), act(s.copied === "agent" ? "Copied" : "Copy", "setup-copy-agent", "primary"));
  box.append(head, h("pre", "prompt", s.prompt));
  const stays = h("div", "stays");
  const chips = h("div", "chips");
  for (const c of ["An Apple ID, in the App Store", "Your password (sudo)", "Accepting a licence", "Android Studio's first run"]) chips.append(h("span", "chip", c));
  stays.append(h("span", "ptitle", "Stays with you"), chips);
  return [
    act("‹ Set up a device", "setup-cards", "backlink"),
    h("h1", null, "Let your agent do it"),
    h("p", "lede", "Paste this into Claude Code, OpenCode or another agent in a terminal on this Mac. It is what is left, in order, and each step ticks here as Oerba sees it done."),
    box, stays,
    h("p", "small", "Oerba runs none of it: your agent does, in your terminal, as you."),
  ];
}

let setupKey = "";
function drawSetup(s: SetupBar): void {
  const root = el("setup");
  const key = JSON.stringify({ ...s, checked: "" });
  if (key === setupKey) {
    const c = root.querySelector(".checked");
    if (c) c.textContent = s.checked;
    return;
  }
  const sameView = setupKey !== "" && (JSON.parse(setupKey) as { view?: string }).view === s.view;
  setupKey = key;
  const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.dataset["act"] ?? null : null;
  const top = root.scrollTop;
  const view = s.view === "ios" ? stepsView(s, s.ios) : s.view === "android" ? stepsView(s, s.android) : s.view === "agent" ? agentView(s) : cardsView(s);
  root.replaceChildren(...view);
  root.scrollTop = sameView ? top : 0;
  if (focused !== null) for (const b of Array.from(root.querySelectorAll<HTMLElement>("[data-act]"))) if (b.dataset["act"] === focused) { b.focus(); break; }
}

if (bridge) {
  bridge.onState(draw);
  el("setup").addEventListener("click", (e) => {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-act]") : null;
    const a = b?.dataset["act"];
    if (a) void bridge.act(a);
  });
  void bridge.getState().then(draw);
  const on = (id: string, action: Action): void => { el(id).addEventListener("click", () => { void bridge.act(action); }); };
  on("device", "devices");
  on("close", "close");
  on("stopdrive", "stop-drive");
  on("tab-ios", "tab-ios");
  on("tab-android", "tab-android");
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
