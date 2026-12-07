// tests/reinforcement-teams.test.js — функции reinforcement-teams.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeName,
  matchResultsToRoster,
  distributeTeams,
  teamStats,
  teamsDiff
} from "../core/reinforcement-teams.js";

const eq = assert.deepEqual;

test("normalizeName: приведение к нижнему регистру и trim", () => {
  assert.equal(normalizeName("  Hello  World  "), "hello world");
  assert.equal(normalizeName("HELLO"), "hello");
  assert.equal(normalizeName(null), "");
});

test("matchResultsToRoster: валидный процент", () => {
  const { pctByUid, matched } = matchResultsToRoster({
    results: [{ name: "Иванов", pct: 85 }, { name: "Петров", pct: 60 }],
    roster: [{ uid: "u1", name: "Иванов" }, { uid: "u2", name: "Петров" }]
  });
  eq(pctByUid.u1, 85);
  eq(pctByUid.u2, 60);
  eq(matched, 2);
});

test("matchResultsToRoster: null pct для безрезультатного", () => {
  const { pctByUid, matched } = matchResultsToRoster({
    results: [{ name: "Иванов", pct: null }],
    roster: [{ uid: "u1", name: "Иванов" }]
  });
  eq(pctByUid.u1, null);
  eq(matched, 0);
});

test("matchResultsToRoster: регистр/пробелы игнорируются", () => {
  const { pctByUid } = matchResultsToRoster({
    results: [{ name: "ИВАНОВ", pct: 70 }],
    roster: [{ uid: "u1", name: "  иванов  " }]
  });
  eq(pctByUid.u1, 70);
});

test("matchResultsToRoster: uid без совпадения → null (не 0)", () => {
  const { pctByUid, matched } = matchResultsToRoster({
    results: [{ name: "Сидоров", pct: 70 }],
    roster: [{ uid: "u1", name: "Иванов" }]
  });
  eq(pctByUid.u1, null);
  eq(matched, 0);
});

test("matchResultsToRoster: невалидные pct → null", () => {
  const { pctByUid } = matchResultsToRoster({
    results: [{ name: "Иванов", pct: "85" }, { name: "Петров", pct: 150 }, { name: "Сидоров", pct: NaN }],
    roster: [{ uid: "u1", name: "Иванов" }, { uid: "u2", name: "Петров" }, { uid: "u3", name: "Сидоров" }]
  });
  eq(pctByUid.u1, null);
  eq(pctByUid.u2, null);
  eq(pctByUid.u3, null);
});

test("matchResultsToRoster: без входных данных", () => {
  const { pctByUid, matched } = matchResultsToRoster({ results: [], roster: [] });
  eq(pctByUid, {});
  eq(matched, 0);
});

test("teamStats: count, withPct, sum, avg", () => {
  const { count, withPct, sum, avg } = teamStats({
    uids: ["u1", "u2", "u3"],
    namesById: { u1: "Анна", u2: "Борис", u3: "Виктор" },
    pctByUid: { u1: 80, u2: null, u3: 50 }
  });
  eq(count, 3);
  eq(withPct, 2);
  eq(sum, 130);
  eq(avg, 65);
});

test("teamStats: members sorted pct desc, name, uid; null-pct в конце", () => {
  const { members } = teamStats({
    uids: ["u1", "u2", "u3"],
    namesById: { u1: "Анна", u2: "Борис", u3: "Виктор" },
    pctByUid: { u1: 70, u2: null, u3: 90 }
  });
  eq(members[0].pct, 90);
  eq(members[1].pct, 70);
  eq(members[2].pct, null);
});

test("teamDiff: считает разницу", () => {
  const d = teamsDiff({ sum: 100, avg: 50, count: 3 }, { sum: 80, avg: 40, count: 1 });
  eq(d.sumDiff, 20);
  eq(d.avgDiff, 10);
  eq(d.countDiff, 2);
});

test("distributeTeams: correct_percent basic", () => {
  const r = distributeTeams({
    algorithm: "correct_percent",
    results: [{ name: "Анна", pct: 90 }, { name: "Борис", pct: 80 }, { name: "Виктор", pct: 70 }, { name: "Глеб", pct: 60 }],
    roster: [
      { uid: "a1", name: "Анна" }, { uid: "a2", name: "Борис" },
      { uid: "a3", name: "Виктор" }, { uid: "a4", name: "Глеб" }
    ]
  });
  eq(r.algorithm, "correct_percent");
  eq(typeof r.teams.a, "object");
  eq(typeof r.teams.b, "object");
  eq(r.unassigned.length, 0);
  // Все участники назначены
  Object.values(r.assigned).forEach(v => assert.ok(v === "a" || v === "b"));
});

test("distributeTeams: correct_percent sumDiff minimal", () => {
  // 6 участников, суммы должны быть близки; проверим sumDiff <= max single pct
  const r = distributeTeams({
    algorithm: "correct_percent",
    results: [
      { name: "А", pct: 90 }, { name: "Б", pct: 80 }, { name: "В", pct: 70 },
      { name: "Г", pct: 60 }, { name: "Д", pct: 50 }, { name: "Е", pct: 40 }
    ],
    roster: [
      { uid: "r1", name: "А" }, { uid: "r2", name: "Б" },
      { uid: "r3", name: "В" }, { uid: "r4", name: "Г" },
      { uid: "r5", name: "Д" }, { uid: "r6", name: "Е" }
    ]
  });
  const d = teamsDiff(r.stats.a, r.stats.b);
  assert.ok(d.sumDiff <= 90); // сумма отличается не более чем на максимальный pct участника
});

test("distributeTeams: correct_percent ручное назначение", () => {
  const r = distributeTeams({
    algorithm: "correct_percent",
    results: [{ name: "Анна", pct: 90 }, { name: "Борис", pct: 80 }],
    roster: [
      { uid: "a1", name: "Анна" }, { uid: "a2", name: "Борис" }
    ],
    manual: { a1: "a" }
  });
  eq(r.assigned.a1, "a");
  eq(r.teams.a.includes("a1"), true);
});

test("distributeTeams: odd_even индекс 0→a, 1→b, 2→a", () => {
  const r = distributeTeams({
    algorithm: "odd_even",
    results: [
      { name: "А", pct: 80 }, { name: "Б", pct: 70 }, { name: "В", pct: 60 }
    ],
    roster: [
      { uid: "a1", name: "А" }, { uid: "a2", name: "Б" }, { uid: "a3", name: "В" }
    ]
  });
  // индекс: 0→a, 1→b, 2→a
  eq(r.assigned.a1, "a");
  eq(r.assigned.a2, "b");
  eq(r.assigned.a3, "a");
});

test("distributeTeams: участник без pct → unassigned", () => {
  const r = distributeTeams({
    algorithm: "correct_percent",
    results: [{ name: "Анна", pct: 90 }],
    roster: [
      { uid: "a1", name: "Анна" }, { uid: "a2", name: "Борис" } // у Бориса нет pct
    ]
  });
  eq(r.unassigned.includes("a2"), true);
  eq(r.teams.a.length, 1);
});

test("distributeTeams: unknown algorithm → correct_percent", () => {
  const r = distributeTeams({
    algorithm: "bad_alg",
    results: [{ name: "Анна", pct: 90 }],
    roster: [{ uid: "a1", name: "Анна" }]
  });
  eq(r.algorithm, "correct_percent");
});

test("distributeTeams: пустые входы", () => {
  const r = distributeTeams({ algorithm: "correct_percent", results: [], roster: [], manual: {} });
  eq(r.teams.a.length, 0);
  eq(r.teams.b.length, 0);
  eq(r.unassigned.length, 0);
});

test("distributeTeams: duplicate uid in roster ignored", () => {
  const r = distributeTeams({
    algorithm: "correct_percent",
    results: [{ name: "Анна", pct: 90 }, { name: "Борис", pct: 80 }],
    roster: [
      { uid: "a1", name: "Анна" }, { uid: "a1", name: "Анна дубль" }
    ]
  });
  eq(r.teams.a.length, 1); // duplicate ignored
  eq(Object.keys(r.assigned).length, 1);
});
