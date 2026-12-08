import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fillEmptyTeams, distributeTeams } from "../core/reinforcement-teams.js";
import { buildLiveReport } from "../core/live-report.js";
import { gradeRoster } from "../core/pair-grade.js";
import { blitzSummary } from "../core/reinforcement-blitz.js";
import { normalizePlan } from "../core/lesson-plan.js";

const roomSource = readFileSync(resolve("ui/pages/room.js"), "utf8");

test("manageReinforcementSave прикрепляет blitz к снимку", () => {
  assert.match(roomSource, /const blitzSummaryData = hostBlitzSummary\(\);/);
  assert.match(roomSource, /if \(blitzSummaryData\) snapshot\.blitz = blitzSummaryData;/);
  assert.match(roomSource, /await saveReinforcementResult\(local\.code, snapshot\);/);
});

test("finalData разделяет вызов buildLiveReport для separate режима", () => {
  assert.match(roomSource, /if \(separateMode\(\)\)/);
  assert.match(roomSource, /report:\s*buildLiveReport\(\{\s*segments:\s*segs\s*\}\)/);
  assert.match(roomSource, /function liveReportSegments\(\)/);
});

test("autoPlayerView показывает понятное сообщение участнику без команды", () => {
  assert.match(roomSource, /Вы не распределены в команду\. Обратитесь к преподавателю\./);
  assert.match(roomSource, /if \(separateMode\(\) && !teamIdOf\(State\.user\?\.uid\)\)/);
});

test("fillEmptyTeams: пустые результаты распределяют всех участников детерминированно", () => {
  const roster = [
    { uid: "u1", name: "Алиса" },
    { uid: "u2", name: "Борис" },
    { uid: "u3", name: "Вера" },
    { uid: "u4", name: "Глеб" }
  ];
  const teams = { a: [], b: [] };
  const r = fillEmptyTeams({ roster, teams });
  assert.deepEqual(r.a, ["u1", "u3"]);
  assert.deepEqual(r.b, ["u2", "u4"]);
  // Повторный вызов даёт тот же результат
  const r2 = fillEmptyTeams({ roster, teams });
  assert.deepEqual(r2, r);
});

test("fillEmptyTeams: наблюдатели исключаются из распределения", () => {
  const roster = [
    { uid: "u1", name: "Алиса" },
    { uid: "u2", name: "Наблюдатель", observer: true },
    { uid: "u3", name: "Инспектор", role: "observer" },
    { uid: "u4", name: "Борис" }
  ];
  const teams = { a: [], b: [] };
  const r = fillEmptyTeams({ roster, teams });
  assert.deepEqual(r.a, ["u1"]);
  assert.deepEqual(r.b, ["u4"]);
  assert.ok(!r.a.includes("u2") && !r.b.includes("u2"));
  assert.ok(!r.a.includes("u3") && !r.b.includes("u3"));
});

test("fillEmptyTeams: один uid не дублируется", () => {
  const roster = [
    { uid: "u1", name: "Алиса" },
    { uid: "u1", name: "Алиса дубль" },
    { uid: "u2", name: "Борис" }
  ];
  const teams = { a: [], b: [] };
  const r = fillEmptyTeams({ roster, teams });
  assert.equal(r.a.length + r.b.length, 2);
  assert.ok(r.a.includes("u1") || r.b.includes("u1"));
  assert.ok(!(r.a.includes("u1") && r.b.includes("u1")));
});

test("fillEmptyTeams: подтверждённый состав обеих команд не изменяется", () => {
  const roster = [
    { uid: "u1", name: "Алиса" },
    { uid: "u2", name: "Борис" },
    { uid: "u3", name: "Вера" }
  ];
  const teams = { a: ["u1"], b: ["u2"] };
  const r = fillEmptyTeams({ roster, teams });
  assert.deepEqual(r.a, ["u1"]);
  assert.deepEqual(r.b, ["u2"]);
});

test("buildLiveReport c segments: оценки A и B рассчитываются по своим ключам", () => {
  const keysA = [{ type: "single", correct: [0], points: 10 }];
  const keysB = [{ type: "single", correct: [1], points: 10 }];
  const questionsA = [{ text: "Вопрос А", topic: "Тема А" }];
  const questionsB = [{ text: "Вопрос Б", topic: "Тема Б" }];
  // Оба участника ответили вариантом 0: для А это верно, для Б — неверно
  const pA = { uid: "uA", name: "Игрок А", answers: { "0": 0 } };
  const pB = { uid: "uB", name: "Игрок Б", answers: { "0": 0 } };

  const segments = [
    { team: "a", players: [pA], keysByPos: keysA, questions: questionsA },
    { team: "b", players: [pB], keysByPos: keysB, questions: questionsB }
  ];

  const report = buildLiveReport({ segments, positions: [0] });
  assert.equal(report.byUid.get("uA").earned, 10);
  assert.equal(report.byUid.get("uA").correctCount, 1);
  assert.equal(report.byUid.get("uB").earned, 0);
  assert.equal(report.byUid.get("uB").correctCount, 0);

  // Вопросы обеих команд в отчёте помечены командой и не смешаны
  assert.equal(report.questions.length, 2);
  assert.equal(report.questions[0].team, "a");
  assert.equal(report.questions[0].text, "Вопрос А");
  assert.equal(report.questions[1].team, "b");
  assert.equal(report.questions[1].text, "Вопрос Б");
});

test("buildLiveReport обычный режим common не затронут", () => {
  const keys = [{ type: "single", correct: [0], points: 5 }];
  const questions = [{ text: "Вопрос 1", topic: "Тема" }];
  const p = { uid: "u1", name: "Игрок", answers: { "0": 0 } };
  const report = buildLiveReport({ players: [p], keysByPos: keys, questions, positions: [0] });
  assert.equal(report.group.participants, 1);
  assert.equal(report.byUid.get("u1").earned, 5);
  assert.equal(report.questions[0].team, undefined);
});

test("blitzSummary содержит очки, верные ответы обеих команд и индивидуальные результаты", () => {
  const teams = { a: ["u1"], b: ["u2"] };
  const rows = [
    { uid: "u1", name: "А", score: 10, correctCount: 1, answered: 1, max: 10, results: [{ correct: true, points: 10, answered: true }] },
    { uid: "u2", name: "Б", score: 5, correctCount: 0, answered: 1, max: 10, results: [{ correct: false, points: 5, answered: true }] }
  ];
  const summary = blitzSummary({ rows, teams, questionCount: 1, format: "separate", algorithm: "correct_percent" });
  assert.equal(summary.teams.a.score, 10);
  assert.equal(summary.teams.b.score, 5);
  assert.equal(summary.teams.a.correct, 1);
  assert.equal(summary.teams.b.correct, 0);
  assert.equal(summary.winner, "a");
  assert.equal(summary.individual.length, 2);
});

test("старый план без questionFormat, teamQuestions и questionSec нормализуется корректно", () => {
  const legacy = {
    topic: "Тема",
    stages: { reinforcement: true },
    reinforcement: { questions: [{ type: "single", text: "В?", options: [{ text: "1", correct: true }] }] }
  };
  const norm = normalizePlan(legacy);
  assert.equal(norm.reinforcement.questionFormat, "common");
  assert.equal(norm.reinforcement.questionSec, 0);
  assert.deepEqual(norm.reinforcement.teamQuestions, { a: [], b: [] });
});

// ---------- оценки режима separate: каждый участник — по ключам СВОЕЙ команды ----------
import { gradesForSegments } from "../core/separate-grades.js";

// Ключи двух наборов: у команды A верный ответ — 1, у команды B — 0.
const KEY_A = [{ type: "single", correct: [1] }];
const KEY_B = [{ type: "single", correct: [0] }];
const segs = [
  { team: "a", keysByPos: KEY_A, players: [{ uid: "a1", name: "Иванов", answers: { "0": 1 } }, { uid: "a2", name: "Петров", answers: { "0": 0 } }] },
  { team: "b", keysByPos: KEY_B, players: [{ uid: "b1", name: "Сидоров", answers: { "0": 0 } }] }
];
const byUid = (rows) => Object.fromEntries(rows.map((r) => [r.uid, r]));

test("separate: участник команды B оценивается по ключу B, а не по общим ключам (не ноль)", () => {
  const rows = byUid(gradesForSegments({ segments: segs, positions: [0], players: [] }));
  assert.equal(rows.b1.correctCount, 1, "ответ 0 — верный для команды B");
  assert.ok(rows.b1.grade > 0, "оценка не ноль");
  assert.equal(rows.a1.correctCount, 1, "ответ 1 — верный для команды A");
  assert.equal(rows.a2.correctCount, 0, "ответ 0 — неверный для команды A");
});

test("separate: тот же ответ даёт разный результат в зависимости от команды", () => {
  // Ответ 0 и у a2 (команда A), и у b1 (команда B): верен только у b1.
  const rows = byUid(gradesForSegments({ segments: segs, positions: [0], players: [] }));
  assert.equal(rows.a2.correctCount, 0);
  assert.equal(rows.b1.correctCount, 1);
});

test("separate: участник вне команд (резерв) не получает случайную оценку — статус «не в команде»", () => {
  const players = [...segs.flatMap((s) => s.players), { uid: "r1", name: "Резервный" }];
  const rows = byUid(gradesForSegments({ segments: segs, positions: [0], players }));
  assert.ok(rows.r1, "строка есть в журнале");
  assert.equal(rows.r1.grade, null, "оценки нет");
  assert.notEqual(rows.r1.status, undefined);
});

test("separate: наблюдатель не оценивается", () => {
  const players = [...segs.flatMap((s) => s.players), { uid: "o1", name: "Наблюдатель", observer: true }];
  const rows = byUid(gradesForSegments({ segments: segs, positions: [0], players }));
  assert.equal(rows.o1, undefined);
});

test("separate: сохранённый журнал — одна строка на участника, без дублей", () => {
  const rows = gradesForSegments({ segments: segs, positions: [0], players: segs.flatMap((s) => s.players) });
  const uids = rows.map((r) => r.uid);
  assert.equal(new Set(uids).size, uids.length);
});
