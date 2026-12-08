import { test } from "node:test";
import assert from "node:assert/strict";
import { admitOffers, agentId, freshPortMemory, MAX_PORTS, metroOffers, OFFER_COOLDOWN_MS, TOOL_PORTS, ONDEMAND_API, onDemandPorts, parsePorts, STOPPED, stoppedOnDemand, workspaceUrl, type Reading } from "../src/present/ports";
import type { PresentFetch } from "../src/present/fetch";
import { buildMenu, labelsOf } from "../src/present/menu";
import type { NowModel } from "../src/present/now";

const AGENT_ID = "0c2f5d1a-7e4b-4f3a-9d6e-2b8c1f0a9e77";

test("On-Demand is asked at its own name, about a workspace of the forwards' shape alone", () => {
  assert.equal(ONDEMAND_API, "https://ondemand.oerba.dev");
  assert.equal(workspaceUrl(ONDEMAND_API, "Alice", "Demo"), "https://ondemand.oerba.dev/api/v2/users/alice/workspace/demo");
  for (const [o, n] of [["alice@github", "demo"], ["alice", "a.b"], ["alice", "../x"], ["al ice", "demo"], ["alice", "x?y"]]) assert.equal(workspaceUrl(ONDEMAND_API, o!, n!), null, `${o}/${n}`);
});

test("the agent is the one the forwards dial, `main`, and its id must be UUID-shaped", () => {
  const build = (agents: unknown[]) => ({ latest_build: { resources: [{ agents: null }, { agents }] } });
  assert.equal(agentId(build([{ name: "other", id: AGENT_ID }, { name: "main", id: AGENT_ID }])), AGENT_ID);
  assert.equal(agentId(build([{ name: "main", id: "../../users/me" }])), null);
  assert.equal(agentId(build([{ name: "other", id: AGENT_ID }])), null);
  for (const junk of [null, {}, { latest_build: null }, { latest_build: { resources: {} } }]) assert.equal(agentId(junk as Record<string, unknown> | null), null);
});

test("only TCP ports a forward could dial and carry are kept, each once, in order, and no more than MAX_PORTS", () => {
  const body = { ports: [{ port: 8081, network: "tcp", process_name: "node" }, { port: 22, network: "tcp" }, { port: 3000, network: "udp" }, { port: 5173, network: "tcp" }, { port: 8081, network: "tcp" }, { port: 70000, network: "tcp" }, { port: "9000", network: "tcp" }, { port: 5432, network: "tcp" }, { port: 6379, network: "tcp" }, null] };
  assert.deepEqual(parsePorts(body), [5173, 8081], "a database's port is not offered: the forwards carry HTTP alone");
  assert.deepEqual(parsePorts({ ports: [] }), []);
  assert.equal(parsePorts({}), null);
  assert.equal(parsePorts(null), null);
  assert.equal(parsePorts({ ports: Array.from({ length: 100 }, (_, i) => ({ port: 2000 + i, network: "tcp" })) })!.length, MAX_PORTS);
});

test("the reader asks for the workspace, then its agent's ports, and says null when either does not answer", async () => {
  const asked: string[] = [];
  const answers = new Map<string, unknown>([
    ["https://od.test/api/v2/users/alice/workspace/demo", { latest_build: { resources: [{ agents: [{ name: "main", id: AGENT_ID }] }] } }],
    [`https://od.test/api/v2/workspaceagents/${AGENT_ID}/listening-ports`, { ports: [{ port: 8081, network: "tcp" }] }],
  ]);
  const fetchFn: PresentFetch = async (url, init) => {
    asked.push(url);
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit", "no cookie or stored login goes with a read");
    const body = answers.get(url);
    if (body === undefined) return { status: 404, body: null };
    return { status: 200, body: new Response(JSON.stringify(body)).body };
  };
  const read = onDemandPorts(fetchFn, "https://od.test");
  assert.deepEqual(await read("alice", "demo"), [8081]);
  assert.deepEqual(asked, ["https://od.test/api/v2/users/alice/workspace/demo", `https://od.test/api/v2/workspaceagents/${AGENT_ID}/listening-ports`]);
  assert.equal(await read("alice", "stopped"), null);
  asked.length = 0;
  assert.equal(await read("alice", "a.b"), null);
  assert.deepEqual(asked, [], "a name not of the shape asks nothing");
});

test("On-Demand's record says a workspace is going or gone by its latest build's transition or a status that is not started", () => {
  const rec = (latest_build: unknown): Record<string, unknown> => ({ latest_build });
  for (const b of [{ transition: "stop", status: "pending" }, { transition: "stop", status: "running" }, { transition: "delete", status: "deleting" },
    { transition: "start", status: "stopping" }, { transition: "start", status: "stopped" }, { transition: "start", status: "failed" }, { status: "canceled" }])
    assert.equal(stoppedOnDemand(rec(b)), true, JSON.stringify(b));
  for (const b of [{ transition: "start", status: "running" }, { transition: "start", status: "starting" }, { transition: "start", status: "pending" },
    { status: "Running" }, { status: "x".repeat(21) }, { status: 7 }, {}, null, "stop"])
    assert.equal(stoppedOnDemand(rec(b)), false, JSON.stringify(b));
  assert.equal(stoppedOnDemand(null), false);
  assert.equal(stoppedOnDemand({}), false);
});

test("the reader says a stopping workspace is stopped, and asks for no ports", async () => {
  const asked: string[] = [];
  const fetchFn: PresentFetch = async (url) => {
    asked.push(url);
    const body = { latest_build: { transition: "stop", status: "stopping", resources: [{ agents: [{ name: "main", id: AGENT_ID }] }] } };
    return { status: 200, body: new Response(JSON.stringify(body)).body };
  };
  assert.equal(await onDemandPorts(fetchFn, "https://od.test")("alice", "demo"), STOPPED);
  assert.deepEqual(asked, ["https://od.test/api/v2/users/alice/workspace/demo"]);
});

test("an offer is earned when Metro starts listening, never on the first read, once, and not for what the panel shows", () => {
  const r = (ports: number[] | null, name = "demo"): Reading => ({ owner: "alice", name, ports });
  let m = metroOffers(freshPortMemory(), [r([8081])]);
  assert.deepEqual(m.offers, [], "the first read after the app starts is the baseline");
  m = metroOffers(freshPortMemory(), [r([3000])]);
  m = metroOffers(m.next, [r([3000, 8081])]);
  assert.deepEqual(m.offers, [{ owner: "alice", name: "demo", port: 8081 }]);
  m = metroOffers(m.next, [r([3000, 8081])]);
  assert.deepEqual(m.offers, [], "a port still listening is not offered again");
  m = metroOffers(m.next, [r(null)]);
  m = metroOffers(m.next, [r([8081])]);
  assert.deepEqual(m.offers, [], "a read that failed keeps what was known");
  m = metroOffers(m.next, []);
  m = metroOffers(m.next, [r([8081])]);
  assert.deepEqual(m.offers, [{ owner: "alice", name: "demo", port: 8081 }], "a workspace that stopped and started again is offered again");
  m = metroOffers(m.next, [r([]), r([], "web")]);
  m = metroOffers(m.next, [r([8081, 19000]), r([5173], "web")], (o) => o.port === 8081);
  assert.deepEqual(m.offers, [{ owner: "alice", name: "demo", port: 19000 }], "only Metro's ports, and not what the panel shows");
});

test("the menu offers the ports a workspace listens on when On-Demand has said, and the usual ones otherwise", () => {
  const now: NowModel = { isOwner: false, workspaces: [{ owner: "alice", name: "demo", status: "running" }, { owner: "alice", name: "web", status: "running" }], needs: [], deploys: [] };
  const labels = labelsOf(buildMenu({ inOerba: true, now, loginItem: false, paletteKey: true, chatKey: true, update: null, listening: new Map([["alice/demo", [4000, 8081]]]) }));
  const demo = labels.slice(labels.indexOf("  demo"), labels.indexOf("  web"));
  assert.deepEqual(demo, ["  demo", "    Open in Oerba", "    Open on localhost:4000", "    Open on localhost:8081", "    Open 8081 in Dev Panel"]);
  assert.ok(labels.includes("    Open on localhost:5173") && labels.includes("    Open 19000 in Dev Panel"), "a workspace not read is offered the usual ports");
  const quiet = labelsOf(buildMenu({ inOerba: true, now, loginItem: false, paletteKey: true, chatKey: true, update: null, listening: new Map([["alice/demo", []]]) }));
  assert.deepEqual(quiet.slice(quiet.indexOf("  demo"), quiet.indexOf("  web")), ["  demo", "    Open in Oerba"], "nothing listening, nothing offered");
});

test("an offer is made once a workspace in five minutes, whatever its code does with the port", () => {
  const last = new Map<string, number>();
  const demo = { owner: "alice", name: "demo", port: 8081 };
  assert.deepEqual(admitOffers([demo, { ...demo, port: 19000 }, { owner: "alice", name: "web", port: 8081 }], last, 0), [demo, { owner: "alice", name: "web", port: 8081 }], "one a workspace");
  assert.deepEqual(admitOffers([demo], last, OFFER_COOLDOWN_MS - 1), [], "not again within the cooldown");
  assert.deepEqual(admitOffers([{ owner: "Alice", name: "Demo", port: 19000 }], last, 1000), [], "the workspace's case does not matter");
  assert.deepEqual(admitOffers([demo], last, OFFER_COOLDOWN_MS), [demo], "again once it has passed");
  assert.ok(!last.has("alice/web") || last.get("alice/web") === 0);
  admitOffers([], last, 3 * OFFER_COOLDOWN_MS);
  assert.equal(last.size, 0, "old entries are let go");
});

test("a port in the range Linux hands to programs, where the workspace's tools listen, is not offered", () => {
  const body = { ports: [47784, 49374, 32767, 32768, 60999, 61000, 8081].map((port) => ({ port, network: "tcp" })) };
  assert.deepEqual(parsePorts(body), [8081, 32767, 61000]);
  assert.deepEqual(TOOL_PORTS, { from: 32768, to: 60999 });
});
