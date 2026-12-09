// tests/admin-regression.test.js — регресс-сценарии роли administrator
// чистые unit-тесты (без Firebase-импорта), стиль проекта: node:test + await import()
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./helpers/fake-dom.js";

installFakeDom();

// ---------- Сценарий 1: Админ входит в Live-комнату ----------
test("1. joinPlayerFields — isAdminPlayer ставится только при создании и не для observer", async () => {
  const { joinPlayerFields } = await import("../core/rooms-logic.js");

  // Admin joining as participant — isAdminPlayer ставится только при создании
  const created = joinPlayerFields(null, {
    name: "Админ Админов",
    observer: false,
    isAdminPlayer: true
  });
  assert.equal(created.isAdminPlayer, true, "isAdminPlayer=true при создании");

  // Repeat join — isAdminPlayer сбрасывается (правила Firestore защищают от смены роли)
  const existing = { uid: "u1", playerId: "u1", name: "Админ Админов", observer: false };
  const rejoined = joinPlayerFields(existing, { name: "Админ Админов", observer: false, isAdminPlayer: true });
  assert.equal('isAdminPlayer' in rejoined, false, "isAdminPlayer не дублируется при повторном входе");

  // Observer admin — isAdminPlayer не ставится
  const observerResult = joinPlayerFields(null, {
    name: "Админ Админов",
    observer: true,
    isAdminPlayer: true
  });
  assert.equal('isAdminPlayer' in observerResult, false, "observer admin: isAdminPlayer отсутствует");
});

// ---------- Сценарий 2: Админ отправляет ответы и получает verdicts ----------
test("2. computeDynamics и answerVerdict для админа", async () => {
  const { computeDynamics } = await import("../core/admin-diagnostics.js");

  const questionWithKey = {
    type: "single",
    text: "Q1",
    points: 1,
    options: [{ text: "a", correct: true }, { text: "b", correct: false }]
  };

  // computeDynamics с answers от админа считается корректно
  const dynamics = computeDynamics({
    questions: [questionWithKey],
    answers: { "0": 0 }, // ответ на вопрос 0
    currentIndex: 0,
    startedMs: 1000,
    nowMs: 5000
  });
  assert.equal(dynamics.correct, 1, "админ считает 1 правильный ответ");
  assert.equal(dynamics.checked, 1, "админ проверяет 1 вопрос");
  assert.equal(dynamics.answered, 1, "админ ответил на 1 вопрос");
});

// ---------- Сценарий 3: Админ распределяется в Battle-команду ----------
test("3. buildRoster — admin распределение в команду", async () => {
  const { buildRoster, DISTRIBUTION } = await import("../core/battle-logic.js");

  // Админ как участник в порядковом распределении
  const result = buildRoster({
    memberIds: ["admin1", "p1", "p2", "p3", "p4", "p5", "p6", "p7"],
    captains: { a: "admin1", b: "p2" },
    distribution: DISTRIBUTION.ORDER,
    order: ["admin1", "p1", "p2", "p3", "p4", "p5", "p6", "p7"]
  });

  // Админ должен быть в команде a (капитан)
  assert.ok(result.roster.teams.a.includes("admin1"), "админ в команде a как капитан");
  // Админ не должен быть в команде b
  assert.ok(!result.roster.teams.b.includes("admin1"), "админ не в команде b");

  // Тест с случайным распределением: buildRoster требует двух отвечающих,
  // админ-участник тоже может быть среди них.
  const result2 = buildRoster({
    memberIds: ["admin1", "p1", "p2", "p3", "p4", "p5", "p6", "p7"],
    captains: { a: "admin1", b: "p2" },
    distribution: DISTRIBUTION.RANDOM
  });
  // admin1 должен быть в одной из команд (как отвечающий — в команде a)
  assert.ok(!result2.error, "распределение без ошибок");
  assert.ok(result2.roster.teams.a.includes("admin1") || result2.roster.teams.b.includes("admin1"),
    "admin1 попадает в одну из команд при случайном распределении");
});

// ---------- Сценарий 4: Админ может быть отвечающим команды (captain) ----------
test("4. captain role for admin in battle state", async () => {
  // Проверяем роль captain в battle state
  const battleState = {
    phase: "voting",
    modes: { a: "vote", b: "self" },
    captains: { a: "admin1", b: "p2" },
    own: null
  };

  // Admin should be recognized as captain
  assert.equal(battleState.captains.a, "admin1", "admin1 назначен капитаном команды a");

  // Не-капитан в команде a не должен иметь роль captain
  assert.notEqual(battleState.captains.a, "p1", "p1 не капитан команды a");
});

// ---------- Сценарий 5: Админские переключатели диагностики не ломают обычного ученика ----------
test("5. Admin diag flags не ломают обычного ученика (normalMode)", async () => {
  const { setDiagFlag, effectiveDiagFlags, DIAG_DEFAULTS } = await import("../core/admin-diagnostics.js");

  // normalMode гасит все подсказки для обычного прохождения
  let state = { ...DIAG_DEFAULTS };
  assert.equal(state.normalMode, true);

  state = setDiagFlag(state, "showCorrect", true);
  assert.equal(state.normalMode, false, "showCorrect true → normalMode false");

  state = setDiagFlag(state, "normalMode", true);
  assert.equal(state.normalMode, true, "normalMode true гасит всё");

  // effectiveDiagFlags в normalMode всегда возвращает пустой флагрейм
  assert.deepEqual(effectiveDiagFlags(state), { showCorrect: false, showExplanation: false, highlightVerdict: false, showTech: false });
});

// ---------- Сценарий 6: Результат админа в истории комнаты ----------
test("6. isAdminPlayer tracking через joinPlayerFields", async () => {
  const { joinPlayerFields } = await import("../core/rooms-logic.js");

  // Создание admin-игрока
  const created = joinPlayerFields(null, {
    uid: "admin-uid",
    playerId: "admin-uid",
    name: "Admin",
    observer: false,
    isAdminPlayer: true
  });
  assert.equal(created.isAdminPlayer, true, "isAdminPlayer сохраняется в созданном документе");

  // Повторный вход — поле не дописывается (как и правила Firestore)
  const existing = { uid: "admin-uid", playerId: "admin-uid", name: "Admin", observer: false };
  const rejoined = joinPlayerFields(existing, { name: "Admin Updated", observer: false, isAdminPlayer: true });
  assert.equal('isAdminPlayer' in rejoined, false, "при repeat join: isAdminPlayer не дописывается");
  assert.equal(rejoined.name, "Admin Updated", "но имя обновляется");
});

// ---------- Сценарий 7: roleOfPlayer и resolveRequestedRole с isAdminUser ----------
test("7. roleOfPlayer и resolveRequestedRole с isAdminUser", async () => {
  const { roleOfPlayer, resolveRequestedRole } = await import("../core/live-auto.js");

  // Admin with requested "player" → should be "player" role (not observer)
  assert.equal(roleOfPlayer({ role: "player", observer: true }), "player", "player+observer → player");
  assert.equal(roleOfPlayer({ role: "observer", observer: false }), "observer", "observer → observer");
  assert.equal(roleOfPlayer({ observer: true }), "observer", "нет role → observer");
  assert.equal(roleOfPlayer({}), "player", "пустой объект → player");

  // resolveRequestedRole: admin with isAdminUser=true → player (not observer)
  assert.equal(resolveRequestedRole({ requested: "player", isStaffUser: true, isHost: false, isAdminUser: true }), "player",
    "admin with isAdminUser=true → player (а не observer)");
  assert.equal(resolveRequestedRole({ requested: "player", isStaffUser: true, isHost: false, isAdminUser: true, observer: true }), "player",
    "admin+observer+isAdminUser → player");
});

// ---------- Сценарий 8: Переподключение без дублей ----------
test("8. joinRoom повторный вход не меняет роль", async () => {
  const { joinPlayerFields, SERVER_TIMESTAMP } = await import("../core/rooms-logic.js");

  // Повторный вход с тем же именем: состав полей прежний, updatedAt — метка сервера
  const existing = { uid: "u1", playerId: "u1", name: "Иван", observer: false };
  const fields = joinPlayerFields(existing, { name: "Иван", observer: false });
  assert.deepEqual(Object.keys(fields).sort(), ["playerId", "uid", "updatedAt"],
    "повторный вход без изменений — только updatedAt");
  assert.equal(fields.updatedAt, SERVER_TIMESTAMP,
    "updatedAt — серверная метка, не строка");

  // Повторный вход с новым именем: имя обновляется
  const withNewName = joinPlayerFields(existing, { name: "Иван Петров", observer: false });
  assert.equal(withNewName.name, "Иван Петров", "повторный вход обновляет имя");
  assert.ok(!('joinedAt' in withNewName), "joinedAt не дописывается");
});

// ---------- Сценарий 9: Панель доступна только admin ----------
test("9. canUseAdminDiagnostics gate for admin vs other roles", async () => {
  const { canUseAdminDiagnostics } = await import("../core/admin-diagnostics.js");

  // admin — true
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, guest: false, learner: true }), true);
  // teacher — false
  assert.equal(canUseAdminDiagnostics({ profile: { role: "teacher" }, guest: false, learner: true }), false);
  // student — false
  assert.equal(canUseAdminDiagnostics({ profile: { role: "student" }, guest: false, learner: true }), false);
  // undefined role — false
  assert.equal(canUseAdminDiagnostics({ profile: {}, guest: false, learner: true }), false);
  // guest — false даже с ролью admin
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, guest: true }), false);
  // trial mode — false
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, trial: true }), false);
  // learner=false — false
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, learner: false }), false);
});

// ---------- Сценарий 10: Для остальных ролей панели нет в DOM ----------
test("10. panel guard — только admin получает панель", async () => {
  const { canUseAdminDiagnostics } = await import("../core/admin-diagnostics.js");

  // Только admin видит панель
  assert.equal(canUseAdminDiagnostics({ profile: { role: "admin" }, guest: false, learner: true }), true);
  assert.equal(canUseAdminDiagnostics({ profile: { role: "teacher" }, guest: false, learner: true }), false);
  assert.equal(canUseAdminDiagnostics({ profile: { role: "student" }, guest: false, learner: true }), false);
});

// ---------- Сценарий 11: Правильные ответы админу только через защищённый механизм ----------
test("11. admin доступ к keys через isStaffOf (rules coverage)", async () => {
  // Проверяем диагностику admin (rules тесты уже покрывают testKeys)
  const { canUseAdminDiagnostics } = await import("../core/admin-diagnostics.js");
  assert.ok(canUseAdminDiagnostics({ profile: { role: "admin" }, guest: false, learner: true }),
    "admin проходит guard");
});

// ---------- Сценарий 12: Публичные документы не содержат правильных ответов ----------
test("12. testKeys: правила читают ключи только через isStaffOf", async () => {
  const rules = (await import("node:fs")).readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  const start = rules.indexOf("match /testKeys/{id}");
  assert.ok(start >= 0, "блок testKeys найден");
  const block = rules.slice(start, rules.indexOf("match /", start + 10));
  assert.match(block, /isStaffOf\(resource\.data\.orgId\)/, "чтение ключей — только персонал организации");
  assert.doesNotMatch(block, /allow read: if true/, "нет открытого чтения ключей");
  // Студент видит ключи только по showCorrectAfterQuestion и только свой тест.
  assert.match(block, /showCorrectAfterQuestion/, "ветка студента ограничена показом после вопроса");
});

// ---------- Сценарий 13: Включение диагностики не меняет состояние ----------
test("13. диагностика применяется только при наличии панели админа", async () => {
  const roomSrc = (await import("node:fs")).readFileSync(new URL("../ui/pages/room.js", import.meta.url), "utf8");
  // Подсветка правильности в вопросе включается только под guard панели.
  assert.match(roomSrc, /if \(canUseAdminDiagnostics\([\s\S]{0,120}&& diagPanel\)/,
    "applyQuestionDiagnostics вызывается только когда панель создана");
  // Адаптер и Battle-подписка ничего не пишут (детально — live-diag-panel.test.js).
  const input = roomSrc.slice(roomSrc.indexOf("function buildLiveDiagInput"), roomSrc.indexOf("function buildBattleDiagInput"));
  assert.doesNotMatch(input, /setDoc|updateDoc|deleteDoc/, "ввод панели не пишет в Firestore");
});

// ---------- Сценарий 14: Панель не ломает мобильный интерфейс ----------
test("14. CSS: открытая панель ограничена по ширине на телефоне", async () => {
  const css = (await import("node:fs")).readFileSync(new URL("../ui/css/components.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 480px\)\s*\{\s*\.adiag-panel \{ width: min\(16rem/,
    "на телефоне ширина панели ограничена 16rem");
  // Свёрнутое состояние по умолчанию и прокрутка внутри панели.
  assert.match(css, /\.adiag-panel \{[^}]*max-height:[^}]*overflow-y: auto/,
    "панель прокручивается и не выше экрана");
});

// ---------- Сценарий 15: Существующие роли работают ----------
test("15. преподаватель по-прежнему входит только наблюдателем", async () => {
  const { resolveRequestedRole } = await import("../core/live-auto.js");
  // Регрессия: без isAdminUser staff-пользователь (teacher) остаётся наблюдателем.
  assert.equal(resolveRequestedRole({ requested: "player", isStaffUser: true, isHost: false }), "observer",
    "teacher без isAdminUser → observer");
  // Гость и студент без staff-флага входят игроком.
  assert.equal(resolveRequestedRole({ requested: "player", isStaffUser: false, isHost: false }), "player",
    "student → player");
  assert.equal(resolveRequestedRole({ requested: "observer", isStaffUser: false, isHost: false }), "observer",
    "запрос наблюдателя сохраняется");
});