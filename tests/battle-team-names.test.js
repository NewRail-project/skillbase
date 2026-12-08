// tests/battle-team-names.test.js — пользовательские названия команд Battle:
// санитизация и безопасные дефолты, сохранение/восстановление в панели
// подготовки, попадание в документ битвы без побочек на составы и очки,
// отображение в видах Battle и итоговом отчёте, обратная совместимость
// старых записей истории.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { installFakeDom, findAll, text } from "./helpers/fake-dom.js";
import {
  sanitizeTeamName, teamNamesOf, sanitizeBattlePreset, normalizeSettings,
  DEFAULT_TEAM_NAMES, buildRoster, createSeededRng
} from "../core/battle-logic.js";
import { buildBattlePrep } from "../ui/components/battle-prep.js";
import { buildLaunchPlan } from "../core/battle-launch.js";
import { buildBattleScreen } from "../ui/components/battle-screen.js";
import { buildBattleSummary, outcomeOf } from "../core/battle-summary.js";
import { buildReportView } from "../ui/components/lesson-report-view.js";

// lesson-store тянет shared/firebase.js (https) — заглушаем, как в lesson-ui/lesson-store.
register("./helpers/stub-loader.mjs", import.meta.url);

installFakeDom();

const players = Array.from({ length: 9 }, (_, i) => ({ uid: "u" + (i + 1), displayName: "Игрок " + (i + 1) }));
const ranking = players.map((p, i) => ({ uid: p.uid, score: 100 - i * 5 }));
const nameInputs = (root) => findAll(root, (e) => e.tag === "input" && e.attrs?.type === "text");

// Фикстура публичного документа битвы — как в tests/battle-screens.test.js.
const TEST = { questions: [
  { text: "Столица Франции?", options: ["Берлин", "Париж", "Рим", "Мадрид"] },
  { text: "Простые числа?", options: ["2", "4", "5", "9"] }
] };
const NOW = 100000;
const battle = (over = {}) => ({
  phase: "voting", settings: { captainTiebreakSeconds: 15 },
  captains: { a: "ca", b: "cb" },
  teams: { a: ["ca", "a1", "a2"], b: ["cb", "b1", "b2"] },
  reserve: ["r1"], eliminated: [], substituted: [],
  scores: { a: 5, b: 3 }, rope: 0.2, correctAnswers: { a: 1, b: 0 },
  questions: [{ id: "q0", type: "single", optionCount: 4, src: 0 }, { id: "q1", type: "multiple", optionCount: 4, src: 1 }],
  roundSummaries: [],
  currentRound: { index: 0, kind: "main", status: "voting", questionId: "q0", type: "single", optionCount: 4, durationSec: 30, startedAt: NOW - 5000, modes: { a: "vote" }, voted: { a: { voted: 2, total: 3 }, b: { voted: 0, total: 3 } } },
  ...over
});

// ---------- Санитизация ----------

test("sanitizeTeamName: пустое/пробельное/не-строка → дефолт, длинное → 30, управляющие символы вырезаются", () => {
  assert.equal(sanitizeTeamName("", "Команда 1"), "Команда 1");
  assert.equal(sanitizeTeamName("   ", "Команда 1"), "Команда 1");
  assert.equal(sanitizeTeamName(null, "Команда 1"), "Команда 1");
  assert.equal(sanitizeTeamName(42, "Команда 1"), "Команда 1");
  assert.equal(sanitizeTeamName("  Станция 1  ", "Команда 1"), "Станция 1");
  assert.equal(sanitizeTeamName("x".repeat(40), "Команда 1").length, 30);
  assert.equal(sanitizeTeamName("Команда\u00071", "Команда 1"), "Команда1");
});

test("teamNamesOf: без настроек и с мусором — безопасные дефолты, длинное усечение", () => {
  assert.deepEqual(teamNamesOf(undefined), { a: "Команда 1", b: "Команда 2" });
  assert.deepEqual(teamNamesOf(null), { a: "Команда 1", b: "Команда 2" });
  assert.deepEqual(teamNamesOf({ teamNameA: 123, teamNameB: { x: 1 } }), { a: "Команда 1", b: "Команда 2" });
  assert.deepEqual(teamNamesOf({ teamNameA: "Станция 1" }), { a: "Станция 1", b: "Команда 2" });
  assert.equal(teamNamesOf({ teamNameA: "y".repeat(50) }).a.length, 30);
});

test("sanitizeBattlePreset: названия проходят только строками, без полей — ключей нет", () => {
  assert.deepEqual(sanitizeBattlePreset({ questionCount: 12 }), { questionCount: 12, questionSeconds: 30 });
  const withNames = sanitizeBattlePreset({ questionCount: 12, teamNameA: " Станция 1 ", teamNameB: "Станция 2" });
  assert.equal(withNames.teamNameA, "Станция 1");
  assert.equal(withNames.teamNameB, "Станция 2");
  const bad = sanitizeBattlePreset({ questionCount: 12, teamNameA: 777, teamNameB: { x: 1 } });
  assert.equal("teamNameA" in bad, false, "не-строка не попадает в настройки");
  assert.equal("teamNameB" in bad, false);
});

test("normalizeSettings: названия копируются и санитизируются, иначе — дефолт", () => {
  const missing = normalizeSettings({}).settings;
  assert.equal(missing.teamNameA, "Команда 1");
  assert.equal(missing.teamNameB, "Команда 2");
  const long = normalizeSettings({ teamNameA: "z".repeat(50) }).settings;
  assert.equal(long.teamNameA.length, 30);
  const custom = normalizeSettings({ teamNameA: "Станция 1" }).settings;
  assert.equal(custom.teamNameA, "Станция 1");
  assert.equal(custom.teamNameB, "Команда 2");
});

// ---------- Панель подготовки ----------

test("панель подготовки: сохранение двух названий (лимит 30, пустое → дефолт)", () => {
  let saved = null;
  const root = buildBattlePrep({ players, ranking, onSaveSettings: (s) => { saved = s; } });
  const [a, b] = nameInputs(root);
  assert.ok(a && b, "два текстовых поля названий");
  assert.equal(a.attrs.maxlength, "30");
  assert.equal(b.attrs.maxlength, "30");
  a.value = "Станция 1";
  a.dispatch("input");
  assert.equal(saved.teamNameA, "Станция 1");
  b.value = "x".repeat(40);
  b.dispatch("input");
  assert.equal(saved.teamNameB.length, 30, "ввод длиннее лимита обрезается");
  a.value = "   ";
  a.dispatch("input");
  assert.equal(saved.teamNameA, "Команда 1", "пустое значение → безопасный дефолт");
});

test("панель подготовки: восстановление после перезагрузки, дефолты старых комнат, заголовки составов", () => {
  const custom = buildBattlePrep({ players, ranking, settings: { teamNameA: "Станция 1", teamNameB: "Станция 2" } });
  const [ca, cb] = nameInputs(custom);
  assert.equal(ca.attrs.value, "Станция 1");
  assert.equal(cb.attrs.value, "Станция 2");
  // Заголовки составов используют названия после распределения.
  findAll(custom, (e) => e.tag === "button" && text(e).includes("Распределить"))[0].click();
  assert.match(text(custom), /Станция 1/);
  assert.match(text(custom), /Станция 2/);

  const old = buildBattlePrep({ players, ranking, settings: {} });
  const [oa, ob] = nameInputs(old);
  assert.equal(oa.attrs.value, "Команда 1");
  assert.equal(ob.attrs.value, "Команда 2");
});

// ---------- Документ битвы ----------

test("документ битвы: названия в settings, составы/капитаны/вопросы/очки идентичны без названий", () => {
  const ids = Array.from({ length: 9 }, (_, i) => "u" + (i + 1));
  const roster = buildRoster({ memberIds: ids, captains: { a: "u1", b: "u2" }, rng: createSeededRng(7) }).roster;
  const qs = [{ id: "q1", type: "single", optionCount: 4, correct: [2] }];
  const base = { hostId: "host", testId: "t1", orgId: "org", roster, questions: qs };
  const plain = buildLaunchPlan({ ...base }).plan.battle;
  const named = buildLaunchPlan({ ...base, settings: { teamNameA: "Станция 1" } }).plan.battle;
  assert.equal(named.settings.teamNameA, "Станция 1");
  assert.equal(named.settings.teamNameB, "Команда 2", "второе название — дефолт");
  for (const k of ["teams", "reserve", "captains", "questions", "extraQuestions", "scores", "phase", "winner"]) {
    assert.deepEqual(named[k], plain[k], `поле ${k} не изменилось`);
  }
  assert.deepEqual(named.settings, { ...plain.settings, teamNameA: "Станция 1" }, "в settings отличается только название");
  assert.equal(DEFAULT_TEAM_NAMES.a, "Команда 1");
  assert.equal(DEFAULT_TEAM_NAMES.b, "Команда 2");
});

// ---------- Отображение ----------

test("экран Battle: старый документ без названий — дефолты, с названиями — пользовательские", () => {
  const s = buildBattleScreen({ test: TEST, nameOf: (u) => "Имя-" + u, now: () => NOW });
  try {
    s.update(battle());
    const plain = text(s.el);
    assert.match(plain, /Команда 1/);
    assert.match(plain, /Команда 2/);
    s.update(battle({ settings: { captainTiebreakSeconds: 15, teamNameA: "Станция 1", teamNameB: "Станция 2" } }));
    const custom = text(s.el);
    assert.match(custom, /Станция 1/);
    assert.match(custom, /Станция 2/);
    assert.doesNotMatch(custom, /Команда 1/);
  } finally {
    s.destroy();
  }
});

test("итоги: имена из settings документа, старый снимок — дефолты", () => {
  const base = {
    phase: "finished", winner: "a",
    scores: { a: 3, b: 1 }, teams: { a: ["u1"], b: ["u2"] }, reserve: [],
    captains: { a: "u1", b: "u2" }, eliminated: [], substituted: [],
    roundSummaries: [], players: []
  };
  const settings = { teamNameA: "Станция 1", teamNameB: "Станция 2" };
  const named = buildBattleSummary({ battle: { ...base, settings } });
  assert.equal(named.teams.a.name, "Станция 1");
  assert.equal(named.teams.b.name, "Станция 2");
  assert.equal(outcomeOf({ ...base, settings }).text, "Победила Станция 1");
  const old = buildBattleSummary({ battle: base });
  assert.equal(old.teams.a.name, "Команда 1");
  assert.equal(old.teams.b.name, "Команда 2");
  assert.equal(outcomeOf(base).text, "Победила Команда 1");
});

// ---------- Итоговый отчёт и история ----------

test("итоговый отчёт: названия из опции и из report.teamNames, без них — дефолт", () => {
  const report = () => ({
    lesson: { topic: "Тест", dateMs: 1700000000000, hostName: "Иванов" },
    summary: { battle: { available: true, winner: "a", scores: { a: 30, b: 10 } } },
    people: [{ uid: "u1", name: "Анна", battle: { available: true, teamId: "a", grade: 5 } }]
  });
  const custom = text(buildReportView(report(), { teamNames: { teamNameA: "Станция 1", teamNameB: "Станция 2" } }));
  assert.match(custom, /Победила Станция 1/);
  assert.match(custom, /Станция 1 · оценка 5/, "ячейка участника с названием команды");
  const embedded = text(buildReportView({ ...report(), teamNames: { teamNameA: "Станция 1" } }));
  assert.match(embedded, /Победила Станция 1/, "название из сохранённого отчёта");
  const plain = text(buildReportView(report()));
  assert.match(plain, /Победила Команда 1/);
});

test("строка истории: teamNames только если отчёт его сохранил", async () => {
  const { lessonHistoryRow } = await import("../core/lesson-store.js");
  const withNames = lessonHistoryRow({ report: { teamNames: { teamNameA: "Станция 1" } } });
  assert.equal(withNames.teamNames.teamNameA, "Станция 1");
  const old = lessonHistoryRow({});
  assert.equal("teamNames" in old, false, "строка старых записей не меняется");
});
