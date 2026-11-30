// tests/battle-host-loop.test.js — цикл ведущего Battle: автопереход между
// вопросами, один запуск каждого вопроса, один вызов onFinish, одинаковый
// вопрос и счёт у команд и наблюдателя, восстановление после перезагрузки.
// Время и хранилище — в памяти; несколько вкладок и сеть здесь НЕ проверяются.
import test from "node:test";
import assert from "node:assert/strict";
import * as L from "../core/battle-logic.js";
import { BattleGame } from "../core/battle-game.js";
import { buildBattleHost } from "../ui/components/battle-host.js";
import { buildBattleScreen } from "../ui/components/battle-screen.js";
import { buildBattlePlay } from "../ui/components/battle-play.js";
import { scoreLine } from "../core/battle-summary.js";
import { installFakeDom, text } from "./helpers/fake-dom.js";

installFakeDom();

const ids = Array.from({ length: 8 }, (_, i) => "u" + (i + 1));
const liveInfo = Object.fromEntries(ids.map((u, i) => [u, { name: "Игрок " + (i + 1), place: i + 1, score: 10 - i, liveGrade: 70 }]));
const TEST = { questions: [0, 1, 2].map((i) => ({ text: "Вопрос " + i, options: ["a", "b", "c"].map((t) => ({ text: t })) })) };
const QS = [
  { id: "q0", type: "single", optionCount: 3, src: 0, correct: [1] },
  { id: "q1", type: "single", optionCount: 3, src: 1, correct: [0] },
  { id: "q2", type: "single", optionCount: 3, src: 2, correct: [2] }
];

function env({ questions = QS } = {}) {
  const { settings } = L.normalizeSettings({ questionSeconds: 30 });
  const roster = L.buildRoster({ memberIds: ids, captains: { a: "u1", b: "u2" }, rng: L.createSeededRng(3) }).roster;
  const saved = [], rounds = [], choices = {}, votes = {};
  const clock = { t: 1000 };
  const store = {
    saveBattle: async (p) => { saved.push(JSON.parse(JSON.stringify(p))); }, saveRound: async (r) => { rounds.push(JSON.parse(JSON.stringify(r))); }, savePlayerFields: async () => {},
    readVotes: async (i) => votes[i] || {}, readChoices: async (i) => choices[i] || {}, readDecisions: async () => ({}), logEvent: async () => {}
  };
  const game = new BattleGame({ settings, roster, questions, liveInfo, store, now: () => clock.t });
  return { game, saved, rounds, choices, votes, clock, roster, store, settings };
}

// Команда A отвечает верно сама, команда B — неверно (капитаны решают сами).
function answerRound(e, index, correct) {
  e.choices[index] = { a: { mode: "self", selected: [correct] }, b: { mode: "self", selected: [(correct + 1) % 3] } };
}
const mkHost = (e, over = {}) => buildBattleHost({ game: e.game, test: TEST, players: [], confirmFn: () => true, intervalMs: 999999, ...over });

test("автопереход: после результата вопрос следующий стартует один раз, только после паузы", async () => {
  const e = env();
  const host = mkHost(e);
  await e.game.startNextQuestion();
  answerRound(e, 0, 1);
  await host.step();                       // капитаны ответили → раунд закрыт
  assert.equal(e.game.phase, L.PHASES.QUESTION_RESULT);
  assert.equal(e.game.state.rounds.length, 1);
  await host.step();                       // пауза только началась
  assert.equal(e.game.phase, L.PHASES.QUESTION_RESULT, "сразу следующий не стартует");
  e.clock.t += 3000;
  await host.step();
  assert.equal(e.game.phase, L.PHASES.QUESTION_RESULT, "3 с < 4 с паузы");
  e.clock.t += 1500;
  // Пять одновременных тиков: запускается ровно один вопрос.
  await Promise.all([host.step(), host.step(), host.step(), host.step(), host.step()]);
  assert.equal(e.game.round.index, 1, "вопрос 1, а не 2 или 3");
  assert.equal(e.game.state.rounds.length, 1, "очки первого раунда не пересчитаны");
  assert.equal(e.saved.filter((p) => p.currentRound?.index === 1 && p.currentRound?.status !== "closed").length > 0, true);
  host.stop();
});

test("ручной «следующий» во время ожидания автоперехода не даёт второго запуска", async () => {
  const e = env();
  const host = mkHost(e);
  await e.game.startNextQuestion();
  answerRound(e, 0, 1);
  await host.step(); await host.step();
  await e.game.startNextQuestion();         // ведущий нажал вручную
  assert.equal(e.game.round.index, 1);
  e.clock.t += 10000;
  await host.step();
  assert.equal(e.game.round.index, 1, "автопереход не запустил вопрос повторно");
  host.stop();
});

test("последний вопрос: закрытие → завершение один раз, onFinish один раз, очки не удваиваются", async () => {
  const e = env();
  const finished = [];
  const host = mkHost(e, { onFinish: async (g) => { finished.push(g.state.winner); return {}; } });
  await e.game.startNextQuestion();
  for (let i = 0; i < 3; i++) {
    answerRound(e, i, QS[i].correct[0]);
    await host.step();                      // закрытие вопроса i
    if (i < 2) {
      e.clock.t += 5000;
      await host.step();                    // автопереход сам открывает следующий вопрос
      assert.equal(e.game.round.index, i + 1, `вопрос ${i + 1} открыт автоматически`);
    }
  }
  // Все тики после финала ничего не меняют.
  const scores = { ...e.game.state.scores };
  const savedBefore = e.saved.length;
  for (let k = 0; k < 6; k++) { e.clock.t += 5000; await host.step(); }
  assert.equal(e.game.phase, L.PHASES.FINISHED);
  assert.equal(e.game.state.winner, "a");
  assert.deepEqual(e.game.state.scores, scores, "очки после финала не меняются");
  assert.equal(finished.length, 1, "onFinish вызван ровно один раз");
  assert.equal(e.game.state.rounds.length, 3, "три раунда, ни одного лишнего");
  assert.equal(e.saved.length, savedBefore, "повторные тики не публикуют документ");
  // Очки команды A = сумме очков её раундов.
  const sumA = Math.round(e.game.state.rounds.reduce((s, r) => s + r.teams.a.points.total, 0) * 100) / 100;
  assert.equal(e.game.state.scores.a, sumA);
  assert.ok(e.game.state.scores.a > 0 && e.game.state.scores.b === 0, "верные ответы начислили баллы команде A, неверные — нет");
  host.stop();
});

test("ничья после последнего вопроса: решающий раунд, а не завершение", async () => {
  const e = env();
  const host = mkHost(e, { onFinish: async () => { throw new Error("не должно завершаться"); } });
  await e.game.startNextQuestion();
  for (let i = 0; i < 3; i++) {
    // Обе команды отвечают одинаково → равный счёт.
    e.choices[i] = { a: { mode: "self", selected: [QS[i].correct[0]] }, b: { mode: "self", selected: [QS[i].correct[0]] } };
    await host.step();
    if (i < 2) { e.clock.t += 5000; await host.step(); }
  }
  assert.equal(e.game.phase, L.PHASES.SUDDEN_DEATH, "счёт равный → решающий раунд капитанов");
  assert.notEqual(e.game.phase, L.PHASES.FINISHED);
  host.stop();
});

test("перезагрузка ведущего на экране результата: счёт цел, следующий вопрос — один, после паузы", async () => {
  const e = env();
  const host = mkHost(e);
  await e.game.startNextQuestion();
  answerRound(e, 0, 1);
  await host.step();
  host.stop();
  // updateBattle дописывает поля в документ, созданный при запуске (там settings):
  // склеиваем публикации так же, как это делает Firestore.
  const pub = Object.assign({ settings: e.settings }, ...e.saved);
  const rounds = e.rounds;
  // «Новая вкладка»: игра восстанавливается из публичного документа и записей раундов.
  const questions = QS.map((q) => ({ ...q }));
  const restored = BattleGame.restore({ doc: pub, questions, rounds, liveInfo, store: e.store, now: () => e.clock.t });
  assert.deepEqual(restored.state.scores, e.game.state.scores, "счёт сохранился");
  assert.equal(restored.state.rounds.length, 1);
  const host2 = buildBattleHost({ game: restored, test: TEST, players: [], confirmFn: () => true, intervalMs: 999999 });
  await host2.step();
  assert.equal(restored.phase, L.PHASES.QUESTION_RESULT, "пауза отсчитывается заново");
  e.clock.t += 5000;
  await Promise.all([host2.step(), host2.step()]);
  assert.equal(restored.round.index, 1);
  assert.equal(restored.state.rounds.length, 1, "первый раунд не засчитан повторно");
  host2.stop();
});

test("один публичный документ → одинаковый счёт и вопрос у команды, наблюдателя и проектора", async () => {
  const e = env();
  const host = mkHost(e);
  await e.game.startNextQuestion();
  answerRound(e, 0, 1);
  await host.step();
  const pub = e.saved.at(-1);
  const screen = buildBattleScreen({ test: TEST, nameOf: (u) => u, now: () => e.clock.t });
  const playerA = buildBattlePlay({ uid: "u1", test: TEST, now: () => e.clock.t, api: {} });
  const playerB = buildBattlePlay({ uid: "u2", test: TEST, now: () => e.clock.t, api: {} });
  for (const view of [screen, playerA, playerB]) view.update(pub);
  const sc = scoreLine(pub);
  for (const [name, view] of [["проектор/наблюдатель", screen], ["капитан A", playerA], ["капитан B", playerB]]) {
    const t = text(view.el);
    assert.ok(t.includes(sc.a) && t.includes(sc.b), `${name} видит счёт ${sc.text}`);
    assert.ok(t.includes("Вопрос 0"), `${name} видит тот же вопрос`);
  }
  assert.ok(Number(sc.a) > 0 && sc.b === "0");
  for (const v of [screen, playerA, playerB]) v.destroy?.();
  host.stop();
});

test("передача капитаном командного ответа: самостоятельный ответ засчитан своей команде", async () => {
  const e = env();
  const host = mkHost(e);
  await e.game.startNextQuestion();
  e.choices[0] = { a: { mode: "self", selected: [1] }, b: { mode: "self", selected: [2] } };
  await host.step();
  const r = e.game.state.rounds[0];
  assert.deepEqual(r.teams.a.selected, [1], "ответ капитана A у команды A");
  assert.deepEqual(r.teams.b.selected, [2], "ответ капитана B у команды B");
  assert.ok(r.teams.a.points.total > 0, "верный ответ — командные баллы");
  assert.equal(r.teams.b.points.total, 0, "неверный — без баллов");
  host.stop();
});
