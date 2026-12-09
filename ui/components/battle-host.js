// ui/components/battle-host.js — панель ведущего «Командной битвы» (ТЗ §7.1).
// Игровая логика — BattleGame (core/battle-game.js); компонент запускает
// автоматический шаг раунда и показывает состояние. Правильный ответ виден
// ведущему после закрытия вопроса.
import { h } from "../../shared/dom.js";
import { createBattleQuestionScroll } from "./battle-scroll.js";
import { buildRope } from "./battle-rope.js";
import { battleQuestionContent } from "./battle-play.js";
import { createBattleTimer } from "./battle-timer.js";
import { PHASES, isGameComplete, isActivePlayer, teamNamesOf, DEFAULT_TEAM_NAMES } from "../../core/battle-logic.js";
import { buildBattleSummary } from "../../core/battle-summary.js";
import { battleSummaryView } from "./battle-summary-view.js";

const PHASE_LABEL = {
  battle_ready: "Готовы к старту",
  question_starting: "Подготовка вопроса",
  captain_decision: "Отвечающие выбирают способ ответа",
  voting: "Идёт голосование",
  captain_tiebreak: "Отвечающие решают спорные варианты",
  question_result: "Результат вопроса",
  sudden_death: "Ничья: нужен решающий раунд отвечающих",
  finished: "Битва завершена",
  cancelled: "Битва отменена"
};

// buildBattleHost({ game, test, players, onToast, onFinish, intervalMs, confirmFn })
//   players  — [{ uid, displayName }]
//   onFinish — async (game) => сохранить снимок в историю (вызывается один раз)
export function buildBattleHost({ game, test, players = [], onToast = () => {}, onFinish = async () => {}, getPresence = null, intervalMs = 2000, confirmFn = (m) => (typeof confirm === "function" ? confirm(m) : true) }) {
  const nameOf = (uid) => players.find((p) => p.uid === uid)?.displayName || uid;
  const rope = buildRope(game.rope());
  const body = h("div", { class: "battle-body" });
  // Таймер раунда — та же реализация, что у участника и экрана наблюдателя.
  const roundTimer = createBattleTimer({ now: () => game.now(), className: "bs-timer battle-timer" });
  const scoreA = h("div", { class: "battle-score" }, "0");
  const scoreB = h("div", { class: "battle-score" }, "0");
  const names = teamNamesOf(game.state.settings);
  const nameElA = h("div", {}, names.a);
  const nameElB = h("div", {}, names.b);
  const el = h("div", { class: "battle-view battle-host" },
    h("div", { class: "battle-head" },
      h("div", { class: "battle-team", "data-team": "a" }, nameElA, scoreA),
      roundTimer.el,
      h("div", { class: "battle-team", "data-team": "b" }, nameElB, scoreB)),
    rope.el, body);
  const scrollQuestion = createBattleQuestionScroll(() => el.querySelector(".battle-question"));

  let busy = false;
  let finishedHandled = false;
  let finalSnapshot = null; // снимок итогов (с личным участием), если onFinish его вернул
  let timer = null;
  let note = "";

  async function guard(fn, okMessage) {
    if (busy) return;
    busy = true;
    try { await fn(); if (okMessage) onToast(okMessage, "success"); }
    catch (err) { onToast(err?.message || "Операция не выполнена.", "error"); }
    finally { busy = false; await afterAction(); }
  }

  async function afterAction() {
    try {
      // После закрытия последнего вопроса — решающий раунд или завершение.
      if (game.phase === PHASES.QUESTION_RESULT && isGameComplete(game.state)) {
        const next = await game.afterMainRounds();
        note = next === "sudden_death" ? "Счёт равный: начинается решающий раунд отвечающих." : "";
      }
      if (game.phase === PHASES.FINISHED && !finishedHandled) {
        finishedHandled = true;
        try {
          const out = await onFinish(game);
          finalSnapshot = out?.snapshot || null;
        } catch (err) { onToast(err?.message || "Итоги не сохранены.", "error"); }
      }
    } catch (err) {
      onToast(err?.message || "Не удалось обновить состояние битвы.", "error");
    }
    render();
  }

  // Автопереход: после показа результата вопроса следующий запускается сам.
  // Пауза AUTO_NEXT_MS даёт команде и наблюдателю увидеть итог. Двойной запуск
  // исключён: шаг цикла не идёт параллельно (busy), а startNextQuestion сам
  // отказывает, если фаза уже не READY/QUESTION_RESULT.
  const AUTO_NEXT_MS = 4000;
  let resultSeenAt = null;
  async function maybeAutoNext() {
    if (game.phase !== PHASES.QUESTION_RESULT || isGameComplete(game.state)) { resultSeenAt = null; return; }
    if (resultSeenAt === null) { resultSeenAt = game.now(); return; }
    if (game.now() - resultSeenAt < AUTO_NEXT_MS) return;
    resultSeenAt = null;
    await game.startNextQuestion();
  }

  async function step() {
    if (busy) return;
    busy = true;
    try {
      if (getPresence) {
        const gone = await game.trackPresence(getPresence(), game.now());
        for (const uid of gone) onToast(`Игрок ${nameOf(uid)} выбыл: нет связи.`, "info");
      }
      await game.autoStep();
      await maybeAutoNext();
    } catch (err) { onToast(err?.message || "Ошибка хода игры.", "error"); }
    finally { busy = false; await afterAction(); }
  }

  function tick() {
    // Статус раунда для общего таймера выводится из фазы — как раньше:
    // результат вопроса скрывает цифры, спор капитанов идёт по своему отсчёту.
    const status = game.phase === PHASES.QUESTION_RESULT ? "closed"
      : game.phase === PHASES.CAPTAIN_TIEBREAK ? "tiebreak"
        : null;
    roundTimer.update({
      round: game.round,
      settings: game.state.settings,
      status,
      phase: game.phase
    });
  }

  function teamLine(id) {
    const r = game.round;
    const mode = r?.modes?.[id];
    const v = game.voted[id];
    const names = teamNamesOf(game.state.settings);
    const modeText = !r ? "" : mode === "self" ? "отвечающий отвечает сам" : mode === "vote" ? `${v.voted} из ${v.total} проголосовали` : "отвечающий выбирает";
    return h("li", {}, h("span", { class: "battle-chip", "data-team": id }, `${names[id]}`),
      ` отвечающий ${nameOf(game.state.roster.captains[id])}${modeText ? " · " + modeText : ""}`);
  }

  function playersList() {
    const rs = game.state.roster;
    const active = ["a", "b"].flatMap((id) => rs.teams[id].filter((u) => isActivePlayer(rs, u)).map((u) => ({ u, id })));
    return h("details", {}, h("summary", {}, `Игроки (${active.length}) · резерв ${rs.reserve.length}`),
      h("ul", {}, ...active.map(({ u, id }) => h("li", {},
        h("span", { class: "battle-chip", "data-team": id }, id.toUpperCase()), ` ${nameOf(u)} `,
        h("button", { type: "button", class: "btn secondary small", disabled: game.phase === PHASES.FINISHED,
          onclick: () => { if (confirmFn(`Объявить игрока ${nameOf(u)} выбывшим?`)) guard(() => game.eliminate(u), "Игрок выбыл."); } }, "Выбыл")))));
  }

  function render() {
    const names = teamNamesOf(game.state.settings);
    if (nameElA.textContent !== names.a) nameElA.textContent = names.a;
    if (nameElB.textContent !== names.b) nameElB.textContent = names.b;
    scoreA.textContent = String(game.state.scores.a);
    scoreB.textContent = String(game.state.scores.b);
    rope.set(game.rope());
    tick();
    const phase = game.phase;
    const r = game.round;
    const parts = [h("p", { class: "battle-status" }, PHASE_LABEL[phase] || phase)];
    if (phase === PHASES.SUDDEN_DEATH) {
      const last = game.lastExtra;
      parts.push(h("div", { class: "battle-question" },
        h("h2", {}, `Решающий раунд отвечающих${game.extraIndex ? ` · вопрос ${game.extraIndex + (r ? 1 : 0)}` : ""}`),
        last && last.next ? h("p", { class: "battle-status" }, last.reason === "same_time" ? "Время ответов совпало — следующий вопрос." : "Верного ответа не было — следующий вопрос.") : null,
        h("p", { class: "battle-status" }, "Отвечающие отвечают самостоятельно; побеждает первый правильный ответ.")));
    }
    if (r && phase !== PHASES.FINISHED) {
      const meta = { id: r.question.id, src: r.question.src, text: r.question.text, options: r.question.options };
      const content = battleQuestionContent(test, meta);
      const closed = phase === PHASES.QUESTION_RESULT;
      parts.push(h("div", { class: "battle-question" },
        h("h2", {}, r.kind === "extra" ? content.text : `Вопрос ${r.index + 1} из ${game.questions.length}: ${content.text}`),
        h("ul", { class: "battle-options" }, ...content.options.map((text, i) =>
          h("li", {}, h("div", { class: "battle-option", ...(closed && r.question.correct.includes(i) ? { "data-state": "correct" } : {}) }, text))))));
      if (r.kind !== "extra") parts.push(h("ul", {}, teamLine("a"), teamLine("b")));
    }
    if (note) parts.push(h("p", { class: "battle-status" }, note));
    const actions = [];
    const canNext = (phase === PHASES.READY || phase === PHASES.QUESTION_RESULT) && !isGameComplete(game.state);
    if (canNext) actions.push(h("button", { type: "button", class: "btn primary", onclick: () => guard(() => game.startNextQuestion()) }, phase === PHASES.READY ? "Первый вопрос" : "Следующий вопрос"));
    if (phase === PHASES.VOTING || phase === PHASES.CAPTAIN_DECISION) {
      actions.push(h("button", { type: "button", class: "btn secondary",
        onclick: () => guard(async () => { const res = await game.closeVotingPhase(); if (!res.tiebreak) await game.closeRound(); }) }, "Закрыть голосование"));
    }
    if (phase === PHASES.CAPTAIN_TIEBREAK) {
      actions.push(h("button", { type: "button", class: "btn secondary", onclick: () => guard(() => game.closeRound()) }, "Завершить раунд"));
    }
    if (phase !== PHASES.FINISHED) {
      actions.push(h("button", { type: "button", class: "btn secondary",
        onclick: () => { if (confirmFn("Завершить битву досрочно? Незавершённый вопрос не засчитывается.")) guard(() => game.finish({ early: true })); } }, "Завершить досрочно"));
    }
    if (actions.length) parts.push(h("div", { class: "battle-actions" }, ...actions));
    if (phase === PHASES.FINISHED) {
      const w = game.state.winner;
      parts.push(h("div", { class: "battle-result" },
        h("h2", {}, w ? `Победила ${names[w]}` : "Ничья"),
        h("p", {}, `Счёт: ${names.a} ${game.state.scores.a} — ${names.b} ${game.state.scores.b}${game.state.finishedEarly ? " (досрочно)" : ""}`)));
      // Итоговая таблица — та же, что у участников, проектора и в истории.
      // Источник: снимок итогов (личное участие), иначе состав и раунды игры.
      const source = finalSnapshot || { ...game.state, finalRoster: game.state.roster, phase: "finished" };
      const summary = buildBattleSummary({ battle: source, nameOf });
      if (summary) parts.push(h("div", { class: "bs-summary" }, battleSummaryView(summary, { open: true })));
    }
    parts.push(playersList());
    body.replaceChildren(...parts);
    const rNow = game.round;
    scrollQuestion(rNow ? `${rNow.kind || "main"}:${rNow.index}:${rNow.question?.id ?? ""}` : "none");
  }

  render();
  return {
    el,
    start() { if (!timer) timer = setInterval(() => { tick(); step(); }, intervalMs); },
    stop() { if (timer) clearInterval(timer); timer = null; },
    step,
    render
  };
}