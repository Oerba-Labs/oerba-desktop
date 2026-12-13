/* A GET of a JSON object from Oerba or On-Demand, held to a timeout, no redirects, a size cap and an object or nothing, and sent with
   no credential of the session's (no cookie, no stored login): both know the person by their tailnet address alone. */

export interface PresentResponse { status: number; body: ReadableStream<Uint8Array> | null }
export type PresentFetch = (url: string, init: { signal: AbortSignal; redirect: "manual"; credentials: "omit"; headers: Record<string, string>; method?: "POST"; body?: string }) => Promise<PresentResponse>;

export async function getJsonObject(fetchFn: PresentFetch, url: string, timeoutMs = 8000, maxBytes = 2_000_000): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual", credentials: "omit", headers: { accept: "application/json" } });
    if (res.status !== 200 || res.body === null) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A GET of a file's bytes (0.13.0: a workspace's Swift project, src/present/swift.ts), held as the JSON GET is, and to exactly the
    size the list gave: more, or fewer, is null. */
export async function getBytes(fetchFn: PresentFetch, url: string, size: number, timeoutMs = 60_000): Promise<Buffer | null> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual", credentials: "omit", headers: { accept: "application/octet-stream" } });
    if (res.status !== 200 || res.body === null) { await res.body?.cancel().catch(() => undefined); return null; }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.byteLength;
      if (got > size) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return got === size ? Buffer.concat(chunks) : null;
  } catch {
    return null;
  }
}

/** A POST of a JSON body (0.12.0: the answer to a workspace's request, src/present/ask.ts), held as the GET is: a timeout, no
    redirects, no credential of the session's. Whether it arrived: a 2xx. Its body is never read. */
export async function postJson(fetchFn: PresentFetch, url: string, body: string, timeoutMs = 8000): Promise<boolean> {
  try {
    const res = await fetchFn(url, { method: "POST", body, signal: AbortSignal.timeout(timeoutMs), redirect: "manual", credentials: "omit", headers: { "content-type": "application/json" } });
    await res.body?.cancel().catch(() => undefined);
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

/** What a workspace's driving port said to a GET of `/next` (0.14.0; src/present/drive.ts): nothing waits (a 204), a body (a 200), or it
    failed (any other status, no answer, a body too large or not a JSON object). Held as the JSON GET is: a timeout, no redirects, a size
    cap, no credential of the session's; and it can be given up at once, by the session's own signal, when the session ends. */
export type NextRead = { kind: "none" } | { kind: "body"; body: Record<string, unknown> } | { kind: "failed" };

export async function getNext(fetchFn: PresentFetch, url: string, signal: AbortSignal, timeoutMs = 25_000, maxBytes = 4096): Promise<NextRead> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), redirect: "manual", credentials: "omit", headers: { accept: "application/json" } });
    if (res.status === 204) { await res.body?.cancel().catch(() => undefined); return { kind: "none" }; }
    if (res.status !== 200 || res.body === null) { await res.body?.cancel().catch(() => undefined); return { kind: "failed" }; }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return { kind: "failed" }; }
      chunks.push(value);
    }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? { kind: "body", body: parsed as Record<string, unknown> } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}
