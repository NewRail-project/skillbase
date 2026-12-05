// core/test-reload.js — когда и как комната перезагружает тест при смене
// rooms.testId (закрепляющий тест идёт в этой же комнате). Чистая логика:
// правило «сбой не считается загрузкой» проверяется в Node.
export const RELOAD_RETRY_MS = 5000;

// Нужно ли начинать загрузку теста сейчас.
export function shouldReloadTest({ testId, loadedTestId, busy, lastFailedAt, now }) {
  if (!testId || testId === loadedTestId || busy) return false;
  if (lastFailedAt && now - lastFailedAt < RELOAD_RETRY_MS) return false; // после сбоя — не чаще раза в 5 с
  return true;
}

// Результат загрузки: успех только если есть тест и (для ведущего) его ключи.
// Сбой не должен затирать прежний тест и помечать новый id загруженным —
// иначе ведущий навсегда остаётся без ключей, а участники без вопросов.
export function reloadOutcome({ isHost, testDoc, keys }) {
  const ok = Boolean(testDoc) && (!isHost || Boolean(keys));
  return ok ? { ok: true, test: testDoc, keys: isHost ? keys : null } : { ok: false };
}

// Закрепление уже началось в этой комнате (rooms.lesson.reinforcementStarted).
export const reinforcementActive = (room) => Boolean(room?.lesson?.reinforcementStarted);

// Показывать ли экран Battle. После Battle режим комнаты остаётся "battle": он
// нужен правилам (ключи и результат практики читаются только в таких комнатах и
// попадают в отчёт), поэтому режим не меняем — закрепление идёт обычным Live.
export const showsBattle = (room) => room?.mode === "battle" && !reinforcementActive(room);
