import { test } from "node:test";
import assert from "node:assert/strict";
import { LOOK_NEXT_JS, LOOK_NOW_JS, LOOK_TOKENS, OWN_LOOK, parseLook, sameLook, schemeOf } from "../src/present/look";

const dusk = { ground: "#13101D", surface: "#1A1627", sunk: "#221D33", rule: "#2F2943", ink: "#F3F1F9", ink2: "#D0CBE0", muted: "#A8A1C1", accent: "#B99DF2", onacc: "#13101D", "accent-soft": "#2B2246", done: "#6FD29B", "done-soft": "#12271D", warn: "#EBB35E", "warn-soft": "#2A2112" };

test("each of Oerba's themes is light or dark as Oerba has it; none, or a name it does not have, is the device's", () => {
  assert.equal(schemeOf(null), "system");
  assert.equal(schemeOf("light"), "light");
  for (const t of ["dark", "dusk", "halloween", "matrix"]) assert.equal(schemeOf(t), "dark", t);
  for (const t of ["system", "Dark", "", "sepia", 7, undefined]) assert.equal(schemeOf(t), "system", String(t));
});

test("a palette is taken whole, every colour #RRGGBB, or not at all", () => {
  assert.deepEqual(parseLook({ theme: "dusk", tokens: dusk }), { scheme: "dark", palette: dusk });
  assert.deepEqual(parseLook({ theme: "dusk", tokens: { ...dusk, ground: " #13101d " } }).palette?.ground, "#13101D");
  for (const bad of ["red", "#13101", "#13101DFF", "rgb(1, 2, 3)", "#13101D; background: url(x)", "", 5]) {
    assert.deepEqual(parseLook({ theme: "dusk", tokens: { ...dusk, accent: bad } }), { scheme: "dark", palette: null }, String(bad));
  }
  const missing: Record<string, string> = { ...dusk };
  delete missing.warn;
  assert.equal(parseLook({ theme: "dark", tokens: missing }).palette, null);
  assert.deepEqual(parseLook({ theme: "light" }), { scheme: "light", palette: null });
  assert.deepEqual(parseLook(null), OWN_LOOK);
  assert.deepEqual(parseLook("dark"), OWN_LOOK);
  // Nothing but the bar's own names is kept.
  assert.deepEqual(Object.keys(parseLook({ theme: "dusk", tokens: { ...dusk, extra: "#000000" } }).palette ?? {}).sort(), [...LOOK_TOKENS].sort());
});

test("two looks are the same only when their scheme and every colour are", () => {
  assert.ok(sameLook(parseLook({ theme: "dusk", tokens: dusk }), parseLook({ theme: "halloween", tokens: dusk })));
  assert.ok(!sameLook(parseLook({ theme: "dusk", tokens: dusk }), parseLook({ theme: "light", tokens: dusk })));
  assert.ok(!sameLook(parseLook({ theme: "dusk", tokens: dusk }), parseLook({ theme: "dusk", tokens: { ...dusk, ink: "#FFFFFF" } })));
});

test("the reading code reads the theme's attribute and the bar's colours, and waits on the attribute and the device's scheme", () => {
  assert.match(LOOK_NOW_JS, /getAttribute\("data-theme"\)/);
  for (const n of LOOK_TOKENS) assert.ok(LOOK_NOW_JS.includes(`"${n}"`), n);
  assert.match(LOOK_NEXT_JS, /attributeFilter: \["data-theme"\]/);
  assert.match(LOOK_NEXT_JS, /prefers-color-scheme: dark/);
});
