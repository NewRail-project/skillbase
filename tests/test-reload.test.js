// tests/test-reload.test.js — смена rooms.testId в одной комнате (закрепление
// после Battle): когда перезагружать тест, что считать сбоем, какой вид показывать.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldReloadTest, reloadOutcome, reinforcementActive, showsBattle, RELOAD_RETRY_MS } from "../core/test-reload.js";

const base = { testId: "reinforce__P9", loadedTestId: "entry1", busy: false, lastFailedAt: 0, now: 100000 };

test("новый testId → загрузка; тот же, пустой или идущая загрузка → нет", () => {
  assert.equal(shouldReloadTest(base), true);
  assert.equal(shouldReloadTest({ ...base, loadedTestId: "reinforce__P9" }), false);
  assert.equal(shouldReloadTest({ ...base, testId: "" }), false);
  assert.equal(shouldReloadTest({ ...base, busy: true }), false);
});

test("после сбоя повтор не чаще раза в 5 секунд, потом снова пробуем", () => {
  assert.equal(shouldReloadTest({ ...base, lastFailedAt: 98000 }), false, "2 с после сбоя");
  assert.equal(shouldReloadTest({ ...base, lastFailedAt: 100000 - RELOAD_RETRY_MS }), true, "5 с прошло");
  // Первая смена теста сразу после открытия комнаты не откладывается (раньше мешала пауза после загрузки).
  assert.equal(shouldReloadTest({ ...base, lastFailedAt: 0, now: 100001 }), true);
});

test("сбой загрузки не считается загрузкой: ни теста, ни ключей ведущего — не ok", () => {
  assert.equal(reloadOutcome({ isHost: false, testDoc: null, keys: true }).ok, false, "участник без теста");
  assert.equal(reloadOutcome({ isHost: true, testDoc: { id: "t" }, keys: null }).ok, false, "ведущий без ключей не засчитает ответы");
  assert.equal(reloadOutcome({ isHost: true, testDoc: null, keys: { 0: {} } }).ok, false);
  const ok = reloadOutcome({ isHost: true, testDoc: { id: "t" }, keys: { 0: { correct: [1] } } });
  assert.deepEqual([ok.ok, ok.test.id, ok.keys[0].correct], [true, "t", [1]]);
  const guest = reloadOutcome({ isHost: false, testDoc: { id: "t" }, keys: true });
  assert.equal(guest.ok, true);
  assert.equal(guest.keys, null, "участнику ключи не передаются");
});

test("вид комнаты: после Battle закрепление показывается обычным Live, режим battle не меняется", () => {
  const battleRoom = { mode: "battle", lesson: { stage: "practical" } };
  assert.equal(showsBattle(battleRoom), true, "до закрепления — экран Battle");
  const reinforced = { mode: "battle", lesson: { stage: "reinforcement", reinforcementStarted: 5 } };
  assert.equal(reinforcementActive(reinforced), true);
  assert.equal(showsBattle(reinforced), false, "после старта закрепления — тест, а не Battle");
  assert.equal(reinforced.mode, "battle", "режим не трогаем: от него зависит чтение ключей практики в отчёте");
  assert.equal(showsBattle({ mode: "auto", lesson: { reinforcementStarted: 5 } }), false);
  assert.equal(showsBattle({ mode: "battle" }), true, "обычная Battle-комната без занятия не меняется");
  assert.equal(showsBattle(null), false);
});

test("комната использует эти функции: экран, вид ведущего/участника, дуэли входного теста не подмешиваются", () => {
  const rm = readFileSync(new URL("../ui/pages/room.js", import.meta.url), "utf8");
  assert.match(rm, /showsBattle\(local\.room\) \? battleView\("screen"\) : screenView\(\)/);
  assert.match(rm, /if \(showsBattle\(local\.room\)\) \{\s*\n\s*if \(current === "host"\) return battleView\("host"\)/);
  assert.match(rm, /local\.duels = doc; if \(reinforcementActive\(local\.room\)\) local\.duels = null;/);
  assert.match(rm, /if \(reinforcementActive\(room\)\) return;/);
  assert.match(rm, /shouldReloadTest\(\{/);
  assert.match(rm, /reloadOutcome\(\{/);
});
