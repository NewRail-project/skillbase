// tests/lesson-store.test.js — слой хранения занятия на Firestore в памяти.
// Проверяется то, что нельзя увидеть в чистой логике: какие документы пишутся,
// что в публичных данных нет ключей, идемпотентность и защита переходов.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";

register("./helpers/stub-loader.mjs", import.meta.url);
globalThis.__SB = { profile: { uid: "captain1", role: "teacher", orgId: "o1", fullName: "Иванов" }, calls: [], staff: true };

// ---- Firestore в памяти ----
const store = new Map();
const clone = (v) => (v === undefined ? undefined : JSON.parse(stringify(v)));
function stringify(v) { return JSON.stringify(v, (k, val) => val === undefined ? null : val); }
const snapOf = (path) => ({ id: path.split("/").pop(), exists: () => store.has(path), data: () => clone(store.get(path)) });
const writes = [];
globalThis.__FB = {
  doc: (_db, ...segs) => ({ path: segs.join("/") }),
  collection: (_db, ...segs) => ({ path: segs.join("/"), __col: true }),
  serverTimestamp: () => ({ __ts: true }),
  getDoc: async (ref) => snapOf(ref.path),
  // getDocs для запросов вида query(collection, where...): фильтрация по ==.
  getDocs: async (q) => {
    const [col, ...conds] = q;
    const prefix = `${col.path}/`;
    const docs = [];
    for (const [path, data] of store) {
      if (!path.startsWith(prefix) || path.slice(prefix.length).includes("/")) continue;
      const ok = conds.every((c) => {
        const [f, op, v] = c.__where || [];
        return op === "==" && data?.[f] === v;
      });
      if (ok) docs.push({ id: path.slice(prefix.length), data: () => clone(data) });
    }
    return { docs };
  },
  setDoc: async (ref, data) => { writes.push(["set", ref.path]); store.set(ref.path, clone(data)); },
  updateDoc: async (ref, patch) => {
    if (!store.has(ref.path)) { const e = new Error("not-found"); e.code = "not-found"; throw e; }
    writes.push(["update", ref.path]); store.set(ref.path, { ...store.get(ref.path), ...clone(patch) });
  },
  deleteDoc: async (ref) => { writes.push(["delete", ref.path]); store.delete(ref.path); },
  writeBatch: () => {
    const ops = [];
    return {
      set: (ref, data) => ops.push(["set", ref.path, clone(data)]),
      update: (ref, patch) => ops.push(["update", ref.path, clone(patch)]),
      delete: (ref) => ops.push(["delete", ref.path]),
      commit: async () => { for (const [k, path, data] of ops) { writes.push([k, path]); if (k === "delete") store.delete(path); else store.set(path, k === "set" ? data : { ...(store.get(path) || {}), ...data }); } }
    };
  },
  runTransaction: async (_db, fn) => {
    const pending = [];
    const tx = {
      // Чтения идут через getDoc: тесты подключают хуки (пауза/сбой) к
      // чтениям и внутри транзакции, а не только к внешним getDoc.
      get: async (ref) => globalThis.__FB.getDoc(ref),
      update: (ref, patch) => pending.push(["update", ref.path, patch]),
      set: (ref, data, opts) => pending.push([opts?.merge ? "merge" : "set", ref.path, data]),
      delete: (ref) => pending.push(["delete", ref.path])
    };
    const result = await fn(tx);
    // Коммит: операции применяются по порядку и попадают в writes —
    // тесты считают ими фактические записи (как для writeBatch).
    for (const [kind, path, data] of pending) {
      writes.push([kind === "merge" ? "update" : kind, path]);
      if (kind === "delete") store.delete(path);
      else if (kind === "set") store.set(path, clone(data));
      else store.set(path, { ...(store.get(path) || {}), ...clone(data) });
    }
    return result;
  }
};

const practical = await import("../core/practical-store.js");
const lesson = await import("../core/lesson-store.js");
const { advance, newRun, normalizePlan } = await import("../core/lesson-plan.js");
const { cellId, decodeTask } = await import("../core/practical.js");

const L = (t) => ({ t: "label", text: t });
const A = (mode, accept) => ({ t: "answer", mode, accept });
const task = (t) => ({ title: t, description: "описание", columns: ["П", "З"], rows: [[L("Датчик"), A("text", ["СЕКРЕТ-1"])], [L("Значение"), A("number", ["4"])]] });
const plan = normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") } });
const R = "ABCD23"; // код без символов 0/1/I/O: иначе normalizeRoomCode их заменит

beforeEach(() => { store.clear(); writes.length = 0; globalThis.__FS_WRITES = []; });

test("setupPractical: публичные задания без ключей, ключи — отдельно в battleKeys", async () => {
  const { created } = await practical.setupPractical(R, plan);
  assert.equal(created, 2);
  for (const team of ["a", "b"]) {
    const pub = store.get(`rooms/${R}/practicalTasks/${team}`);
    assert.equal(pub.team, team);
    assert.equal(pub.status, "draft");
    assert.ok(!JSON.stringify(pub).includes("СЕКРЕТ-1"), "ключ не должен попасть в публичный документ");
    // В базе строки хранятся как { c: [...] } (Firestore не принимает массив в массиве).
    assert.ok(pub.rows.every((row) => !Array.isArray(row)), "строки в базе — не вложенные массивы");
    assert.ok(!("accept" in decodeTask(pub).rows[0][1]));
    const keys = store.get(`rooms/${R}/battleKeys/practical_${team}`);
    assert.deepEqual(keys.cells.r0c1.accept, ["СЕКРЕТ-1"]);
  }
  // Ни в одном документе подколлекций практики для участников ключа нет.
  const leaked = [...store.entries()].filter(([path, data]) => /practicalTasks|practicalSubmissions/.test(path) && JSON.stringify(data).includes("СЕКРЕТ-1"));
  assert.deepEqual(leaked, []);
});

test("setupPractical идемпотентна: повторный вызов не стирает ответы и статусы", async () => {
  await practical.setupPractical(R, plan);
  await practical.setTaskStatus(R, "a", "open");
  const again = await practical.setupPractical(R, plan);
  assert.equal(again.created, 0);
  assert.equal(store.get(`rooms/${R}/practicalTasks/a`).status, "open", "открытое задание не сброшено в draft");
});

// ---- Два механизма практики: занятие и «таблица после Battle» ----

test("практика: маркер источника — в закрытом документе ключей, публичные задания его не содержат", async () => {
  await practical.setupPractical(R, plan, { source: "lesson" });
  for (const team of ["a", "b"]) {
    assert.equal(store.get(`rooms/${R}/battleKeys/practical_${team}`).source, "lesson");
    assert.ok(!("source" in store.get(`rooms/${R}/practicalTasks/${team}`)), "в practicalTasks новых полей нет (правила их не допускают)");
  }
});

test("практика: задания другого механизма не подменяются — возвращается conflict, данные целы", async () => {
  await practical.setupPractical(R, plan, { source: "battle" });
  await practical.setTaskStatus(R, "a", "open");
  const before = JSON.stringify([...store.entries()].filter(([k]) => /practical/.test(k)));
  const other = normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("ДРУГАЯ А"), b: task("ДРУГАЯ Б") } });
  const res = await practical.setupPractical(R, other, { source: "lesson" });
  assert.deepEqual(res, { created: 0, conflict: true, owner: "battle" });
  assert.equal(JSON.stringify([...store.entries()].filter(([k]) => /practical/.test(k))), before, "ни один документ не изменился");
  assert.equal(store.get(`rooms/${R}/practicalTasks/a`).title, "А");
  // И наоборот.
  store.clear();
  await practical.setupPractical(R, plan, { source: "lesson" });
  assert.equal((await practical.setupPractical(R, other, { source: "battle" })).owner, "lesson");
});

test("практика: повторный запуск своего механизма — без конфликта и без перезаписи", async () => {
  await practical.setupPractical(R, plan, { source: "lesson" });
  await practical.setTaskStatus(R, "b", "open");
  const again = await practical.setupPractical(R, plan, { source: "lesson" });
  assert.deepEqual(again, { created: 0, conflict: false, owner: null });
  assert.equal(store.get(`rooms/${R}/practicalTasks/b`).status, "open");
});

test("практика: старые комнаты (задания без маркера) работают с любым механизмом", async () => {
  await practical.setupPractical(R, plan);
  for (const team of ["a", "b"]) {
    const k = store.get(`rooms/${R}/battleKeys/practical_${team}`);
    delete k.source;
    store.set(`rooms/${R}/battleKeys/practical_${team}`, k);
  }
  assert.equal((await practical.setupPractical(R, plan, { source: "lesson" })).conflict, false);
  assert.equal((await practical.setupPractical(R, plan, { source: "battle" })).conflict, false);
});

test("комната занятия: таблица после Battle в ней не включается (структурная проверка)", () => {
  const br = readFileSync(new URL("../ui/pages/battle-room.js", import.meta.url), "utf8");
  const rm = readFileSync(new URL("../ui/pages/room.js", import.meta.url), "utf8");
  assert.match(br, /if \(!lessonRoom && hasTables\(set\)\)/);
  assert.match(rm, /lessonRoom: Boolean\(local\.room\?\.lesson\)/);
});

test("капитан: черновик и отправка пишут только известные ячейки, отправка фиксирует статус", async () => {
  await practical.setupPractical(R, plan);
  const pub = store.get(`rooms/${R}/practicalTasks/a`);
  await practical.saveDraft(R, "a", pub, { r0c1: "ответ", r9c9: "чужое", accept: ["x"] });
  let sub = store.get(`rooms/${R}/practicalSubmissions/a`);
  assert.deepEqual(sub.cells, { r0c1: "ответ" });
  assert.equal(sub.status, "draft");
  assert.equal(sub.by, "captain1");
  await practical.submitTable(R, "a", pub, { r0c1: "ответ", r1c1: "4" });
  sub = store.get(`rooms/${R}/practicalSubmissions/a`);
  assert.equal(sub.status, "submitted");
  assert.deepEqual(sub.cells, { r0c1: "ответ", r1c1: "4" });
  assert.deepEqual(Object.keys(sub).sort(), ["by", "cells", "status", "submittedAt", "team", "updatedAt"]);
  await assert.rejects(() => practical.saveDraft(R, "x", pub, {}), /Неизвестная команда/);
});

test("подтверждение: публичный итог без ожидаемых ответов; без готового сравнения — отказ", async () => {
  await practical.setupPractical(R, plan);
  await assert.rejects(() => practical.confirmResult(R, { evaluations: {}, comparison: { ready: false, reason: "Есть ответы, которые ждут ручной проверки." } }), /ждут ручной проверки/);
  const ev = (score) => ({ score, max: 2, percent: score * 50, cells: { r0c1: { ok: score > 0, source: "auto", points: 1, answer: "x" }, r1c1: { ok: false, source: "auto", points: 1, answer: "y" } } });
  await practical.confirmResult(R, { evaluations: { a: ev(2), b: ev(1) }, comparison: { ready: true, tie: false, winner: "a", a: {}, b: {} }, overrides: { a: {}, b: {} } });
  const a = store.get(`rooms/${R}/practicalTasks/a`);
  assert.equal(a.status, "confirmed");
  assert.equal(a.result.winner, "a");
  assert.deepEqual(Object.keys(a.result).sort(), ["cells", "max", "percent", "score", "winner"]);
  assert.ok(!JSON.stringify(a).includes("СЕКРЕТ-1"));
  assert.ok(store.has(`rooms/${R}/battleRounds/practical_result`), "полный результат — в закрытом документе ведущего");
});

test("решения преподавателя сохраняются сразу и отбрасывают мусор", async () => {
  await practical.saveReview(R, { a: { r0c1: true, bad: true, r1c1: "yes" }, b: { r2c3: false } });
  const saved = await practical.loadReview(R);
  assert.deepEqual(saved, { a: { r0c1: true }, b: { r2c3: false } });
});

test("правила: поля, которые пишет хранилище, разрешены правилами Firestore", async () => {
  const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  const allowed = (marker) => {
    const block = rules.slice(rules.indexOf(marker));
    const m = block.match(/hasOnly\(\s*\[([^\]]+)\]/);
    return new Set([...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]));
  };
  await practical.setupPractical(R, plan);
  const pub = store.get(`rooms/${R}/practicalTasks/a`);
  const taskAllowed = allowed("match /practicalTasks/{teamId}");
  for (const k of Object.keys(pub)) assert.ok(taskAllowed.has(k), `practicalTasks: поле «${k}» не разрешено правилами`);
  await practical.submitTable(R, "a", pub, { r0c1: "x" });
  const subAllowed = allowed("function practicalCaptainWrite");
  for (const k of Object.keys(store.get(`rooms/${R}/practicalSubmissions/a`))) assert.ok(subAllowed.has(k), `practicalSubmissions: «${k}»`);
  // История занятия.
  await lesson.saveLessonHistory({ code: R, report: { lesson: { topic: "Т" }, participants: 0 } });
  const histAllowed = allowed("match /lessonHistory/{docId}");
  for (const k of Object.keys(store.get(`lessonHistory/${R}`))) assert.ok(histAllowed.has(k), `lessonHistory: «${k}»`);
});

// ---------- ход занятия ----------

function seedRoom(stage = "entry_test", extra = {}) {
  const run = { ...newRun(plan, { id: R, nowMs: 1 }), planId: "P1", stage, ...extra };
  store.set(`rooms/${R}`, { code: R, hostId: "captain1", lesson: run });
  return run;
}

test("переход этапа: один раз; повторный клик/вторая вкладка получают «этап уже изменился»", async () => {
  seedRoom("entry_test");
  const first = await lesson.advanceLesson(R, "entry_test", { entryCompleted: true });
  assert.equal(first.stage, "battle");
  await assert.rejects(() => lesson.advanceLesson(R, "entry_test", { entryCompleted: true }), (e) => e.code === "stale");
  assert.equal(store.get(`rooms/${R}`).lesson.stage, "battle", "второй вызов ничего не продвинул");
  assert.equal(Object.keys(store.get(`rooms/${R}`).lesson.done).filter(s => s === "entry_test").length, 1);
});

test("переход закрыт условием этапа даже при прямом вызове", async () => {
  seedRoom("battle");
  await assert.rejects(() => lesson.advanceLesson(R, "battle", {}), /Battle ещё не завершена/);
  assert.equal(store.get(`rooms/${R}`).lesson.stage, "battle");
});

test("пропуск этапа записывается с причиной; не занятие — понятная ошибка", async () => {
  seedRoom("battle");
  const run = await lesson.skipLessonStage(R, "battle", "нет времени");
  assert.equal(run.skipReasons.battle, "нет времени");
  assert.ok(run.skipped.practical, "практика без Battle пропущена автоматически");
  store.set("rooms/ZZZZ99", { code: "ZZZZ99" });
  await assert.rejects(() => lesson.advanceLesson("ZZZZ99", "x", {}), /Это не комната занятия/);
});

test("итоговая комната создаётся один раз: повторный вызов возвращает прежний код", async () => {
  seedRoom("final_test");
  let created = 0;
  globalThis.__SB.createRoomImpl = async () => { created += 1; const code = ["KLMN22", "KLMN33"][created - 1]; store.set(`rooms/${code}`, { code }); return code; };
  const test1 = { id: "f", status: "published", questions: [{ id: "q" }] };
  const code1 = await lesson.startFinalRoom({ entryCode: R, test: test1, profile: globalThis.__SB.profile });
  const code2 = await lesson.startFinalRoom({ entryCode: R, test: test1, profile: globalThis.__SB.profile });
  assert.equal(code1, "KLMN22");
  assert.equal(code2, "KLMN22");
  assert.equal(created, 1, "вторая комната не создавалась");
  assert.equal(store.get(`rooms/${R}`).lesson.finalRoomCode, "KLMN22");
  delete globalThis.__SB.createRoomImpl;
});

// ---------- история ----------

test("история неизменяема: повторное сохранение не перезаписывает", async () => {
  const first = await lesson.saveLessonHistory({ code: R, report: { lesson: { topic: "Первое", hostName: "И", dateMs: 5 }, participants: 3 }, finalCode: "KLMN22" });
  assert.equal(first.saved, true);
  const second = await lesson.saveLessonHistory({ code: R, report: { lesson: { topic: "ПЕРЕЗАПИСЬ" }, participants: 99 } });
  assert.deepEqual(second, { saved: false, reason: "exists" });
  const doc = store.get(`lessonHistory/${R}`);
  assert.equal(doc.report.lesson.topic, "Первое");
  assert.equal(doc.hostId, "captain1");
  assert.equal(doc.orgId, "o1");
  assert.equal(doc.code, R);
  assert.equal((await lesson.loadLessonHistory(R)).report.participants, 3);
});

test("строка списка истории устойчива к неполным и старым записям", () => {
  assert.deepEqual(lesson.lessonHistoryRow({}), { code: "", topic: "Занятие", subjectName: "", dateMs: null, participants: 0, battle: null, practical: null, completion: null });
  const row = lesson.lessonHistoryRow({ code: R, topic: "Т", createdAtMs: 10, report: { participants: 4, completion: { percent: 80 }, summary: { battle: { available: true, winner: "a" }, practical: { available: true, tie: true } } } });
  assert.deepEqual([row.participants, row.battle.winner, row.practical.tie, row.completion], [4, "a", true, 80]);
  const sorted = lesson.sortLessonHistory([{ code: "B", dateMs: 1 }, { code: "A", dateMs: 9 }, { code: "C", dateMs: null }]);
  assert.deepEqual(sorted.map(r => r.code), ["A", "B", "C"]);
});

test("сохранение плана: невалидный план не пишется, текст ошибки понятный", async () => {
  await assert.rejects(() => lesson.saveLessonPlan(null, { topic: "" }), (e) => e.code === "validation" && /тему/.test(e.message));
  assert.ok(!writes.length, "ничего не записано");
  const id = await lesson.saveLessonPlan(null, plan);
  const doc = store.get(`testKeys/lesson__${id}`);
  assert.equal(doc.kind, "lessonPlan");
  assert.equal(doc.authorId, "captain1");
  assert.equal(doc.orgId, "o1");
  assert.equal((await lesson.loadLessonPlan(id)).tasks.a.rows[0][1].accept[0], "СЕКРЕТ-1", "ключи плана хранятся в закрытом документе");
  assert.match(lesson.lessonErrorText({ code: "permission-denied" }), /Нет прав/);
  assert.ok(!/permission-denied/.test(lesson.lessonErrorText({ code: "permission-denied" })));
});

test("запуск занятия: параметры Battle из сценария уходят в createRoom; без Battle — нет", async () => {
  const seen = [];
  globalThis.__SB.createRoomImpl = async (args) => { seen.push(args); return "KLMN22"; };
  const test1 = { id: "e", status: "published", questions: [{ id: "q" }] };
  const withBattle = normalizePlan({ ...plan, battle: { battleTestId: "BANK2", questionCount: 12, questionSeconds: 45 } });
  await lesson.startLesson({ planId: "P1", plan: withBattle, test: test1, profile: globalThis.__SB.profile });
  assert.equal(seen[0].battleEnabled, true);
  assert.deepEqual(seen[0].battleSettings, { battleTestId: "BANK2", questionCount: 12, questionSeconds: 45 });
  assert.equal(seen[0].lesson.planId, "P1");
  const noBattle = normalizePlan({ ...plan, stages: { material: true, entry_test: true, battle: false, practical: false, final_test: true } });
  await lesson.startLesson({ planId: "P2", plan: noBattle, test: test1, profile: globalThis.__SB.profile });
  assert.equal(seen[1].battleEnabled, false);
  assert.equal(seen[1].battleSettings, null);
  delete globalThis.__SB.createRoomImpl;
});

test("сохранение плана: вопросы закрепления сохраняются в закрытом плане", async () => {
  const q = { type: "single", text: "Сигнал?", options: [{ text: "Зелёный", correct: true }, { text: "Красный" }], points: 1 };
  const plan = normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, reinforcement: true, final_test: true }, reinforcement: { questions: [q] } });
  const id = await lesson.saveLessonPlan(null, plan);
  const keyDoc = store.get(`testKeys/lesson__${id}`);
  assert.equal(keyDoc.plan.reinforcement.questions.length, 1, "в key документе лежит 1 вопрос");
  assert.equal((await lesson.loadLessonPlan(id)).reinforcement.questions[0].text, "Сигнал?", "вопрос читается обратно");
  // старый план без поля сохраняется и читается со stages.reinforcement === false
  const oldPlan = normalizePlan({ topic: "Старая", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, final_test: true } });
  // normalizePlan выше подставит reinforcement: false из DEFAULT_STAGE_ON если его не было.
  const oldId = await lesson.saveLessonPlan(null, oldPlan);
  assert.equal((await lesson.loadLessonPlan(oldId)).stages.reinforcement, false, "старый план: reinforcement === false");
});


// Состав Battle: запуск Battle записывает players/{uid}.teamId (a | b | reserve).
const battleTeams = (uidToTeam) => { for (const [uid, teamId] of Object.entries(uidToTeam)) store.set(`rooms/${R}/players/${uid}`, { uid, name: uid, teamId }); };

test("вопросы закрепления оживают обычным опубликованным тестом, ключи уйдут в закрытый документ", async () => {
  // Закрепление теперь проходит в той же комнате: входной тест уже
  // завершён, его история сохранена, у участников есть ответы и очки.
  seedRoom("reinforcement", { planId: "P9", done: { entry_test: 1 } });
  store.set("roomHistory/" + R, { code: R, entry: true });
  battleTeams({ u1: "a", u2: "b" });
  store.set("rooms/" + R + "/players/u1/answers/0", { answer: 1 });
  store.set("rooms/" + R + "/players/u1/answers/1", { answer: 0 });
  store.set("rooms/" + R + "/scores/u1", { uid: "u1", name: "Игрок", score: 55, max: 80, correctCount: 6 });
  const Q = { type: "single", text: "Сигнал?", options: [{ text: "Зелёный", correct: true }, { text: "Красный" }], points: 1 };
  const plan = normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, reinforcement: true, final_test: true }, reinforcement: { questions: [Q] } });
  let created = 0;
  globalThis.__SB.createRoomImpl = async () => { created += 1; return "REINF1"; };
  const code = await lesson.startReinforcementRoom({ entryCode: R, plan, lessonId: "P9", profile: globalThis.__SB.profile });
  // проверки
  assert.equal(created, 0, "новая комната не создаётся");
  assert.ok(store.has("tests/reinforce__P9"), "создан публичный тест tests/reinforce__P9");
  const pubTest = store.get("tests/reinforce__P9");
  assert.equal(pubTest.status, "published", "тест опубликован");
  // в публичном документе НЕТ correct: проверяем безопасность
  for (const opt of pubTest.questions[0].options) {
    assert.ok(!("correct" in opt), `в публичном тесте option не должен иметь поля correct, но есть: ${JSON.stringify(opt)}`);
  }
  // ключи в закрытом документе
  const keysDoc = store.get(`testKeys/reinforce__P9`);
  assert.deepEqual(keysDoc.items["0"].correct, [0], "в key документе есть correct:[0]");
  // та же комната: тест вешается на неё, новая не создана
  const room = store.get(`rooms/${R}`);
  assert.equal(code, R, "возврат — код той же комнаты");
  assert.ok(!store.has("rooms/REINF1"), "комнаты REINF1 не существует");
  assert.ok(room.lesson.reinforcementStarted > 0, "lesson.reinforcementStarted установлен");
  assert.ok(!room.lesson.reinforcementRoomCode, "код отдельной комнаты не записан");
  assert.equal(room.testId, "reinforce__P9");
  assert.equal(room.testTitle, "Закрепление: Т");
  assert.equal(room.questionCount, 1);
  assert.equal(room.liveState, "waiting");
  assert.equal(room.phase, "idle");
  assert.equal(room.currentQuestion, -1);
  assert.equal(room.qStartedAt, null);
  assert.deepEqual(room.qStarts, {});
  assert.equal(room.autoStartedAt, null);
  assert.equal(typeof room.revealNs, "string");
  assert.ok(room.revealNs.length > 0, "revealNs — непустой префикс раскрытий");
  // прошлые ответы и очки предыдущей попытки очищены
  assert.ok(!store.has("rooms/" + R + "/players/u1/answers/0"), "ответ 0 удалён");
  assert.ok(!store.has("rooms/" + R + "/players/u1/answers/1"), "ответ 1 удалён");
  const score = store.get("rooms/" + R + "/scores/u1");
  assert.equal(score.score, 0, "очки обнулены");
  assert.equal(score.max, 0);
  assert.equal(score.correctCount, 0);
  assert.equal(score.streak, 0);
  assert.equal(score.bestStreak, 0);
  assert.equal(score.name, "Игрок");
  assert.ok(store.get("roomHistory/" + R).entry === true, "roomHistory входного теста не изменился");
  // повторный вызов идемпотентен: ничего не пересоздаётся
  const startedBefore = store.get(`rooms/${R}`).lesson.reinforcementStarted;
  const again = await lesson.startReinforcementRoom({ entryCode: R, plan, lessonId: "P9", profile: globalThis.__SB.profile });
  assert.equal(created, 0, "повторный вызов тоже без createRoom");
  assert.equal(again, R);
  assert.equal(store.get(`rooms/${R}`).lesson.reinforcementStarted, startedBefore, "время старта не переписано");
  assert.ok(!store.has("rooms/" + R + "/players/u1/answers/0"), "ответы не пересозданы");
  delete globalThis.__SB.createRoomImpl;
});

test("краевой: входной тест завершён, но история ещё не сохранена — отказ до записи", async () => {
  seedRoom("reinforcement", { planId: "P9", done: { entry_test: 1 } });
  // roomHistory/R намеренно отсутствует.
  const Q = { type: "single", text: "Сигнал?", options: [{ text: "Зелёный", correct: true }, { text: "Красный" }], points: 1 };
  const plan = normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, reinforcement: true, final_test: true }, reinforcement: { questions: [Q] } });
  await assert.rejects(
    () => lesson.startReinforcementRoom({ entryCode: R, plan, lessonId: "P9", profile: globalThis.__SB.profile }),
    (e) => e.code === "history" && /ещё не сохранены/.test(e.message)
  );
  assert.ok(!store.has("tests/reinforce__P9"), "тест не материализован: сбой до записи");
  assert.equal(store.get(`rooms/${R}`).lesson.reinforcementStarted, undefined, "комната не тронута");
});

test("краевой: входной тест пропущен — история не нужна, закрепление запускается", async () => {
  seedRoom("reinforcement", { planId: "P9", skipped: { entry_test: 1 } });
  // roomHistory/R намеренно отсутствует: входной тест не проводился.
  battleTeams({ u1: "a", u2: "b" });
  const Q = { type: "single", text: "Сигнал?", options: [{ text: "Зелёный", correct: true }, { text: "Красный" }], points: 1 };
  const plan = normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, reinforcement: true, final_test: true }, reinforcement: { questions: [Q] } });
  const code = await lesson.startReinforcementRoom({ entryCode: R, plan, lessonId: "P9", profile: globalThis.__SB.profile });
  assert.equal(code, R);
  assert.ok(store.get(`rooms/${R}`).lesson.reinforcementStarted > 0);
  assert.ok(store.has("tests/reinforce__P9"));
});

test("краевые: отказы startReinforcementRoom без зависания", async () => {
  // disabled: план отклоняется ещё ДО чтения комнаты (planCheck→normalizePlan→normalize→validatePlan→fail).
  const disabledPlan = normalizePlan({ topic: "Т", stages: { reinforcement: false } });
  await assert.rejects(
    () => lesson.startReinforcementRoom({ entryCode: R, plan: disabledPlan, lessonId: "P9", profile: globalThis.__SB.profile }),
    /не включён этап «Закрепление материала»/
  );

  // empty questions: план валиден, комната есть, materialize бросает,
  // но ДО записи tests (проверка questions.length идёт раньше setDoc).
  seedRoom("reinforcement", { planId: "P9" });
  battleTeams({ u1: "a", u2: "b" });
  const emptyQuestionsPlan = normalizePlan({ topic: "Т", stages: { reinforcement: true }, reinforcement: { questions: [] } });
  await assert.rejects(
    () => lesson.startReinforcementRoom({ entryCode: R, plan: emptyQuestionsPlan, lessonId: "P9", profile: globalThis.__SB.profile }),
    /нет вопросов закрепления/
  );

  // Проверяем, что никаких тестовых документов не осталось после отказов.
  const testDocs = [...store.keys()].filter(k => k.startsWith("tests/"));
  assert.equal(testDocs.length, 0);
});

test("сохранение плана и истории занятий: отсутствие вложенных массивов и корректное чтение", async () => {
  // 1. Сохранение плана через saveLessonPlan проверяет отсутствие вложенных массивов в testKeys/lesson__...
  const planId = await lesson.saveLessonPlan(null, plan);
  const planDoc = store.get(`testKeys/lesson__${planId}`);
  assert.ok(planDoc, "план сохранен в testKeys");

  const nestedPlan = [];
  const walk = (n, p) => {
    if (Array.isArray(n)) {
      n.forEach((v, i) => {
        if (Array.isArray(v)) nestedPlan.push(`${p}[${i}]`);
        else if (v && typeof v === "object") walk(v, `${p}[${i}]`);
      });
      return;
    }
    if (n && typeof n === "object") for (const [k, v] of Object.entries(n)) walk(v, p ? `${p}.${k}` : k);
  };
  walk(planDoc, "");
  assert.deepEqual(nestedPlan, [], "в сохраненном документе плана нет вложенных массивов");

  // Чтение плана обратно
  const loadedPlan = await lesson.loadLessonPlan(planId);
  assert.equal(loadedPlan.tasks.a.rows[0][1].accept[0], "СЕКРЕТ-1", "данные плана читаются корректно");

  // 2. Сохранение истории занятия (saveLessonHistory) со спецификой практического отчета с вложенными массивами (легаси/входные)
  const reportWithNestedRows = {
    lesson: { topic: "Занятие с практикой", hostName: "Иванов", dateMs: 100 },
    participants: 5,
    practical: {
      teams: {
        a: {
          title: "Задание А",
          rows: [[L("Тест"), A("text", ["x"])]] // вложенный массив!
        }
      },
      tasks: {
        a: {
          title: "Таблица задачи А",
          columns: ["П", "З"],
          rows: [[L("Датчик"), A("text", ["ACCEPT-VAL"])]] // вложенный массив в tasks!
        },
        b: task("Таблица задачи Б")
      }
    }
  };

  const histRes = await lesson.saveLessonHistory({ code: R, report: reportWithNestedRows });
  assert.equal(histRes.saved, true);

  const histDoc = store.get(`lessonHistory/${R}`);
  assert.ok(histDoc, "документ истории записан");

  const nestedHist = [];
  walk(histDoc, "");
  assert.deepEqual(nestedHist, [], "в сохраненном документе истории нет вложенных массивов (включая tasks)");

  // Чтение истории через loadLessonHistory возвращает обычные массивы строк
  const loadedHist = await lesson.loadLessonHistory(R);
  assert.ok(loadedHist, "история читается");
  assert.ok(Array.isArray(loadedHist.report.practical.teams.a.rows[0]), "строка в отчете декодирована в обычный массив");
  assert.equal(loadedHist.report.practical.teams.a.rows[0][0].text, "Тест");
  assert.ok(Array.isArray(loadedHist.report.practical.tasks.a.rows[0]), "задачи в отчете декодированы в обычный массив");
  assert.equal(loadedHist.report.practical.tasks.a.rows[0][0].text, "Датчик");
});

test("ensureLessonHistorySaved: автосохранение отчёта", async () => {
  // а) Нет комнаты или stage !== "report"
  const resNoRoom = await lesson.ensureLessonHistorySaved({ code: "ABCD99" });
  assert.equal(resNoRoom.saved, false);
  assert.equal(resNoRoom.reason, "not-lesson");

  seedRoom("battle"); // stage "battle"
  const resBattle = await lesson.ensureLessonHistorySaved({ code: R });
  assert.equal(resBattle.saved, false);
  assert.equal(resBattle.reason, "not-finished");

  // б) Полный цикл: stage "report" + entry roomHistory
  seedRoom("report");
  const entryHistory = { code: R, testTitle: "Входной тест", participants: [ { uid: "u1", name: "Иван" } ], battle: { winner: "a" } };
  store.set(`roomHistory/${R}`, entryHistory);

  const resOk = await lesson.ensureLessonHistorySaved({ code: R });
  assert.equal(resOk.saved, true);
  assert.ok(store.has(`lessonHistory/${R}`), "отчёт сохранён");
  const report = store.get(`lessonHistory/${R}`).report;
  assert.equal(report.summary.battle.winner, "a", "битва попала в отчёт");

  // в) Повторный вызов
  const resExists = await lesson.ensureLessonHistorySaved({ code: R });
  assert.equal(resExists.saved, false);
  assert.equal(resExists.reason, "exists");

  // д) Нет entry roomHistory
  const R2 = "XYZ789";
  const run2 = { ...newRun(plan, { id: R2, nowMs: 1 }), planId: "P2", stage: "report" };
  store.set(`rooms/${R2}`, { code: R2, hostId: "captain1", lesson: run2 });
  const resNoEntry = await lesson.ensureLessonHistorySaved({ code: R2 });
  assert.equal(resNoEntry.saved, false);
  assert.equal(resNoEntry.reason, "no-entry-history");
});

// ---- Ручные решения преподавателя и принадлежность истории ----

test("решения преподавателя: хранятся в комнате, чистятся, и автосохранение истории их не теряет", async () => {
  seedRoom("report");
  store.set(`roomHistory/${R}`, { code: R, testTitle: "Входной", participants: [{ uid: "u1", name: "Иван" }], studentsDetail: [{ uid: "u1", name: "Иван", status: "graded", correctCount: 7, total: 10, answered: 10 }] });
  await lesson.saveLessonDecisions(R, { u1: { grade: 5, reason: "Отличная работа" }, u2: { grade: 9 }, u3: { grade: "5" } });
  const dec = store.get(`testKeys/lessondec__${R}`);
  assert.deepEqual(dec.decisions, { u1: { grade: 5, reason: "Отличная работа" } }, "неверные оценки отброшены");
  assert.equal(dec.orgId, "o1");
  assert.equal(dec.authorId, "captain1", "поля соответствуют правилу create testKeys: orgId == своя организация, authorId == uid");
  assert.ok(!("lessonDecisions" in store.get(`rooms/${R}`)), "в документе комнаты (читают все) оценок нет");
  assert.deepEqual(await lesson.readLessonDecisions(R), { u1: { grade: 5, reason: "Отличная работа" } });
  const res = await lesson.ensureLessonHistorySaved({ code: R });
  assert.equal(res.saved, true);
  const person = store.get(`lessonHistory/${R}`).report.people.find((p) => p.uid === "u1");
  assert.deepEqual(person.decision, { grade: 5, reason: "Отличная работа" }, "решение попало в неизменяемую историю");
});

test("автосохранение без решений: итоговой оценки нет (не придумывается)", async () => {
  seedRoom("report");
  store.set(`roomHistory/${R}`, { code: R, testTitle: "Входной", participants: [{ uid: "u1", name: "Иван" }], studentsDetail: [{ uid: "u1", name: "Иван", status: "graded", correctCount: 7, total: 10, answered: 10 }] });
  await lesson.ensureLessonHistorySaved({ code: R });
  assert.equal(store.get(`lessonHistory/${R}`).report.people.find((p) => p.uid === "u1").decision, null);
});

test("история принадлежит ведущему и организации комнаты: чужие получают отказ без записи", async () => {
  const report = { lesson: { topic: "Т" }, participants: 0 };
  // Комната другого ведущего той же организации (например, открыл администратор).
  store.set(`rooms/${R}`, { code: R, hostId: "someone-else", orgId: "o1", lesson: { stage: "report" } });
  assert.deepEqual(await lesson.saveLessonHistory({ code: R, report }), { saved: false, reason: "not-host" });
  assert.ok(!store.has(`lessonHistory/${R}`));
  // Комната другой организации.
  store.set(`rooms/${R}`, { code: R, hostId: "captain1", orgId: "o2", lesson: { stage: "report" } });
  assert.deepEqual(await lesson.saveLessonHistory({ code: R, report }), { saved: false, reason: "other-org" });
  assert.ok(!store.has(`lessonHistory/${R}`));
  // Своя комната: организация записывается из комнаты и совпадает с правилом (orgId == своя).
  store.set(`rooms/${R}`, { code: R, hostId: "captain1", orgId: "o1", lesson: { stage: "report" } });
  assert.deepEqual(await lesson.saveLessonHistory({ code: R, report }), { saved: true });
  const doc = store.get(`lessonHistory/${R}`);
  assert.equal(doc.orgId, "o1");
  assert.equal(doc.hostId, "captain1");
  // Набор полей — ровно из белого списка правила lessonHistory (keys().hasOnly).
  const allowed = ["key", "code", "version", "orgId", "hostId", "hostName", "topic", "subjectName", "createdAtMs", "finishedAtMs", "finalCode", "report", "savedAt"];
  assert.deepEqual(Object.keys(doc).filter((k) => !allowed.includes(k)), [], "лишних полей нет — правило не отклонит запись");
});

test("saveLessonHistory: обработка гонки", async () => {
  const R3 = "RACE23";
  const report = { lesson: { topic: "Гонка" } };
  // Имитируем permission-denied при setDoc
  const originalSetDoc = globalThis.__FB.setDoc;
  let firstCall = true;
  globalThis.__FB.setDoc = async (ref, data) => {
    if (ref.path === `lessonHistory/${R3}`) {
      if (firstCall) {
        firstCall = false;
        // Сначала кто-то другой записывает
        store.set(ref.path, { code: R3, topic: "Кто-то успел" });
        const err = new Error("Permission Denied");
        err.code = "permission-denied";
        throw err;
      }
    }
    return originalSetDoc(ref, data);
  };

  try {
    const res = await lesson.saveLessonHistory({ code: R3, report });
    assert.equal(res.saved, false);
    assert.equal(res.reason, "exists");
    assert.equal(store.get(`lessonHistory/${R3}`).topic, "Кто-то успел", "наш вызов не перезаписал документ");
  } finally {
    globalThis.__FB.setDoc = originalSetDoc;
  }
});

// ---------- устойчивость к сбоям предварительного чтения истории ----------
// Правила читают отсутствующий документ (resource == null), но клиент не
// должен зависеть от этого: проверка «уже сохранено?» — дедуп, а не источник
// истины. Реальная ошибка (сеть, права) при этом НЕ превращается в «сохранено».

test("saveLessonHistory: сбой проверки существования не блокирует запись", async () => {
  const originalGetDoc = globalThis.__FB.getDoc;
  globalThis.__FB.getDoc = async (ref) => {
    if (ref.path === `lessonHistory/${R}`) {
      const err = new Error("Permission Denied");
      err.code = "permission-denied";
      throw err;
    }
    return originalGetDoc(ref);
  };
  try {
    const res = await lesson.saveLessonHistory({ code: R, report: { lesson: { topic: "После сбоя чтения" } } });
    assert.equal(res.saved, true, "запись идёт: результат всё равно решает сервер");
    assert.equal(store.get(`lessonHistory/${R}`).report.lesson.topic, "После сбоя чтения");
  } finally {
    globalThis.__FB.getDoc = originalGetDoc;
  }
});

test("loadLessonHistory: реальная ошибка чтения не превращается в «не сохранено»", async () => {
  const originalGetDoc = globalThis.__FB.getDoc;
  globalThis.__FB.getDoc = async (ref) => {
    if (ref.path === `lessonHistory/${R}`) {
      const err = new Error("Нет связи");
      err.code = "unavailable";
      throw err;
    }
    return originalGetDoc(ref);
  };
  try {
    await assert.rejects(
      () => lesson.loadLessonHistory(R),
      (err) => err.code === "unavailable",
      "ошибка пробрасывается: страница не должна решить, что занятие не сохранено"
    );
  } finally {
    globalThis.__FB.getDoc = originalGetDoc;
  }
});

test("история: некорректный код не роняет сырым SDK-исключением", async () => {
  assert.equal(await lesson.loadLessonHistory(""), null, "читать нечего — это не «нет прав»");
  assert.equal(await lesson.loadLessonHistory("??"), null);
  await assert.rejects(
    () => lesson.saveLessonHistory({ code: "??", report: { lesson: {} } }),
    /Некорректный код занятия/
  );
});

// ---------- правила: отсутствующий документ ----------
test("правила: снимок занятия читается при отсутствии только через get и только сотрудником", () => {
  const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  const section = rules.slice(rules.indexOf("match /lessonHistory/"), rules.indexOf("match /journalEntries/"));
  // Ветка отсутствующего документа — и она ограничена: list её не использует.
  assert.match(section, /resource == null/);
  assert.match(section, /request\.method == "get"/);
  assert.match(section, /isStaff\(\)/);
  // Существующий снимок: организация и роль сохранены, студент не читает.
  assert.match(section, /isStaffOf\(resource\.data\.orgId\)/);
  assert.match(section, /resource\.data\.hostId == request\.auth\.uid/);
  assert.match(section, /allow update, delete: if false;/);
});

// ---------- доступность сценариев между пользователями ----------

test("сценарии общие для организации: другой преподаватель видит сценарий коллеги", async () => {
  const prev = { ...globalThis.__SB.profile };
  try {
    globalThis.__SB.profile = { uid: "teacher1", role: "teacher", orgId: "o1" };
    const id = await lesson.saveLessonPlan(null, plan);
    // Второй преподаватель той же организации: список и открытие работают.
    globalThis.__SB.profile = { uid: "teacher2", role: "teacher", orgId: "o1" };
    const list = await lesson.listLessonPlans();
    assert.deepEqual(list.map((p) => p.id), [id], "сценарий коллеги виден в списке");
    assert.equal((await lesson.loadLessonPlan(id)).topic, plan.topic, "сценарий открывается по id");
  } finally {
    globalThis.__SB.profile = prev;
  }
});

test("сценарии изолированы по организациям: чужая организация не видит список", async () => {
  const prev = { ...globalThis.__SB.profile };
  try {
    globalThis.__SB.profile = { uid: "teacher1", role: "teacher", orgId: "o1" };
    await lesson.saveLessonPlan(null, plan);
    globalThis.__SB.profile = { uid: "teacher9", role: "teacher", orgId: "o2" };
    assert.deepEqual(await lesson.listLessonPlans(), [], "сценарий чужой организации не попадает в список");
  } finally {
    globalThis.__SB.profile = prev;
  }
});

test("сценарии не видны не-сотрудникам (роль не изменилась)", async () => {
  const prevStaff = globalThis.__SB.staff;
  const prevProfile = { ...globalThis.__SB.profile };
  try {
    globalThis.__SB.staff = false;
    globalThis.__SB.profile = { uid: "student1", role: "student", orgId: "o1" };
    assert.deepEqual(await lesson.listLessonPlans(), [], "студент не получает список сценариев");
  } finally {
    globalThis.__SB.staff = prevStaff;
    globalThis.__SB.profile = prevProfile;
  }
});

test("старые сценарии с ownerId/creatorId видны своей организации, чужой — нет", async () => {
  const prev = { ...globalThis.__SB.profile };
  try {
    // Документ старого формата: вместо authorId — ownerId/creatorId, но orgId на месте.
    store.set("testKeys/lesson__OLD1", { kind: "lessonPlan", lessonId: "OLD1", orgId: "o1", ownerId: "someone", creatorId: "someone", plan: normalizePlan(plan) });
    store.set("testKeys/lesson__FOREIGN", { kind: "lessonPlan", lessonId: "FOREIGN", orgId: "o2", ownerId: "other", plan: normalizePlan(plan) });
    globalThis.__SB.profile = { uid: "teacher2", role: "teacher", orgId: "o1" };
    const list = await lesson.listLessonPlans();
    assert.deepEqual(list.map((p) => p.id), ["OLD1"], "старый сценарий без authorId виден своей организации");
  } finally {
    globalThis.__SB.profile = prev;
  }
});

// ---- Закрепление в той же комнате: объём, повторные нажатия, смена теста ----

const Q1 = { type: "single", text: "Сигнал?", options: [{ text: "Зелёный", correct: true }, { text: "Красный" }], points: 1 };
const reinforcePlan = () => normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, reinforcement: true, final_test: true }, reinforcement: { questions: [Q1] } });
// Тот же сценарий в раздельном формате: материализация идёт в blitz/{a|b}
// и testKeys, публичный документ tests/ не создаётся.
const separatePlan = () => normalizePlan({ topic: "Т", materialId: "m", entryTestId: "e", finalTestId: "f", tasks: { a: task("А"), b: task("Б") }, stages: { material: true, entry_test: true, battle: true, practical: true, reinforcement: true, final_test: true }, reinforcement: { questionFormat: "separate", teamQuestions: { a: [Q1], b: [Q1] } } });

test("закрепление: очистка большого объёма идёт пакетами, ничего не остаётся и баллы обнулены", async () => {
  seedRoom("reinforcement", { planId: "P9", done: { entry_test: 1 } });
  store.set("roomHistory/" + R, { code: R, entry: true });
  for (let p = 0; p < 3; p++) {
    store.set(`rooms/${R}/players/p${p}`, { uid: `p${p}`, name: `Игрок ${p}`, teamId: p === 1 ? "b" : "a" });
    store.set(`rooms/${R}/scores/p${p}`, { uid: `p${p}`, name: `Игрок ${p}`, score: 50, max: 80, correctCount: 6, streak: 2, bestStreak: 4, trail: "++" });
    for (let a = 0; a < 250; a++) store.set(`rooms/${R}/players/p${p}/answers/${a}`, { answer: 1 });
  }
  writes.length = 0;
  await lesson.startReinforcementRoom({ entryCode: R, plan: reinforcePlan(), lessonId: "P9", profile: globalThis.__SB.profile });
  assert.deepEqual([...store.keys()].filter((k) => /\/answers\//.test(k)), [], "ни одного старого ответа");
  for (let p = 0; p < 3; p++) {
    const s = store.get(`rooms/${R}/scores/p${p}`);
    assert.deepEqual([s.score, s.max, s.correctCount, s.streak, s.bestStreak, s.trail], [0, 0, 0, 0, 0, ""]);
    assert.equal(s.name, `Игрок ${p}`, "имя в таблице сохранено");
  }
  const deletes = writes.filter(([k]) => k === "delete").length;
  assert.equal(deletes, 750);
  assert.ok(store.get(`rooms/${R}`).lesson.reinforcementStarted, "комната переведена на закрепление");
});

test("закрепление: быстрые повторные нажатия не дают двойного запуска, а ответы нового теста не стираются", async () => {
  seedRoom("reinforcement", { planId: "P9", done: { entry_test: 1 } });
  store.set("roomHistory/" + R, { code: R, entry: true });
  battleTeams({ u1: "a", u2: "b" });
  store.set(`rooms/${R}/players/u1/answers/0`, { answer: 1 });
  const args = { entryCode: R, plan: reinforcePlan(), lessonId: "P9", profile: globalThis.__SB.profile };
  const results = await Promise.all([lesson.startReinforcementRoom(args), lesson.startReinforcementRoom(args), lesson.startReinforcementRoom(args)]);
  assert.deepEqual(results, [R, R, R]);
  const ns = store.get(`rooms/${R}`).revealNs;
  assert.ok(ns, "пространство раскрытий задано");
  // Участник уже отвечает на вопрос НОВОГО теста; повторное нажатие позже ничего не стирает.
  store.set(`rooms/${R}/players/u1/answers/${ns}_0`, { answer: 0, fresh: true });
  await lesson.startReinforcementRoom(args);
  assert.equal(store.get(`rooms/${R}/players/u1/answers/${ns}_0`)?.fresh, true, "ответ нового теста сохранён");
  assert.equal(store.get(`rooms/${R}`).revealNs, ns, "пространство раскрытий не меняется при повторе");
});

test("закрепление: без ранее сохранённой истории входного теста — отказ и ответы не тронуты", async () => {
  seedRoom("reinforcement", { planId: "P9", done: { entry_test: 1 } });
  store.set(`rooms/${R}/players/u1`, { uid: "u1", name: "И" });
  store.set(`rooms/${R}/players/u1/answers/0`, { answer: 1 });
  await assert.rejects(lesson.startReinforcementRoom({ entryCode: R, plan: reinforcePlan(), lessonId: "P9", profile: globalThis.__SB.profile }), /ещё не сохранены/);
  assert.ok(store.has(`rooms/${R}/players/u1/answers/0`), "ответы входного теста не удалены до сохранения его истории");
});

// ---- Конкурентный запуск: атомарный резерв права на подготовку ----
// Подготовка (reinfTeamId, материализация вопросов, очистка ответов) идёт
// ровно у одного вызова: право резервируется в lesson.reinforcementPrep ДО
// первой записи, проигравший параллельный вызов выходит без единой записи.

const startArgs = () => ({ entryCode: R, plan: reinforcePlan(), lessonId: "P9", profile: globalThis.__SB.profile });

function seedRaceRoom(extra = {}) {
  seedRoom("reinforcement", { planId: "P9", done: { entry_test: 1 }, ...extra });
  store.set("roomHistory/" + R, { code: R, entry: true });
  battleTeams({ u1: "a", u2: "b" });
  store.set(`rooms/${R}/players/u1/answers/0`, { answer: 1 });
  store.set(`rooms/${R}/scores/u1`, { uid: "u1", name: "Игрок", score: 55, max: 80, correctCount: 6 });
}

const answerDeletes = () => writes.filter(([k, p]) => k === "delete" && String(p).includes("/answers/")).length;
// Фактические записи опубликованного теста: коммит транзакции материализации.
const testWrites = () => writes.filter(([, p]) => p === "tests/reinforce__P9").length;
// Снимок документов, которые готовит запуск: тест, ключи, blitz и состав.
const prepSnapshot = () => JSON.parse(JSON.stringify({
  test: store.get("tests/reinforce__P9") ?? null,
  keys: store.get("testKeys/reinforce__P9") ?? null,
  blitzA: store.get(`rooms/${R}/blitz/a`) ?? null,
  blitzB: store.get(`rooms/${R}/blitz/b`) ?? null,
  teams: ["u1", "u2"].map((uid) => store.get(`rooms/${R}/players/${uid}`)?.reinfTeamId ?? null)
}));

test("конкуренция: из двух одновременных запусков готовит только один; после старта ответы не очищаются", async () => {
  seedRaceRoom();
  const origGetDoc = globalThis.__FB.getDoc;
  let reached, release;
  const reachedP = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  const noReach = new Promise((_, rej) => {
    const t = setTimeout(() => rej(new Error("первая подготовка не дошла до барьера")), 5000);
    if (t.unref) t.unref();
  });
  let paused = false;
  // Барьер: первая подготовка останавливается ВНУТРИ транзакции
  // материализации вопросов (право на запуск уже резервировано, очистки ещё
  // не было) — на чтении данных, до проверки владельца и до её записей.
  globalThis.__FB.getDoc = async (ref) => {
    const snap = await origGetDoc(ref);
    if (!paused && String(ref.path).startsWith("tests/reinforce__")) {
      paused = true;
      reached();
      await gate;
    }
    return snap;
  };
  let first;
  try {
    first = lesson.startReinforcementRoom(startArgs());
    await Promise.race([reachedP, noReach]); // первая подготовка приостановлена
    // Второй вызов стартует ДО завершения первого.
    assert.equal(await lesson.startReinforcementRoom(startArgs()), R, "второй вызов возвращает код комнаты");
    const run = store.get(`rooms/${R}`).lesson;
    assert.equal(run.reinforcementStarted, undefined, "пока первая готовит — запуска ещё нет");
    assert.ok(run.reinforcementPrep?.opId, "право на запуск зарезервировано атомарно");
    assert.ok(store.has(`rooms/${R}/players/u1/answers/0`), "второй вызов не очистил ответы");
    assert.ok(!store.has("tests/reinforce__P9"), "второй вызов не материализовал вопросы");
    assert.equal(testWrites(), 0, "материализация не выполнялась повторно");
    assert.equal(answerDeletes(), 0, "очистка ещё не выполнялась (и не начата вторым вызовом)");
  } finally {
    release();
    globalThis.__FB.getDoc = origGetDoc;
    if (first) first.catch(() => {});
  }
  assert.equal(await first, R, "первая подготовка завершилась успешно");
  const room = store.get(`rooms/${R}`);
  assert.ok(room.lesson.reinforcementStarted > 0, "закрепление запущено");
  assert.equal(room.lesson.reinforcementPrep, null, "после успеха резерв снят");
  assert.equal(testWrites(), 1, "материализация ровно один раз");
  assert.equal(answerDeletes(), 1, "ответы входного теста удалены ровно один раз");
  assert.ok(!store.has(`rooms/${R}/players/u1/answers/0`), "старые ответы очищены");

  // После успешного старта участники отвечают на НОВЫЙ тест: повторный
  // вызов не должен удалять эти ответы.
  const ns = store.get(`rooms/${R}`).revealNs;
  store.set(`rooms/${R}/players/u1/answers/${ns}_0`, { answer: 0, fresh: true });
  const deletesBefore = answerDeletes();
  assert.equal(await lesson.startReinforcementRoom(startArgs()), R);
  assert.equal(store.get(`rooms/${R}/players/u1/answers/${ns}_0`)?.fresh, true, "ответ нового теста не удалён");
  assert.equal(answerDeletes(), deletesBefore, "повторный вызов ничего не удалял");
  assert.equal(store.get(`rooms/${R}`).revealNs, ns, "пространство раскрытий не меняется");
  assert.equal(store.get(`rooms/${R}`).lesson.reinforcementStarted, room.lesson.reinforcementStarted, "время старта не переписано");
});

test("конкуренция: свежий чужой резерв блокирует запуск — второй вызов не готовит и не очищает", async () => {
  seedRaceRoom({ reinforcementPrep: { opId: "prep-other", startedAt: Date.now() } });
  assert.equal(await lesson.startReinforcementRoom(startArgs()), R, "проигравший возвращает код комнаты");
  const run = store.get(`rooms/${R}`).lesson;
  assert.equal(run.reinforcementStarted, undefined, "закрепление не запущено чужим резервом");
  assert.equal(run.reinforcementPrep.opId, "prep-other", "чужой резерв не перехвачен");
  assert.ok(store.has(`rooms/${R}/players/u1/answers/0`), "ответы не очищены");
  assert.ok(!store.has("tests/reinforce__P9"), "вопросы не материализованы");
  assert.equal(writes.length, 0, "проигравший не сделал ни одной записи");
});

test("конкуренция: устаревший резерв прерванного запуска перехватывается — вечной блокировки нет", async () => {
  // Приложение закрылось посередине подготовки: резерв остался, но давно
  // устарел (старше PREP_TTL_MS) — следующий запуск должен его перехватить.
  seedRaceRoom({ reinforcementPrep: { opId: "prep-dead", startedAt: Date.now() - 60 * 60 * 1000 } });
  assert.equal(await lesson.startReinforcementRoom(startArgs()), R);
  const run = store.get(`rooms/${R}`).lesson;
  assert.ok(run.reinforcementStarted > 0, "закрепление запущено после перехвата");
  assert.equal(run.reinforcementPrep, null, "резерв снят после успеха");
  assert.ok(!store.has(`rooms/${R}/players/u1/answers/0`), "очистка прошла");
  assert.ok(store.has("tests/reinforce__P9"), "вопросы материализованы");
});

test("конкуренция: ошибка во время подготовки снимает резерв — повторный запуск проходит сразу", async () => {
  seedRaceRoom();
  const origGetDoc = globalThis.__FB.getDoc;
  let failOnce = true;
  // Сбой на чтении документа теста ВНУТРИ транзакции материализации:
  // транзакция откатывается целиком (теста и ключей нет), резерв снимается.
  globalThis.__FB.getDoc = async (ref) => {
    if (failOnce && String(ref.path).startsWith("tests/reinforce__")) {
      failOnce = false;
      throw new Error("сеть оборвалась");
    }
    return origGetDoc(ref);
  };
  try {
    await assert.rejects(() => lesson.startReinforcementRoom(startArgs()), /сеть оборвалась/);
  } finally {
    globalThis.__FB.getDoc = origGetDoc;
  }
  const afterFail = store.get(`rooms/${R}`).lesson;
  assert.ok(afterFail.reinforcementPrep == null, "резерв снят после ошибки — блокировки нет");
  assert.equal(afterFail.reinforcementStarted, undefined, "закрепление не запущено");
  assert.ok(store.has(`rooms/${R}/players/u1/answers/0`), "очистка не выполнялась: ответы целы");
  assert.ok(!store.has("tests/reinforce__P9"), "недооформленный тест не создан");
  assert.ok(!store.has("testKeys/reinforce__P9"), "недооформленные ключи не созданы");
  // Повторный запуск сразу успешен — ждать устаревания резерва не нужно.
  assert.equal(await lesson.startReinforcementRoom(startArgs()), R);
  const run = store.get(`rooms/${R}`).lesson;
  assert.ok(run.reinforcementStarted > 0, "закрепление запущено повторным вызовом");
  assert.equal(run.reinforcementPrep, null);
  assert.ok(!store.has(`rooms/${R}/players/u1/answers/0`), "ответы очищены при успехе");
});

// Сценарий потери резерва: A приостановлена ПЕРЕД защищённой
// транзакционной записью — в транзакции материализации (pauseAt="materialize":
// чтение данных, до проверки владельца и до её записей), на чтении состава
// для reinfTeamId (pauseAt="teams": резерв взят, записей ещё нет) или на
// чтении состава в очистке (pauseAt="clear": вопросы материализованы,
// транзакция очистки не начиналась). Резерв A устаревает, B перехватывает
// его и успешно запускает закрепление. После возобновления транзакция A
// обязана увидеть потерю владения и не выполнить ни одной записи поверх
// данных B.
async function raceLostOwner(format, pauseAt) {
  seedRaceRoom();
  const args = () => ({ entryCode: R, plan: format === "separate" ? separatePlan() : reinforcePlan(), lessonId: "P9", profile: globalThis.__SB.profile });
  const origGetDoc = globalThis.__FB.getDoc;
  const origGetDocs = globalThis.__FB.getDocs;
  let reached, release;
  const reachedP = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  const noReach = new Promise((_, rej) => {
    const t = setTimeout(() => rej(new Error("A не приостановилась перед защищённой записью")), 5000);
    if (t.unref) t.unref();
  });
  let paused = false;
  const materializedNow = () => (format === "separate" ? store.has(`rooms/${R}/blitz/a`) : store.has("tests/reinforce__P9"));
  if (pauseAt === "materialize") {
    // Чтение данных в транзакции материализации (common: тест, separate:
    // ключи) — до чтения владельца (fencing) и до какой-либо записи A.
    globalThis.__FB.getDoc = async (ref) => {
      const snap = await origGetDoc(ref);
      const p = String(ref.path);
      if (!paused && (p.startsWith("tests/reinforce__") || p.startsWith("testKeys/reinforce__"))) {
        paused = true;
        reached();
        await gate;
      }
      return snap;
    };
  } else {
    // Чтение состава перед транзакцией: "teams" — для reinfTeamId (резерв
    // уже взят, ни одной защищённой записи ещё нет); "clear" — в очистке
    // (вопросы уже материализованы, транзакция очистки не начиналась).
    globalThis.__FB.getDocs = async (q) => {
      const snap = await origGetDocs(q);
      const isPlayers = String(q[0].path) === `rooms/${R}/players`;
      const prep = store.get(`rooms/${R}`)?.lesson?.reinforcementPrep?.opId;
      const hit = isPlayers && (pauseAt === "teams" ? Boolean(prep) && !materializedNow() : materializedNow());
      if (!paused && hit) {
        paused = true;
        reached();
        await gate;
      }
      return snap;
    };
  }
  let first;
  try {
    first = lesson.startReinforcementRoom(args());
    await Promise.race([reachedP, noReach]);
    // A приостановлена до проверки владельца: резерв ещё её, очистки не было.
    assert.ok(store.has(`rooms/${R}/players/u1/answers/0`), "очистка A ещё не выполнялась");
    assert.ok(store.get(`rooms/${R}`).lesson.reinforcementPrep?.opId, "резерв A на месте");
    // Подготовка A длилась дольше PREP_TTL_MS — резерв устаревает.
    const atPause = store.get(`rooms/${R}`);
    store.set(`rooms/${R}`, {
      ...atPause,
      lesson: { ...atPause.lesson, reinforcementPrep: { ...atPause.lesson.reinforcementPrep, startedAt: Date.now() - 6 * 60 * 1000 } }
    });
    // B перехватывает устаревший резерв и успешно запускает закрепление.
    assert.equal(await lesson.startReinforcementRoom(args()), R);
    const afterB = store.get(`rooms/${R}`);
    assert.ok(afterB.lesson.reinforcementStarted > 0, "B запустил закрепление");
    assert.equal(afterB.lesson.reinforcementPrep, null, "резерв B снят после успеха");
    const snapshotB = prepSnapshot(); // вопросы/ключи/blitz и состав B
    // Участники уже отвечают на тест B, у новой попытки есть баллы.
    store.set(`rooms/${R}/players/u1/answers/${afterB.revealNs}_0`, { answer: 0, fresh: true });
    store.set(`rooms/${R}/scores/u1`, { uid: "u1", name: "Игрок", score: 12, max: 20, correctCount: 2 });
    const deletesBefore = answerDeletes();
    const writesBefore = writes.length;
    // A продолжает выполнение после потери резерва.
    release();
    assert.equal(await first, R, "A безопасно прекратилась с кодом комнаты, без ошибки");
    const afterA = store.get(`rooms/${R}`);
    assert.equal(afterA.lesson.reinforcementStarted, afterB.lesson.reinforcementStarted, "запуск B не переписан");
    assert.equal(afterA.revealNs, afterB.revealNs, "пространство раскрытий B не тронуто");
    assert.deepEqual(prepSnapshot(), snapshotB, "тест, ключи, blitz и состав B не изменены A");
    assert.equal(writes.length, writesBefore, "A не сделала ни одной записи после потери резерва");
    assert.equal(answerDeletes(), deletesBefore, "очистку выполнял только B: A ответы не удалял");
    assert.ok(store.get(`rooms/${R}/players/u1/answers/${afterB.revealNs}_0`)?.fresh, "новые ответы B не удалены A");
    assert.deepEqual(store.get(`rooms/${R}/scores/u1`), { uid: "u1", name: "Игрок", score: 12, max: 20, correctCount: 2 }, "баллы новой попытки B не обнулены A");
  } finally {
    release();
    globalThis.__FB.getDoc = origGetDoc;
    globalThis.__FB.getDocs = origGetDocs;
    if (first) first.catch(() => {});
  }
}

test("конкуренция: потеря резерва по TTL останавливает старого владельца до очистки", async () => {
  // Оба формата материализации (общий тест и blitz) × три точки паузы:
  // перед транзакцией состава, в транзакции материализации и перед очисткой.
  for (const format of ["common", "separate"]) {
    for (const pauseAt of ["teams", "materialize", "clear"]) {
      store.clear();
      writes.length = 0;
      await raceLostOwner(format, pauseAt);
    }
  }
});

// ---- Результат закрепления: приватность и попадание в отчёт ----

const reinforcementSnapshot = () => ({
  code: R, testTitle: "Закрепление",
  participants: [{ uid: "u1", name: "Иван" }],
  studentsDetail: [{ uid: "u1", name: "Иван", status: "graded", correctCount: 9, total: 10, answered: 10 }]
});

test("результат закрепления: в закрытом документе, в комнате только отметка; повтор — exists", async () => {
  seedRoom("reinforcement", { planId: "P9", reinforcementStarted: 5 });
  const snapshot = reinforcementSnapshot();
  assert.deepEqual(await lesson.saveReinforcementResult(R, snapshot), { saved: true });
  const doc = store.get(`testKeys/lessonreinf__${R}`);
  assert.equal(doc.orgId, "o1");
  assert.equal(doc.authorId, "captain1", "поля соответствуют правилу create testKeys");
  assert.equal(doc.snapshot.studentsDetail[0].name, "Иван");
  const run = store.get(`rooms/${R}`).lesson;
  assert.equal(run.reinforcementSaved, true);
  assert.ok(!("reinforcementResult" in run), "ответы студентов не лежат в документе комнаты, который читает любой вошедший");
  assert.deepEqual(await lesson.saveReinforcementResult(R, snapshot), { saved: false, reason: "exists" });
  assert.deepEqual((await lesson.loadReinforcementResult(R)).studentsDetail.map((d) => d.uid), ["u1"]);
});

test("результат закрепления: не начато — не сохраняется; старый формат (в комнате) читается", async () => {
  seedRoom("practical");
  assert.deepEqual(await lesson.saveReinforcementResult(R, reinforcementSnapshot()), { saved: false, reason: "not-started" });
  assert.equal(await lesson.loadReinforcementResult(R), null);
  seedRoom("reinforcement", { reinforcementStarted: 5, reinforcementResult: reinforcementSnapshot() });
  assert.equal((await lesson.loadReinforcementResult(R)).testTitle, "Закрепление", "занятия, сохранённые раньше, не теряются");
  assert.deepEqual(await lesson.saveReinforcementResult(R, reinforcementSnapshot()), { saved: false, reason: "exists" });
});

test("автосохранение истории включает результат закрепления (иначе неизменяемая история его потеряла бы)", async () => {
  const p = reinforcePlan();
  const run = { ...newRun(p, { id: R, nowMs: 1 }), planId: "P9", stage: "report", reinforcementStarted: 5, reinforcementSaved: true,
    done: { material: 1, entry_test: 1, battle: 1, practical: 1, reinforcement: 1 } };
  store.set(`rooms/${R}`, { code: R, hostId: "captain1", orgId: "o1", lesson: run });
  store.set(`roomHistory/${R}`, { code: R, testTitle: "Входной", participants: [{ uid: "u1", name: "Иван" }], studentsDetail: [{ uid: "u1", name: "Иван", status: "graded", correctCount: 7, total: 10, answered: 10 }] });
  store.set(`testKeys/lessonreinf__${R}`, { kind: "reinforcementResult", code: R, orgId: "o1", authorId: "captain1", snapshot: reinforcementSnapshot() });
  const res = await lesson.ensureLessonHistorySaved({ code: R });
  assert.equal(res.saved, true);
  const report = store.get(`lessonHistory/${R}`).report;
  assert.equal(report.summary.reinforcement.available, true, "закрепление есть в итогах");
  assert.equal(report.summary.reinforcement.participants, 1);
  const person = report.people.find((x) => x.uid === "u1");
  assert.equal(person.reinforcement.available, true);
  assert.equal(person.reinforcement.percent, 90);
  assert.ok(!report.notes.some((n) => /Закрепление не проведено/.test(n)), "нет ложной пометки «закрепление не проведено»");
});
