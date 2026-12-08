// core/separate-grades.js — оценки участников для режима «separate» (раздельные
// наборы вопросов команд). Каждый участник оценивается ТОЛЬКО по ключам и
// позициям вопросов своей команды. Раньше оценки считались по общим ключам
// комнаты, где для раздельных наборов ключей нет: все оценки уходили в ноль,
// хотя отчёт по сегментам (buildLiveReport({ segments })) был посчитан верно.
import { gradeRoster } from "./pair-grade.js";

// segments — результат liveReportSegments(): [{ team, players, keysByPos }].
// positions — порядок вопросов, которые реально проводились (liveReportInput).
// players — все участники комнаты (для тех, кто не попал ни в одну команду).
// Участник без команды (резерв, без teamId) получает статус «не в команде» вместо
// случайной оценки; наблюдатели и админ-участники не оцениваются.
export function gradesForSegments({ segments = [], positions = null, players = [] } = {}) {
  const perTeam = segments.flatMap((seg) =>
    gradeRoster({ players: seg.players || [], keysByPos: seg.keysByPos || [], positions }));
  const graded = new Set(perTeam.map((r) => r.uid).filter((uid) => uid != null));
  const outside = (players || [])
    .filter((p) => p && p.uid != null && !p.observer && p.role !== "observer" && p.isAdminPlayer !== true)
    .filter((p) => !graded.has(p.uid))
    .map((p) => ({ uid: p.uid, name: p.name || "" }));
  return [...perTeam, ...gradeRoster({ absent: outside })];
}
