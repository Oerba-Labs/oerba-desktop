import { test } from "node:test";
import assert from "node:assert/strict";
import { answerBody, AskMemory, askUrl, ASK_GAP_MS, ASK_PORT, byName, MAX_ASK_BYTES, MAX_PROMPTS_AN_HOUR, NOT_NOW_QUIET_MS, parseAsk } from "../src/present/ask";
import { parsePorts, TOOL_PORTS } from "../src/present/ports";
import { RelayManager } from "../src/relay/manager";

const good = { v: 1, id: "0123456789abcdef", ask: "open", platform: "android", port: 8081, by: "OpenCode" };

test("the asking port is one On-Demand's doors take, outside the given ports, and its reads are small", () => {
  assert.equal(ASK_PORT, 17357);
  assert.ok(ASK_PORT >= 1024 && ASK_PORT < TOOL_PORTS.from);
  assert.equal(MAX_ASK_BYTES, 4096);
  // On-Demand's list keeps it, so that the presence can see a workspace asking; the presence keeps it out of every offer.
  assert.deepEqual(parsePorts({ ports: [{ network: "tcp", port: ASK_PORT }, { network: "tcp", port: 8081 }] }), [8081, ASK_PORT]);
});

test("a request of version 1's shape is read, and nothing else is", () => {
  assert.deepEqual(parseAsk(good), { id: "0123456789abcdef", platform: "android", port: 8081, by: "OpenCode" });
  assert.deepEqual(parseAsk({ ...good, port: 19000 }), { id: "0123456789abcdef", platform: "android", port: 19000, by: "OpenCode" });
  // iOS is read, so that it is answered with why it is refused.
  assert.equal(parseAsk({ ...good, platform: "ios" })?.platform, "ios");
  const bad: Record<string, unknown>[] = [
    { ...good, v: 2 }, { ...good, v: "1" }, { ...good, ask: "drive" }, { ...good, platform: "web" }, { ...good, platform: "Android" },
    { ...good, port: 3000 }, { ...good, port: "8081" }, { ...good, port: 8081.5 }, { ...good, id: "0123456789ABCDEF" }, { ...good, id: "0123456789abcde" },
    { ...good, id: "0123456789abcdef0" }, { ...good, id: "0123456789abcdef\n" }, { ...good, extra: 1 },
  ];
  for (const b of bad) assert.equal(parseAsk(b), null, JSON.stringify(b));
  const { by: _by, ...noBy } = good;
  assert.equal(parseAsk(noBy), null, "every key is there");
  assert.equal(parseAsk(null), null);
});

test("who asks is a plain name of at most 30 characters, or An agent", () => {
  for (const ok of ["OpenCode", "Claude Code", "my-agent_2.0", "A", "x".repeat(30)]) assert.equal(byName(ok), ok);
  for (const bad of ["", " OpenCode", "OpenCode ", "Open  Code", "x".repeat(31), "Oerba\nsays", "<b>x</b>", "Ünicode", 7, null, "a‮b", "-dash", "Oerba", "oerba says", "OERBA Desktop", "macOS", "MacOS update", "Apple", "apple-care"]) assert.equal(byName(bad), "An agent", String(bad));
  assert.equal(parseAsk({ ...good, by: "Evil\u0007Bell" })?.by, "An agent");
});

test("the request and its answer are read and sent at the asking port's own door, by the forwards' rule", () => {
  assert.equal(askUrl("Alice", "Demo", "request"), "https://17357--main--demo--alice.ondemand.oerba.dev/request");
  assert.equal(askUrl("alice", "demo", "answer"), "https://17357--main--demo--alice.ondemand.oerba.dev/answer");
  for (const [o, n] of [["alice", "a.b"], ["a--b", "demo"], ["alice", "demo.evil.example"], ["alice", ""], ["al ice", "demo"]]) assert.equal(askUrl(o!, n!, "request"), null);
});

test("an answer is version 1, the request's id, one of four words, and its words cut and plain", () => {
  assert.deepEqual(JSON.parse(answerBody("0123456789abcdef", "opened", "Medium Phone API 37.0", "")), { v: 1, id: "0123456789abcdef", answer: "opened", device: "Medium Phone API 37.0", why: "" });
  const long = JSON.parse(answerBody("0123456789abcdef", "failed", "d".repeat(100), "w\n".repeat(300)));
  assert.equal(long.device.length, 60);
  assert.equal(long.why.length, 200);
  assert.ok(!/[\x00-\x1f]/.test(long.why));
});

test("a request is asked about once, and a Not now keeps a workspace quiet for five minutes", () => {
  const m = new AskMemory();
  assert.equal(m.first("0123456789abcdef"), true);
  assert.equal(m.first("0123456789abcdef"), false);
  for (let i = 0; i < 250; i++) m.first(i.toString(16).padStart(16, "0"));
  assert.equal(m.first("0123456789abcdef"), true, "the oldest are let go past 200");
  assert.equal(NOT_NOW_QUIET_MS, 5 * 60_000);
  assert.equal(m.quiet("alice/demo", 0), false);
  m.declined("alice/demo", 1_000);
  assert.equal(m.quiet("alice/demo", 1_000 + NOT_NOW_QUIET_MS - 1), true);
  assert.equal(m.quiet("bob/demo", 2_000), false, "another workspace is not quietened");
  assert.equal(m.quiet("alice/demo", 1_000 + NOT_NOW_QUIET_MS), false);
  assert.equal(m.quiet("alice/demo", 1_000 + NOT_NOW_QUIET_MS - 1), false, "and the entry is let go");
});

test("a workspace that reached the person waits a minute before its next request is heard, and ten questions an hour is the most", () => {
  assert.equal(ASK_GAP_MS, 60_000);
  assert.equal(MAX_PROMPTS_AN_HOUR, 10);
  const m = new AskMemory();
  assert.equal(m.tooSoon("alice/demo", 0), false, "a workspace never heard is not too soon");
  m.answered("alice/demo", 1_000);
  assert.equal(m.tooSoon("alice/demo", 1_000 + ASK_GAP_MS - 1), true);
  assert.equal(m.tooSoon("bob/demo", 1_000), false, "another workspace has a gap of its own");
  assert.equal(m.tooSoon("alice/demo", 1_000 + ASK_GAP_MS), false);
  for (let i = 0; i < MAX_PROMPTS_AN_HOUR; i++) { assert.equal(m.mayPrompt(i * 1_000), true, String(i)); m.prompted(i * 1_000); }
  assert.equal(m.mayPrompt(MAX_PROMPTS_AN_HOUR * 1_000), false, "every workspace together");
  assert.equal(m.mayPrompt(3_600_000), true, "the first question of the hour has gone by");
  const quick = new AskMemory(0, 1);
  quick.answered("alice/demo", 5);
  assert.equal(quick.tooSoon("alice/demo", 5), false, "a gap of nothing holds nothing back");
  quick.prompted(5);
  assert.equal(quick.mayPrompt(6), false);
});

test("no forward is made of the asking port", async () => {
  const m = new RelayManager({ target: () => { throw new Error("never dialled"); } });
  const r = await m.tryStart("alice", "demo", ASK_PORT);
  assert.ok("why" in r && /asks this app/.test(r.why), JSON.stringify(r));
  assert.deepEqual(m.list(), []);
});
