// core/admin-diagnostics.js — чистая логика диагностической панели администратора
// на странице прохождения теста (#quiz/<id>). Модуль не импортирует Firebase и DOM,
// поэтому проверяется в Node.
//
// Принципы безопасности:
//   · модуль ничего не читает и не пишет в Firestore: ключи ответов он получает
//     уже в составе вопросов от существующего механизма loadTest (testKeys читают
//     только сотрудники организации по правилам Firestore);
//   · настройки панели живут только в памяти интерфейса администратора и не
//     влияют ни на тест, ни на ответы, ни на оценки, ни на чужие попытки;
//   · тексты ошибок сводятся к короткой безопасной подписи — сообщения SDK,
//     токены и пути Firestore в панель не попадают.

import { isCorrect, questionPoints } from "./scoring.js";

// Независимые переключатели. normalMode — общий: включён, когда ни один
// диагностический переключатель не включён (поведение обычного ученика).
export const DIAG_FLAGS = Object.freeze([
  "showCorrect",
  "showExplanation",
  "highlightVerdict",
  "showTech"
]);

export const DIAG_DEFAULTS = Object.freeze({
  showCorrect: false,
  showExplanation: false,
  highlightVerdict: false,
  showTech: false,
  normalMode: true
});

// Панель существует только для администратора в собственной (не пробной)
// попытке опубликованного теста. Роль берётся из профиля, уже загруженного
// существующей моделью авторизации (State.profile.role).
export function canUseAdminDiagnostics({ profile, trial = false, guest = false, learner = true } = {}) {
  if (guest || trial || !learner) return false;
  return profile?.role === "admin";
}

// Новое состояние переключателей. Исходный объект не изменяется.
//   · normalMode: true — гасит все диагностические подсказки;
//     false при всех выключенных подсказках ничего не меняет (обычный режим
//     остаётся включённым — подсказок и так нет);
//   · включение любой подсказки выключает normalMode;
//   · выключение последней подсказки возвращает normalMode.
export function setDiagFlag(state, name, value) {
  const next = { ...DIAG_DEFAULTS, ...(state || {}) };
  const on = value === true;

  if (name === "normalMode") {
    if (on) DIAG_FLAGS.forEach(flag => { next[flag] = false; });
  } else if (DIAG_FLAGS.includes(name)) {
    next[name] = on;
  } else {
    return next;
  }
  next.normalMode = !DIAG_FLAGS.some(flag => next[flag]);
  return next;
}

// Эффективные подсказки: в обычном режиме все выключены независимо от полей.
export function effectiveDiagFlags(state) {
  const s = { ...DIAG_DEFAULTS, ...(state || {}) };
  if (s.normalMode) {
    return { showCorrect: false, showExplanation: false, highlightVerdict: false, showTech: false };
  }
  return {
    showCorrect: s.showCorrect === true,
    showExplanation: s.showExplanation === true,
    highlightVerdict: s.highlightVerdict === true,
    showTech: s.showTech === true
  };
}

// Тот же критерий «ответ дан», что и на странице теста.
export function isAnsweredValue(value) {
  if (typeof value === "number") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  return false;
}

// Сведения о вопросе и его ключе. Вопрос — это объект, уже слитый с ключами
// для сотрудника (mergeKeys): options[i].correct, answer, explanation.
// Если ключи не загрузились (нет прав, нет документа), hasKey === false.
export function questionKeyInfo(question) {
  const q = question && typeof question === "object" ? question : {};
  const type = q.type || "single";
  const options = Array.isArray(q.options) ? q.options : [];
  const explanation = typeof q.explanation === "string" ? q.explanation.trim() : "";
  const info = {
    type,
    hasText: typeof q.text === "string" && q.text.trim().length > 0,
    // Для коротких ответов варианты не предусмотрены: null = «не применимо».
    hasOptions: type === "short" ? null : options.length > 0,
    hasKey: false,
    hasExplanation: explanation.length > 0,
    explanation,
    correctIndices: [],
    answerText: "",
    key: null
  };

  if (type === "short") {
    const answer = typeof q.answer === "string" ? q.answer : "";
    if (answer.trim()) {
      info.hasKey = true;
      info.answerText = answer;
      info.key = { type, points: questionPoints(q), answer };
    }
    return info;
  }

  const correct = [];
  options.forEach((option, index) => {
    if (option?.correct === true) correct.push(index);
  });
  if (correct.length) {
    info.hasKey = true;
    info.correctIndices = correct;
    info.key = { type, points: questionPoints(q), correct };
  }
  return info;
}

// Вердикт по ответу: "correct" | "incorrect" | null.
// null — ответа нет или проверки нет (нет ключа): не ошибка и не успех.
export function answerVerdict(question, answer) {
  const info = questionKeyInfo(question);
  if (!info.hasKey || !isAnsweredValue(answer)) return null;
  return isCorrect(info.key, answer) ? "correct" : "incorrect";
}

// Показатели динамики собственной попытки администратора.
//   answers — карта по исходным индексам вопросов {"0": ..., "3": ...};
//   currentIndex — позиция на экране (с нуля), как в раннере.
// Неотвеченные вопросы ошибками не считаются; правильные/неправильные
// считаются только среди отвеченных вопросов, для которых есть ключ.
export function computeDynamics({
  questions = [],
  answers = {},
  currentIndex = 0,
  startedMs = null,
  nowMs = Date.now()
} = {}) {
  const list = Array.isArray(questions) ? questions : [];
  const total = list.length;
  let answered = 0;
  let checked = 0;
  let correct = 0;

  list.forEach((question, index) => {
    const answer = answers?.[String(index)];
    if (!isAnsweredValue(answer)) return;
    answered += 1;
    const verdict = answerVerdict(question, answer);
    if (verdict === null) return;
    checked += 1;
    if (verdict === "correct") correct += 1;
  });

  const started = Number.isFinite(startedMs) ? startedMs : null;
  const safeIndex = Math.min(Math.max(0, Number(currentIndex) || 0), Math.max(0, total - 1));

  return {
    position: total ? safeIndex + 1 : 0,
    total,
    answered,
    checked,
    correct: checked ? correct : null,
    incorrect: checked ? checked - correct : null,
    accuracy: checked ? Math.round((correct / checked) * 100) : null,
    elapsedMs: started === null ? null : Math.max(0, nowMs - started),
    progress: total ? Math.round((answered / total) * 100) : 0
  };
}

// Короткая безопасная подпись ошибки: только по коду, без сообщения SDK
// (в нём могут быть пути документов и служебные детали).
export function safeErrorLabel(err) {
  if (!err) return "";
  const code = String(err?.code || "").replace(/^firestore\//, "");
  if (code === "permission-denied") return "нет прав доступа";
  if (code === "unavailable" || code === "failed-precondition") return "нет связи";
  if (code === "not-found") return "не найдено";
  if (code === "unauthenticated") return "нет входа";
  return "ошибка";
}

// Диагностический блок текущего вопроса и попытки. Возвращает только
// безопасные поля: булевы признаки, подписи состояния и два ID
// (теста и собственной попытки).
export function buildDiagnostics({
  question,
  testId = "",
  attemptId = "",
  save = null,
  errors = {}
} = {}) {
  const info = questionKeyInfo(question);
  return {
    hasText: info.hasText,
    hasOptions: info.hasOptions,
    hasKey: info.hasKey,
    hasExplanation: info.hasExplanation,
    saveState: save && typeof save.text === "string"
      ? { kind: save.kind || "idle", text: save.text }
      : { kind: "idle", text: "—" },
    loadError: safeErrorLabel(errors?.load),
    saveError: safeErrorLabel(errors?.save),
    restoreError: safeErrorLabel(errors?.restore),
    testId: String(testId || ""),
    attemptId: String(attemptId || "")
  };
}
