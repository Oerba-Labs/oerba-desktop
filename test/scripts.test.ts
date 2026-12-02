import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";

// Every shell script the pack and the release run parses, each on its own: bash runs a script as it reads it, so an unclosed quote
// near its end would let a release build, notarise and staple before it stopped short of its last checks. (`bash -n a b` checks a
// alone, the rest being its arguments.)
test("every shell script parses", () => {
  const scripts = readdirSync("scripts").filter((f) => f.endsWith(".sh"));
  assert.ok(scripts.includes("release.sh") && scripts.includes("lib-pack.sh"), scripts.join(" "));
  for (const f of scripts) assert.doesNotThrow(() => execFileSync("/bin/bash", ["-n", `scripts/${f}`], { stdio: "pipe" }), f);
});
