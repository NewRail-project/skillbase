// core/top-timer.js — какое время показывать на таймере режима просмотра ТОПа.
// Чистая функция: из состояния комнаты (которое одинаково у всех устройств) и
// серверного времени получаем «раунд» в формате таймера Battle
// (ui/components/battle-timer.js). Собственного отсчёта нет: дедлайн =
// стабильный момент старта вопроса + длительность, остаток считает сам
// таймер Battle по серверным часам.
//
// Старт вопроса берётся из данных комнаты, а не «с момента открытия экрана»:
//   · автономная комната — старт плана + позиция × шаг (план из серверных меток);
//   · ручная комната — qStartedAt вопроса (серверная метка) через questionTimeMs.
// Поэтому ключ отсчёта у таймера стабилен, а звук окончания не повторяется.
import { questionTimeMs } from "./rooms-logic.js";

// Вопрос закончился не больше этого времени назад — показываем 0:00 и играем
// сигнал; позже (например, экран открыли в паузе между вопросами) — молча прячем.
export const END_GRACE_MS = 2500;

// auto, plan, phase, position — из liveInfo(); room — документ комнаты
// (qStartedMs уже в мс); receivedMs — когда пришёл снимок; durationMs — длительность
// вопроса в ручной комнате; nowMs — серверное время.
// Возвращает { round, status, msLeft } для createBattleTimer.update() либо null.
export function topTimerState({ auto, plan, phase, position, room, receivedMs, durationMs, nowMs }) {
  let startedAt;
  let totalMs;
  let open;
  let index;
  if (auto) {
    if (!plan || plan.startMs == null || !(plan.questionMs > 0) || !(plan.slotMs > 0)) return null;
    if (phase !== "question" && phase !== "gap") return null;
    if (!Number.isInteger(position) || position < 0) return null;
    startedAt = plan.startMs + position * plan.slotMs;
    totalMs = plan.questionMs;
    open = phase === "question";
    index = position;
  } else {
    if (!(durationMs > 0)) return null;                         // время вопроса не ограничено
    if (phase !== "opened" && phase !== "closed") return null;  // вопрос не открывался
    if (typeof room?.qStartedMs !== "number" || !Number.isFinite(room.qStartedMs)) return null;
    startedAt = questionTimeMs(room.qStartedMs, receivedMs);
    totalMs = durationMs;
    open = phase === "opened";
    index = Number(room.currentQuestionId);
  }
  if (!Number.isFinite(nowMs)) return null;
  const msLeft = startedAt + totalMs - nowMs;
  // Вопрос закрыт: сигнал только если время вышло прямо сейчас; досрочное
  // закрытие (все ответили) и «старый» вопрос — тишина и пустой таймер.
  const justEnded = !open && msLeft <= 0 && msLeft > -END_GRACE_MS;
  if (!open && !justEnded) return null;
  return {
    round: {
      index: Number.isFinite(index) ? index : 0,
      kind: "main",
      questionId: String(index),
      startedAt,
      durationSec: totalMs / 1000,
      status: "open"
    },
    status: "open",
    msLeft
  };
}
