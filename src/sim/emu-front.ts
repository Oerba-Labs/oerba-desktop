/* The Android dev panel's helper (0.10.0): Oerba's own small server, run in a utility process of the app's (Electron's Node, so no Node
   need be installed), in front of Expo's serve-emu, which draws and drives the emulator. It is built apart from the app
   (scripts/stage-serve-emu.mjs) into Resources/serve-emu/oerba/front.mjs, beside what it serves: serve-emu's router and ws, bundled
   (dist/serve-emu.mjs), the hub's page (client/) and scrcpy's server for the device (vendor/), each as the build staged and pinned them.

   It listens on the Mac's loopback alone, at a port the system gives, and mints a token of 32 random bytes that only the app learns, by
   the utility process's own channel (never the command line, the environment or its output). The page's first load carries the token,
   which becomes an HttpOnly cookie of the front's own origin, held in the panel's in-memory session. Every request must name the front's
   own address as its Host, come from its own page and carry the cookie; the routes it passes on are src/sim/emu-rules.ts's, for the one
   emulator it was started for. Nothing is fetched: scrcpy's server is checked against its carried digest before anything starts, and the
   helper stops if it is not that. serve-emu's own code to fetch that server, and its update check, are carried but never reached: the
   server is where serve-emu looks, the variable that would move its address is never in the environment the app builds
   (src/sim/android-run.ts, androidEnv), and the router never calls the check. Started with words of the app's own (the serial and
   the AVD's name) and an environment the app built (src/sim/emu-server.ts). */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { avdLabel } from "./android";
import { configurePage, cookieToken, deviceList, oneDevice, frontArgs, frontOrigin, hostOk, isClientFile, route, sameOrigin, socketRoute, tokenCookie, type FrontMessage } from "./emu-rules";

/** scrcpy's server, which serve-emu pushes to the device: the release serve-emu pins, as GitHub gives its size and digest. */
export const SCRCPY = { file: "scrcpy-server-v4.0", size: 732_226, sha256: "84924bd564a1eb6089c872c7521f968058977f91f5ff02514a8c74aff3210f3a" } as const;

type Parent = { postMessage(m: unknown): void; on(e: "message", f: (e: { data: unknown }) => void): void };
const parent = (process as unknown as { parentPort?: Parent }).parentPort;
/** To the app: by the utility process's port, or, under plain Node in the unit tests, by its IPC channel. */
const tell = (m: FrontMessage): void => { if (parent) parent.postMessage(m); else process.send?.(m); };

const quit = (why: string): never => { tell({ type: "failed", why }); process.exit(1); };

const args = frontArgs(process.argv[2], process.argv[3]);
if (args === null) quit("it was not named an emulator");
const [serial, avd] = args as [string, string];
const name = avdLabel(avd);

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

const jar = path.join(root, "vendor", SCRCPY.file);
let jarBytes: Buffer = Buffer.alloc(0);
try { jarBytes = readFileSync(jar); } catch { quit("scrcpy's server is missing"); }
if (jarBytes.length !== SCRCPY.size || createHash("sha256").update(jarBytes).digest("hex") !== SCRCPY.sha256) quit("scrcpy's server is not the one carried");

// The page and its files, read once, now: what is served is what was staged.
const client = path.join(root, "client");
const TYPES: Record<string, string> = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".ico": "image/x-icon" };
const files = new Map<string, { bytes: Buffer; type: string }>();
const walk = (rel: string): void => {
  for (const n of readdirSync(path.join(client, rel))) {
    const r = `${rel}/${n}`;
    const abs = path.join(client, r);
    if (statSync(abs).isDirectory()) walk(r);
    else if (isClientFile(r)) files.set(r, { bytes: readFileSync(abs), type: TYPES[path.extname(n)] ?? "application/octet-stream" });
  }
};
walk("");
const page = configurePage(readFileSync(path.join(client, "index.html"), "utf8"), serial);
if (page === null) quit("the page could not be made");

const token = randomBytes(32).toString("base64url");
const same = (a: string | null, b: string): boolean => { if (a === null) return false; const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

interface EmuRouter {
  handleRequest(r: Request): Promise<Response>;
  authorizeUpgrade(r: Request): boolean;
  ensure(serial: string): Promise<{ serial: string }>;
  attachWebSocket(s: unknown, o: { serial: string; video: boolean; frameMeta: boolean; request: Request }): void;
  stopAll(): Promise<void> | void;
}
interface Ws { send(d: string): void; on(e: "close", f: () => void): void; close(): void }
interface Wss { handleUpgrade(req: http.IncomingMessage, socket: unknown, head: Buffer, cb: (ws: Ws) => void): void }
const emu = (await import(pathToFileURL(path.join(root, "dist", "serve-emu.mjs")).href)) as {
  createRouter(o: object): EmuRouter;
  fromWsSocket(ws: Ws): unknown;
  WebSocketServer: new (o: { noServer: true; maxPayload: number }) => Wss;
};
// scrcpy streams H.264 encoded on the device, so nothing encodes on the Mac (serve-emu's other source runs ffmpeg from the PATH).
// Sixty frames a second, serve-emu's own command line's default (its router's is 30), which scrcpy's software encoder in the emulator
// sustains at its default size cap of 1280 (0.10.1).
const router = emu.createRouter({ serial, streamMode: "scrcpy", sessionToken: token, maxFps: 60, streamSettings: { transport: "websocket" } });
const wss = new emu.WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

let port = 0;

/** A request for serve-emu: the front's own path, the page's headers but its cookie, and the token as serve-emu asks for it. */
function toRouter(req: http.IncomingMessage, p: string, search: string): Request {
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const k = req.rawHeaders[i]!.toLowerCase();
    if (k !== "cookie" && k !== "authorization") headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
  }
  headers.set("authorization", `Bearer ${token}`);
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : (Readable.toWeb(req) as unknown as ReadableStream);
  return new Request(`${frontOrigin(port)}${p}${search}`, { method, headers, ...(body ? { body, duplex: "half" } : {}) } as RequestInit);
}

const server = http.createServer((req, res) => {
  const end = (code: number): void => { res.writeHead(code, { "Cache-Control": "no-store" }); res.end(); };
  if (!hostOk(req.headers.host, port)) { end(421); return; }
  const method = req.method ?? "GET";
  const r = route(method, req.url ?? "/", serial);
  const u = new URL(req.url ?? "/", "http://front.invalid");
  // The first load: the token in the address becomes the cookie, and the address drops it.
  if (r.kind === "page" && u.searchParams.has("token")) {
    if (u.searchParams.getAll("token").length === 1 && same(u.searchParams.get("token"), token)) {
      res.writeHead(302, { Location: "/", "Set-Cookie": tokenCookie(token), "Cache-Control": "no-store" });
      res.end();
    } else end(401);
    return;
  }
  if (!same(cookieToken(req.headers.cookie), token) || !sameOrigin(req.headers, port)) { end(401); return; }
  const plain = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  switch (r.kind) {
    case "page":
      res.writeHead(200, { ...plain, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "frame-ancestors 'none'" });
      res.end(page);
      return;
    case "file": {
      const f = files.get(r.path);
      if (!f) { end(404); return; }
      res.writeHead(200, { ...plain, "Content-Type": f.type });
      res.end(f.bytes);
      return;
    }
    case "devices":
      res.writeHead(200, { ...plain, "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(deviceList(serial, name)));
      return;
    case "serve-emu":
      void (async () => {
        try {
          const out = await router.handleRequest(toRouter(req, r.path, u.search));
          res.statusCode = out.status;
          out.headers.forEach((v, k) => { if (k !== "set-cookie") res.setHeader(k, v); });
          res.setHeader("Cache-Control", "no-store");
          if (!out.body) { res.end(); return; }
          const b = Readable.fromWeb(out.body as unknown as import("node:stream/web").ReadableStream);
          b.once("error", () => res.destroy());
          res.once("close", () => b.destroy());
          b.pipe(res);
        } catch { if (!res.headersSent) end(502); else res.destroy(); }
      })();
      return;
    case "emu-devices":
      void (async () => {
        try {
          const out = await router.handleRequest(toRouter(req, "/api/devices", ""));
          const one = out.ok ? oneDevice(await out.json(), serial) : null;
          if (one === null) { end(502); return; }
          res.writeHead(200, { ...plain, "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(one));
        } catch { if (!res.headersSent) end(502); else res.destroy(); }
      })();
      return;
    case "refused":
      tell({ type: "refused", what: `${method} ${u.pathname}` });
      end(403);
      return;
    default:
      end(404);
  }
});

server.on("upgrade", (req: http.IncomingMessage, socket: import("node:net").Socket, head: Buffer) => {
  const kind = socketRoute(req.url ?? "/", serial);
  if (kind === null || !hostOk(req.headers.host, port) || req.headers.origin !== frontOrigin(port) || !same(cookieToken(req.headers.cookie), token)) {
    if (kind === null) tell({ type: "refused", what: `socket ${new URL(req.url ?? "/", "http://front.invalid").pathname}` });
    socket.destroy();
    return;
  }
  if (kind === "devices") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      // As the hub's own: a heartbeat, the list, and a heartbeat every two seconds while it is open.
      const say = (m: object): void => { try { ws.send(JSON.stringify(m)); } catch { /* closed */ } };
      say({ type: "heartbeat" });
      say({ type: "device-list", devices: deviceList(serial, name) });
      const t = setInterval(() => say({ type: "heartbeat" }), 2000);
      ws.on("close", () => clearInterval(t));
    });
    return;
  }
  if (kind === "silent") { wss.handleUpgrade(req, socket, head, () => undefined); return; }
  const u = new URL(req.url ?? "/", "http://front.invalid");
  const request = toRouter(req, "/ws", u.search);
  if (!router.authorizeUpgrade(request)) { socket.destroy(); return; }
  void (async () => {
    try { await router.ensure(serial); } catch { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      router.attachWebSocket(emu.fromWsSocket(ws), { serial, video: u.searchParams.get("video") !== "0", frameMeta: u.searchParams.get("frame-meta") === "1", request });
    });
  })();
});

let stopping = false;
/** Stops serve-emu's sessions (scrcpy's server on the device among them), then the process. */
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.close();
  try { await router.stopAll(); } catch { /* going anyway */ }
  process.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { void stop(); });
parent?.on("message", (e) => { if ((e.data as { type?: unknown } | null)?.type === "stop") void stop(); });
process.on("message", (m) => { if ((m as { type?: unknown } | null)?.type === "stop") void stop(); });

server.listen(0, "127.0.0.1", () => {
  const a = server.address();
  port = typeof a === "object" && a !== null ? a.port : 0;
  tell({ type: "ready", port, token });
});
