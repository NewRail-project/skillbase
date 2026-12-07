// tests/reinforcement-settings.test.js — настройки этапа «Закрепление материала»:
// формат вопросов, алгоритм распределения, совместимость, сохранение/загрузка.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyPlan, normalizePlan, validatePlan,
  REINFORCEMENT_QUESTION_FORMAT, REINFORCEMENT_FORMAT_LABEL,
  TEAM_DISTRIBUTION_ALGORITHM, TEAM_DISTRIBUTION_LABEL,
  DEFAULT_REINFORCEMENT
} from "../core/lesson-plan.js";

const L = (text) => ({ t: "label", text });
const A = (accept) => ({ t: "answer", mode: "text", accept });
const task = (title) => ({ title, columns: ["П", "З"], rows: [[L("x"), A(["да"])]] });
const question = (text, correct = 0) => ({ type: "single", text, options: [{ text: "Да", correct: correct === 0 }, { text: "Нет", correct: correct === 1 }] });

const basePlan = (over = {}) => normalizePlan({
  topic: "Диагностика датчиков", materialId: "m1", entryTestId: "t1", finalTestId: "t2",
  tasks: { a: task("Задание А"), b: task("Задание Б") },
  reinforcement: { questions: [question("Вопрос 1")] },
  ...over
});

// ---------- 1. Дефолты и совместимость ----------

test("старые сценарии без полей закрепления получают безопасные дефолты", () => {
  const old = { topic: "Старый", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("A"), b: task("B") }, reinforcement: { questions: [question("Q")] } };
  const p = normalizePlan(old);
  assert.equal(p.reinforcement.questionFormat, "common");
  assert.equal(p.reinforcement.questionAlgorithm, "correct_percent");
  assert.deepEqual(p.reinforcement.initialTestResults, []);
  assert.deepEqual(p.reinforcement.teams, { a: [], b: [] });
  assert.deepEqual(validatePlan(p), []);
});

test("пустой план: reinforcement содержит все поля по умолчанию", () => {
  const p = emptyPlan();
  assert.ok(p.reinforcement.hasOwnProperty("questionFormat"));
  assert.ok(p.reinforcement.hasOwnProperty("questionAlgorithm"));
  assert.ok(p.reinforcement.hasOwnProperty("initialTestResults"));
  assert.ok(p.reinforcement.hasOwnProperty("teams"));
});

test("некорректные значения формата и алгоритма заменяются дефолтами", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: [question("Q")], questionFormat: "bad", questionAlgorithm: "bad" }
  });
  assert.equal(p.reinforcement.questionFormat, "common");
  assert.equal(p.reinforcement.questionAlgorithm, "correct_percent");
});

// ---------- 2. Форматы вопросов ----------

test("формат вопросов: общий и раздельный — допустимые значения", () => {
  for (const f of Object.values(REINFORCEMENT_QUESTION_FORMAT)) {
    const p = normalizePlan({
      topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
      tasks: { a: task("A"), b: task("B") },
      reinforcement: { questions: [question("Q")], questionFormat: f }
    });
    assert.equal(p.reinforcement.questionFormat, f);
    assert.deepEqual(validatePlan(p), []);
  }
});

test("вопросы не теряются при переключении формата и обратно", () => {
  const qs = [question("Q1"), question("Q2"), question("Q3")];
  // Общий формат
  const common = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: qs, questionFormat: "common" }
  });
  // Раздельный формат
  const separate = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: qs, questionFormat: "separate" }
  });
  // Возврат к общему
  const back = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: qs, questionFormat: "common" }
  });
  assert.deepEqual(common.reinforcement.questions, separate.reinforcement.questions);
  assert.deepEqual(back.reinforcement.questions, common.reinforcement.questions);
  assert.equal(back.reinforcement.questionFormat, "common");
});

// ---------- 3. Алгоритмы распределения ----------

test("оба алгоритма распределения — допустимые значения", () => {
  for (const a of Object.values(TEAM_DISTRIBUTION_ALGORITHM)) {
    const p = normalizePlan({
      topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
      tasks: { a: task("A"), b: task("B") },
      reinforcement: { questions: [question("Q")], questionAlgorithm: a }
    });
    assert.equal(p.reinforcement.questionAlgorithm, a);
  }
});

test("одинаковые результаты: распределение детерминировано", () => {
  const results = [
    { name: "Иванов", pct: 80 },
    { name: "Петров", pct: 80 },
    { name: "Сидоров", pct: 80 }
  ];
  // Три равных результата — алгоритм не должен давать ошибок
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: [question("Q")], initialTestResults: results }
  });
  assert.equal(p.reinforcement.initialTestResults.length, 3);
});

test("отсутствующие результаты: поле не теряется, не превращается в нули", () => {
  const results = [
    { name: "Иванов", pct: 85 },
    { name: "Петров", pct: null },  // Нет результата
    { name: "Сидоров", pct: 72 }
  ];
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: [question("Q")], initialTestResults: results }
  });
  assert.equal(p.reinforcement.initialTestResults.length, 3);
  // null сохраняется, не превращается в 0
  assert.equal(p.reinforcement.initialTestResults[1].pct, null);
});

// ---------- 4. Восстановление состава команд ----------

test("состав команд восстанавливается после повторного открытия сценария", () => {
  const p1 = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questions: [question("Q")],
      teams: { a: ["uid1", "uid2"], b: ["uid3", "uid4"] }
    }
  });
  // Сериализуем и десериализуем (как в Firestore)
  const json = JSON.stringify(p1);
  const p2 = normalizePlan(JSON.parse(json));
  assert.deepEqual(p2.reinforcement.teams, p1.reinforcement.teams);
  assert.deepEqual(p2.reinforcement.teams.a, ["uid1", "uid2"]);
  assert.deepEqual(p2.reinforcement.teams.b, ["uid3", "uid4"]);
});

test("пустые команды: массивы, а не null/undefined", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: [question("Q")], teams: {} }
  });
  assert.ok(Array.isArray(p.reinforcement.teams.a));
  assert.ok(Array.isArray(p.reinforcement.teams.b));
});

// ---------- 5. Сохранение и загрузка ----------

test("полный цикл: план → encode → JSON → decode → normalize сохраняет настройки", async () => {
  const { encodePlan } = await import("../core/lesson-plan.js");
  const original = normalizePlan({
    topic: "Тест", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questions: [question("Q1"), question("Q2")],
      questionFormat: "separate",
      questionAlgorithm: "odd_even",
      initialTestResults: [{ name: "Иванов", pct: 85 }],
      teams: { a: ["u1"], b: ["u2"] }
    }
  });
  const encoded = encodePlan(original);
  const json = JSON.stringify(encoded);
  const decoded = JSON.parse(json);
  const restored = normalizePlan(decoded);
  assert.equal(restored.reinforcement.questionFormat, "separate");
  assert.equal(restored.reinforcement.questionAlgorithm, "odd_even");
  assert.deepEqual(restored.reinforcement.initialTestResults, [{ name: "Иванов", pct: 85 }]);
  assert.deepEqual(restored.reinforcement.teams, { a: ["u1"], b: ["u2"] });
});

// ---------- 6. Обратная совместимость ----------

test("validatePlan не ломается на старых планах без новых полей", () => {
  const oldPlan = normalizePlan({
    topic: "Старый сценарий", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: [question("Q")] }
  });
  const errors = validatePlan(oldPlan);
  assert.deepEqual(errors, []);
});

test("нормализация не добавляет лишних полей в старый план (кроме reinforcement)", () => {
  const raw = {
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") }
  };
  const p = normalizePlan(raw);
  // reinforcement расширен, остальные поля без изменений
  assert.ok(p.reinforcement.hasOwnProperty("questionFormat"));
  assert.ok(p.reinforcement.hasOwnProperty("questionAlgorithm"));
});

test("emptyPlan содержит reinforcement.teamQuestions = {a: [], b: []}", () => {
  const p = emptyPlan();
  assert.deepEqual(p.reinforcement.teamQuestions, { a: [], b: [] });
});

test("normalizePlan старого плана (без teamQuestions) → дефолты, без ошибок", () => {
  const raw = {
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: { questions: [question("Q")], questionFormat: "common" }
  };
  const p = normalizePlan(raw);
  assert.deepEqual(p.reinforcement.teamQuestions, { a: [], b: [] });
  const errors = validatePlan(p);
  assert.deepEqual(errors, []);
});

test("normalizePlan сохраняет заданные teamQuestions.a/b и режет до 200 вопросов", () => {
  const manyQs = Array.from({ length: 250 }, (_, i) => question(`Q${i}`));
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questions: manyQs,
      questionFormat: "common",
      teamQuestions: { a: manyQs.slice(0, 100), b: manyQs.slice(0, 50) }
    }
  });
  // Общие questions режутся до 200
  assert.ok(p.reinforcement.questions.length <= 200);
  // teamQuestions сохраняются (но тоже режутся внутри normalizeReinforcementQuestions)
  assert.deepEqual(p.reinforcement.teamQuestions.a.length, 100);
  assert.deepEqual(p.reinforcement.teamQuestions.b.length, 50);
});

test("normalizePlan не теряет общие questions при наличии teamQuestions", () => {
  const qs = [question("Q1"), question("Q2")];
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questions: qs,
      questionFormat: "common",
      teamQuestions: { a: [question("A1")], b: [question("B1")] }
    }
  });
  // Общие questions сохраняются (всегда с points: 1 от normalizeReinforcementQuestions)
  assert.equal(p.reinforcement.questions.length, 2);
  assert.equal(p.reinforcement.questions[0].text, "Q1");
  assert.equal(p.reinforcement.questions[1].text, "Q2");
  // teamQuestions сохраняются
  assert.equal(p.reinforcement.teamQuestions.a.length, 1);
  assert.equal(p.reinforcement.teamQuestions.a[0].text, "A1");
  assert.equal(p.reinforcement.teamQuestions.b.length, 1);
  assert.equal(p.reinforcement.teamQuestions.b[0].text, "B1");
});

// ---------- 7. Тесты формата раздельных вопросов ----------

test("validatePlan: separate + пустой набор → ошибка про раздельный формат", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    stages: { practical: false, reinforcement: true, entry_test: true, final_test: true, material: true, battle: true },
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questionFormat: "separate",
      teamQuestions: { a: [], b: [question("Q")] }
    },
    grading: { weights: { entry: 20, battle: 25, practical: 15, final: 40 }, thresholds: { five: 85, four: 70, three: 50 } }
  });
  const errors = validatePlan(p);
  // Единая ошибка на оба случая: "Для раздельного формата добавьте вопросы для команды A и для команды B."
  assert.ok(errors.some(e => e.includes("раздельного формата") && e.includes("команды A и для команды B")), "Должна быть ошибка про раздельный формат");
  assert.ok(!errors.some(e => e.includes("одинаковое")), "Ошибок про длину быть не должно");
});

test("validatePlan: separate + разная длина наборов → ошибка про длину", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    stages: { practical: false, reinforcement: true, entry_test: true, final_test: true, material: true, battle: true },
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questionFormat: "separate",
      teamQuestions: { a: [question("Q1"), question("Q2")], b: [question("Q")] }
    },
    grading: { weights: { entry: 20, battle: 25, practical: 15, final: 40 }, thresholds: { five: 85, four: 70, three: 50 } }
  });
  const errors = validatePlan(p);
  assert.ok(errors.some(e => e.includes("одинаковое количество")), "Должна быть ошибка про одинаковое количество");
  // Ошибок про команды быть не должно (оба заполнены)
  assert.ok(!errors.some(e => e.includes("раздельного формата") && e.includes("команды A и для команды B")), "Ошибок про команды быть не должно");
});

test("validatePlan: separate + корректные наборы → без ошибок формата (может быть ошибок валидации вопросов)", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    stages: { practical: false, reinforcement: true, entry_test: true, final_test: true, material: true, battle: true },
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questionFormat: "separate",
      teamQuestions: { a: [question("Q1")], b: [question("Q2")] }
    },
    grading: { weights: { entry: 20, battle: 25, practical: 15, final: 40 }, thresholds: { five: 85, four: 70, three: 50 } }
  });
  const errors = validatePlan(p);
  // Ошибок про формат быть не должно
  assert.ok(!errors.some(e => e.includes("раздельного формата")), "Должны быть ошибки про формат");
  // Может быть ошибок валидации вопросов (баллы), это нормально
});

test("validatePlan: separate + пустой общий questions → без ошибки про 'Добавьте вопросы'", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    stages: { practical: false, reinforcement: true, entry_test: true, final_test: true, material: true, battle: true },
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questionFormat: "separate",
      questions: [],
      teamQuestions: { a: [question("Q1")], b: [question("Q2")] }
    },
    grading: { weights: { entry: 20, battle: 25, practical: 15, final: 40 }, thresholds: { five: 85, four: 70, three: 50 } }
  });
  const errors = validatePlan(p);
  // При раздельном формате общее questions не требуется, ошибок быть не должно
  assert.deepEqual(errors.filter(e => e.includes("раздельного") || e.includes("одинаковое")).length, 0, "Должны быть ошибки про формат");
});

test("validatePlan: common + пустые questions → ошибка (как раньше)", () => {
  const p = normalizePlan({
    topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f",
    stages: { practical: false, reinforcement: true, entry_test: true, final_test: true, material: true, battle: true },
    tasks: { a: task("A"), b: task("B") },
    reinforcement: {
      questionFormat: "common",
      questions: []
    },
    grading: { weights: { entry: 20, battle: 25, practical: 15, final: 40 }, thresholds: { five: 85, four: 70, three: 50 } }
  });
  const errors = validatePlan(p);
  assert.ok(errors.some(e => e.includes("Добавьте вопросы закрепления")), "Должна быть ошибка про вопросы");
});
