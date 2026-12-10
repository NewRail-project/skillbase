// tests/rating-fairness.test.js — справедливость личного рейтинга открытого урока:
// разрыв при разнице в один верный ответ, отсутствие Battle/командных очков
// в личном score, отсутствие дублирования, однократность множителя,
// равные результаты → одно место, сортировка по баллам,
// отображаемый итог = расчёту, идемпотентность пересчёта.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { computeScores, scoreBreakdown } from "../core/rooms-logic.js";
import { ratingRows, changedScores } from "../core/live-auto.js";

// 20 вопросов base=1, ответы поздние → скорость0 (только серия).
function keys20() {
  const keys = {};
  for (let i = 0; i < 20; i++) keys[String(i)] = { type: "single", points: 1, correct: [0] };
  return keys;
}
// Времена ответов позже длительности вопроса → бонус за скорость 0.
function lateTimes(n = 20) {
  const times = {};
  const qStarts = {};
  for (let i = 0; i < n; i++) {
    qStarts[String(i)] = i * 30_000 + 1000;
    times[String(i)] = i * 30_000 + 60_000; // +59с при длительности 20с
  }
  return { times, opts: { qDurationSec: 20, qStarts } };
}
// Паттерн ответов: "V" верно, "N" неверно/пропуск по порядку позиций.
function answersFrom(pattern) {
  const answers = {};
  [...pattern].forEach((ch, i) => { if (ch === "V") answers[String(i)] = 0; });
  return answers;
}

test("разница в один верный ответ при одинаковых условиях → разрыв 1–2 балла", () => {
  const keys = keys20();
  const { times, opts } = lateTimes();
  // B: (VVVN)×5 — 15 верных, серии по 3. A: то же, но один верный заменён на неверный.
  const b = { uid: "b", name: "Борис", answers: answersFrom("VVVN".repeat(5)), times };
  const a = { uid: "a", name: "Аня", answers: answersFrom("VVNV".repeat(4) + "VVNN"), times };
  const boardB = computeScores([b], keys, [...Array(20).keys()], opts);
  const boardA = computeScores([a], keys, [...Array(20).keys()], opts);
  assert.equal(boardA[0].correctCount, 14);
  assert.equal(boardB[0].correctCount, 15);
  const gap = boardB[0].score - boardA[0].score;
  assert.ok(gap >= 1, `лишний верный ответ должен давать ≥1 балл, получено ${gap}`);
  assert.ok(gap <= 2, `разрыв не должен превышать 2 баллов при одинаковых условиях, получено ${gap}`);
});

test("сырой вклад линейный: каждый +10% даёт +0.1, а не «скачок»", () => {
  // Старый расчёт при base=1: round(1.1)=1 и round(1.2)=1 — бонус «съедался».
  // Теперь raw накапливается: 1.1, 1.2, … — предсказуемо.
  assert.equal(scoreBreakdown(1, { streak: 1, speed: 0 }).raw, 1.1);
  assert.equal(scoreBreakdown(1, { streak: 2, speed: 0 }).raw, 1.2);
  assert.equal(scoreBreakdown(1, { streak: 0, speed: 0.1 }).raw, 1.1);
  assert.equal(scoreBreakdown(1, { streak: 0, speed: 0.2 }).raw, 1.2);
  // Итог ответа — round сырого вклада (обратная совместимость).
  const b = scoreBreakdown(1, { streak: 5, speed: 0.5 });
  assert.equal(b.total, Math.round(b.raw));
});

test("Battle и командные данные не влияют на личный score", () => {
  // 1) computeScores не знает про battle/practical/команды — только ответы теста.
  const src = fs.readFileSync("core/rooms-logic.js", "utf8");
  const start = src.indexOf("export function computeScores");
  assert.ok(start > -1, "computeScores найдена");
  const end = src.indexOf("\nexport ", start + 10);
  const body = src.slice(start, end > -1 ? end : undefined);
  assert.ok(!/battle|practical/i.test(body), "computeScores не ссылается на Battle/practical");
  // 2) ratingRows берёт баллы только из scores: командные поля игроков не добавляют очков.
  const rows = ratingRows({
    scores: [{ uid: "a", name: "X", score: 7, correctCount: 5 }],
    players: [{ uid: "a", name: "X", teamId: "team1", teamScore: 99 }],
    questionCount: 10, finished: 10, lifecycle: "completed"
  });
  assert.equal(rows[0].score, 7, "teamId/teamScore не влияют на балл");
});

test("повторная запись того же результата не дублируется", () => {
  const board = [{
    uid: "a", name: "X", score: 7, max: 10, correctCount: 5,
    answered: 5, finished: 5, streak: 2, trail: "vvv", done: true, isAdminPlayer: false
  }];
  // Те же данные → изменений нет (повторного начисления/записи нет).
  assert.deepEqual(changedScores(board, board), []);
  // Изменился score → запись одна.
  const changed = changedScores(board, [{ ...board[0], score: 9 }]);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].score, 9);
});

test("множитель применяется один раз и по правилам (кап 50%)", () => {
  const b = scoreBreakdown(1, { streak: 10, speed: 0.5 });
  assert.equal(b.raw, 2, "кап: серия 0.5 + скорость 0.5 → максимум ×2");
  assert.equal(b.total, 2);
  // Степень ответа не удваивается: total — round одного raw.
  assert.equal(b.total, Math.round(b.raw));
  const mid = scoreBreakdown(1, { streak: 3, speed: 0 });
  assert.equal(mid.raw, 1.3, "серия 30% даёт ровно +0.3 к базе");
});

test("одинаковые результаты → одно место, ничья по баллам и верным", () => {
  const rows = ratingRows({
    scores: [
      { uid: "a", name: "Аня", score: 10, correctCount: 5 },
      { uid: "b", name: "Борис", score: 10, correctCount: 5 },
      { uid: "c", name: "Витя", score: 8, correctCount: 4 }
    ],
    players: [], questionCount: 10, finished: 10, lifecycle: "completed"
  });
  const byUid = Object.fromEntries(rows.map(r => [r.uid, r]));
  assert.equal(byUid.a.place, byUid.b.place, "равные баллы и верные → одно место");
  assert.equal(byUid.a.place, 1);
  assert.equal(byUid.c.place, 3, "после ничьей — общее место 3 (1, 1, 3)");
});

test("сортировка рейтинга — по убыванию баллов, затем верных, затем имени", () => {
  const rows = ratingRows({
    scores: [
      { uid: "a", name: "Аня", score: 5, correctCount: 9 },
      { uid: "b", name: "Борис", score: 9, correctCount: 5 },
      { uid: "c", name: "Витя", score: 7, correctCount: 7 },
      { uid: "d", name: "Галя", score: 9, correctCount: 6 }
    ],
    players: [], questionCount: 10, finished: 10, lifecycle: "completed"
  });
  assert.deepEqual(rows.map(r => r.uid), ["d", "b", "c", "a"],
    "9/6 > 9/5 > 7 > 5");
});

test("отображаемый итог на экране завершения = баллу рейтинга", () => {
  const src = fs.readFileSync("ui/pages/room.js", "utf8");
  const start = src.indexOf("function finishedPlayerView");
  assert.ok(start > -1, "finishedPlayerView найдена");
  const end = src.indexOf("\nfunction ", start + 10);
  const body = src.slice(start, end > -1 ? end : undefined);
  assert.match(body, /Итого: \$\{mine\.score\} б\./,
    "итоговая строка берёт балл из рейтинга (mine.score), а не пересчитывается");
  assert.ok(!/results\.reduce|results\.map\(.*reduce/.test(body),
    "собственной агрегации построчных баллов в блоке нет");
});

test("повторный пересчёт не меняет начисленные баллы", () => {
  const keys = keys20();
  const { times, opts } = lateTimes();
  const p1 = { uid: "a", name: "Аня", answers: answersFrom("VVVN".repeat(5)), times };
  const p2 = { uid: "b", name: "Борис", answers: answersFrom("VVNV".repeat(5)), times };
  const first = computeScores([p1, p2], keys, [...Array(20).keys()], opts);
  const again = computeScores([p1, p2], keys, [...Array(20).keys()], opts);
  assert.deepEqual(again, first, "тот же вход — те же баллы");
  const reordered = computeScores([p2, p1], keys, [...Array(20).keys()], opts);
  assert.deepEqual(
    reordered.map(r => [r.uid, r.score]),
    first.map(r => [r.uid, r.score]),
    "порядок игроков не влияет на баллы");
});
