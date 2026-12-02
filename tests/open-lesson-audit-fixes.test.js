// tests/open-lesson-audit-fixes.test.js — исправления функционального аудита
// открытого урока (D1–D7).
//
// Почему часть проверок — по тексту модуля: ui/pages/room.js нельзя
// импортировать в Node — он тянет shared/firebase.js (SDK Firebase) и не
// экспортирует свои функции (guardFinishLive, manualClose…), а для
// поведенческого прогона нужен живой DOM + Firestore. Проверяется то, что
// действительно ловит регрессию: наличие определения (не только вызова),
// порядок операций и защитные флаги. Чистая логика — deriveConnectionState —
// проверяется поведенчески в tests/live-auto.test.js, кнопка панели
// подготовки — в tests/battle-prep.test.js (fake-dom).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

// Тело функции: от сигнатуры до первой закрывающей скобки на нулевой колонке.
function fnBody(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `нет функции по сигнатуре: ${signature}`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `не найден конец функции: ${signature}`);
  return src.slice(start, end);
}

test("D1: guardFinishLive определена, вызывается кнопкой и защищена флагом", () => {
  const src = read("ui/pages/room.js");
  // Регрессия 420bfeb: кнопка вызывала неопределённую функцию (ReferenceError).
  assert.match(src, /async function guardFinishLive\s*\(/, "функция должна быть определена");
  assert.match(src, /onclick: \(\) => guardFinishLive\(\)/, "кнопка «Завершить и сохранить Live» вызывает её");
  assert.match(src, /let finishLiveBusy = false;/, "флаг от двойного нажатия объявлен");
  const body = fnBody(src, "async function guardFinishLive");
  assert.ok(body.indexOf("await finishAutoTest(local.code)") < body.indexOf("await manageHistorySave(true)"),
    "история сохраняется ПОСЛЕ завершения Live (нормальная ветка)");
  assert.match(body, /historySavedCode === local\.code/, "тост различает успех и отложенное сохранение истории");
  // Ручные Live-комнаты не закрывают историю по lifecycle — нужен авто-ретрай.
  const hist = fnBody(src, "function manageHistorySave");
  assert.match(hist, /room\?\.liveState === "completed"/,
    "manageHistorySave ретраит снимок для manual-комнаты с liveState=completed");
});

test("D2: панель подключения показывает код комнаты, а не undefined", () => {
  const src = read("ui/pages/room.js");
  assert.match(src, /return connectingPanel\(local\.code \|\| rawRoute/,
    "в connectingPanel передаётся код (local.code или из маршрута)");
  assert.ok(!src.includes("return connectingPanel()"),
    "вызова без аргументов быть не должно (было «Код undefined.»)");
});

test("D3: автозакрытие повторяется после сбоя — autoClosed ставится только после успеха", () => {
  const src = read("ui/pages/room.js");
  const manual = fnBody(src, "async function manualClose");
  const auto = fnBody(src, "function manageAutoClose");
  const addIdx = manual.indexOf("autoClosed.add(");
  const awaitIdx = manual.indexOf("await closeQuestion");
  assert.ok(addIdx > -1 && awaitIdx > -1 && addIdx > awaitIdx,
    "autoClosed.add — после успешного await closeQuestion, а не до попытки");
  assert.ok(!auto.includes("autoClosed.add"),
    "manageAutoClose больше не помечает вопрос закрытым до попытки");
  assert.match(auto, /manualClose\(room, \{ auto: true \}\)/, "тик интервала вызывает закрытие с auto");
  assert.match(manual, /closeInFlight/, "попытки не накладываются друг на друга");
  assert.match(manual, /finally\s*{\s*closeInFlight = false;/, "флаг снимается в finally — после ошибки можно повторить");
  // Тост об ошибке auto-закрытия — один раз на вопрос (не спамит каждую секунду).
  assert.match(manual, /autoCloseWarned\.has/, "тост при auto-сбое показывается один раз");
});

test("D4: кнопка регистрации снимает блокировку в catch", () => {
  const src = read("ui/pages/room.js");
  const count = (src.match(/regBtn\.disabled = false;/g) || []).length;
  assert.equal(count, 2, "оба обработчика (ожидание и идущий тест) возвращают кнопку в строй");
});

test("D6: флаг запуска битвы не залипает и сбрасывается при уходе", () => {
  const src = read("ui/pages/room.js");
  const body = fnBody(src, "async function startBattleFromPrep");
  const flagIdx = body.indexOf("battleLaunchBusy = true");
  const testIdx = body.indexOf("const liveTest");
  assert.ok(flagIdx > 0 && testIdx > 0 && testIdx < flagIdx,
    "проверка local.test идёт до взятия флага — ранний return не оставляет флаг навсегда");
  assert.match(body, /if \(!launched\) battleLaunchBusy = false;/,
    "при ошибке/раннем выходе флаг снимается, при успехе — держится до reset()");
  const resetBody = fnBody(src, "function reset");
  assert.match(resetBody, /battleLaunchBusy = false;/, "флаг сбрасывается при уходе со страницы");
  assert.match(resetBody, /closeInFlight = false;/, "флаг автозакрытия тоже сбрасывается");
});

test("D7: устаревший запуск RoomPage не создаёт подписки и таймеры", () => {
  const src = read("ui/pages/room.js");
  const guards = src.match(/State\.routeParam !== startParam/g) || [];
  assert.equal(guards.length, 2, "Guard A (до записи local) и Guard B (до подписок)");
  // Guard A — до записи local: иначе local загрязняется данными устаревшей комнаты.
  const guardA = src.indexOf("State.routeParam !== startParam");
  const localSet = src.indexOf("local.code = code;");
  assert.ok(guardA > -1 && localSet > -1 && guardA < localSet, "Guard A идёт до записи local.code");
  // Guard B — до первой подписки: роутер отбросил бы результат по renderId,
  // но cleanup для созданных подписок уже не зарегистрируется (утечка).
  const guardB = src.indexOf("State.routeParam !== startParam", guardA + 1);
  const subscribeIdx = src.indexOf("unsubs.push(subscribeRoom(");
  assert.ok(guardB > -1 && guardB < subscribeIdx, "Guard B идёт до создания подписок");
  // Тикер и onlineHandler создаются после Guard B — они тоже не должны утекать.
  const tickerIdx = src.indexOf("ticker = setInterval(");
  assert.ok(tickerIdx > guardB, "тикер создаётся после Guard B");
});
