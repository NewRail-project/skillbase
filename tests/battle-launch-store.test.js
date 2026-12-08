// tests/battle-launch-store.test.js — запуск Battle: размеры команд без резерва
// и защита идущей битвы от повторного запуска.
// Firestore — в памяти, транзакции выполняются последовательно: настоящая
// конкуренция клиентов и правила Firestore здесь НЕ проверяются (для этого —
// npm run test:rules и ручная проверка на двух устройствах).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./helpers/stub-loader.mjs", import.meta.url);
globalThis.__SB = { profile: { uid: "host1", role: "teacher", orgId: "o1" }, calls: [], staff: true };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });

const store = new Map();
const writes = [];
const clone = (v) => JSON.parse(JSON.stringify(v));
const snapOf = (path) => ({ exists: () => store.has(path), data: () => clone(store.get(path)) });
globalThis.__FB = {
  doc: (_db, ...segs) => ({ path: segs.join("/") }),
  serverTimestamp: () => ({ __ts: true }),
  getDoc: async (ref) => snapOf(ref.path),
  updateDoc: async (ref, patch) => { writes.push(["update", ref.path]); store.set(ref.path, { ...store.get(ref.path), ...clone(patch) }); },
  runTransaction: async (_db, fn) => {
    const pending = [];
    const tx = {
      get: async (ref) => snapOf(ref.path),
      set: (ref, data) => pending.push(["set", ref.path, data]),
      update: (ref, patch) => pending.push(["update", ref.path, patch])
    };
    const result = await fn(tx);
    for (const [kind, path, data] of pending) {
      writes.push([kind, path]);
      store.set(path, kind === "set" ? clone(data) : { ...store.get(path), ...clone(data) });
    }
    return result;
  }
};

const L = await import("../core/battle-logic.js");
const { buildLaunchPlan, validateRoster } = await import("../core/battle-launch.js");
const { launchBattle } = await import("../core/battle.js");

const ids = (n) => Array.from({ length: n }, (_, i) => "u" + String(i + 1).padStart(2, "0"));
const qs = [{ id: "q1", type: "single", optionCount: 3, correct: [1] }];
const base = { hostId: "host1", testId: "t1", orgId: "o1", questions: qs };

test("без резерва и нечётное число: команды 5/4 проходят проверку запуска", () => {
  const members = ids(9);
  const { roster } = L.buildRoster({ memberIds: members, captains: { a: "u01", b: "u02" }, noReserve: true, distribution: "order", order: members });
  assert.deepEqual([roster.teams.a.length, roster.teams.b.length, roster.reserve.length], [5, 4, 0]);
  const { plan, errors } = buildLaunchPlan({ ...base, roster, settings: { noReserve: true } });
  assert.equal(errors, undefined);
  assert.equal(Object.keys(plan.playerFields).length, 9, "играют все 9, никто не потерян");
});

test("5/4 при включённом резерве по-прежнему отклоняется; разрыв больше 1 отклоняется всегда", () => {
  const members = ids(9);
  const { roster } = L.buildRoster({ memberIds: members, captains: { a: "u01", b: "u02" }, noReserve: true, distribution: "order", order: members });
  assert.ok(buildLaunchPlan({ ...base, roster, settings: { noReserve: false } }).errors, "с резервом команды обязаны быть равными");
  const moved = L.movePlayer(L.movePlayer(roster, "u03", "b").roster, "u05", "b").roster; // 3/6
  assert.ok(buildLaunchPlan({ ...base, roster: moved, settings: { noReserve: true } }).errors, "разрыв 3 недопустим и без резерва");
  assert.ok(validateRoster(roster).length, "по умолчанию (с резервом) проверка строгая");
});

test("все распределения × режимы × размеры 8..24: состав, который выдаёт buildRoster, запускается", () => {
  for (const distribution of ["random", "order", "parity"]) {
    for (const noReserve of [false, true]) {
      for (let n = 8; n <= 24; n++) {
        const members = ids(n);
        const { roster, error } = L.buildRoster({ memberIds: members, captains: { a: "u01", b: "u02" }, noReserve, distribution, order: members, rng: L.createSeededRng(n) });
        assert.equal(error, undefined);
        const { errors } = buildLaunchPlan({ ...base, roster, settings: { noReserve } });
        assert.equal(errors, undefined, `${distribution} noReserve=${noReserve} n=${n}: ${errors}`);
      }
    }
  }
});

beforeEach(() => {
  store.clear(); writes.length = 0;
  store.set("rooms/ABCD23", { hostId: "host1", orgId: "o1", mode: "live" });
  for (const u of ids(9)) store.set(`rooms/ABCD23/players/${u}`, { name: u });
});

function nineRosterPlan() {
  const members = ids(9);
  const { roster } = L.buildRoster({ memberIds: members, captains: { a: "u01", b: "u02" }, noReserve: true, distribution: "order", order: members });
  return buildLaunchPlan({ ...base, roster, settings: { noReserve: true } }).plan;
}

test("launchBattle: первый запуск пишет битву, ключи и поля всех игроков", async () => {
  const res = await launchBattle("ABCD23", nineRosterPlan());
  assert.equal(res.launched, true);
  assert.equal(store.get("rooms/ABCD23").mode, "battle");
  assert.equal(store.get("rooms/ABCD23/battle/state").phase, "battle_ready");
  assert.ok(store.get("rooms/ABCD23/battleKeys/q1"));
  assert.equal(store.get("rooms/ABCD23/players/u01").isCaptain, true);
  assert.equal(store.get("rooms/ABCD23/players/u09").isReserve, false);
});

test("launchBattle: повторный запуск не перезаписывает идущую битву", async () => {
  await launchBattle("ABCD23", nineRosterPlan());
  // Битва пошла: фаза и очки изменились.
  store.set("rooms/ABCD23/battle/state", { ...store.get("rooms/ABCD23/battle/state"), phase: "voting", scores: { a: 12, b: 7 } });
  store.set("rooms/ABCD23/players/u03", { ...store.get("rooms/ABCD23/players/u03"), teamId: "b" });
  writes.length = 0;
  const res = await launchBattle("ABCD23", nineRosterPlan());
  assert.equal(res.launched, false);
  assert.equal(store.get("rooms/ABCD23/battle/state").phase, "voting", "фаза не сброшена");
  assert.deepEqual(store.get("rooms/ABCD23/battle/state").scores, { a: 12, b: 7 }, "очки не обнулены");
  assert.equal(store.get("rooms/ABCD23/players/u03").teamId, "b", "поля игроков не перезаписаны");
  assert.deepEqual(writes, [], "повторный запуск не пишет ничего");
});

test("launchBattle: не ведущий не запускает", async () => {
  globalThis.__SB.profile = { uid: "someone", role: "student", orgId: "o1" };
  try {
    await assert.rejects(() => launchBattle("ABCD23", nineRosterPlan()), /только ведущий/);
    assert.equal(store.has("rooms/ABCD23/battle/state"), false);
  } finally {
    globalThis.__SB.profile = { uid: "host1", role: "teacher", orgId: "o1" };
  }
});
