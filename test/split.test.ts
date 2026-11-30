import { test } from "node:test";
import assert from "node:assert/strict";
import { clampWidth, columnWidth, DEVICE_WIDTH, dragWidth, evenWidth, freshSplit, GRIP, grabOffset, isExpandKey, MIN_PAGE, MIN_PANEL, parseSplit, serialiseSplit, SplitMemory } from "../src/sim/split";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("never dragged, the Device tab is a phone's width as before 0.7.1, and the Browser tab half the window", () => {
  const s = freshSplit();
  assert.equal(columnWidth(1200, "device", s), DEVICE_WIDTH);
  assert.equal(columnWidth(700, "device", s), 350);
  assert.equal(columnWidth(1200, "browser", s), 600);
  assert.equal(columnWidth(2560, "browser", s), 1280);   // a large display: Desktop at life size beside Oerba's page
  assert.equal(columnWidth(0, "device", s), 0);
});

test("a width asked for leaves Oerba's page room for the chat, and the panel room for its bar", () => {
  assert.equal(clampWidth(1200, 1100), 1200 - MIN_PAGE);
  assert.equal(clampWidth(1200, 100), MIN_PANEL);
  assert.equal(clampWidth(1200, 700), 700);
  assert.equal(clampWidth(1200, Number.NaN), 600);
  // A window too narrow for both is halved, as the panel always was.
  assert.equal(clampWidth(640, 500), 320);
  assert.equal(clampWidth(799, 600), 399);
  assert.equal(evenWidth(1501), 750);
});

test("each tab keeps the width it was dragged to; a double-click swaps it with an even split; Expand gives the Browser tab the window", () => {
  const s = { kept: { browser: 900 }, even: {}, expanded: false };
  assert.equal(columnWidth(1600, "browser", s), 900);
  assert.equal(columnWidth(1600, "device", s), DEVICE_WIDTH);
  assert.equal(columnWidth(1100, "browser", s), 700);   // the window made narrower holds it to MIN_PAGE
  assert.equal(columnWidth(1600, "browser", { ...s, even: { browser: true } }), 800);
  assert.equal(columnWidth(1600, "browser", { ...s, expanded: true }), 1600);
  assert.equal(columnWidth(1600, "device", { ...s, expanded: true }), DEVICE_WIDTH, "the Device tab is never expanded");
});

test("a drag puts the panel's edge where the pointer is, less where in the grip it was taken", () => {
  assert.equal(dragWidth(1200, 500, 3), 703);
  assert.equal(dragWidth(1200, 10, 3), 1200 - MIN_PAGE);
  assert.equal(dragWidth(1200, 1190, 3), MIN_PANEL);
  assert.equal(grabOffset(-5), 0);
  assert.equal(grabOffset(99), GRIP);
  assert.equal(grabOffset(Number.NaN), 0);
});

test("Expand's key is ⇧⌘↩ pressed, and no other", () => {
  const k = { type: "keyDown", key: "Enter", meta: true, shift: true, control: false, alt: false };
  assert.ok(isExpandKey(k));
  assert.ok(!isExpandKey({ ...k, type: "keyUp" }));
  assert.ok(!isExpandKey({ ...k, shift: false }));
  assert.ok(!isExpandKey({ ...k, meta: false }));
  assert.ok(!isExpandKey({ ...k, alt: true }));
  assert.ok(!isExpandKey({ ...k, control: true }));
  assert.ok(!isExpandKey({ ...k, key: "Escape" }));
  assert.ok(!isExpandKey({ ...k, isAutoRepeat: true }), "held down, only its first press counts");
  assert.ok(isExpandKey({ ...k, isAutoRepeat: false }));
});

test("the width file keeps each tab's dragged width alone, and anything odd in it is dropped", () => {
  assert.deepEqual(parseSplit(serialiseSplit({ device: 500, browser: 900 })), { device: 500, browser: 900 });
  assert.deepEqual(parseSplit("not json"), {});
  assert.deepEqual(parseSplit("null"), {});
  assert.deepEqual(parseSplit(JSON.stringify({ kept: { device: 12.5, browser: "900", other: 700 } })), {});
  assert.deepEqual(parseSplit(JSON.stringify({ kept: { device: 10, browser: 1e9 } })), {});
  const dir = mkdtempSync(path.join(tmpdir(), "oerba-split-"));
  try {
    const file = path.join(dir, "panel.json");
    const m = new SplitMemory(file);
    assert.deepEqual(m.kept, {});
    m.keep("browser", 812.4);
    assert.deepEqual(new SplitMemory(file).kept, {}, "written a moment later, not at once");
    m.keep("browser", 830);
    m.flush();
    assert.deepEqual(new SplitMemory(file).kept, { browser: 830 });
    m.flush();   // nothing waiting: nothing written
    assert.equal(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, "{");
    assert.deepEqual(new SplitMemory(file).kept, {});
    assert.ok(readFileSync(file, "utf8") === "{");
    new SplitMemory(null).keep("device", 500);   // no file: kept for the run alone, and nothing written
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
