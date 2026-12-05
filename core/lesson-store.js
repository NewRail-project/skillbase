// core/lesson-store.js — Firestore-слой занятия: план, ход, история.
//
// Где что лежит (новых коллекций для плана и хода нет):
//   · ПЛАН (с ключами практики) — testKeys/lesson__{id}: тот же закрытый
//     документ только для сотрудников организации, что и наборы Battle
//     (testKeys/{testId}__battle). Студент и гость его не читают: id документа
//     не совпадает с id теста, правило чтения для студента падает на get().
//   · ХОД занятия — поле `lesson` входной комнаты rooms/{код} (ведущий уже
//     вправе менять свой документ комнаты; участники его читают).
//   · ИСТОРИЯ — lessonHistory/{код входной комнаты}: неизменяемый снимок
//     отчёта (rules: только create; читают ведущий и админ организации).
// Переходы между этапами идут в транзакции с проверкой текущего этапа:
// двойной клик или две вкладки не продвинут занятие дважды.
import {
  db, doc, getDoc, getDocs, setDoc, deleteDoc, updateDoc, collection, query, where,
  runTransaction, serverTimestamp, onSnapshot, writeBatch
} from "../shared/firebase.js";
import { State, isStaff } from "./auth.js";
import { createRoom, getRoom, getRoomHistory } from "./rooms.js";
import { normalizeRoomCode } from "./rooms-logic.js";
import {
  normalizePlan, validatePlan, newRun, advance, skipStage, canAdvance, planOfRun, encodePlan,
  reportPlanOfRun
} from "./lesson-plan.js";
import { splitForStorage } from "./test-storage.js";
import { encodeRows, decodeRows, encodeTask, decodeTask } from "./practical.js";
import { emptyTest } from "./test-schema.js";
import { loadPracticalSnapshot, loadConfirmedResult } from "./practical-store.js";
import { buildLessonReport, practicalForReport, cleanDecisions } from "./lesson-report.js";

export const planDocId = (id) => `lesson__${id}`;

function requireOnline(message) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new Error(message || "Нет подключения к интернету.");
}
function fail(message, code = "lesson") { const e = new Error(message); e.code = code; return e; }

// Понятный текст вместо кода Firebase.
export function lessonErrorText(error) {
  if (error?.code === "permission-denied") return "Нет прав на это действие. Проверьте, что вы вошли как преподаватель этой организации.";
  if (error?.code === "unavailable") return "Нет связи с сервером. Повторите, когда появится интернет.";
  return error?.message || "Не удалось выполнить действие.";
}

// ---------- План ----------

export async function listLessonPlans() {
  if (!isStaff()) return [];
  const orgId = State?.profile?.orgId;
  const uid = State?.user?.uid;
  if (!orgId || !uid) return [];
  // Сценарий — общий для сотрудников организации, а не личный: фильтр только
  // по orgId (правила testKeys: чтение — isStaffOf(orgId)). Старые документы
  // с authorId/ownerId/creatorId остаются видимыми — привязка к автору при
  // чтении не проверяется.
  const snap = await getDocs(query(collection(db, "testKeys"),
    where("kind", "==", "lessonPlan"), where("orgId", "==", orgId)));
  return snap.docs.map(d => ({ id: d.data().lessonId || d.id.replace(/^lesson__/, ""), plan: normalizePlan(d.data().plan), updatedAt: d.data().updatedAt || null }))
    .sort((a, b) => String(a.plan.topic).localeCompare(String(b.plan.topic), "ru"));
}

export async function loadLessonPlan(id) {
  if (!id || !isStaff()) return null;
  const snap = await getDoc(doc(db, "testKeys", planDocId(id)));
  return snap.exists() ? normalizePlan(snap.data().plan) : null;
}

export async function saveLessonPlan(id, rawPlan) {
  requireOnline("Нет подключения к интернету. План не сохранён.");
  const plan = normalizePlan(rawPlan);
  const errors = validatePlan(plan);
  if (errors.length) { const e = fail(errors[0], "validation"); e.errors = errors; throw e; }
  const uid = State?.user?.uid;
  if (!uid) throw fail("Нужно войти в аккаунт.");
  const lessonId = id || `L${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await setDoc(doc(db, "testKeys", planDocId(lessonId)), {
    kind: "lessonPlan", lessonId, orgId: State?.profile?.orgId, authorId: uid,
    plan: encodePlan(plan), updatedAt: serverTimestamp()
  });
  return lessonId;
}

export async function deleteLessonPlan(id) {
  requireOnline();
  await deleteDoc(doc(db, "testKeys", planDocId(id)));
}

// ---------- Запуск занятия ----------

// Создаёт входную комнату с ходом занятия. test — опубликованный входной тест
// (его загружает страница существующим загрузчиком тестов).
export async function startLesson({ planId, plan, test, profile }) {
  const p = normalizePlan(plan);
  const errors = validatePlan(p);
  if (errors.length) { const e = fail(errors[0], "validation"); e.errors = errors; throw e; }
  const run = { ...newRun(p, { nowMs: Date.now() }), planId };
  const code = await createRoom({
    test, profile,
    allowObservers: true,
    battleEnabled: p.stages.battle === true,
    // Те же параметры Battle, что на экране запуска Live: набор вопросов, число
    // вопросов и время. createRoom очищает значения; панель подготовки Battle в
    // комнате по-прежнему позволяет их изменить. Банки ничьих берутся из теста
    // комнаты (room.js: loadBattleSet) — они работают так же, как в обычной Live.
    battleSettings: p.stages.battle === true ? p.battle : null,
    lesson: run
  });
  return code;
}

// ---------- Ход занятия ----------

// Лёгкая подписка на документ комнаты (без игроков и ответов): нужна панели
// занятия, чтобы знать состояние итоговой комнаты (liveState).
export function subscribeRoomState(code, onData, onError) {
  return onSnapshot(doc(db, "rooms", normalizeRoomCode(code)),
    (snap) => onData && onData(snap.exists() ? snap.data() : null),
    (error) => onError && onError(error));
}

const roomRef = (code) => doc(db, "rooms", normalizeRoomCode(code));

export async function readLessonRun(code) {
  const snap = await getDoc(roomRef(code));
  return snap.exists() ? (snap.data().lesson || null) : null;
}

// Один шаг вперёд. expectedStage — этап, который ведущий видел на экране:
// если за это время он изменился (двойной клик, вторая вкладка), шаг не делается.
async function transitionRun(code, expectedStage, compute) {
  requireOnline("Нет подключения к интернету. Переход не выполнен.");
  const ref = roomRef(code);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw fail("Комната не найдена.");
    const run = snap.data().lesson;
    if (!run) throw fail("Это не комната занятия.");
    if (run.stage !== expectedStage) throw fail("Этап уже изменился. Обновите экран.", "stale");
    const next = compute(run);
    tx.update(ref, { lesson: next, updatedAt: serverTimestamp() });
    return next;
  });
}

// ctx — факты ведущего (entryCompleted, battleFinished, practicalConfirmed, finalCompleted).
export const advanceLesson = (code, expectedStage, ctx = {}) =>
  transitionRun(code, expectedStage, (run) => advance(run, planOfRun(run), ctx, Date.now()));

export const skipLessonStage = (code, expectedStage, reason = "") =>
  transitionRun(code, expectedStage, (run) => skipStage(run, planOfRun(run), { nowMs: Date.now(), reason }));

export { canAdvance };

// ---------- вспомогательная функция прикрепления комнаты этапа ----------
async function attachStageRoom(entryCode, field, { test, profile, lesson }) {
  const entry = normalizeRoomCode(entryCode);
  const current = await readLessonRun(entry);
  if (!current) throw fail("Это не комната занятия.");
  if (current[field]) return current[field];
  const roomLesson = { ...lesson };
  if (!roomLesson.topic) roomLesson.topic = current.topic || "";
  const code = await createRoom({
    test, profile, allowObservers: true,
    lesson: { ...roomLesson, parentCode: entry }
  });
  try {
    const ref = roomRef(entry);
    const winner = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const run = snap.data()?.lesson;
      if (!run) throw fail("Это не комната занятия.");
      if (run[field]) return run[field]; // кто-то успел раньше
      tx.update(ref, { lesson: { ...run, [field]: code }, updatedAt: serverTimestamp() });
      return code;
    });
    if (winner !== code) { try { await deleteDoc(roomRef(code)); } catch { /* лишняя комната останется закрытой */ } }
    return winner;
  } catch (error) {
    try { await deleteDoc(roomRef(code)); } catch { /* ignore */ }
    throw error;
  }
}

// Итоговый тест: ведущий создаёт вторую Live-комнату и записывает её код во
// входную комнату — участники увидят ссылку. Защита от дубля: если код уже
// записан (двойной клик, вторая вкладка), новая комната удаляется.
export async function startFinalRoom({ entryCode, test, profile }) {
  return await attachStageRoom(entryCode, "finalRoomCode", {
    test, profile,
    lesson: { kind: "final" }
  });
}

// Материализация вопросов закрепления в опубликованный тест.
export const reinforcementTestDocId = (lessonId) => "reinforce__" + String(lessonId || "").replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);

async function materializeReinforcementTest({ plan, lessonId, entry }) {
  const questions = plan.reinforcement?.questions || [];
  if (!questions.length) throw fail("В сценарии нет вопросов закрепления.", "validation");
  const testId = reinforcementTestDocId(lessonId || entry);
  const { publicTest, keys } = splitForStorage({ id: testId, title: plan.topic ? "Закрепление: " + plan.topic : "Закрепление материала", description: "Вопросы закрепления из сценария занятия. Редактируются в сценарии.", questions, settings: emptyTest().settings, mode: "self" });
  const uid = State?.user?.uid;
  if (!uid) throw fail("Нужно войти в аккаунт.");
  const testRef = doc(db, "tests", testId);
  const existing = await getDoc(testRef);
  if (!existing.exists()) {
    await setDoc(testRef, { ...publicTest, id: testId, authorId: uid, orgId: State?.profile?.orgId, status: "draft", version: 1, createdAt: serverTimestamp(), publishedAt: null, updatedAt: serverTimestamp() });
  }
  await updateDoc(testRef, { ...publicTest, status: "published", updatedAt: serverTimestamp() });
  // Ключи
  const keysRef = doc(db, "testKeys", testId);
  const keysSnap = await getDoc(keysRef);
  if (!keysSnap.exists()) {
    await setDoc(keysRef, { authorId: uid, orgId: State?.profile?.orgId, items: keys, version: 1, updatedAt: serverTimestamp() });
  } else {
    await setDoc(keysRef, { items: keys, updatedAt: serverTimestamp() }, { merge: true });
  }
  return { ...publicTest, id: testId, status: "published" };
}

// Очистка прошлой попытки перед новым тестом в этой же комнате: ответы всех
// игроков удаляются, таблица баллов обнуляется. Чтения идут параллельно, записи —
// пакетами (до 400 операций): раньше сотни операций шли по одной, и при слабой
// сети запуск закрепления занимал минуты. Пакет атомарен, повтор после сбоя
// безопасен (удалённое повторно не удаляется, обнулённое остаётся нулём).
const CLEAR_BATCH = 400;
async function clearPreviousAttempt(entry) {
  const playersSnap = await getDocs(query(collection(db, "rooms", entry, "players")));
  const perPlayer = await Promise.all(playersSnap.docs.map(async (player) => {
    const ansSnap = await getDocs(query(collection(db, "rooms", entry, "players", player.id, "answers")));
    return ansSnap.docs.map((ans) => doc(db, "rooms", entry, "players", player.id, "answers", ans.id));
  }));
  const scoresSnap = await getDocs(query(collection(db, "rooms", entry, "scores")));
  const ops = [
    ...perPlayer.flat().map((ref) => ({ kind: "delete", ref })),
    ...scoresSnap.docs.map((s) => ({
      kind: "update", ref: doc(db, "rooms", entry, "scores", s.id),
      data: { uid: s.id, name: s.data()?.name || "", score: 0, max: 0, correctCount: 0, streak: 0, bestStreak: 0, trail: "", updatedAt: serverTimestamp() }
    }))
  ];
  for (let i = 0; i < ops.length; i += CLEAR_BATCH) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + CLEAR_BATCH)) {
      if (op.kind === "delete") batch.delete(op.ref); else batch.update(op.ref, op.data);
    }
    await batch.commit();
  }
}

// Закрепление проходит в ТОЙ ЖЕ комнате занятия (входной): тест
// материализуется как обычный опубликованный тест tests/reinforce__{lessonId}
// и вешается на документ комнаты, Live-состояние сбрасывается. Новая комната
// не создаётся: roomHistory входного теста уже создан и неизменяем, а
// раскрытия вопросов rules-ом переписать нельзя — поэтому новая попытка
// пишет раскрытия под новым id с префиксом revealNs.
export async function startReinforcementRoom({ entryCode, plan, lessonId, profile }) {
  requireOnline("Нет подключения к интернету. Закрепление не запущено.");
  const p = normalizePlan(plan);
  if (p.stages.reinforcement !== true) throw fail("В сценарии не включён этап «Закрепление материала».", "validation");
  const entry = normalizeRoomCode(entryCode);
  if (!entry) throw fail("Некорректный код комнаты.");
  const current = await readLessonRun(entry);
  if (!current) throw fail("Это не комната занятия.");
  // Старый поток с отдельной комнатой закрепления не трогаем.
  if (current.reinforcementRoomCode || current.reinforcementStarted) return entry;
  // Результаты входного теста должны успеть дойти в roomHistory, иначе
  // повторный запуск закрепления в этой же комнате затер бы историю.
  if (current.done?.entry_test && !current.skipped?.entry_test) {
    const hist = await getRoomHistory(entry).catch(() => null);
    if (!hist) throw fail("Результаты входного теста ещё не сохранены: подождите немного и повторите (нужен интернет).", "history");
  }
  const test = await materializeReinforcementTest({ plan: p, lessonId, entry });
  // Очистка прошлой попытки идемпотентна и идёт ДО записи в комнату,
  // чтобы сбой после этого не оставил старые ответы в новом тесте.
  // Ответы удаляет хост (правила: players/{pid}/answers — update, delete
  // только isRoomHost); scores правилами удалить нельзя — обнуляем.
  await clearPreviousAttempt(entry);
  const ref = roomRef(entry);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw fail("Комната не найдена.");
    const run = snap.data().lesson;
    if (!run) throw fail("Это не комната занятия.");
    if (run.reinforcementStarted || run.reinforcementRoomCode) return entry; // кто-то успел
    tx.update(ref, {
      test, testId: test.id, testTitle: test.title || "", questionCount: test.questions.length,
      // Сброс Live: новая попытка стартует с чистого листа.
      liveState: "waiting", phase: "idle", currentQuestion: -1, currentQuestionId: "",
      qStartedAt: null, qStarts: {}, autoStartedAt: null, autoEndedAt: null,
      // Префикс id документов раскрытий (rules: для reveals только create).
      revealNs: "r" + Date.now().toString(36),
      lesson: { ...run, reinforcementStarted: Date.now() },
      updatedAt: serverTimestamp()
    });
    return entry;
  });
}

// Снимок результата этапа закрепления — отдельно от roomHistory входного
// теста (тот документ уже создан и неизменяем). Результаты (имена и ответы
// студентов) хранятся в закрытом документе testKeys/lessonreinf__КОД: читают
// только сотрудники организации. В документе комнаты их держать нельзя —
// комнату читает любой вошедший пользователь и гость, а доступ к ответам студентов
// есть только у ведущего и администратора. В комнате остаётся только отметка
// reinforcementSaved. Идемпотентно: повторное сохранение — no-op.
export const reinforcementDocId = (code) => `lessonreinf__${normalizeRoomCode(code) || String(code)}`;

export async function saveReinforcementResult(code, snapshot) {
  const entry = normalizeRoomCode(code);
  if (!entry) throw fail("Некорректный код комнаты.");
  const uid = State?.user?.uid;
  const orgId = State?.profile?.orgId;
  if (!uid || !orgId) throw fail("Профиль организации не загружен.");
  const ref = roomRef(entry);
  const keysRef = doc(db, "testKeys", reinforcementDocId(entry));
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists() || !snap.data()?.lesson) throw fail("Это не комната занятия.");
    const run = snap.data().lesson;
    if (!run.reinforcementStarted) return { saved: false, reason: "not-started" };
    if (run.reinforcementSaved || run.reinforcementResult) return { saved: false, reason: "exists" };
    tx.set(keysRef, {
      kind: "reinforcementResult", code: entry, orgId, authorId: uid,
      snapshot: JSON.parse(JSON.stringify(snapshot)), savedAt: serverTimestamp()
    });
    tx.update(ref, { lesson: { ...run, reinforcementSaved: true }, updatedAt: serverTimestamp() });
    return { saved: true };
  });
}

// Результат закрепления для отчёта. Старые занятия хранили его прямо в комнате
// (lesson.reinforcementResult) — они читаются как раньше. Нет данных — null.
export async function loadReinforcementResult(code) {
  const entry = normalizeRoomCode(code);
  if (!entry) return null;
  const room = await getRoom(entry).catch(() => null);
  const run = room?.lesson;
  if (!run?.reinforcementStarted) return null;
  if (run.reinforcementResult) return run.reinforcementResult;
  try {
    const snap = await getDoc(doc(db, "testKeys", reinforcementDocId(entry)));
    return snap.exists() ? (snap.data().snapshot || null) : null;
  } catch (err) {
    console.warn("Результат закрепления не прочитан:", err?.code || err?.message || err);
    return null;
  }
}

// ---------- История занятий ----------

// Кодирование отчёта для Firestore: строки практики (practical.teams.{a,b}.rows)
// и, если есть, задачи (practical.tasks.{a,b}.rows) кодируются через encodeRows / encodeTask.
const encodeReport = (report) => {
  if (!report || typeof report !== "object") return report;
  const practical = report.practical ? {
    ...report.practical,
    ...(report.practical.teams ? {
      teams: {
        ...(report.practical.teams.a ? { a: { ...report.practical.teams.a, rows: encodeRows(report.practical.teams.a.rows) } } : {}),
        ...(report.practical.teams.b ? { b: { ...report.practical.teams.b, rows: encodeRows(report.practical.teams.b.rows) } } : {})
      }
    } : {}),
    ...(report.practical.tasks ? {
      tasks: {
        a: encodeTask(report.practical.tasks.a),
        b: encodeTask(report.practical.tasks.b)
      }
    } : {})
  } : null;

  return {
    ...report,
    ...(practical ? { practical } : {})
  };
};

// Декодирование отчёта из Firestore: строки практики и задачи декодируются через decodeRows/decodeTask.
const decodeReport = (report) => {
  if (!report || typeof report !== "object") return report;
  const practical = report.practical ? {
    ...report.practical,
    ...(report.practical.teams ? {
      teams: {
        ...(report.practical.teams.a ? { a: { ...report.practical.teams.a, rows: decodeRows(report.practical.teams.a.rows) } } : {}),
        ...(report.practical.teams.b ? { b: { ...report.practical.teams.b, rows: decodeRows(report.practical.teams.b.rows) } } : {})
      }
    } : {}),
    ...(report.practical.tasks ? {
      tasks: {
        a: decodeTask(report.practical.tasks.a),
        b: decodeTask(report.practical.tasks.b)
      }
    } : {})
  } : null;

  return {
    ...report,
    ...(practical ? { practical } : {})
  };
};

const histRef = (code) => doc(db, "lessonHistory", normalizeRoomCode(code));

export async function saveLessonHistory({ code, report, finalCode = "" }) {
  requireOnline("Нет подключения к интернету. Занятие не сохранено в историю.");
  const roomCode = normalizeRoomCode(code);
  // Некорректный код: doc(db, "lessonHistory", null) бросил бы сырую ошибку
  // SDK. Кидаем внятное исключение — страница отчёта покажет его текстом.
  if (!roomCode) throw new Error("Некорректный код занятия.");
  const uid = State?.user?.uid;
  // Предварительная проверка существования — дедуп, а не источник истины:
  // она не должна блокировать запись. Правила читают отсутствующий документ
  // (resource == null), но если чтение всё равно упало (сеть, старые правила),
  // результат решает сервер на setDoc ниже: либо документ создаётся, либо
  // запись отклоняется и обработка гонки ниже вернёт «exists».
  // Молча считать «сохранено» при ошибке чтения нельзя.
  try {
    const existing = await getDoc(histRef(roomCode));
    if (existing.exists()) return { saved: false, reason: "exists" };
  } catch (err) {
    console.warn("История занятия: проверка существования не выполнена:", err?.code || err?.message || err);
  }
  // Организация и ведущий берутся из КОМНАТЫ, а не только из профиля того, кто
  // нажал «сохранить»: история принадлежит ведущему комнаты (правило lessonHistory
  // требует hostId == auth.uid и orgId == своя организация). Администратор или
  // другая вкладка другого пользователя получают понятный отказ, а не чужую запись.
  const room = await getRoom(roomCode).catch(() => null);
  const myOrg = State?.profile?.orgId;
  const orgId = room?.orgId || myOrg;
  if (myOrg && orgId !== myOrg) return { saved: false, reason: "other-org" };
  if (room?.hostId && uid && room.hostId !== uid) return { saved: false, reason: "not-host" };
  const snapshot = JSON.parse(JSON.stringify(report)); // чистая копия без undefined
  const encodedSnapshot = encodeReport(snapshot);
  try {
    await setDoc(histRef(roomCode), {
      key: roomCode, code: roomCode, version: 1,
      orgId, hostId: uid, hostName: report?.lesson?.hostName || "",
      topic: report?.lesson?.topic || "", subjectName: report?.lesson?.subjectName || "",
      createdAtMs: report?.lesson?.dateMs ?? null, finishedAtMs: Date.now(),
      finalCode, report: encodedSnapshot, savedAt: serverTimestamp()
    });
  } catch (err) {
    if (err?.code === "permission-denied") {
      const again = await getDoc(histRef(roomCode)).catch(() => null);
      if (again?.exists()) return { saved: false, reason: "exists" };
    }
    throw err;
  }
  return { saved: true };
}

/**
 * Идемпотентное автосохранение отчёта занятия.
 */
export async function ensureLessonHistorySaved({ code }) {
  const roomCode = normalizeRoomCode(code);
  if (!roomCode) return { saved: false, reason: "no-code" };

  // Быстрая проверка: уже сохранено — выходим без сборки (дешёвый дедуп).
  const existing = await getDoc(histRef(roomCode)).catch(() => null);
  if (existing?.exists()) return { saved: false, reason: "exists" };

  const room = await getRoom(roomCode).catch(() => null);
  const run = room?.lesson;
  if (!run) return { saved: false, reason: "not-lesson" };
  if (run.stage !== "report") return { saved: false, reason: "not-finished" };

  // Сборка отчёта из тех же источников, что страница отчёта:
  const plan = reportPlanOfRun(run);
  const [entry, final, snapshot, confirmed, reinforcement] = await Promise.all([
    getRoomHistory(roomCode).catch(() => null),
    run.finalRoomCode ? getRoomHistory(run.finalRoomCode).catch(() => null) : Promise.resolve(null),
    loadPracticalSnapshot(roomCode).catch(() => ({})),
    loadConfirmedResult(roomCode).catch(() => null),
    // Закрепление: тот же источник, что у страницы отчёта. Без него автосохранённая
    // (неизменяемая) история теряла бы результаты закрепляющего теста.
    run.reinforcementRoomCode && run.reinforcementRoomCode !== roomCode
      ? getRoomHistory(run.reinforcementRoomCode).catch(() => null)
      : (run.reinforcementStarted ? loadReinforcementResult(roomCode) : Promise.resolve(null))
  ]);

  if (!entry) return { saved: false, reason: "no-entry-history" };

  const practical = practicalForReport({ snapshot, confirmed });
  const report = buildLessonReport({
    plan, run, hostName: room.hostName || "", dateMs: run.startedAt || null,
    // Ручные решения преподавателя (итоговые оценки), сохранённые в комнате на странице
    // отчёта: автосохранение не должно записать в неизменяемую историю пустые решения.
    entry, final, battle: entry.battle || null, practical, reinforcement, decisions: await readLessonDecisions(roomCode)
  });

  return await saveLessonHistory({ code: roomCode, report, finalCode: run.finalRoomCode || "" });
}

// Ручные решения преподавателя по оценкам (uid → { grade, reason }) хранятся,
// пока отчёт не сохранён в историю (она неизменяема). Документ лежит в testKeys
// под id «lessondec__КОД»: читают и пишут только сотрудники организации, а
// студент и гость — нет (id не совпадает ни с одним тестом, правило проверяет
// get(tests/id)). В документе комнаты оценки хранить нельзя: комната читается
// любым вошедшим пользователем и гостем.
export const decisionsDocId = (code) => `lessondec__${normalizeRoomCode(code) || String(code)}`;

export async function saveLessonDecisions(code, decisions) {
  requireOnline("Нет подключения к интернету. Решения не сохранены.");
  const uid = State?.user?.uid;
  const orgId = State?.profile?.orgId;
  if (!uid || !orgId) throw new Error("Нужно войти в аккаунт.");
  await setDoc(doc(db, "testKeys", decisionsDocId(code)), {
    kind: "lessonDecisions", code: normalizeRoomCode(code) || String(code),
    orgId, authorId: uid, decisions: cleanDecisions(decisions), updatedAt: serverTimestamp()
  });
}

// Прочитанное повреждённое или недоступное — пустые решения, а не ошибка.
export async function readLessonDecisions(code) {
  try {
    const snap = await getDoc(doc(db, "testKeys", decisionsDocId(code)));
    return snap.exists() ? cleanDecisions(snap.data().decisions) : {};
  } catch (err) {
    console.warn("Решения преподавателя не прочитаны:", err?.code || err?.message || err);
    return {};
  }
}

export async function loadLessonHistory(code) {
  const roomCode = normalizeRoomCode(code);
  // Некорректный код — читать нечего: документа с таким id не существует,
  // null означает «не сохранено», а не «нет прав».
  if (!roomCode) return null;
  try {
    const snap = await getDoc(histRef(roomCode));
    if (!snap.exists()) return null;
    const data = snap.data();
    if (data && data.report) {
      data.report = decodeReport(data.report);
    }
    return data;
  } catch (err) {
    // getDoc на отсутствующий документ исключение НЕ бросает: он возвращает
    // exists() === false. Здесь попадают только реальные ошибки — сети или
    // прав: молча вернуть null нельзя, страница решила бы, что занятие не
    // сохранено, и предложила бы сохранить уже сохранённый снимок заново.
    console.error("История занятия не прочитана:", err?.code || err?.message || err);
    throw err;
  }
}

export async function listLessonHistory() {
  if (!isStaff()) return [];
  const orgId = State?.profile?.orgId;
  const uid = State?.user?.uid;
  if (!orgId) return [];
  const base = collection(db, "lessonHistory");
  const q = State?.profile?.role === "admin"
    ? query(base, where("orgId", "==", orgId))
    : query(base, where("orgId", "==", orgId), where("hostId", "==", uid));
  const snap = await getDocs(q);
  return snap.docs.map(d => d.data());
}

// Строка списка: безопасно для записей любой версии.
export function lessonHistoryRow(doc) {
  const r = doc?.report || {};
  return {
    code: doc?.code || "", topic: doc?.topic || r.lesson?.topic || "Занятие",
    subjectName: doc?.subjectName || "", dateMs: doc?.createdAtMs ?? doc?.finishedAtMs ?? null,
    participants: r.participants ?? 0,
    battle: r.summary?.battle?.available ? { winner: r.summary.battle.winner ?? null, tie: Boolean(r.summary.battle.tie) } : null,
    practical: r.summary?.practical?.available ? { winner: r.summary.practical.winner ?? null, tie: Boolean(r.summary.practical.tie) } : null,
    completion: r.completion?.percent ?? null
  };
}

export const sortLessonHistory = (rows) => [...rows].sort((a, b) => (b.dateMs ?? 0) - (a.dateMs ?? 0) || String(a.code).localeCompare(String(b.code)));
