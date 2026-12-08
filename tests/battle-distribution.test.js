import { readFileSync } from "node:fs";
// tests/battle-distribution.test.js — режимы распределения участников Battle:
// случайно / по порядку участия / по номерам (чётные-нечётные), режим резерва,
// капитаны, нумерация по времени входа в Live, сохранение настроек.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRoster, participationOrder, normalizeSettings, sanitizeDistribution,
  DISTRIBUTION, DEFAULT_BATTLE_SETTINGS, createSeededRng
} from "../core/battle-logic.js";
import { installFakeDom, findAll, text } from "./helpers/fake-dom.js";

installFakeDom();
const { buildBattlePrep } = await import("../ui/components/battle-prep.js");

const ids = (n, prefix = "p") => Array.from({ length: n }, (_, i) => prefix + (i + 1));
const ORDER = DISTRIBUTION.ORDER, PARITY = DISTRIBUTION.PARITY, RANDOM = DISTRIBUTION.RANDOM;
const all = (r) => [...r.teams.a, ...r.teams.b, ...r.reserve];

// ---------- алгоритмы: точные составы ----------

test("по порядку участия: 1→А, 2→Б, 3→А, 4→Б… (капитаны заняты своими местами)", () => {
  // Капитаны: p1 (#1) — А, p3 (#3) — Б. Остальные идут по номерам.
  const order = ids(8);
  const res = buildRoster({ memberIds: ids(8), captains: { a: "p1", b: "p3" }, distribution: ORDER, order });
  assert.deepEqual(res.roster.teams.a, ["p1", "p2", "p5", "p7"]);
  assert.deepEqual(res.roster.teams.b, ["p3", "p4", "p6", "p8"]);
  assert.deepEqual(res.roster.reserve, []);
});

test("по номерам: нечётные → А, чётные → Б; полная команда отдаёт место другой", () => {
  const order = ids(8);
  const res = buildRoster({ memberIds: ids(8), captains: { a: "p1", b: "p3" }, distribution: PARITY, order });
  // p2,p4 → Б; p5 → А; p6 → Б; p7 → А; p8 (чётный) — Б полна → А.
  assert.deepEqual(res.roster.teams.a, ["p1", "p5", "p7", "p8"]);
  assert.deepEqual(res.roster.teams.b, ["p3", "p2", "p4", "p6"]);
});

test("по порядку и по номерам дают разные составы при одинаковом входе (это разные алгоритмы)", () => {
  const args = { memberIds: ids(8), captains: { a: "p1", b: "p3" }, order: ids(8) };
  const o = buildRoster({ ...args, distribution: ORDER }).roster.teams.a;
  const p = buildRoster({ ...args, distribution: PARITY }).roster.teams.a;
  assert.notDeepEqual(o, p);
});

// ---------- резерв ----------

test("с резервом: при нечётном составе ровно один запасной, команды равны", () => {
  for (const distribution of [RANDOM, ORDER, PARITY]) {
    const n = 9;
    const res = buildRoster({ memberIds: ids(n), captains: { a: "p1", b: "p2" }, noReserve: false, distribution, order: ids(n), rng: createSeededRng(7) }).roster;
    assert.equal(res.reserve.length, 1, `${distribution}: один запасной`);
    assert.equal(res.teams.a.length, res.teams.b.length, `${distribution}: команды равны`);
    assert.equal(res.teams.a.length, 4);
  }
});

test("с резервом: при чётном составе запасного нет", () => {
  for (const distribution of [RANDOM, ORDER, PARITY]) {
    const res = buildRoster({ memberIds: ids(8), captains: { a: "p1", b: "p2" }, distribution, order: ids(8), rng: createSeededRng(1) }).roster;
    assert.deepEqual(res.reserve, [], distribution);
    assert.equal(res.teams.a.length, 4);
    assert.equal(res.teams.b.length, 4);
  }
});

test("без резерва: все участники в командах, запасных нет, разница не больше одного", () => {
  for (const n of [8, 9, 10, 11]) {
    for (const distribution of [RANDOM, ORDER, PARITY]) {
      const res = buildRoster({ memberIds: ids(n), captains: { a: "p1", b: "p2" }, noReserve: true, distribution, order: ids(n), rng: createSeededRng(3) }).roster;
      assert.deepEqual(res.reserve, [], `${distribution}, n=${n}: резерва нет`);
      assert.ok(Math.abs(res.teams.a.length - res.teams.b.length) <= 1, `${distribution}, n=${n}: разница ≤ 1`);
      assert.equal(res.teams.a.length + res.teams.b.length, n, `${distribution}, n=${n}: все на месте`);
    }
  }
  // Нечётное число: А на одного больше (9 → 5/4), как и прежде.
  const nine = buildRoster({ memberIds: ids(9), captains: { a: "p1", b: "p2" }, noReserve: true, distribution: ORDER, order: ids(9) }).roster;
  assert.deepEqual([nine.teams.a.length, nine.teams.b.length], [5, 4]);
});

// ---------- капитаны и состав ----------

test("капитаны не меняются местами ни в одном алгоритме и не теряются", () => {
  for (const distribution of [RANDOM, ORDER, PARITY]) {
    for (const noReserve of [false, true]) {
      const res = buildRoster({ memberIds: ids(9), captains: { a: "p5", b: "p2" }, noReserve, distribution, order: ids(9), rng: createSeededRng(11) }).roster;
      assert.equal(res.captains.a, "p5");
      assert.equal(res.captains.b, "p2");
      assert.equal(res.teams.a[0], "p5", `${distribution}: капитан А первым в команде А`);
      assert.equal(res.teams.b[0], "p2", `${distribution}: капитан Б первым в команде Б`);
    }
  }
});

test("без дублей и без потерь: каждый участник ровно в одном месте", () => {
  for (const distribution of [RANDOM, ORDER, PARITY]) {
    for (const n of [8, 9, 12, 13]) {
      for (const noReserve of [false, true]) {
        const members = ids(n);
        const res = buildRoster({ memberIds: members, captains: { a: "p1", b: "p2" }, noReserve, distribution, order: members, rng: createSeededRng(5) }).roster;
        const flat = all(res);
        assert.equal(new Set(flat).size, flat.length, "дублей нет");
        assert.deepEqual([...flat].sort(), [...members].sort(), "никто не потерян");
      }
    }
  }
});

test("минимальный состав (8 участников): все три алгоритма работают, меньше — отказ", () => {
  for (const distribution of [RANDOM, ORDER, PARITY]) {
    const ok = buildRoster({ memberIds: ids(8), captains: { a: "p1", b: "p2" }, distribution, order: ids(8), rng: createSeededRng(2) });
    assert.ok(ok.roster, distribution);
    const few = buildRoster({ memberIds: ids(7), captains: { a: "p1", b: "p2" }, distribution, order: ids(7), rng: createSeededRng(2) });
    assert.match(few.error, /минимум 8/);
  }
});

// ---------- нумерация ----------

test("результат не зависит от порядка списка: номера — по порядку участия, а не по списку", () => {
  const order = ids(8);
  const shuffled = ["p7", "p2", "p8", "p1", "p4", "p6", "p3", "p5"];
  for (const distribution of [ORDER, PARITY]) {
    const a = buildRoster({ memberIds: order, captains: { a: "p1", b: "p3" }, distribution, order });
    const b = buildRoster({ memberIds: shuffled, captains: { a: "p1", b: "p3" }, distribution, order });
    assert.deepEqual(b.roster.teams, a.roster.teams, `${distribution}: тот же результат при другом списке`);
  }
});

test("одинаковый вход и настройки → одинаковый результат (для order и parity без rng)", () => {
  const order = ids(11);
  for (const distribution of [ORDER, PARITY]) {
    const r1 = buildRoster({ memberIds: order, captains: { a: "p4", b: "p9" }, distribution, order, noReserve: true });
    const r2 = buildRoster({ memberIds: [...order].reverse(), captains: { a: "p4", b: "p9" }, distribution, order, noReserve: true });
    assert.deepEqual(r1.roster, r2.roster, distribution);
  }
});

test("без данных о порядке участия алгоритм по номерам не работает (нет тихой подмены)", () => {
  const res = buildRoster({ memberIds: ids(8), captains: { a: "p1", b: "p2" }, distribution: ORDER });
  assert.match(res.error, /порядке участия/);
  const partial = buildRoster({ memberIds: ids(8), captains: { a: "p1", b: "p2" }, distribution: PARITY, order: ids(7) });
  assert.match(partial.error, /порядке участия/, "в порядке нет всех участников — отказ");
});

test("participationOrder: по времени входа, без метки — в конце, при равном времени — по uid", () => {
  const players = [
    { uid: "c", joinedMs: 3000 }, { uid: "a", joinedMs: 1000 }, { uid: "z", joinedMs: null },
    { uid: "b", joinedMs: 1000 }, { uid: "d", joinedMs: 2000 }, { uid: "a", joinedMs: 1000 }
  ];
  assert.deepEqual(participationOrder(players), ["a", "b", "d", "c", "z"]);
  assert.deepEqual(participationOrder([]), []);
});

// ---------- настройки ----------

test("настройки: алгоритм по умолчанию случайный; три значения принимаются; неизвестное — ошибка", () => {
  assert.equal(DEFAULT_BATTLE_SETTINGS.distribution, RANDOM);
  for (const v of [RANDOM, ORDER, PARITY]) assert.deepEqual(normalizeSettings({ distribution: v }).errors, []);
  assert.ok(normalizeSettings({ distribution: "alphabet" }).errors.length > 0);
  assert.equal(sanitizeDistribution("parity"), PARITY);
  assert.equal(sanitizeDistribution(undefined), RANDOM, "старые комнаты — случайное");
  assert.equal(sanitizeDistribution("junk"), RANDOM);
});

test("подготовка: выбор алгоритма и режима резерва уходит в сохранение и восстанавливается", () => {
  const players = ids(8).map((uid, i) => ({ uid, displayName: "Игрок " + (i + 1), joinedMs: (i + 1) * 1000 }));
  const ranking = players.map((p, i) => ({ uid: p.uid, score: 100 - i }));
  let saved = null;
  const root = buildBattlePrep({ players, ranking, onSaveSettings: (s) => { saved = s; } });
  const select = findAll(root, (e) => e.attrs?.["data-role"] === "distribution")[0];
  assert.ok(select, "выбор алгоритма есть в панели");
  select.value = PARITY;
  select.dispatch("change");
  assert.equal(saved.distribution, PARITY, "алгоритм уходит в сохранение");
  const cb = findAll(root, (e) => e.tag === "input" && e.attrs?.type === "checkbox")[0];
  cb.checked = true;
  cb.dispatch("change");
  assert.equal(saved.noReserve, true);
  assert.equal(saved.distribution, PARITY, "сохранённый алгоритм не теряется при смене галочки");
  // Перезагрузка: панель получает сохранённые значения и показывает их.
  const restored = buildBattlePrep({ players, ranking, settings: { distribution: PARITY, noReserve: true } });
  const sel2 = findAll(restored, (e) => e.attrs?.["data-role"] === "distribution")[0];
  const chosen = findAll(sel2, (e) => e.tag === "option" && (e.selected === true || e.attrs?.selected !== undefined));
  assert.equal(chosen.length, 1);
  assert.match(chosen[0].attrs.value ?? chosen[0].getAttribute("value"), /parity/);
});

test("подготовка: нажатие «Распределить» строит составы по номерам входа, а не по списку", () => {
  // Список отдан в обратном порядке; номер входа — по joinedMs.
  const base = ids(8).map((uid, i) => ({ uid, displayName: "Игрок " + (i + 1), joinedMs: (i + 1) * 1000 }));
  const players = [...base].reverse();
  const ranking = base.map((p, i) => ({ uid: p.uid, score: 100 - i })); // капитаны p1 (А), p2 (Б)
  const root = buildBattlePrep({ players, ranking, settings: { distribution: ORDER } });
  const btn = findAll(root, (e) => e.tag === "button" && /распределить/i.test(e.textContent))[0];
  btn.click();
  const group = (team) => findAll(root, (e) => e.attrs?.["data-team"] === team)[0];
  const names = (team) => (text(group(team)).match(/Игрок \d/g) || []);
  // Капитаны p1/p2 — Игрок 1 и 2; по порядку: 3→А, 4→Б, 5→А, 6→Б, 7→А, 8→Б.
  assert.deepEqual(names("a"), ["Игрок 1", "Игрок 3", "Игрок 5", "Игрок 7"]);
  assert.deepEqual(names("b"), ["Игрок 2", "Игрок 4", "Игрок 6", "Игрок 8"]);
});

// ---------- настройки сценария занятия ----------

test("сценарий: распределение и резерв сохраняются в плане занятия и уходят в комнату", async () => {
  const { sanitizeBattlePreset } = await import("../core/battle-logic.js");
  const Plan = await import("../core/lesson-plan.js");
  const plan = Plan.normalizePlan({ topic: "Т", stages: {}, battle: { distribution: PARITY, noReserve: true, questionCount: 5 } });
  assert.equal(plan.battle.distribution, PARITY, "алгоритм в плане");
  assert.equal(plan.battle.noReserve, true, "резерв в плане");
  // Значения, которые пишутся в battleSettings комнаты при создании.
  const preset = sanitizeBattlePreset(plan.battle);
  assert.equal(preset.distribution, PARITY);
  assert.equal(preset.noReserve, true);
});

test("сценарий: старые планы без новых полей не получают их и остаются прежними", async () => {
  const { sanitizeBattlePreset } = await import("../core/battle-logic.js");
  const Plan = await import("../core/lesson-plan.js");
  assert.deepEqual(sanitizeBattlePreset({ questionCount: 12 }), { questionCount: 12, questionSeconds: 30 });
  const plan = Plan.normalizePlan({ topic: "Т", stages: {}, battle: { questionCount: 7 } });
  assert.equal(plan.battle.distribution, undefined, "поле не появляется без выбора");
  assert.equal(plan.battle.noReserve, undefined);
});

test("сценарий: неизвестный алгоритм в плане отбрасывается", async () => {
  const { sanitizeBattlePreset } = await import("../core/battle-logic.js");
  assert.equal(sanitizeBattlePreset({ distribution: "alphabet" }).distribution, undefined);
  assert.equal(sanitizeBattlePreset({ noReserve: "yes" }).noReserve, undefined, "только boolean");
});

test("редактор сценария: поля распределения и резерва есть и читаются при сохранении", () => {
  const src = readFileSync(new URL("../ui/pages/lessons.js", import.meta.url), "utf8");
  assert.match(src, /id: "ls-battle-distribution"/);
  assert.match(src, /id: "ls-battle-noreserve"/);
  assert.match(src, /distribution: battleDistribution\.value, noReserve: battleNoReserve\.checked/);
});
