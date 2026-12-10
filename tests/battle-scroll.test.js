// tests/battle-scroll.test.js — автопрокрутка к новому вопросу Battle:
// только при смене ключа вопроса/раунда, без движения к уже видимому
// вопросу, prefers-reduced-motion → мгновенно, безопасно в Node,
// мобильный вьюпорт и независимость нескольких клиентов.
import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom, El } from "./helpers/fake-dom.js";
import { createBattleQuestionScroll } from "../ui/components/battle-scroll.js";
import { buildBattlePlay } from "../ui/components/battle-play.js";
import { buildBattleScreen } from "../ui/components/battle-screen.js";
import { buildBattleHost } from "../ui/components/battle-host.js";
import * as L from "../core/battle-logic.js";
import { BattleGame } from "../core/battle-game.js";

installFakeDom();

// Прямоугольник всех элементов задаётся тестом (в Node нет layout).
let rectState = { top: 800, bottom: 1000 };
El.prototype.getBoundingClientRect = function () { return rectState; };

// Фейковый window: собирает вызовы scrollTo. Убирается после каждого теста.
// document и getComputedStyle не заменяются целиком: интеграционным тестам
// файла нужен createElement из fake-dom — ставим только свои поля и
// восстанавливаем прежние в dropWindow.
let savedDocument = null;
let savedGetComputedStyle = null;
let fakeDomActive = false;
function fakeWindow({ innerHeight = 600, scrollY = 0, reduced = false, reactionBar = null } = {}) {
  const calls = [];
  globalThis.window = {
    innerHeight,
    scrollY,
    scrollTo: (o) => calls.push(o),
    matchMedia: () => ({ matches: reduced })
  };
  if (!fakeDomActive) {
    fakeDomActive = true;
    savedGetComputedStyle = globalThis.getComputedStyle;
    savedDocument = globalThis.document;
  }
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (prop) => prop === "--topbar-h" ? "60px" : ""
  });
  const baseQS = savedDocument && typeof savedDocument.querySelector === "function"
    ? savedDocument.querySelector.bind(savedDocument) : null;
  globalThis.document = Object.assign({}, savedDocument || {}, {
    documentElement: { scrollHeight: 2000, clientHeight: innerHeight },
    querySelector: (sel) => {
      if (sel === ".room-reaction-bar") return reactionBar;
      return baseQS ? baseQS(sel) : null;
    }
  });
  return calls;
}
function dropWindow() {
  delete globalThis.window;
  // Идемпотентно: повторный вызов (в finally после ручного drop) ничего
  // не ломает — document не удаляется второй раз.
  if (!fakeDomActive) return;
  fakeDomActive = false;
  if (savedGetComputedStyle) globalThis.getComputedStyle = savedGetComputedStyle;
  else delete globalThis.getComputedStyle;
  if (savedDocument) globalThis.document = savedDocument;
  else delete globalThis.document;
  savedGetComputedStyle = null;
  savedDocument = null;
}

const elAt = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom }) });

// ---------- Юнит ----------

test("первый вопрос ниже экрана → smooth-прокрутка с отступом 12px", () => {
  const calls = fakeWindow({ scrollY: 100 });
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000));
    sync("main:0:q1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].behavior, "smooth");
    assert.equal(calls[0].top, 100 + 800 - 12);
  } finally { dropWindow(); }
});

test("тот же ключ повторно → без повторной прокрутки; смена вопроса → снова", () => {
  const calls = fakeWindow();
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000));
    sync("main:0:q1");
    sync("main:0:q1");
    assert.equal(calls.length, 1, "повторный рендер того же вопроса");
    sync("main:1:q2");
    assert.equal(calls.length, 2, "следующий вопрос");
  } finally { dropWindow(); }
});

test("ключ null и 'none' → без прокрутки (вопроса нет)", () => {
  const calls = fakeWindow();
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000));
    sync(null);
    sync("none");
    assert.equal(calls.length, 0);
    sync("main:0:q1");
    assert.equal(calls.length, 1, "первый реальный вопрос — прокрутка");
  } finally { dropWindow(); }
});

test("вопрос целиком во вьюпорте → без движения", () => {
  const calls = fakeWindow({ innerHeight: 600 });
  try {
    const sync = createBattleQuestionScroll(() => elAt(100, 500));
    sync("main:0:q1");
    assert.equal(calls.length, 0);
  } finally { dropWindow(); }
});

test("prefers-reduced-motion → behavior auto, иначе smooth", () => {
  const reduced = fakeWindow({ reduced: true });
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000));
    sync("main:0:q1");
    assert.equal(reduced[0].behavior, "auto", "reduced-motion — мгновенно");
  } finally { dropWindow(); }
  const normal = fakeWindow({ reduced: false });
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000));
    sync("main:0:q1");
    assert.equal(normal[0].behavior, "smooth");
  } finally { dropWindow(); }
});

test("вопрос выше экрана → прокрутка вверх, top не меньше 0", () => {
  const calls = fakeWindow();
  try {
    const sync = createBattleQuestionScroll(() => elAt(-100, -50));
    sync("main:0:q1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].top, 0);
  } finally { dropWindow(); }
});

test("target → null и отсутствие window → без исключений и без прокрутки", () => {
  const calls = fakeWindow();
  try {
    const syncNull = createBattleQuestionScroll(() => null);
    syncNull("main:0:q1");
    assert.equal(calls.length, 0, "нет элемента — нет прокрутки");
    dropWindow();
    const syncNoWin = createBattleQuestionScroll(() => elAt(800, 1000));
    syncNoWin("main:0:q1");
    syncNoWin("main:1:q2");
    assert.equal(calls.length, 0, "без window — no-op, не падает");
  } finally { dropWindow(); }
});

test("мобильный вьюпорт 400px: вопрос не влезает → top-align с отступом; после прокрутки виден → без движения", () => {
  const calls = fakeWindow({ innerHeight: 400 });
  try {
    rectState = { top: 500, bottom: 900 };
    const sync = createBattleQuestionScroll(() => elAt(rectState.top, rectState.bottom));
    sync("main:0:q1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].top, 500 - 12, "верх вопроса с отступом 12px");
    // После прокрутки вопрос оказался во вьюпорте — новый ключ не двигает экран.
    rectState = { top: 12, bottom: 300 };
    sync("main:1:q2");
    assert.equal(calls.length, 1, "уже видимый вопрос — без лишнего движения");
  } finally { dropWindow(); rectState = { top: 800, bottom: 1000 }; }
});

// ---------- Новые тесты для align: "center" ----------

test("align: 'center' — элемент ниже рабочей зоны позиционируется по нижней границе зоны", () => {
  const calls = fakeWindow({ innerHeight: 800, reactionBar: { offsetHeight: 50 } });
  try {
    // headerH = 60, footerH = 50 + 8 = 58.
    // viewportTop = 68, viewportBottom = 800 - 58 = 742. viewportHeight = 674.
    // Элемент высотой 200 на top = 800 (низ 1000) ниже viewportBottom (742).
    const sync = createBattleQuestionScroll(() => elAt(800, 1000), { align: "center" });
    sync("p:1");
    assert.equal(calls.length, 1);
    // desiredTopInViewport = viewportBottom - elementHeight = 742 - 200 = 542.
    // top = window.scrollY (0) + rect.top (800) - desiredTopInViewport (542) = 258.
    assert.equal(calls[0].top, 258);
  } finally { dropWindow(); }
});

test("align: 'center' — элемент выше рабочей зоны прижимается к верхней границе зоны", () => {
  const calls = fakeWindow({ innerHeight: 800, reactionBar: { offsetHeight: 50 } });
  try {
    // viewportTop = 68. Элемент на top = 20 (низ 200) выше viewportTop.
    const sync = createBattleQuestionScroll(() => elAt(20, 200), { align: "center" });
    sync("p:1");
    assert.equal(calls.length, 1);
    // desiredTopInViewport = viewportTop = 68.
    // top = 0 + 20 - 68 -> max(0, -48) -> 0.
    assert.equal(calls[0].top, 0);
  } finally { dropWindow(); }
});

test("align: 'center' — элемент целиком внутри рабочей зоны не скроллит", () => {
  const calls = fakeWindow({ innerHeight: 800, reactionBar: { offsetHeight: 50 } });
  try {
    // viewportTop = 68, viewportBottom = 742. Элемент на top = 100, bottom = 300 целиком внутри.
    const sync = createBattleQuestionScroll(() => elAt(100, 300), { align: "center" });
    sync("p:1");
    assert.equal(calls.length, 0);
  } finally { dropWindow(); }
});

test("align: 'center' — тот же ключ дважды вызывает scrollTo один раз", () => {
  const calls = fakeWindow({ innerHeight: 800, reactionBar: { offsetHeight: 50 } });
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000), { align: "center" });
    sync("p:1");
    sync("p:1");
    assert.equal(calls.length, 1);
  } finally { dropWindow(); }
});

test("align: 'center' — prefers-reduced-motion даёт behavior auto", () => {
  const calls = fakeWindow({ innerHeight: 800, reduced: true, reactionBar: { offsetHeight: 50 } });
  try {
    const sync = createBattleQuestionScroll(() => elAt(800, 1000), { align: "center" });
    sync("p:1");
    assert.equal(calls[0].behavior, "auto");
  } finally { dropWindow(); }
});

// ---------- Интеграция: участник ----------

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
const nextRound = () => battle({ currentRound: { ...battle().currentRound, index: 1, questionId: "q1" } });

test("участник: первый вопрос → прокрутка; тот же раунд → без; следующий раунд → снова", () => {
  const calls = fakeWindow();
  const v = buildBattlePlay({ uid: "ca", test: TEST, now: () => NOW, api: {} });
  try {
    v.update(battle());
    assert.equal(calls.length, 1, "первоначальная загрузка вопроса");
    v.update(battle({ scores: { a: 9, b: 1 } }));
    assert.equal(calls.length, 1, "повторное обновление того же вопроса");
    v.update(nextRound());
    assert.equal(calls.length, 2, "переход к следующему вопросу");
  } finally { v.destroy(); dropWindow(); }
});

// ---------- Интеграция: экран/наблюдатель ----------

test("экран: смена фазы того же раунда не скроллит повторно, новый раунд — скроллит", () => {
  const calls = fakeWindow();
  const s = buildBattleScreen({ test: TEST, nameOf: (u) => u, now: () => NOW });
  try {
    s.update(battle());
    assert.equal(calls.length, 1, "первоначальная загрузка вопроса");
    s.update(battle({ phase: "question_result" }));
    assert.equal(calls.length, 1, "ключ только по раунду — фаза не вызывает прокрутку");
    s.update(nextRound());
    assert.equal(calls.length, 2, "следующий раунд");
  } finally { s.destroy(); dropWindow(); }
});

test("несколько клиентов: play и screen скроллят независимо", () => {
  const calls = fakeWindow();
  const v = buildBattlePlay({ uid: "ca", test: TEST, now: () => NOW, api: {} });
  const s = buildBattleScreen({ test: TEST, nameOf: (u) => u, now: () => NOW });
  try {
    v.update(battle());
    s.update(battle());
    assert.equal(calls.length, 2, "по одному вызову на клиента");
    v.update(battle({ scores: { a: 7, b: 7 } }));
    s.update(battle({ phase: "question_result" }));
    assert.equal(calls.length, 2, "повторные обновления без смены раунда молчат");
  } finally { v.destroy(); s.destroy(); dropWindow(); }
});

// ---------- Интеграция: ведущий ----------

const ids = Array.from({ length: 8 }, (_, i) => "u" + (i + 1));
const HOST_TEST = { questions: [0, 1, 2].map((i) => ({ text: "Вопрос " + i, options: ["a", "b", "c"].map((t) => ({ text: t })) })) };
const QS = [
  { id: "q0", type: "single", optionCount: 3, src: 0, correct: [1] },
  { id: "q1", type: "single", optionCount: 3, src: 1, correct: [0] },
  { id: "q2", type: "single", optionCount: 3, src: 2, correct: [2] }
];

function hostEnv() {
  const { settings } = L.normalizeSettings({ questionSeconds: 30 });
  const roster = L.buildRoster({ memberIds: ids, captains: { a: "u1", b: "u2" }, rng: L.createSeededRng(3) }).roster;
  const store = {
    saveBattle: async () => {}, saveRound: async () => {}, savePlayerFields: async () => {},
    readVotes: async () => ({}), readChoices: async () => ({}), readDecisions: async () => ({}), logEvent: async () => {}
  };
  const game = new BattleGame({ settings, roster, questions: QS, liveInfo: {}, store, now: () => 1000 });
  return { game };
}

test("ведущий: старт вопроса → прокрутка, повторный render того же раунда → без", async () => {
  const calls = fakeWindow();
  const e = hostEnv();
  const host = buildBattleHost({ game: e.game, test: HOST_TEST, players: [], confirmFn: () => true, intervalMs: 999999 });
  try {
    host.render();
    assert.equal(calls.length, 0, "до вопроса (battle_ready) прокрутки нет");
    await e.game.startNextQuestion();
    host.render();
    assert.equal(calls.length, 1, "вопрос загружен — прокрутка");
    host.render();
    assert.equal(calls.length, 1, "повторный render того же раунда молчит");
  } finally { host.stop(); dropWindow(); }
});
