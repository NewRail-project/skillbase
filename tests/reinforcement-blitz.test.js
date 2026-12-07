// tests/reinforcement-blitz.test.js — функции reinforcement-blitz.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  teamScoreBoard,
  teamQuestionResults,
  blitzSummary
} from "../core/reinforcement-blitz.js";

const eq = assert.deepEqual;

test("teamScoreBoard: суммы и winner/tie/diff", () => {
  const rows = [
    {
      uid: "p1", name: "Анна", isAdminPlayer: false,
      score: 10, max: 10, correctCount: 5, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: true, points: 10, breakdown: null }]
    },
    {
      uid: "p2", name: "Борис", isAdminPlayer: false,
      score: 8, max: 10, correctCount: 3, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: false, points: 0, breakdown: null }]
    }
  ];
  const tb = teamScoreBoard({ rows, teams: { a: ["p1"], b: ["p2"] } });
  eq(tb.a.score, 10);
  eq(tb.b.score, 8);
  eq(tb.winner, "a");
  eq(tb.tie, false);
  eq(tb.diff, 2);
});

test("teamScoreBoard: участники без команды в unassigned", () => {
  const rows = [
    {
      uid: "p1", name: "Анна", isAdminPlayer: false,
      score: 10, max: 10, correctCount: 5, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: true, points: 10, breakdown: null }]
    }
  ];
  const tb = teamScoreBoard({ rows, teams: { a: [], b: [] } });
  eq(tb.unassigned.length, 1);
  eq(tb.unassigned[0].uid, "p1");
  eq(tb.winner, null);
  eq(tb.tie, true);
});

test("teamScoreBoard: идемпотентность", () => {
  const rows = [
    {
      uid: "p1", name: "Анна", isAdminPlayer: false,
      score: 10, max: 10, correctCount: 5, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: true, points: 10, breakdown: null }]
    }
  ];
  const tb1 = teamScoreBoard({ rows, teams: { a: ["p1"], b: [] } });
  const tb2 = teamScoreBoard({ rows, teams: { a: ["p1"], b: [] } });
  eq(tb1.a.score, tb2.a.score);
  eq(tb1.b.score, tb2.b.score);
  eq(JSON.stringify(tb1), JSON.stringify(tb2));
});

test("teamQuestionResults: агрегаты по позициям", () => {
  const rows = [
    {
      uid: "a1", name: "Анна", isAdminPlayer: false,
      score: 10, max: 10, correctCount: 5, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: true, points: 10, breakdown: null },
                { qid: "q2", answered: true, correct: false, points: 0, breakdown: null }]
    },
    {
      uid: "b1", name: "Борис", isAdminPlayer: false,
      score: 8, max: 10, correctCount: 3, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: false, points: 0, breakdown: null },
                { qid: "q2", answered: true, correct: true, points: 5, breakdown: null }]
    }
  ];
  const tqr = teamQuestionResults({ rows, teams: { a: ["a1"], b: ["b1"] }, questionCount: 2 });
  eq(tqr.length, 2);
  eq(tqr[0].a.score, 10);
  eq(tqr[0].a.correct, 1);
  eq(tqr[0].a.answered, 1);
  eq(tqr[0].a.total, 1);
  eq(tqr[0].b.score, 0);
  eq(tqr[0].b.correct, 0);
  eq(tqr[0].b.answered, 1);
  eq(tqr[1].a.score, 0);
  eq(tqr[1].a.correct, 0);
  eq(tqr[1].a.answered, 1);
  eq(tqr[1].b.score, 5);
  eq(tqr[1].b.correct, 1);
  eq(tqr[1].b.answered, 1);
});

test("teamQuestionResults: участник, не ответивший, не дает очков", () => {
  const rows = [
    {
      uid: "a1", name: "Анна", isAdminPlayer: false,
      score: 0, max: 10, correctCount: 0, answered: 0, finished: 1,
      results: [{ qid: "q1", answered: false, correct: false, points: 0, breakdown: null }]
    }
  ];
  const tqr = teamQuestionResults({ rows, teams: { a: ["a1"] }, questionCount: 1 });
  eq(tqr[0].a.score, 0);
  eq(tqr[0].a.correct, 0);
});

test("blitzSummary: структура и отсутствие текст/keys", () => {
  const rows = [
    {
      uid: "p1", name: "Анна", isAdminPlayer: false,
      score: 10, max: 10, correctCount: 5, answered: 5, finished: 1,
      results: [{ qid: "q1", answered: true, correct: true, points: 10, breakdown: null }]
    }
  ];
  const summary = blitzSummary({
    rows, teams: { a: ["p1"], b: [] },
    questionCount: 1, format: "common", algorithm: "correct_percent"
  });
  eq(typeof summary.winner, "string");
  eq(typeof summary.tie, "boolean");
  eq(summary.individual.length, 1);
  // Проверяем, что нет полей text/correct/answer в questions
  eq(summary.questions[0].a.score, 10);
  eq(typeof summary.questions[0].a.text, "undefined");
});

test("blitzSummary: пустые входы", () => {
  const summary = blitzSummary({
    rows: [], teams: { a: [], b: [] },
    questionCount: 0, format: "separate", algorithm: "odd_even"
  });
  eq(summary.teams.a.score, 0);
  eq(summary.teams.b.score, 0);
  eq(summary.winner, null);
  eq(summary.tie, true);
  eq(summary.questions.length, 0);
  eq(summary.individual.length, 0);
});
