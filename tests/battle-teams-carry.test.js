// tests/battle-teams-carry.test.js — состав команд Battle переходит в закрепление
// без повторного распределения; настройка «Не использовать запасных игроков»;
// обратная совместимость планов. Проверяются РЕЗУЛЬТАТЫ функций, а не исходники.
import test from "node:test";
import assert from "node:assert/strict";
import { teamsFromBattleFields } from "../core/reinforcement-teams.js";
import { buildRoster, normalizeSettings, DEFAULT_BATTLE_SETTINGS, createSeededRng, pickCaptains } from "../core/battle-logic.js";
import { normalizePlan, DEFAULT_REINFORCEMENT } from "../core/lesson-plan.js";

const ids = (n) => Array.from({ length: n }, (_, i) => `u${i + 1}`);
const sizes = (n, noReserve) => {
  const res = buildRoster({ memberIds: ids(n), captains: { a: "u1", b: "u2" }, rng: createSeededRng(5), minPlayers: 8, noReserve });
  assert.equal(res.error, undefined, `ошибка при ${n} игроках`);
  return { a: res.roster.teams.a.length, b: res.roster.teams.b.length, reserve: res.roster.reserve.length, roster: res.roster };
};

// ---------- состав закрепления из состава Battle ----------

test("закрепление берёт состав Battle: a/b как есть, резерв не попадает в команды", () => {
  const r = teamsFromBattleFields([
    { uid: "u1", name: "А", teamId: "a" },
    { uid: "u2", name: "Б", teamId: "b" },
    { uid: "u3", name: "В", teamId: "a" },
    { uid: "u4", name: "Г", teamId: "reserve" }
  ]);
  assert.deepEqual(r.teams, { a: ["u1", "u3"], b: ["u2"] });
  assert.deepEqual(r.reserve, ["u4"]);
  assert.ok(!r.teams.a.includes("u4") && !r.teams.b.includes("u4"), "резерв не назначен случайно");
});

test("перемещение преподавателем до запуска учитывается: закрепление видит новый teamId", () => {
  // До перемещения u3 был в B; преподаватель переместил в A, запуск записал teamId=a.
  const after = teamsFromBattleFields([
    { uid: "u1", name: "А", teamId: "a" }, { uid: "u2", name: "Б", teamId: "b" }, { uid: "u3", name: "В", teamId: "a" }
  ]);
  assert.deepEqual(after.teams.a, ["u1", "u3"]);
  assert.deepEqual(after.teams.b, ["u2"]);
});

test("участник без корректного teamId не получает команду автоматически: понятная ошибка с именем", () => {
  const r = teamsFromBattleFields([
    { uid: "u1", name: "Иванов", teamId: "a" },
    { uid: "u2", name: "Петров", teamId: "b" },
    { uid: "u3", name: "Сидоров" }
  ]);
  assert.ok(r.error, "ошибка возвращена");
  assert.match(r.error, /Сидоров/);
  assert.match(r.error, /Проверьте состав в Battle/);
  assert.equal(r.teams, undefined, "команды не сформированы");
  assert.deepEqual(r.problems, [{ uid: "u3", name: "Сидоров" }]);
});

test("Battle не проводился (нет команд A и B) — не запускаем закрепление как будто команды есть", () => {
  const r = teamsFromBattleFields([{ uid: "u1", name: "А" }, { uid: "u2", name: "Б", teamId: "reserve" }]);
  assert.ok(r.error);
  assert.match(r.error, /завершите распределение команд в Battle/);
});

test("наблюдатели не играют и не попадают в команды, даже без teamId", () => {
  const r = teamsFromBattleFields([
    { uid: "u1", name: "А", teamId: "a" }, { uid: "u2", name: "Б", teamId: "b" },
    { uid: "o1", name: "Наблюдатель", observer: true }
  ]);
  assert.ok(!r.error);
  assert.deepEqual([...r.teams.a, ...r.teams.b].sort(), ["u1", "u2"]);
});

test("повторный расчёт по тем же данным даёт тот же состав (идемпотентность без случайности)", () => {
  const players = [{ uid: "u1", teamId: "a" }, { uid: "u2", teamId: "b" }, { uid: "u3", teamId: "reserve" }];
  assert.deepEqual(teamsFromBattleFields(players), teamsFromBattleFields(players));
});

// ---------- настройка «Не использовать запасных игроков» ----------

test("выключено (по умолчанию): прежнее поведение — при нечётном числе один в резерве", () => {
  assert.equal(DEFAULT_BATTLE_SETTINGS.noReserve, false);
  const n9 = sizes(9, false);
  assert.equal(n9.reserve, 1);
  assert.equal(n9.a + n9.b, 8);
  const n11 = sizes(11, undefined);
  assert.equal(n11.reserve, 1);
  assert.equal(n11.a + n11.b, 10);
});

test("8 игроков — 4/4, без резерва", () => {
  const r = sizes(8, true);
  assert.deepEqual([r.a, r.b, r.reserve], [4, 4, 0]);
});

test("9 игроков — 5/4, без резерва", () => {
  const r = sizes(9, true);
  assert.deepEqual([r.a, r.b, r.reserve], [5, 4, 0]);
});

test("10 игроков — 5/5, без резерва", () => {
  const r = sizes(10, true);
  assert.deepEqual([r.a, r.b, r.reserve], [5, 5, 0]);
});

test("11 игроков — 6/5, без резерва; все участники в командах, без дублей", () => {
  const r = sizes(11, true);
  assert.deepEqual([r.a, r.b, r.reserve], [6, 5, 0]);
  const all = [...r.roster.teams.a, ...r.roster.teams.b];
  assert.equal(new Set(all).size, 11);
  assert.ok(r.roster.teams.a.includes("u1") && r.roster.teams.b.includes("u2"), "капитаны на местах");
});

test("капитаны выбираются прежним алгоритмом: настройка не меняет выбор капитанов", () => {
  const ranking = ids(9).map((uid, i) => ({ uid, name: uid, score: 9 - i, correctCount: 9 - i }));
  const pick = pickCaptains(ranking);
  assert.ok(!pick.error);
  const with1 = buildRoster({ memberIds: ids(9), captains: pick.captains, rng: createSeededRng(1), minPlayers: 8, noReserve: true });
  assert.equal(with1.roster.captains.a, pick.captains.a);
  assert.equal(with1.roster.captains.b, pick.captains.b);
});

test("настройка сохраняется через нормализацию (запуск и восстановление читают её из документа)", () => {
  assert.equal(normalizeSettings({ noReserve: true }).settings.noReserve, true);
  assert.equal(normalizeSettings({}).settings.noReserve, false);
  // Документ битвы, записанный при запуске, открывается с тем же флагом.
  const saved = JSON.parse(JSON.stringify(normalizeSettings({ noReserve: true }).settings));
  assert.equal(normalizeSettings(saved).settings.noReserve, true);
});

test("ручное перемещение после распределения продолжает работать с настройкой без резерва", async () => {
  const { movePlayer } = await import("../core/battle-logic.js");
  const res = buildRoster({ memberIds: ids(9), captains: { a: "u1", b: "u2" }, rng: createSeededRng(2), minPlayers: 8, noReserve: true });
  const moved = movePlayer(res.roster, "u5", "b");
  assert.ok(!moved.error, "перемещение разрешено");
  const b = moved.roster.teams.b;
  assert.ok(b.includes("u5") && !moved.roster.teams.a.includes("u5"));
});

// ---------- обратная совместимость планов ----------

test("старый план с questionAlgorithm продолжает загружаться, поле не теряется", () => {
  const old = normalizePlan({ topic: "Т", stages: { reinforcement: true }, reinforcement: { questionAlgorithm: "odd_even", questions: [] } });
  assert.equal(old.reinforcement.questionAlgorithm, "odd_even", "старое значение сохранено при чтении");
  const plain = normalizePlan({ topic: "Т" });
  assert.equal(plain.reinforcement.questionAlgorithm, DEFAULT_REINFORCEMENT.questionAlgorithm);
});

test("entryTestTitle: прежний лимит 160 символов (не 120)", () => {
  const long = "Я".repeat(150);
  assert.equal(normalizePlan({ topic: "Т", entryTestTitle: long }).entryTestTitle, long, "150 символов сохраняются");
  assert.equal(normalizePlan({ topic: "Т", entryTestTitle: "Я".repeat(170) }).entryTestTitle.length, 160);
});
