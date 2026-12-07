// core/live-auto.js — чистая логика автономного режима Live-комнат.
// Без DOM и Firebase: проверяется юнит-тестами в Node.
//
// Идея автономного режима. Ведущий один раз нажимает «Начать тест»: в
// документ комнаты пишется серверная метка autoStartedAt. Дальше номер
// текущего вопроса — ЧИСТАЯ ФУНКЦИЯ серверного времени:
//
//   позиция = floor((серверное_время − autoStartedAt) / слот)
//   слот    = questionSec + gapSec
//   окно ответа = первые questionSec секунд слота (+ небольшая погрешность)
//
// Никто не «выпускает» вопросы руками, и никакой локальный таймер не
// решает, какой вопрос текущий: все устройства считают одно и то же из
// одних и тех же полей комнаты. Правила Firestore считают ту же формулу
// от request.time (см. firestore.rules, players/answers) — поэтому ответ
// на «не тот» вопрос или после окончания окна сервер отклонит сам.

import { scoreForQuestion, computeScores, normalizePlayerTimes } from "./rooms-logic.js";

// ---------- Режимы, роли, состояния ----------

export const LIVE_MODE_AUTO = "auto";
export const LIVE_MODE_MANUAL = "manual";

export const ROLE_PLAYER = "player";
export const ROLE_OBSERVER = "observer";

// Состояния клиента. Каждое — независимое: «waiting» наступает по факту
// подтверждённой записи участника и НЕ зависит от загрузки списка.
export const CONN = Object.freeze({
  CONNECTING: "connecting",
  WAITING: "waiting",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  ERROR: "connection_error",
  CLOSED: "closed"
});

// Параметры расписания (границы совпадают с правилами Firestore).
export const QUESTION_SEC_DEFAULT = 30;
export const QUESTION_SEC_MIN = 5;
export const QUESTION_SEC_MAX = 600;
export const GAP_SEC_DEFAULT = 3;
export const GAP_SEC_MIN = 2;   // gap ≥ 2 с: допуск ответа (1 с) не залезает в следующий слот
export const GAP_SEC_MAX = 10;
// Допуск на задержку сети между кликом и записью (мс). Правило Firestore
// использует то же значение.
export const ANSWER_GRACE_MS = 1000;
// Когда ведущий закрывает вопрос (раскрывает ответ): окно + допуск + запас
// на доставку последних ответов в снапшот ведущего.
export const FINALIZE_DELAY_MS = ANSWER_GRACE_MS + 400;

// ---------- Роли ----------

export function normalizeRole(value) {
  return value === ROLE_OBSERVER ? ROLE_OBSERVER : ROLE_PLAYER;
}

// Роль записи players/{uid}: поле role, а для старых документов — observer.
export function roleOfPlayer(player) {
  if (!player) return null;
  if (player.role === ROLE_OBSERVER || player.role === ROLE_PLAYER) return player.role;
  return player.observer === true ? ROLE_OBSERVER : ROLE_PLAYER;
}

// Роль, которую можно запросить при входе. Преподаватель, не ведущий
// этой комнаты, входит только наблюдателем (так же требуют правила).
// Администратор исключение: он может пройти тест участником (его результат
// не попадает в общий рейтинг — см. isAdminPlayer в ratingRows).
export function resolveRequestedRole({ requested, isStaffUser = false, isHost = false, isAdminUser = false } = {}) {
  const role = normalizeRole(requested);
  if (role === ROLE_PLAYER && isStaffUser && !isHost && !isAdminUser) return ROLE_OBSERVER;
  return role;
}

// Участник-администратор: флаг в players/{uid}. Такие строки не показываются
// в общем рейтинге, табло и подиуме (кроме самого администратора).
export function isAdminPlayer(player) {
  return player?.isAdminPlayer === true;
}

// ФИО для входа: подставляем из профиля, если там есть минимум два слова
// (фамилия и имя). Иначе его нужно ввести.
export function nameForJoin({ typed = "", profileName = "", role = ROLE_PLAYER } = {}) {
  const clean = value => String(value ?? "").trim().replace(/\s+/g, " ");
  const name = clean(typed) || clean(profileName);
  if (name.length < 2) {
    return { ok: false, error: role === ROLE_OBSERVER
      ? "Укажите имя или ФИО — оно будет видно в комнате."
      : "Укажите ФИО." };
  }
  if (name.length > 120) return { ok: false, error: "Имя слишком длинное (максимум 120 символов)." };
  if (role === ROLE_PLAYER && !clean(profileName) && !clean(typed).includes(" ")) {
    return { ok: false, error: "Укажите фамилию и имя." };
  }
  return { ok: true, value: name };
}

// ---------- Настройки автономного теста ----------

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Время на вопрос: явное значение → timePerQuestion теста →
// totalTime / число вопросов → по умолчанию.
export function questionSecFor(test, override = null) {
  const s = test?.settings || {};
  const count = Array.isArray(test?.questions) ? test.questions.length : 0;
  let value = Number(override);
  if (!Number.isFinite(value) || value <= 0) value = Number(s.timePerQuestion);
  if (!Number.isFinite(value) || value <= 0) {
    const total = Number(s.totalTime);
    value = Number.isFinite(total) && total > 0 && count > 0
      ? Math.round(total / count)
      : QUESTION_SEC_DEFAULT;
  }
  return clampInt(value, QUESTION_SEC_MIN, QUESTION_SEC_MAX, QUESTION_SEC_DEFAULT);
}

// Итоговые настройки комнаты автономного режима.
export function buildAutoSettings({ test, options = {}, random = Math.random } = {}) {
  const count = Array.isArray(test?.questions) ? test.questions.length : 0;
  const questionSec = questionSecFor(test, options.questionSec);
  const gapSec = clampInt(options.gapSec, GAP_SEC_MIN, GAP_SEC_MAX, GAP_SEC_DEFAULT);
  const shuffle = options.shuffleQuestions === true;
  return {
    mode: LIVE_MODE_AUTO,
    questionSec,
    gapSec,
    shuffleQuestions: shuffle,
    order: buildQuestionOrder(count, shuffle, random),
    speedBonus: options.speedBonus !== false,
    pace: options.pace === PACE_SELF ? PACE_SELF : PACE_SYNC,
    // Мгновенный вердикт после ответа: в своём темпе включён всегда
    // (общего раскрытия нет), в синхронном режиме — по желанию ведущего.
    instantVerdict: options.pace === PACE_SELF ? true : options.instantVerdict === true,
    showLeaderboard: options.showLeaderboard != null
      ? options.showLeaderboard === true
      : test?.settings?.showLeaderboard === true,
    totalSec: count * (questionSec + gapSec)
  };
}

// Порядок вопросов: позиция → индекс вопроса в тесте.
export function buildQuestionOrder(count, shuffle = false, random = Math.random) {
  const order = Array.from({ length: Math.max(0, count | 0) }, (_, i) => i);
  if (!shuffle) return order;
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function isValidOrder(order, count) {
  if (!Array.isArray(order) || order.length !== count) return false;
  return [...order].sort((a, b) => a - b).every((value, index) => value === index);
}

// Индекс вопроса теста для позиции.
export function questionIndexAt(room, position) {
  const order = room?.order;
  const count = Number(room?.questionCount) || (Array.isArray(order) ? order.length : 0);
  if (isValidOrder(order, count) && order[position] != null) return order[position];
  return position;
}

// Ключи по позициям: keysByPosition(...)[p] = ключ вопроса order[p].
// Возвращает МАССИВ длиной questionCount (нет ключа — null): scoring.js
// превращает карту в массив по отсортированным индексам, и дыры сдвинули
// бы позиции. Массив он оставляет как есть.
export function keysByPosition(keys, room, team = null) {
  // Обратная совместимость: если team задан и у keys есть teamSets,
  // берем набор для команды, иначе — обычное items
  const source = team && keys?.teamSets ? keys.teamSets[team] : (keys?.items ?? keys);
  const count = Number(room?.questionCount) || 0;
  const out = [];
  for (let p = 0; p < count; p++) {
    const index = questionIndexAt(room, p);
    const key = Array.isArray(source) ? source[index] : source?.[String(index)];
    out.push(key || null);
  }
  return out;
}

// ---------- Расписание ----------

function toMs(value) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

export function isAutoRoom(room) {
  return room?.mode === LIVE_MODE_AUTO;
}

// ---------- Темп: «синхронно» и «каждый в своём темпе» ----------
//
// Синхронно (по умолчанию): один общий таймер вопроса — ручной режим ведущего
// или автономное расписание от autoStartedAt (всё, что описано выше).
//
// В своём темпе (settings.pace = "self"): у каждого участника своя лента
// вопросов. Вопрос p показывается игроку в момент players/{uid}/shown/{p}.at
// (серверная метка, создаётся один раз и не переписывается), его время —
// questionSec с этого момента. Следующий вопрос игрок получает сразу после
// своего ответа или истечения СВОЕГО времени. Общего расписания нет, поэтому
// эта ветка не использует autoPlan/autoPosition/finalizablePositions: две
// логики не пересекаются. Жизненный цикл комнаты (запуск, завершение,
// регистрация) тот же, что у автономного режима (mode = "auto").
export const PACE_SYNC = "sync";
export const PACE_SELF = "self";
// Пауза с вердиктом после ответа, прежде чем показать следующий вопрос (мс).
export const SELF_HOLD_MS = 1800;

export function paceOf(room) {
  const value = room?.settings?.pace ?? room?.pace;
  return value === PACE_SELF ? PACE_SELF : PACE_SYNC;
}

export function isSelfPaced(room) {
  return isAutoRoom(room) && paceOf(room) === PACE_SELF;
}

// План «своего темпа»: без общего старта и слотов.
export function selfPlan(room) {
  const questionSec = clampInt(room?.questionSec, QUESTION_SEC_MIN, QUESTION_SEC_MAX, QUESTION_SEC_DEFAULT);
  return {
    count: Math.max(0, Number(room?.questionCount) || 0),
    questionSec,
    questionMs: questionSec * 1000
  };
}

// shown: { "0": мс, "1": мс … } — серверные метки показа вопросов игроку.
function shownMs(shown, position) {
  const value = shown?.[String(position)];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Где игрок в своей ленте в момент nowMs (серверное время).
//   position — первый вопрос, который игрок ещё не закончил;
//   needsShow — вопрос ещё не показан (нужно создать shown/{position});
//   msLeft — сколько осталось на показанный вопрос;
//   done — все вопросы закончены.
// Вопрос закончен, если на него есть ответ или его время вышло.
export function selfProgress({ plan, shown = {}, answers = {}, nowMs }) {
  for (let position = 0; position < plan.count; position++) {
    if (answers?.[String(position)] != null) continue;
    const at = shownMs(shown, position);
    if (at == null) {
      return { position, done: false, needsShow: true, msLeft: plan.questionMs, shownAtMs: null };
    }
    const msLeft = at + plan.questionMs - nowMs;
    if (msLeft > 0) return { position, done: false, needsShow: false, msLeft, shownAtMs: at };
  }
  return { position: plan.count, done: true, needsShow: false, msLeft: 0, shownAtMs: null };
}

// Можно ли в момент requestMs показать игроку вопрос position (копия
// правила Firestore shown/{qid}): первый вопрос — всегда; следующий — когда
// предыдущий отвечен или его время вышло.
export function selfShowAllowed({ plan, shown = {}, answers = {}, requestMs, position }) {
  if (!Number.isInteger(position) || position < 0 || position >= plan.count) return false;
  if (shownMs(shown, position) != null) return false;
  if (position === 0) return true;
  const prevAt = shownMs(shown, position - 1);
  if (prevAt == null) return false;
  return answers?.[String(position - 1)] != null || requestMs >= prevAt + plan.questionMs;
}

// Копия правила answers для «своего темпа»: ответ принимается в течение
// questionSec после показа + допуск на сеть.
export function selfAnswerAllowed({ plan, shown = {}, requestMs, position, graceMs = ANSWER_GRACE_MS }) {
  const at = shownMs(shown, position);
  if (at == null || position < 0 || position >= plan.count) return false;
  return requestMs < at + plan.questionMs + graceMs;
}

// Какие вопросы игрока уже можно считать (в порядке ленты): отвеченные и те,
// у которых вышло время (+ запас на доставку последнего ответа). finalize —
// комната завершена: непоказанные и неотвеченные считаются пропущенными.
export function selfScoringState({ plan, shown = {}, answers = {}, nowMs, finalize = false, delayMs = FINALIZE_DELAY_MS }) {
  const positions = [];
  for (let position = 0; position < plan.count; position++) {
    const answered = answers?.[String(position)] != null;
    const at = shownMs(shown, position);
    const expired = at != null && nowMs >= at + plan.questionMs + delayMs;
    if (answered || expired || finalize) positions.push(position);
    else break;
  }
  return { positions, done: positions.length >= plan.count && plan.count > 0 };
}

// Очки всех участников в «своём темпе»: у каждого свои позиции и свои
// старты вопросов (бонус за скорость считается от личного shown). Пересчёт
// с нуля по ответам — идемпотентен, как и в общем режиме.
export function computeSelfScores({ players = [], keysByPos = [], plan, nowMs, finalize = false, speedBonus = true }) {
  const rows = [];
  for (const raw of players) {
    if (raw.observer) continue;
    const state = selfScoringState({ plan, shown: raw.shown, answers: raw.answers, nowMs, finalize });
    const speed = speedBonus ? { qDurationSec: plan.questionSec, qStarts: raw.shown || {} } : null;
    const [row] = computeScores([raw], keysByPos, state.positions, speed);
    if (!row) continue;
    row.done = state.done;
    row.isAdminPlayer = raw.isAdminPlayer === true;
    rows.push(row);
  }
  return rows.sort((a, b) => b.score - a.score
    || b.correctCount - a.correctCount
    || (a.name || "").localeCompare(b.name || "", "ru"));
}

// Вердикты игрока: { "0": { c: true, p: 16 }, … } только по отвеченным
// вопросам. Ведущий пишет их в rooms/{код}/verdicts/{uid} сразу после ответа:
// игрок видит «верно/неверно» и очки, а ключ ответа никому не раскрывается.
export function verdictMapFromResults(results) {
  const out = {};
  for (const r of results || []) {
    if (r.answered) out[String(r.qid)] = { c: r.correct === true, p: Number(r.points) || 0 };
  }
  return out;
}

// Вердикты, которые изменились (экономим записи Firestore).
export function changedVerdicts(existing = {}, next = {}) {
  const out = {};
  for (const uid of Object.keys(next)) {
    if (JSON.stringify(existing[uid] || {}) !== JSON.stringify(next[uid] || {})) out[uid] = next[uid];
  }
  return out;
}

// Вердикты для общего («синхронного») режима: считаем по ответам, которые
// уже есть, не дожидаясь закрытия вопроса. Серия и бонус считаются так же, как
// при закрытии, поэтому итог совпадёт с очками в рейтинге.
export function liveVerdicts({ players = [], keysByPos = [], speed = null }) {
  const out = {};
  for (const raw of players) {
    if (raw.observer) continue;
    const answered = Object.keys(raw.answers || {})
      .filter(qid => raw.answers[qid] != null)
      .map(Number).filter(Number.isInteger);
    if (!answered.length) continue;
    const last = Math.max(...answered);
    const positions = Array.from({ length: last + 1 }, (_, i) => i);
    const [row] = computeScores([raw], keysByPos, positions, speed);
    if (row) out[raw.uid] = verdictMapFromResults(row.results);
  }
  return out;
}

// План из документа комнаты. startMs/endedMs — серверные метки в мс.
export function autoPlan(room) {
  const questionSec = clampInt(room?.questionSec, QUESTION_SEC_MIN, QUESTION_SEC_MAX, QUESTION_SEC_DEFAULT);
  const gapSec = clampInt(room?.gapSec, GAP_SEC_MIN, GAP_SEC_MAX, GAP_SEC_DEFAULT);
  const questionMs = questionSec * 1000;
  const gapMs = gapSec * 1000;
  return {
    count: Math.max(0, Number(room?.questionCount) || 0),
    questionSec,
    gapSec,
    questionMs,
    gapMs,
    slotMs: questionMs + gapMs,
    startMs: toMs(room?.autoStartedAt),
    endedMs: toMs(room?.autoEndedAt)
  };
}

// Когда тест закончится сам (без досрочного завершения).
export function autoEndMs(plan) {
  if (plan.startMs == null) return null;
  return plan.startMs + plan.count * plan.slotMs;
}

// Начало вопроса на позиции p (серверное время, мс).
export function questionStartMs(plan, position) {
  if (plan.startMs == null) return null;
  return plan.startMs + position * plan.slotMs;
}

// Карта «позиция → начало вопроса» для бонуса за скорость.
export function autoQStarts(plan) {
  const out = {};
  if (plan.startMs == null) return out;
  for (let p = 0; p < plan.count; p++) out[String(p)] = questionStartMs(plan, p);
  return out;
}

// Где мы в расписании в момент nowMs (серверное время).
// state: waiting | in_progress | completed
// phase: idle | question | gap | done
export function autoPosition(plan, nowMs) {
  if (plan.startMs == null) {
    return { state: "waiting", phase: "idle", position: -1, msLeft: null, elapsedMs: 0 };
  }
  const endByTime = autoEndMs(plan);
  const endMs = plan.endedMs != null ? Math.min(plan.endedMs, endByTime) : endByTime;
  if (plan.count === 0 || nowMs >= endMs) {
    return { state: "completed", phase: "done", position: plan.count - 1, msLeft: 0,
      elapsedMs: Math.max(0, endMs - plan.startMs) };
  }
  // Часы устройства могут чуть опережать/отставать: до старта считаем 0.
  const elapsed = Math.max(0, nowMs - plan.startMs);
  const position = Math.min(plan.count - 1, Math.floor(elapsed / plan.slotMs));
  const inSlot = elapsed - position * plan.slotMs;
  const phase = inSlot < plan.questionMs ? "question" : "gap";
  const msLeft = phase === "question" ? plan.questionMs - inSlot : plan.slotMs - inSlot;
  return { state: "in_progress", phase, position, msLeft, elapsedMs: elapsed };
}

// Копия формулы правил Firestore: можно ли записать ответ на вопрос qid
// в момент requestMs (серверное время записи). Используется в тестах как
// эталон, с которым сверяются правила, и клиентом, чтобы не слать заведомо
// отклонённые ответы.
export function answerAllowed(plan, requestMs, qid, { graceMs = ANSWER_GRACE_MS } = {}) {
  if (plan.startMs == null || plan.count <= 0) return false;
  if (plan.endedMs != null && requestMs >= plan.endedMs) return false;
  const elapsed = requestMs - plan.startMs;
  if (elapsed < 0) return false;
  const index = Math.floor(elapsed / plan.slotMs);
  if (index >= plan.count) return false;
  if (!/^[0-9]{1,4}$/.test(String(qid)) || Number(qid) !== index) return false;
  return elapsed - index * plan.slotMs < plan.questionMs + graceMs;
}

// Позиции, у которых окно ответа закончилось, а reveal ещё не записан.
export function finalizablePositions({ plan, nowMs, reveals = {}, delayMs = FINALIZE_DELAY_MS }) {
  if (plan.startMs == null) return [];
  const out = [];
  for (let p = 0; p < plan.count; p++) {
    const startedAt = questionStartMs(plan, p);
    // Вопрос, который не успел начаться из-за досрочного завершения.
    if (plan.endedMs != null && startedAt >= plan.endedMs) break;
    const windowEnd = plan.endedMs != null
      ? Math.min(startedAt + plan.questionMs, plan.endedMs)
      : startedAt + plan.questionMs;
    if (nowMs >= windowEnd + delayMs && !reveals[String(p)]) out.push(p);
  }
  return out;
}

// Позиции, на которые участники могли отвечать (для подсчёта «завершённых»).
export function finishedPositions(plan, nowMs) {
  if (plan.startMs == null) return [];
  const out = [];
  for (let p = 0; p < plan.count; p++) {
    const startedAt = questionStartMs(plan, p);
    if (plan.endedMs != null && startedAt >= plan.endedMs) break;
    const windowEnd = plan.endedMs != null
      ? Math.min(startedAt + plan.questionMs, plan.endedMs)
      : startedAt + plan.questionMs;
    if (nowMs >= windowEnd) out.push(p);
  }
  return out;
}

// ---------- Единое состояние комнаты ----------

// ---------- Брошенные комнаты ----------
//
// Закрывается комната только кнопкой ведущего; если ведущий ушёл (закрыл
// вкладку, потерял связь), она оставалась активной навсегда. Теперь ведущий,
// пока открыта страница комнаты, раз в HOST_HEARTBEAT_MS пишет hostSeenAt, а
// комната без признаков жизни дольше HOST_ABSENT_MS считается закрытой у
// всех ролей (клиентская проверка; документ дочищается при следующем входе
// ведущего: core/rooms.js closeAbandonedRooms).
export const HOST_HEARTBEAT_MS = 30 * 1000;
export const HOST_ABSENT_MS = 10 * 60 * 1000;

function tsMs(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  const ms = typeof value === "number" ? value : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

// Последний признак жизни комнаты: присутствие ведущего, любое обновление
// документа или создание (для старых комнат без hostSeenAt).
export function roomLastActiveMs(room) {
  if (!room) return 0;
  return Math.max(tsMs(room.hostSeenAt), tsMs(room.updatedAt), tsMs(room.createdAt));
}

// Ведущий-управляемая комната без ведущего дольше HOST_ABSENT_MS. Комнаты,
// идущие по расписанию без ведущего (auto / self), брошенными считаются
// только после завершения теста.
export function isHostAbandoned(room, nowMs) {
  if (!room || room.status !== "active" || !Number.isFinite(nowMs)) return false;
  const last = roomLastActiveMs(room);
  if (!last || nowMs - last <= HOST_ABSENT_MS) return false;
  const selfRunning = isAutoRoom(room) || isSelfPaced(room);
  if (!selfRunning) return true;
  return room.liveState === "completed" || Boolean(room.autoEndedAt);
}

// waiting | in_progress | completed | closed — одинаково для всех ролей.
export function roomLifecycle(room, nowMs) {
  if (!room) return null;
  if (room.status === "closed") return "closed";
  if (isHostAbandoned(room, nowMs)) return "closed";
  if (isSelfPaced(room)) {
    // Нет общего расписания: состояние определяют только метки комнаты.
    if (room.liveState === "completed" || room.autoEndedAt) return "completed";
    if (room.liveState === "in_progress" || room.autoStartedAt) return "in_progress";
    return "waiting";
  }
  if (isAutoRoom(room)) {
    const stored = room.liveState;
    const pos = autoPosition(autoPlan(room), nowMs);
    if (pos.state === "completed" || stored === "completed") return "completed";
    return pos.state;
  }
  if (room.phase === "idle" || room.phase == null) return "waiting";
  return "in_progress";
}

export function isRegistrationOpen(room, nowMs = Date.now()) {
  if (!room || room.status !== "active") return false;
  if (room.registrationOpen === false) return false;
  const lifecycle = roomLifecycle(room, nowMs);
  return lifecycle !== "completed" && lifecycle !== "closed";
}

// Состояние клиента (то, что рисует страница комнаты).
//  error      — последняя ошибка подписки на комнату/свой документ;
//  memberConfirmed — собственный документ players/{uid} прочитан (или это ведущий);
//  roomLoaded — документ комнаты получен;
//  timedOut   — прошло 15 с без подтверждения (защита от вечного ожидания).
// Таймаут НЕ подтверждает подключение: без подтверждения он даёт ошибку.
export function deriveConnectionState({
  error = null, memberConfirmed = false, roomLoaded = false,
  room = null, nowMs = Date.now(), timedOut = false
} = {}) {
  // Ошибка критичной подписки (room/own) важнее жизненного цикла:
  // мёртвый listener не восстановится сам — клиент уходит на экран повтора (см.
  // room.js, onlineHandler и connectionErrorPanel). Вторичные источники
  // (players, scores…) сюда не попадают: connState передаёт только room/own.
  if (error) return CONN.ERROR;
  if (!memberConfirmed || !roomLoaded) {
    if (timedOut) return CONN.ERROR;
    return CONN.CONNECTING;
  }
  const lifecycle = roomLifecycle(room, nowMs);
  if (lifecycle === "closed") return CONN.CLOSED;
  if (lifecycle === "completed") return CONN.COMPLETED;
  if (lifecycle === "in_progress") return CONN.IN_PROGRESS;
  return CONN.WAITING;
}

// ---------- Синхронизация часов ----------

// Оценка смещения часов устройства относительно сервера по одной пробе:
// запись serverTimestamp() отправлена в sendMs, ack получен в ackMs,
// сервер поставил метку serverMs. Метка ≈ середине запроса.
export function offsetFromProbe({ sendMs, ackMs, serverMs }) {
  if (![sendMs, ackMs, serverMs].every(Number.isFinite) || ackMs < sendMs) return null;
  return { offsetMs: serverMs - (sendMs + ackMs) / 2, rttMs: ackMs - sendMs };
}

// Лучшая проба — с наименьшим временем отклика.
export function bestOffset(samples) {
  const valid = (samples || []).filter(Boolean);
  if (!valid.length) return 0;
  return valid.reduce((best, s) => (s.rttMs < best.rttMs ? s : best)).offsetMs;
}

export function serverNow(offsetMs = 0, localNowMs = Date.now()) {
  return localNowMs + (Number.isFinite(offsetMs) ? offsetMs : 0);
}

// ---------- Рейтинг ----------

// Строки общего рейтинга: участники (не наблюдатели) + их очки.
// Участник без документа очков (ещё нет закрытых вопросов) — с нулями.
// scores — документы rooms/{code}/scores; players — список участников.
// viewerUid — кто смотрит рейтинг: строки участников-администраторов
// (isAdminPlayer) скрыты от всех, кроме самого администратора, чтобы он не
// попадал в общий топ под видом обычного участника.
export function ratingRows({ scores = [], players = [], questionCount = 0,
  finished = 0, lifecycle = "waiting", viewerUid = null } = {}) {
  const byUid = new Map();
  for (const s of scores) byUid.set(s.uid, s);
  const adminUids = new Set();
  for (const p of players) if (isAdminPlayer(p)) adminUids.add(p.uid);
  for (const s of scores) if (s.isAdminPlayer === true) adminUids.add(s.uid);
  const hidden = uid => adminUids.has(uid) && uid !== viewerUid;
  const roster = new Map();
  for (const p of players) {
    if (roleOfPlayer(p) === ROLE_OBSERVER || hidden(p.uid)) continue;
    roster.set(p.uid, {
      uid: p.uid, name: p.name || "Участник", avatar: p.avatar, groupId: p.groupId || null,
      isAdminPlayer: adminUids.has(p.uid)
    });
  }
  // Очки есть, а участника в списке нет (список ещё грузится): не теряем.
  for (const s of scores) {
    if (hidden(s.uid)) continue;
    if (!roster.has(s.uid)) {
      roster.set(s.uid, { uid: s.uid, name: s.name || "Участник", isAdminPlayer: adminUids.has(s.uid) });
    }
  }
  const done = lifecycle === "completed" || lifecycle === "closed";
  const rows = [...roster.values()].map(p => {
    const s = byUid.get(p.uid) || {};
    const correct = Number(s.correctCount) || 0;
    const closed = Number(s.finished) || finished || 0;
    return {
      uid: p.uid,
      name: s.name || p.name,
      avatar: p.avatar,
      groupId: p.groupId || null,
      isAdminPlayer: p.isAdminPlayer === true,
      score: Number(s.score) || 0,
      max: Number(s.max) || 0,
      correctCount: correct,
      answered: Number(s.answered) || 0,
      finished: closed,
      streak: Number(s.streak) || 0,
      bestStreak: Number(s.bestStreak) || 0,
      trail: typeof s.trail === "string" ? s.trail : "",
      total: questionCount,
      percent: closed > 0 ? Math.round((correct / closed) * 100) : 0,
      // «Завершил» — комната закончена или (в своём темпе) игрок прошёл все вопросы.
      status: done || s.done === true ? "completed" : "in_progress"
    };
  });
  rows.sort((a, b) => b.score - a.score
    || b.correctCount - a.correctCount
    || a.name.localeCompare(b.name, "ru"));
  // Места: равные очки и верные — одно место (1, 1, 3).
  let place = 0;
  rows.forEach((row, index) => {
    const prev = rows[index - 1];
    if (!prev || prev.score !== row.score || prev.correctCount !== row.correctCount) place = index + 1;
    row.place = place;
  });
  return rows;
}

export const RATING_STATUS_LABEL = Object.freeze({
  in_progress: "Проходит",
  completed: "Завершил"
});

// Записи scores, которые реально изменились (экономим записи Firestore).
export function changedScores(existing = [], board = []) {
  const byUid = new Map(existing.map(s => [s.uid, s]));
  return board.filter(entry => {
    const old = byUid.get(entry.uid);
    return !old
      || old.score !== entry.score
      || old.max !== entry.max
      || old.correctCount !== entry.correctCount
      || old.answered !== entry.answered
      || old.finished !== entry.finished
      || (old.streak ?? 0) !== (entry.streak ?? 0)
      || (old.trail ?? "") !== (entry.trail ?? "")
      || (old.done === true) !== (entry.done === true)
      || (old.isAdminPlayer === true) !== (entry.isAdminPlayer === true)
      || old.name !== entry.name;
  });
}

// Сводка итогов для ведущего.
export function summarizeRating(rows) {
  if (!rows.length) return { participants: 0, averageScore: 0, averagePercent: 0, best: null };
  const sum = (key) => rows.reduce((acc, row) => acc + row[key], 0);
  return {
    participants: rows.length,
    averageScore: Math.round((sum("score") / rows.length) * 10) / 10,
    averagePercent: Math.round(sum("percent") / rows.length),
    best: rows[0]
  };
}

// Доля верных ответов по каждому закрытому вопросу (для ведущего).
export function questionAccuracy({ players = [], keysByPos = [], positions = [] }) {
  const roster = players.filter(p => roleOfPlayer(p) !== ROLE_OBSERVER);
  return positions.map(position => {
    const key = keysByPos[String(position)];
    let answered = 0;
    let correct = 0;
    for (const p of roster) {
      const answer = p.answers?.[String(position)];
      if (answer == null) continue;
      answered += 1;
      if (key && scoreForQuestion(key, answer).correct) correct += 1;
    }
    return {
      position,
      answered,
      correct,
      participants: roster.length,
      percent: roster.length ? Math.round((correct / roster.length) * 100) : 0
    };
  });
}

// Короткая подпись времени «мм:сс».
export function formatClockMs(ms) {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
