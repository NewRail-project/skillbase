// tests/admin-diagnostics.test.js — диагностическая панель администратора
// на странице теста: доступ, переключатели, динамика, безопасность.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom, findAll, findOne, text } from "./helpers/fake-dom.js";
import {
  canUseAdminDiagnostics, setDiagFlag, effectiveDiagFlags, DIAG_DEFAULTS,
  computeDynamics, answerVerdict, questionKeyInfo, safeErrorLabel, buildDiagnostics
} from "../core/admin-diagnostics.js";
import { sanitizePublicTest, splitForStorage } from "../core/test-storage.js";
import { scoreAttempt } from "../core/scoring.js";

installFakeDom();
const { createAdminDiagPanel, applyQuestionDiagnostics } = await import("../ui/components/admin-diag-panel.js");
const quizSrc = readFileSync(new URL("../ui/pages/quiz.js", import.meta.url), "utf8");
const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");

// Вопросы так, как их видит администратор (слиты с ключами через mergeKeys).
const questions = () => [
  { type: "single", text: "Q1", points: 1, options: [{ text: "a", correct: false }, { text: "b", correct: true }], explanation: "Потому что b" },
  { type: "multiple", text: "Q2", points: 1, options: [{ text: "x", correct: true }, { text: "y", correct: false }, { text: "z", correct: true }] },
  { type: "short", text: "Q3", points: 1, options: [], answer: "Зелёный" },
  { type: "single", text: "Q4", points: 1, options: [{ text: "p" }, { text: "q" }] } // ключ не загружен
];

// ---------- Доступ ----------
test("панель доступна администратору и только ему", () => {
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" } }), true);
  for (const role of ["teacher", "student", undefined]) {
    assert.equal(canUseAdminDiagnostics({ profile: { role } }), false, String(role));
  }
  assert.equal(canUseAdminDiagnostics({ profile: null }), false);
  // гость: анонимная сессия без профиля — и даже с ролью admin по ошибке
  assert.equal(canUseAdminDiagnostics({ profile: null, guest: true }), false);
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, guest: true }), false);
  // пробный режим и режим без своей попытки не получают панель
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, trial: true }), false);
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, learner: false }), false);
});

test("quiz.js создаёт панель только по проверке роли и очищает её", () => {
  assert.match(quizSrc, /if \(canUseAdminDiagnostics\(\{ profile, guest, learner \}\)\)\s*\{\s*diagPanel = createAdminDiagPanel/);
  assert.equal((quizSrc.match(/createAdminDiagPanel\(/g) || []).length, 1, "единственная точка создания");
  // панель создаётся до выбора экрана, поэтому видна и на вступлении
  assert.ok(quizSrc.indexOf("createAdminDiagPanel(") < quizSrc.indexOf("renderStudentIntro();\n  } else"), "создание до экрана вступления");
  assert.match(quizSrc, /export function cleanup\(\) \{\s*destroyDiagPanel\(\);/);
  // роль не меняется, настройки теста и оценки панелью не трогаются
  assert.doesNotMatch(quizSrc, /setUserRole|updateDoc|setDoc/);
});

// ---------- Переключатели ----------
test("переключатели независимы, обычный режим гасит все подсказки", () => {
  let s = { ...DIAG_DEFAULTS };
  assert.equal(s.normalMode, true);
  assert.deepEqual(effectiveDiagFlags(s), { showCorrect: false, showExplanation: false, highlightVerdict: false, showTech: false });

  s = setDiagFlag(s, "showCorrect", true);
  assert.equal(s.normalMode, false);
  assert.deepEqual(effectiveDiagFlags(s), { showCorrect: true, showExplanation: false, highlightVerdict: false, showTech: false });
  s = setDiagFlag(s, "showTech", true);
  s = setDiagFlag(s, "showCorrect", false);
  assert.deepEqual(effectiveDiagFlags(s), { showCorrect: false, showExplanation: false, highlightVerdict: false, showTech: true });

  s = setDiagFlag(s, "showExplanation", true);
  s = setDiagFlag(s, "normalMode", true);
  assert.deepEqual(effectiveDiagFlags(s), { showCorrect: false, showExplanation: false, highlightVerdict: false, showTech: false });
  assert.equal(s.normalMode, true);
  // выключение последней подсказки возвращает обычный режим
  s = setDiagFlag(setDiagFlag(s, "showCorrect", true), "showCorrect", false);
  assert.equal(s.normalMode, true);
});

function option(el, i) { return findAll(el, e => e.className.split(" ").includes("option") && e.getAttribute("data-option") === String(i))[0]; }
function box(q) {
  const b = (globalThis.document.createElement)("div");
  const wrap = globalThis.document.createElement("div");
  q.options.forEach((o, i) => {
    const l = globalThis.document.createElement("label");
    l.className = "option"; l.setAttribute("data-option", String(i)); l.append(o.text);
    wrap.append(l);
  });
  b.append(wrap);
  return b;
}
const notes = (b) => findAll(b, e => e.className.includes("adiag-note")).map(text);

test("правильный ответ показывается только при включённом переключателе и скрывается снова", () => {
  const q = questions()[0];
  const b = box(q);
  const on = effectiveDiagFlags(setDiagFlag(DIAG_DEFAULTS, "showCorrect", true));
  applyQuestionDiagnostics(b, { question: q, selection: undefined, flags: on });
  assert.ok(option(b, 1).classList.contains("adiag-key"));
  assert.ok(!option(b, 0).classList.contains("adiag-key"));
  assert.deepEqual(notes(b), ["Верный ответ: b"]);

  // обычный режим: ничего не видно
  applyQuestionDiagnostics(b, { question: q, selection: undefined, flags: effectiveDiagFlags(DIAG_DEFAULTS) });
  assert.deepEqual(notes(b), []);
  assert.ok(!option(b, 1).classList.contains("adiag-key"));
});

test("пояснение и вердикт — независимые подсказки", () => {
  const q = questions()[0];
  const b = box(q);
  applyQuestionDiagnostics(b, { question: q, selection: 0, flags: effectiveDiagFlags(setDiagFlag(DIAG_DEFAULTS, "showExplanation", true)) });
  assert.deepEqual(notes(b), ["Пояснение: Потому что b"]);

  applyQuestionDiagnostics(b, { question: q, selection: 0, flags: effectiveDiagFlags(setDiagFlag(DIAG_DEFAULTS, "highlightVerdict", true)) });
  assert.deepEqual(notes(b), ["Ответ неверный"]);
  assert.ok(option(b, 0).classList.contains("adiag-bad"));
  applyQuestionDiagnostics(b, { question: q, selection: 1, flags: effectiveDiagFlags(setDiagFlag(DIAG_DEFAULTS, "highlightVerdict", true)) });
  assert.deepEqual(notes(b), ["Ответ верный"]);
  // без выбора и без ключа вердикта нет
  applyQuestionDiagnostics(b, { question: q, selection: undefined, flags: effectiveDiagFlags(setDiagFlag(DIAG_DEFAULTS, "highlightVerdict", true)) });
  assert.deepEqual(notes(b), []);
  const noKey = questions()[3];
  applyQuestionDiagnostics(box(noKey), { question: noKey, selection: 0, flags: effectiveDiagFlags(setDiagFlag(DIAG_DEFAULTS, "highlightVerdict", true)) });
  assert.equal(answerVerdict(noKey, 0), null);
});

// ---------- Динамика ----------
test("динамика: неотвеченные не ошибки, ответы без ключа не проверяются", () => {
  const qs = questions();
  let d = computeDynamics({ questions: qs, answers: {}, currentIndex: 0, startedMs: 1000, nowMs: 6000 });
  assert.deepEqual([d.position, d.total, d.answered, d.correct, d.incorrect, d.accuracy, d.progress, d.elapsedMs], [1, 4, 0, null, null, null, 0, 5000]);

  d = computeDynamics({ questions: qs, answers: { 0: 1, 1: [0], 2: "зелёный", 3: 0 }, currentIndex: 2, startedMs: 0, nowMs: 61000 });
  // Q1 верно, Q2 неверно (не полный набор), Q3 верно, Q4 без ключа
  assert.deepEqual([d.answered, d.checked, d.correct, d.incorrect, d.accuracy, d.progress, d.position], [4, 3, 2, 1, 67, 100, 3]);
  assert.equal(d.elapsedMs, 61000);

  d = computeDynamics({ questions: qs, answers: { 0: 0 }, currentIndex: 0, startedMs: null });
  assert.deepEqual([d.correct, d.incorrect, d.accuracy, d.elapsedMs], [0, 1, 0, null]);
});

test("панель обновляет показатели без перезагрузки и скрывает правильность в обычном режиме", () => {
  const qs = questions();
  const input = { questions: qs, answers: {}, currentIndex: 0, currentQuestion: qs[0], startedMs: Date.now() - 65000, testId: "t1", attemptId: "a1", save: { kind: "info", text: "Ответы сохранены" }, errors: {} };
  const p = createAdminDiagPanel({ getInput: () => input });
  const field = (n) => text(findOne(p.root, e => e.getAttribute && e.getAttribute("data-adiag-field") === n));
  try {
    p.setOpen(true);
    assert.equal(field("position"), "1 из 4");
    assert.equal(field("answered"), "0 из 4");
    assert.match(field("elapsed"), /^01:0[5-9]$/);
    assert.match(field("correct"), /скрыто/);

    input.answers = { 0: 1, 1: [0] }; input.currentIndex = 1; input.currentQuestion = qs[1];
    const sw = (n) => findOne(p.root, e => e.getAttribute && e.getAttribute("data-diag") === n);
    sw("highlightVerdict").checked = true; sw("highlightVerdict").dispatch("change");
    assert.equal(field("position"), "2 из 4");
    assert.equal(field("answered"), "2 из 4");
    assert.deepEqual([field("correct"), field("incorrect"), field("accuracy")], ["1", "1", "50%"]);
    assert.equal(sw("normalMode").checked, false);

    // техблок появляется только по переключателю и не раскрывает ключ
    const techBlock = findOne(p.root, e => e.className.includes("adiag-tech") && e.tag === "section");
    assert.equal(techBlock.hidden, true);
    sw("showTech").checked = true; sw("showTech").dispatch("change");
    assert.equal(techBlock.hidden, false);
    assert.equal(field("hasKey"), "есть");
    assert.equal(field("testId"), "t1");
    assert.equal(field("attemptId"), "a1");
    assert.doesNotMatch(text(p.root), /Зелёный|Потому что/);

    // «обычное прохождение» гасит всё одним переключением
    sw("normalMode").checked = true; sw("normalMode").dispatch("change");
    assert.equal(techBlock.hidden, true);
    assert.deepEqual(p.getFlags(), { showCorrect: false, showExplanation: false, highlightVerdict: false, showTech: false });
    assert.equal(sw("highlightVerdict").checked, false);
  } finally { p.destroy(); }
});

test("диагностика: ошибки сводятся к безопасным подписям без секретов", () => {
  const secret = new Error("token=ABC123 projects/x/databases/(default)/documents/users/other");
  secret.code = "firestore/permission-denied";
  assert.equal(safeErrorLabel(secret), "нет прав доступа");
  assert.equal(safeErrorLabel(new Error("Bearer SECRET")), "ошибка");
  const diag = buildDiagnostics({ question: questions()[0], testId: "t", attemptId: "a", errors: { load: secret, save: new Error("Bearer SECRET") } });
  assert.doesNotMatch(JSON.stringify(diag), /ABC123|SECRET|users\/other/);
  assert.equal(questionKeyInfo(questions()[3]).hasKey, false);
  assert.equal(questionKeyInfo(questions()[2]).hasKey, true);
});

// ---------- Безопасность и неизменность ----------
test("диагностика не меняет ответы и оценки", () => {
  const qs = questions();
  const keys = splitForStorage({ questions: qs }).keys;
  const answers = Object.freeze({ 0: 1, 1: Object.freeze([0, 2]), 2: "зелёный" });
  const before = JSON.stringify(scoreAttempt(keys, answers));
  const snapshot = JSON.stringify(qs);
  const b = box(qs[0]);
  const all = effectiveDiagFlags({ showCorrect: true, showExplanation: true, highlightVerdict: true, showTech: true, normalMode: false });
  applyQuestionDiagnostics(b, { question: qs[0], selection: 1, flags: all });
  computeDynamics({ questions: qs, answers, currentIndex: 0, startedMs: 0 });
  assert.equal(JSON.stringify(scoreAttempt(keys, answers)), before);
  assert.equal(JSON.stringify(qs), snapshot);
  // модуль логики и компонент не обращаются к Firebase
  for (const f of ["../core/admin-diagnostics.js", "../ui/components/admin-diag-panel.js"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    const code = src.replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /firebase|getDoc|setDoc|updateDoc|testKeys|collection\(/i, f);
  }
});

test("правильные ответы не попадают в публичные данные теста", () => {
  const { publicTest, keys } = splitForStorage({ title: "T", questions: questions() });
  const pub = JSON.stringify(publicTest);
  assert.doesNotMatch(pub, /correct|Зелёный|Потому что|explanation|"answer"/);
  assert.ok(keys["2"].answer);
  const leaked = sanitizePublicTest({ questions: questions() });
  assert.doesNotMatch(JSON.stringify(leaked), /correct|Зелёный|Потому что/);
});

test("правила доступа к testKeys не ослаблены: студент и гость ключи не читают", () => {
  const block = rules.slice(rules.indexOf("match /testKeys/{id}"));
  const read = block.slice(0, block.indexOf("allow create"));
  assert.match(read, /isStaffOf\(resource\.data\.orgId\)/);
  assert.match(read, /role\(\) == "student"[\s\S]*showCorrectAfterQuestion == true/);
  assert.doesNotMatch(read, /isGuest\(\)/);
  assert.doesNotMatch(read, /allow read: if true|signedIn\(\)\s*;/);
});
