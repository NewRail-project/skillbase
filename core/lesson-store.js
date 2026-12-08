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
  runTransaction, serverTimestamp, onSnapshot
} from "../shared/firebase.js";
import { State, isStaff } from "./auth.js";
import { createRoom, getRoom, getRoomHistory } from "./rooms.js";
import { normalizeRoomCode, buildReveal } from "./rooms-logic.js";
import {
  normalizePlan, validatePlan, newRun, advance, skipStage, canAdvance, planOfRun, encodePlan,
  reportPlanOfRun
} from "./lesson-plan.js";
import { splitForStorage } from "./test-storage.js";
import { teamsFromBattleFields } from "./reinforcement-teams.js";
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

// Потеря резерва при подготовке — НЕ сбой, а сигнал «владение ушло другому
// вызову». startReinforcementRoom ловит его и безопасно выходит с кодом
// комнаты, не меняя документы нового владельца и не снимая его резерв —
// так потеря владения не спутывается с настоящим сбоем (ошибка сети,
// прав), который обязан снять резерв и проброситься наружу.
class PrepOwnershipLost extends Error {
  constructor() {
    super("Подготовкой закрепления владеет другой вызов.");
    this.code = "prep-lost";
  }
}

// Fencing внутри транзакции: проверка reinforcementPrep.opId выполняется
// читком документа комнаты ВНУТРИ транзакции и только ПОСЛЕ всех чтений
// данных, непосредственно перед записями. В настоящей Firestore коммит
// транзакции конфликтует, если прочитанный документ изменился, — транзакция
// перечитывается и проверка уже видит чужой opId (или новый запуск), после
// чего записи не выполняются. Отдельная проверка перед setDoc()/writeBatch()
// такой гарантии не даёт: между ней и записью владение могло уйти.
// opId не передан (внешний вызов saveReinforcementTeams) — проверка
// пропускается, контракт для остальных вызывающих участков не меняется.
async function assertPrepOwner(tx, ref, opId) {
  if (!opId) return;
  const snap = await tx.get(ref);
  const run = snap.data()?.lesson;
  if (!run || run.reinforcementStarted || run.reinforcementRoomCode || run.reinforcementPrep?.opId !== opId) {
    throw new PrepOwnershipLost();
  }
}

async function materializeReinforcementTest({ plan, lessonId, entry, opId }) {
  const questions = plan.reinforcement?.questions || [];
  if (!questions.length) throw fail("В сценарии нет вопросов закрепления.", "validation");
  const testId = reinforcementTestDocId(lessonId || entry);
  const { publicTest, keys } = splitForStorage({ id: testId, title: plan.topic ? "Закрепление: " + plan.topic : "Закрепление материала", description: "Вопросы закрепления из сценария занятия. Редактируются в сценарии.", questions, settings: emptyTest().settings, mode: "self" });
  const uid = State?.user?.uid;
  if (!uid) throw fail("Нужно войти в аккаунт.");
  const ref = roomRef(entry);
  const testRef = doc(db, "tests", testId);
  const keysRef = doc(db, "testKeys", testId);
  // Публикация теста и его ключей — одна транзакция: проверка владельца
  // (opId) и обе записи атомарны, окна для гонки между ними нет. Итоговый
  // документ совпадает с прежним порядком draft → published.
  return runTransaction(db, async (tx) => {
    // Все чтения — до записей (правило Firestore-транзакций).
    const existing = await tx.get(testRef);
    const keysSnap = await tx.get(keysRef);
    // Последнее чтение — проверка резерва: при потере владения записи не
    // выполняются, а вызов завершается как «владелец другой».
    await assertPrepOwner(tx, ref, opId);
    if (!existing.exists()) {
      tx.set(testRef, { ...publicTest, id: testId, authorId: uid, orgId: State?.profile?.orgId, status: "published", version: 1, createdAt: serverTimestamp(), publishedAt: null, updatedAt: serverTimestamp() });
    } else {
      tx.update(testRef, { ...publicTest, status: "published", updatedAt: serverTimestamp() });
    }
    if (!keysSnap.exists()) {
      tx.set(keysRef, { authorId: uid, orgId: State?.profile?.orgId, items: keys, version: 1, updatedAt: serverTimestamp() });
    } else {
      tx.set(keysRef, { items: keys, updatedAt: serverTimestamp() }, { merge: true });
    }
    return { ...publicTest, id: testId, status: "published" };
  });
}

// Материализация вопросов закрепления в раздельном формате (по командам).
// Вопросы команды A и команды B хранятся отдельно — публичный документ tests/ не создается,
// ключи пишутся в закрытый testKeys/{testId} с полiem teamSets.
async function materializeReinforcementBlitz({ plan, lessonId, entry, opId }) {
  const teamQuestions = plan.reinforcement?.teamQuestions || { a: [], b: [] };
  const questionsA = teamQuestions.a || [];
  const questionsB = teamQuestions.b || [];
  // Требуем непустые и РАВНОЙ длины наборов
  if (questionsA.length === 0 || questionsB.length === 0) throw fail("Для формата separate нужны вопросы закрепления у обеих команд.", "validation");
  if (questionsA.length !== questionsB.length) throw fail("Для формата separate длины наборов команд должны быть одинаковыми (а=" + questionsA.length + ", b=" + questionsB.length + ").", "validation");
  const testId = reinforcementTestDocId(lessonId || entry);
  const title = plan.topic ? "Закрепление: " + plan.topic : "Закрепление материала";
  const description = "Вопросы закрепления из сценария занятия. Редактируются в сценарии.";
  const emptySettings = emptyTest().settings;
  const { publicTest: publicA, keys: keysA } = splitForStorage({ id: testId, title: title + " (команда A)", description: description, questions: questionsA, settings: emptySettings, mode: "self" });
  const { publicTest: publicB, keys: keysB } = splitForStorage({ id: testId, title: title + " (команда B)", description: description, questions: questionsB, settings: emptySettings, mode: "self" });
  // НЕ создавать и НЕ обновлять публичный документ tests/{testId}
  // Ключи ответов и документы blitz/{a|b} пишутся одной транзакцией с
  // проверкой владельца (opId): либо всё вместе, либо ничего.
  const ref = roomRef(entry);
  const keysRef = doc(db, "testKeys", testId);
  const n = questionsA.length;
  const blitzA = doc(db, "rooms", entry, "blitz", "a");
  const blitzB = doc(db, "rooms", entry, "blitz", "b");
  return runTransaction(db, async (tx) => {
    // Чтения — до записей: документ ключей (merge) и комната (fencing).
    await tx.get(keysRef);
    await assertPrepOwner(tx, ref, opId);
    tx.set(keysRef, { authorId: State?.user?.uid, orgId: State?.profile?.orgId, teamSets: { a: keysA, b: keysB }, version: 1, updatedAt: serverTimestamp() }, { merge: true });
    // Документы rooms/{entry}/blitz/{a|b}: поля format:"separate",
    // questions: publicTest.questions, reveals:{}, questionCount:n.
    tx.set(blitzA, {
      teamId: "a", format: "separate", questions: publicA.questions, reveals: {}, questionCount: n,
      updatedAt: serverTimestamp()
    });
    tx.set(blitzB, {
      teamId: "b", format: "separate", questions: publicB.questions, reveals: {}, questionCount: n,
      updatedAt: serverTimestamp()
    });
    return { id: testId, questionCount: n, questionsByTeam: { a: publicA.questions, b: publicB.questions } };
  });
}

// Очистка прошлой попытки перед новым тестом в этой же комнате: ответы всех
// игроков удаляются, таблица баллов обнуляется. Чтения идут параллельно, записи —
// пакетами (до 400 операций): раньше сотни операций шли по одной, и при слабой
// сети запуск закрепления занимал минуты. Пакет атомарен, повтор после сбоя
// безопасен (удалённое повторно не удаляется, обнулённое остаётся нулём).
const CLEAR_BATCH = 400;
async function clearPreviousAttempt(entry, opId) {
  const ref = roomRef(entry);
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
    const slice = ops.slice(i, i + CLEAR_BATCH);
    // Каждый пакет — отдельная транзакция: сначала чтение комнаты и
    // проверка opId, затем операции пакета. При потере резерва транзакция
    // бросает PrepOwnershipLost — цикл прерывается немедленно, следующие
    // пакеты не выполняются, а ответы, созданные новым владельцем после
    // своего запуска, в список уже не попали.
    await runTransaction(db, async (tx) => {
      await assertPrepOwner(tx, ref, opId);
      for (const op of slice) {
        if (op.kind === "delete") tx.delete(op.ref); else tx.update(op.ref, op.data);
      }
    });
  }
}

// Закрепление проходит в ТОЙ ЖЕ комнате занятия (входной): тест
// материализуется как обычный опубликованный тест tests/reinforce__{lessonId}
// и вешается на документ комнаты, Live-состояние сбрасывается. Новая комната
// не создаётся: roomHistory входного теста уже создан и неизменяем, а
// раскрытия вопросов rules-ом переписать нельзя — поэтому новая попытка
// пишет раскрытия под новым id с префиксом revealNs.

// Конкурентный запуск: подготовка (запись reinfTeamId, материализация
// вопросов, очистка прошлой попытки) — разрушающие операции, и право на них
// резервируется атомарно в транзакции ДО первой из них. Резерв живёт в
// lesson.reinforcementPrep { opId, startedAt }; параллельный вызов видит
// свежий чужой резерв (или уже установленный reinforcementStarted) и выходит
// с кодом комнаты, ничего не очищая и не создавая — как раньше при
// «кто-то успел» в финальной транзакции.
// Дальше резерв охраняется fencing-ом (см. assertPrepOwner): проверка opId
// и сама запись выполняются в одной транзакции, поэтому между ней и записью
// нет окна, в котором старый владелец успел бы переписать документы нового.
// Если подготовка шла дольше PREP_TTL_MS и резерв перехвачен, старый вызов
// получает PrepOwnershipLost и выходит с кодом комнаты, ничего не записав.
// Восстановление: при ошибке подготовки резерв снимается в catch; если
// приложение закрылось посередине — резерв устаревает через PREP_TTL_MS, и
// следующий вызов перехватывает его (вечной блокировки нет). Старые комнаты
// без поля резерва не имеют — проверка читает его как отсутствующее.
const PREP_TTL_MS = 5 * 60 * 1000;

// Снимает резерв, если он всё ещё наш. Best-effort: не подменяет собой
// исходную ошибку подготовки (при сбое резерв снимет TTL).
async function releaseReinforcementPrep(ref, opId) {
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const run = snap.data()?.lesson;
      if (!run || run.reinforcementPrep?.opId !== opId) return;
      tx.update(ref, { lesson: { ...run, reinforcementPrep: null }, updatedAt: serverTimestamp() });
    });
  } catch { /* подготовка уже прервана: резерв перехватит TTL */ }
}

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
  const format = p.reinforcement.questionFormat === "separate" ? "separate" : "common";
  // Состав закрепления — ТОТ ЖЕ, что сформирован в Battle: команда участника —
  // его teamId в rooms/{entry}/players/{uid} (пишет запуск Battle). Здесь НЕТ
  // повторного распределения: ни distributeTeams, ни fillEmptyTeams.
  const playersSnap = await getDocs(query(collection(db, "rooms", entry, "players")));
  const players = playersSnap.docs.map((ps) => {
    const data = ps.data() || {};
    return {
      uid: ps.id, name: data.name || "",
      observer: data.observer === true || data.role === "observer",
      teamId: data.teamId
    };
  });
  const battleTeams = teamsFromBattleFields(players);
  if (battleTeams.error) throw fail(battleTeams.error, "validation");
  const teams = battleTeams.teams;
  // Атомарный резерв права на подготовку: до любых записей (состав, вопросы,
  // очистка ответов). Проигравший параллельный вызов выходит здесь и ничего
  // не готовит — иначе он мог бы очистить ответы, отправленные участниками
  // после успешного запуска первого вызова.
  const ref = roomRef(entry);
  const opId = `prep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const reserved = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw fail("Комната не найдена.");
    const run = snap.data().lesson;
    if (!run) throw fail("Это не комната занятия.");
    if (run.reinforcementStarted || run.reinforcementRoomCode) return false; // уже запущено
    const prep = run.reinforcementPrep;
    // Свежий чужой резерв — подготовка уже идёт: второму вызову нечего делать.
    if (prep && Date.now() - (Number(prep.startedAt) || 0) < PREP_TTL_MS) return false;
    // Перехват устаревшего резерва (приложение закрылось посередине подготовки).
    tx.update(ref, { lesson: { ...run, reinforcementPrep: { opId, startedAt: Date.now() } }, updatedAt: serverTimestamp() });
    return true;
  });
  if (!reserved) return entry;
  // Подготовка идёт только у держателя резерва; при ошибке резерв снимается,
  // чтобы следующий запуск не ждал устаревания (без вечной блокировки).
  // Подготовка может длиться дольше PREP_TTL_MS: тогда резерв перехватывает
  // другой вызов, и старый владелец обязан прекратиться. Поэтому проверка
  // opId выполняется fencing-ом ВНУТРИ транзакции каждой защищаемой записи
  // (см. assertPrepOwner): потерявший владение вызов получает
  // PrepOwnershipLost, безопасно выходит с кодом комнаты — не пишет состав,
  // вопросы и не очищает ответы нового владельца.
  let publicTest = null;
  let testId = "";
  let testTitle = "";
  let questionCount = 0;
  try {
    // reinfTeamId — только совместимое зеркало состава Battle (см. saveReinforcementTeams):
    // повторный запуск не меняет состав и не пишет лишних документов.
    await saveReinforcementTeams({ code: entry, teams, opId });
    // Материализация вопросов: common — опубликованный тест, вешаемый на комнату;
    // separate — два документа blitz/{a|b}, тест в комнату не пишется.
    if (format === "common") {
      publicTest = await materializeReinforcementTest({ plan: p, lessonId, entry, opId });
      questionCount = publicTest.questions.length;
      testId = publicTest.id;
      testTitle = publicTest.title || "";
    } else {
      const blitz = await materializeReinforcementBlitz({ plan: p, lessonId, entry, opId });
      questionCount = blitz.questionCount;
      testId = blitz.id;
      testTitle = p.topic ? "Закрепление: " + p.topic : "Закрепление материала";
    }
    // Ответы и очки входного теста в этой же комнате — удаляем до новой попытки,
    // иначе прошлые ответы останутся в зачёте закрепления.
    await clearPreviousAttempt(entry, opId);
  } catch (err) {
    // Потеря резерва — не сбой: подготовкой владеет другой вызов и закончит
    // её сам. Выходим с кодом комнаты, ничего не записывая и не снимая
    // чужой резерв; настоящая ошибка (сеть, права) идёт дальше — резерв
    // снимется, только если он всё ещё наш.
    if (err instanceof PrepOwnershipLost) return entry;
    await releaseReinforcementPrep(ref, opId);
    throw err;
  }
  // Порядок — идентичный: иначе к вопросам закрепления применилась бы
  // перестановка вопросов входного теста.
  const order = Array.from({ length: questionCount }, (_, i) => i);
  // questionSec: своё время на вопрос только если оно задано (0 наследует
  // время входного теста — поле не пишется).
  const questionSec = Number(p.reinforcement.questionSec);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw fail("Комната не найдена.");
    const run = snap.data().lesson;
    if (!run) throw fail("Это не комната занятия.");
    if (run.reinforcementStarted || run.reinforcementRoomCode) return entry; // кто-то успел
    // Резерв перехвачен по TTL — подготовкой владеет другой вызов: наша
    // работа не должна переписать его состояние.
    if (run.reinforcementPrep?.opId !== opId) return entry;
    tx.update(ref, {
      ...(format === "common" ? { test: publicTest } : {}),
      testId, testTitle, questionCount,
      ...(Number.isInteger(questionSec) && questionSec >= 5 && questionSec <= 120 ? { questionSec } : {}),
      order,
      // Сброс Live: новая попытка начинается с чистого листа, а раскрытия
      // пишутся в новое пространство имён (прошлые неизменяемы).
      liveState: "waiting", phase: "idle", currentQuestion: -1, currentQuestionId: "",
      qStartedAt: null, qStarts: {}, autoStartedAt: null, autoEndedAt: null,
      revealNs: "r" + Date.now().toString(36),
      lesson: { ...run, reinforcementStarted: Date.now(), reinforcementFormat: format, reinforcementPrep: null },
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

// Состав команд закрепления: reinfTeamId участников комнаты. Пишутся только
// реально изменившиеся документы (повторный вызов — 0 записей). Наблюдатели и
// uid вне комнаты не получают команду; если участник в обоих наборах — побеждает «a».
export async function saveReinforcementTeams({ code, teams, opId = null }) {
  const entry = normalizeRoomCode(code);
  if (!entry) throw fail("Некорректный код комнаты.");
  const ref = roomRef(entry);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw fail("Комната не найдена.");
  if (!snap.data()?.lesson) throw fail("Это не комната занятия.");

  // Единственное чтение участников: uid → текущий reinfTeamId (наблюдатели исключены).
  const playersSnap = await getDocs(query(collection(db, "rooms", entry, "players")));
  const current = new Map();
  for (const ps of playersSnap.docs) {
    const data = ps.data();
    if (data?.observer === true || data?.role === "observer") continue;
    current.set(ps.id, data?.reinfTeamId === "a" || data?.reinfTeamId === "b" ? data.reinfTeamId : "");
  }

  // Желаемый состав: uid вне комнаты игнорируем; uid в обеих командах побеждает «a».
  const wanted = new Map();
  for (const uid of teams?.a || []) if (current.has(uid) && !wanted.has(uid)) wanted.set(uid, "a");
  for (const uid of teams?.b || []) if (current.has(uid) && !wanted.has(uid)) wanted.set(uid, "b");

  // Пишем только реально изменившиеся документы → повторный вызов даёт 0 записей.
  const ops = [];
  for (const [uid, cur] of current) {
    const next = wanted.get(uid) || "";
    if (next === cur) continue;
    ops.push({ ref: doc(db, "rooms", entry, "players", uid), data: { reinfTeamId: next, updatedAt: serverTimestamp() } });
  }
  for (let i = 0; i < ops.length; i += 400) {
    const slice = ops.slice(i, i + 400);
    // Каждый пакет — отдельная транзакция: проверка владельца (opId) и
    // запись состава атомарны. При потере резерва — PrepOwnershipLost:
    // состав нового владельца не перезаписывается, а вызов безопасно
    // завершается (opId не передан — проверка пропускается, как и раньше).
    await runTransaction(db, async (tx) => {
      await assertPrepOwner(tx, ref, opId);
      for (const op of slice) tx.update(op.ref, op.data);
    });
  }
  const a = (teams?.a || []).filter(uid => wanted.get(uid) === "a");
  const b = (teams?.b || []).filter(uid => wanted.get(uid) === "b");
  return { a, b, changed: ops.length };
}

// Раскрытие вопроса раздельного закрепления: rooms/{код}/blitz/{team}/reveals
// по позиции. Идемпотентно: уже раскрытое не переписывается (правила это
// запрещают), повторный вызов — no-op и возвращает false. Запись идёт через
// updateDoc: в данных setDoc точка не читается как путь, и вместо вложенного
// поля reveals.{позиция} возникло бы поле с именем «reveals.0».
export async function revealBlitzQuestion({ code, team, position, key }) {
  requireOnline("Нет подключения к интернету. Вопрос не закрыт.");
  const roomCode = normalizeRoomCode(code);
  if (!roomCode) throw fail("Некорректный код комнаты.");
  if (team !== "a" && team !== "b") throw fail("Некорректная команда team. Допускаются только 'a' или 'b'.", "validation");
  const posNum = Number(position);
  if (!Number.isInteger(posNum) || posNum < 0) throw fail("Позиция position должна быть целым числом ≥ 0.", "validation");
  const ref = doc(db, "rooms", roomCode, "blitz", team);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw fail("Документ blitz/" + team + " не найден в комнате.");
  const reveals = snap.data()?.reveals || {};
  const posKey = String(posNum);
  if (reveals[posKey]) return false; // уже раскрыто — идемпотентно
  await updateDoc(ref, {
    [`reveals.${posKey}`]: {
      qid: posKey,
      revealedAt: serverTimestamp(),
      reveal: buildReveal(key),
      points: key?.points || 1,
      explanation: key?.explanation || ""
    },
    updatedAt: serverTimestamp()
  });
  return true;
}

// Результат закрепления для отчёта. Старые занятия хранили его прямо в комнате
// (lesson.reinforcementResult) — они читаются как раньше. Нет данных — null.
// strict: ошибка чтения не превращается в «результата нет» — пробрасывается.
// Нужно сборке отчёта для НЕИЗМЕНЯЕМОЙ истории: отсутствие данных и сбой сети
// там обязаны различаться (см. loadLessonReportSources).
export async function loadReinforcementResult(code, { strict = false } = {}) {
  const entry = normalizeRoomCode(code);
  if (!entry) return null;
  const room = strict ? await getRoom(entry) : await getRoom(entry).catch(() => null);
  const run = room?.lesson;
  if (!run?.reinforcementStarted) return null;
  if (run.reinforcementResult) return run.reinforcementResult;
  try {
    const snap = await getDoc(doc(db, "testKeys", reinforcementDocId(entry)));
    return snap.exists() ? (snap.data().snapshot || null) : null;
  } catch (err) {
    console.warn("Результат закрепления не прочитан:", err?.code || err?.message || err);
    if (strict) throw err;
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

// Источники отчёта занятия. Отсутствие данных (документа нет) — штатный null/{};
// сбой чтения (сеть, права) — НЕ отсутствие: он попадает в failed. История
// занятия неизменяема, поэтому отчёт, собранный при сбое чтения, навсегда
// потерял бы Battle, таблицы, закрепление или оценки преподавателя.
export async function loadLessonReportSources(roomCode, run) {
  const failed = [];
  // Таблицы практики лежат в battleKeys/battleRounds: правила пускают туда
  // ведущего только в комнате с режимом battle. Если Battle не проводился
  // (этап пропущен или выключен), отказ в чтении — норма, а не сбой.
  const battleHappened = run?.done?.battle === true || run?.done?.practical === true;
  const soft = async (label, fn, fallback, { required = true } = {}) => {
    try { return await fn(); } catch (err) {
      console.warn(`Отчёт занятия: «${label}» не прочитан:`, err?.code || err?.message || err);
      if (required) failed.push(label);
      return fallback;
    }
  };
  const [entry, final, snapshot, confirmed, reinforcement, decisions] = await Promise.all([
    soft("входной тест", () => getRoomHistory(roomCode), null),
    run.finalRoomCode ? soft("итоговый тест", () => getRoomHistory(run.finalRoomCode), null) : Promise.resolve(null),
    soft("практика", () => loadPracticalSnapshot(roomCode), {}, { required: battleHappened }),
    soft("итог практики", () => loadConfirmedResult(roomCode), null, { required: battleHappened }),
    // Закрепление: тот же источник, что у страницы отчёта.
    run.reinforcementRoomCode && run.reinforcementRoomCode !== roomCode
      ? soft("закрепление", () => getRoomHistory(run.reinforcementRoomCode), null)
      : (run.reinforcementStarted ? soft("закрепление", () => loadReinforcementResult(roomCode, { strict: true }), null) : Promise.resolve(null)),
    soft("решения преподавателя", () => readLessonDecisions(roomCode, { strict: true }), {})
  ]);
  return { entry, final, snapshot, confirmed, reinforcement, decisions, failed };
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

  // Сборка отчёта из тех же источников, что страница отчёта. Сбой чтения любого
  // источника — отказ от автосохранения (не запись урезанной неизменяемой
  // истории): отчёт остаётся доступным для ручного сохранения на странице отчёта.
  const plan = reportPlanOfRun(run);
  const src = await loadLessonReportSources(roomCode, run);
  if (src.failed.length) return { saved: false, reason: "load-failed", failed: src.failed };
  const { entry, final, snapshot, confirmed, reinforcement, decisions } = src;

  if (!entry) return { saved: false, reason: "no-entry-history" };

  const practical = practicalForReport({ snapshot, confirmed });
  const report = buildLessonReport({
    plan, run, hostName: room.hostName || "", dateMs: run.startedAt || null,
    // Ручные решения преподавателя (итоговые оценки), сохранённые в комнате на странице
    // отчёта: автосохранение не должно записать в неизменяемую историю пустые решения.
    entry, final, battle: entry.battle || null, practical, reinforcement, decisions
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
export async function readLessonDecisions(code, { strict = false } = {}) {
  try {
    const snap = await getDoc(doc(db, "testKeys", decisionsDocId(code)));
    return snap.exists() ? cleanDecisions(snap.data().decisions) : {};
  } catch (err) {
    console.warn("Решения преподавателя не прочитаны:", err?.code || err?.message || err);
    if (strict) throw err;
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
    completion: r.completion?.percent ?? null,
    // Названия команд (настройки) — только если отчёт их сохранил: форма
    // строки старых записей не меняется (deepEqual-совместимость).
    ...(r.teamNames ? { teamNames: r.teamNames } : {})
  };
}

export const sortLessonHistory = (rows) => [...rows].sort((a, b) => (b.dateMs ?? 0) - (a.dateMs ?? 0) || String(a.code).localeCompare(String(b.code)));
