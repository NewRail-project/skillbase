// tests/live-diag-panel.test.js — админ-панель диагностики внутри Live:
// монтирование только для роли admin, подача реальных данных комнаты,
// Battle-диагностика без вмешательства в игру, безопасность ключей.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom, findOne, text } from "./helpers/fake-dom.js";
import { canUseAdminDiagnostics, computeDynamics } from "../core/admin-diagnostics.js";

installFakeDom();
const { createAdminDiagPanel } = await import("../ui/components/admin-diag-panel.js");
const roomSrc = readFileSync(new URL("../ui/pages/room.js", import.meta.url), "utf8");

const seg = (from, to) => {
  const a = roomSrc.indexOf(from);
  assert.ok(a >= 0, `нет фрагмента: ${from}`);
  const b = to ? roomSrc.indexOf(to, a + from.length) : -1;
  return roomSrc.slice(a, b > 0 ? b : a + 4000);
};

// ---------- Монтирование и доступ ----------
test("room.js создаёт панель только по проверке роли и очищает её", () => {
  assert.match(roomSrc, /if \(canUseAdminDiagnostics\(\{ profile: State\.profile, guest: false, learner: true \}\)\)\s*\{\s*diagPanel = createAdminDiagPanel/);
  assert.equal((roomSrc.match(/createAdminDiagPanel\(/g) || []).length, 1, "единственная точка создания");
  // Для остальных ролей guard ложен — панель в DOM не создаётся.
  assert.equal(canUseAdminDiagnostics({ profile: { role: "student" }, guest: false, learner: true }), false);
  assert.equal(canUseAdminDiagnostics({ profile: { role: "teacher" }, guest: false, learner: true }), false);
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, guest: false, learner: true }), true);
  assert.match(roomSrc, /export function cleanup\(\) \{\s*destroyDiagPanel\(\);/);
  assert.match(roomSrc, /function reset\(\) \{\s*destroyDiagPanel\(\);/);
});

// ---------- Реальные данные статистики ----------
test("адаптер Live-ввода: вопросы, ответы и ключи в позиционном порядке", () => {
  const input = seg("function buildLiveDiagInput", "function buildBattleDiagInput");
  // Ответы участника (qid = позиция) сводятся к индексам списка questions.
  assert.match(input, /answers\[String\(p\)\] = value/);
  assert.match(input, /questionFor\(p, team\)/);
  // Ключи читаются только через существующий механизм loadKeys (testKeys).
  assert.match(input, /keysByPosition\(local\.keys, room, team\)/);
  // Недоступные данные не выдумываются: restore явно null.
  assert.match(input, /restore: null/);
  // Адаптер ничего не пишет в Firestore и не трогает механику комнаты.
  assert.doesNotMatch(input, /setDoc|updateDoc|deleteDoc|saveAnswer|castVote|launchBattle/);
});

test("ключи теста грузятся для ведущего и администратора", () => {
  assert.match(roomSrc, /\(isHost \|\| isAdmin\(\)\) \? loadKeys\(probeResult\.testId\)/, "начальная загрузка");
  assert.match(roomSrc, /\(wasHost \|\| wasAdmin\) \? loadKeys\(tid\)/, "перезагрузка теста");
  assert.match(roomSrc, /if \(r === "host" \|\| isAdmin\(\)\) \{[\s\S]{0,300}loadKeys\(tid\)/, "раздельный режим");
  // Отсутствие ключей администратора не блокирует обновление теста участника.
  assert.match(roomSrc, /reloadOutcome\(\{ isHost: wasHost, testDoc, keys: wasHost \? keys : true \}\)/);
  assert.match(roomSrc, /} else if \(wasAdmin\) \{[\s\S]*?if \(keys\) local\.keys = keys;/);
});

test("статус сохранения ответа отслеживается в submitAnswer", () => {
  const body = seg("async function submitAnswer", "function answerForm");
  assert.match(body, /local\.saveState = \{ kind: "saving"/);
  assert.match(body, /local\.saveState = \{ kind: "saved"/);
  assert.match(body, /local\.saveState = \{ kind: "error"/);
  // Наблюдение не меняет отправку: один saveAnswer, без повторов.
  assert.equal((body.match(/saveAnswer\(/g) || []).length, 1);
});

// ---------- Battle-диагностика ----------
test("Battle-подписка панели: одна, с отпиской и без вмешательства в игру", () => {
  const sync = seg("function syncBattleDiag", "function duelViewSig");
  assert.match(sync, /subscribeBattle\(local\.code/);
  assert.match(sync, /getOwnBattleState\(local\.code, roundId\)/);
  assert.match(sync, /safeErrorLabel\(err\)/);
  assert.doesNotMatch(sync, /setDoc|updateDoc|castVote|makeCaptainDecision|launchBattle|advanceLesson|setBattleStatus/);
  // Отписка при уничтожении панели и при смене режима комнаты.
  assert.match(sync, /try \{ battleUnsub\(\); \} catch/);
  assert.match(roomSrc, /if \(battleUnsub\) \{ try \{ battleUnsub\(\); \} catch/);
});

test("панель получает только разрешённые поля Battle из публичного документа", () => {
  const build = seg("function buildBattleDiagInput", "function syncBattleDiag");
  // Читает исключительно battleState (публикуется ведущим) и имена игроков.
  assert.match(build, /const b = battleState/);
  assert.doesNotMatch(build, /battleKeys|loadBattleKeys|getAttemptKeys|setDoc|updateDoc/);
  assert.match(build, /own: battleOwn/);
  assert.match(build, /error: battleError/);
});

// ---------- Панель: Live/Battle секции ----------
test("секции Live и Battle появляются только при live/battle-вводе", () => {
  const base = {
    questions: [], answers: {}, currentIndex: 0, startedMs: null,
    testId: "t1", attemptId: "u1",
    save: { kind: "saved", text: "Ответ сохранён" }, errors: {}
  };
  const live = {
    roomId: "ABC123", stage: "Входной тест", phase: "question",
    position: 2, total: 5, answered: 2, connection: "online",
    loading: { test: true, keys: true, players: true, room: true }
  };
  const battle = {
    phase: "voting", status: "active", roundIndex: 1, totalRounds: 5,
    scores: { a: 3, b: 2 },
    teamNames: { a: "Команда 1", b: "Команда 2" },
    teamSizes: { a: 3, b: 3 },
    captains: { a: "Иванов Иван", b: "Петров Пётр" },
    modes: { a: "vote", b: "self" },
    voted: { a: { voted: 2, total: 3 } },
    closedAt: { b: 1710000000000 },
    own: { vote: [0, 1], decision: null },
    transition: "открыт раунд 2",
    error: null
  };

  const p = createAdminDiagPanel({ getInput: () => ({ ...base, live, battle }) });
  try {
    p.setOpen(true);
    const liveBlock = findOne(p.root, e => e.className && e.className.includes("adiag-live"));
    const battleBlock = findOne(p.root, e => e.className && e.className.includes("adiag-battle"));
    assert.equal(liveBlock.hidden, false);
    assert.equal(battleBlock.hidden, false);
    const field = (n) => text(findOne(p.root, e => e.getAttribute && e.getAttribute("data-adiag-field") === n));
    assert.equal(field("roomId"), "ABC123");
    assert.equal(field("stage"), "Входной тест");
    assert.equal(field("save"), "Ответ сохранён");
    assert.equal(field("round"), "2 из 5");
    assert.equal(field("teams"), "Команда 1 (3) · Команда 2 (3)");
    assert.equal(field("captains"), "Иванов Иван · Петров Пётр");
    assert.match(field("turn"), /a: голосование 2\/3/);
    assert.match(field("turn"), /b: отвечающий сам ✓/);
    assert.equal(field("own"), "голос: 2 вар.");
    assert.equal(field("scores"), "a:3 b:2");
    assert.equal(field("transition"), "открыт раунд 2");
    assert.equal(field("error"), "—");
  } finally { p.destroy(); }

  // Quiz-формат (без live/battle): секции скрыты — поведение не изменилось.
  const q = createAdminDiagPanel({ getInput: () => ({ ...base }) });
  try {
    q.setOpen(true);
    assert.equal(findOne(q.root, e => e.className && e.className.includes("adiag-live")).hidden, true);
    assert.equal(findOne(q.root, e => e.className && e.className.includes("adiag-battle")).hidden, true);
  } finally { q.destroy(); }
});

test("панель не пишет в Firestore и не хранит ключи в исходнике", () => {
  const panelSrc = readFileSync(new URL("../ui/components/admin-diag-panel.js", import.meta.url), "utf8");
  const code = panelSrc.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /firebase|getDoc|setDoc|updateDoc|testKeys|collection\(/i);
});

// ---------- Статистика считается из реального состояния ----------
test("Live-статистика: динамика по позиционным ответам совпадает с контрактом", () => {
  const questions = [
    { type: "single", text: "Q1", options: [{ text: "a" }, { text: "b", correct: true }] },
    { type: "single", text: "Q2", options: [{ text: "c", correct: true }, { text: "d" }] },
    { type: "single", text: "Q3", options: [{ text: "e", correct: true }, { text: "f" }] }
  ];
  // Ответы Live приходят под номером позиции — ровно так их строит адаптер.
  const answers = { 1: 1, 2: 0 };
  const d = computeDynamics({ questions, answers, currentIndex: 2, startedMs: 0, nowMs: 5000 });
  assert.deepEqual(
    [d.position, d.total, d.answered, d.correct, d.incorrect, d.accuracy, d.progress],
    [3, 3, 2, 1, 1, 50, 67]
  );
});

// ---------- Ограничение участия: админ-создатель комнаты ----------
test("ведущий-администратор не получает панель участника поверх host-интерфейса", () => {
  // guard использует canUseAdminDiagnostics, но назначение роли комнаты
  // (host vs player) панель не меняет: role() не переписывается.
  const roleSeg = seg("function role()", "function serverNowMs");
  assert.doesNotMatch(roleSeg, /diagPanel|isAdmin\(\)/);
});
