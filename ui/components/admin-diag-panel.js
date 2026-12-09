// ui/components/admin-diag-panel.js — компактная диагностическая панель
// администратора на странице прохождения теста.
//
// Компонент не обращается к Firebase: данные приходят от страницы через
// getInput(), настройки переключателей живут только в памяти этого экземпляра.
// Для остальных ролей страница не создаёт компонент — в DOM его нет.

import { h } from "../../shared/dom.js";
import { icons } from "../../shared/icons.js";
import {
  DIAG_DEFAULTS,
  setDiagFlag,
  effectiveDiagFlags,
  computeDynamics,
  buildDiagnostics,
  questionKeyInfo,
  answerVerdict,
  isAnsweredValue
} from "../../core/admin-diagnostics.js";

const TOGGLES = [
  { name: "showCorrect", label: "Показывать правильный ответ" },
  { name: "showExplanation", label: "Показывать пояснение" },
  { name: "highlightVerdict", label: "Подсвечивать правильность ответа" },
  { name: "showTech", label: "Показывать техническую информацию" },
  { name: "normalMode", label: "Режим обычного прохождения" }
];

function formatClock(ms) {
  if (ms === null || ms === undefined) return "—";
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

const yesNo = (value) => value === null ? "не применимо" : (value ? "есть" : "нет");

// Состояние хода текущего раунда Battle: режимы команд, голоса, факт ответа.
function formatBattleTurn(b) {
  const parts = [];
  const modes = b.modes || {};
  for (const team of Object.keys(modes)) {
    const mode = modes[team];
    const voted = b.voted?.[team];
    const done = b.closedAt?.[team] != null;
    const label = mode === "self" ? "отвечающий сам"
      : mode === "vote" ? "голосование"
      : typeof mode === "string" && mode ? mode : "—";
    let text = `${team}: ${label}`;
    if (mode === "vote" && voted) text += ` ${voted.voted ?? 0}/${voted.total ?? 0}`;
    if (done) text += " ✓";
    parts.push(text);
  }
  return parts.join(" · ");
}

// Собственные действия администратора в Battle: голос, решение капитана.
function formatBattleOwn(own) {
  if (!own) return "";
  if (own.error) return "ошибка чтения";
  if (own.vote) return `голос: ${own.vote.length} вар.`;
  const d = own.decision;
  if (d) {
    if (d.mode === "self") return "решение: ответ отправлен";
    if (d.mode === "vote") return "решение: голосование открыто";
    if (d.pick != null) return "решение: вариант в споре";
    return "решение отправлено";
  }
  return "";
}

// ---------- Подсказки внутри вопроса ----------

// Снимает все диагностические пометки: заметки и классы вариантов.
export function clearQuestionDiagnostics(box) {
  if (!box || !box.querySelectorAll) return;
  box.querySelectorAll(".adiag-note").forEach(node => node.remove());
  box.querySelectorAll(".option").forEach(label => {
    label.classList.remove("adiag-key", "adiag-ok", "adiag-bad");
  });
}

// Расставляет подсказки по эффективным флагам. Вызывается при каждой
// отрисовке вопроса, выборе ответа и переключении панели; сначала всё
// снимается, поэтому выключенный переключатель сразу скрывает подсказку.
//   box       — контейнер вопроса (варианты — .option с data-option);
//   question  — вопрос, слитый с ключами (только у администратора);
//   selection — текущий выбор: число, массив индексов или строка;
//   flags     — результат effectiveDiagFlags().
export function applyQuestionDiagnostics(box, { question, selection, flags } = {}) {
  clearQuestionDiagnostics(box);
  if (!box || !question || !flags) return;

  const info = questionKeyInfo(question);
  const options = Array.isArray(question.options) ? question.options : [];
  const labels = box.querySelectorAll ? box.querySelectorAll(".option") : [];
  const labelFor = (index) => labels.find(label => label.getAttribute("data-option") === String(index));
  const notes = [];

  if (flags.showCorrect && info.hasKey) {
    if (info.type === "short") {
      notes.push(h("div", { class: "adiag-note adiag-note-key", role: "status" },
        `Верный ответ: ${info.answerText}`));
    } else {
      info.correctIndices.forEach(index => labelFor(index)?.classList.add("adiag-key"));
      notes.push(h("div", { class: "adiag-note adiag-note-key", role: "status" },
        "Верный ответ: " + info.correctIndices.map(index => options[index]?.text || "—").join(", ")));
    }
  }

  if (flags.showExplanation && info.hasExplanation) {
    notes.push(h("div", { class: "adiag-note adiag-note-explain", role: "status" },
      `Пояснение: ${info.explanation}`));
  }

  if (flags.highlightVerdict && isAnsweredValue(selection)) {
    const verdict = answerVerdict(question, selection);
    if (verdict) {
      if (info.type !== "short") {
        const chosen = Array.isArray(selection) ? selection : [selection];
        chosen.map(Number).filter(Number.isInteger).forEach(index => {
          const isRight = info.correctIndices.includes(index);
          labelFor(index)?.classList.add(isRight ? "adiag-ok" : "adiag-bad");
        });
      }
      notes.push(h("div", {
        class: "adiag-note " + (verdict === "correct" ? "adiag-note-ok" : "adiag-note-bad"),
        role: "status"
      }, verdict === "correct" ? "Ответ верный" : "Ответ неверный"));
    }
  }

  notes.forEach(note => box.append(note));
}

// ---------- Панель ----------

// getInput() → {
//   questions, answers, currentIndex, startedMs,
//   testId, attemptId, save: { kind, text }, errors: { load, save, restore }
// }
export function createAdminDiagPanel({ getInput, onChange } = {}) {
  let state = { ...DIAG_DEFAULTS };
  let open = false;
  let timer = null;

  const toggleBtn = h("button", {
    type: "button",
    class: "adiag-btn",
    "aria-label": "Диагностика администратора",
    "aria-expanded": "false",
    "aria-controls": "adiag-panel"
  });
  toggleBtn.innerHTML = icons.settings;

  const closeBtn = h("button", {
    type: "button",
    class: "adiag-close",
    "aria-label": "Закрыть диагностику"
  }, "×");

  // Переключатели.
  const inputs = {};
  const toggles = h("div", { class: "adiag-toggles" });
  TOGGLES.forEach(({ name, label }) => {
    const input = h("input", { type: "checkbox", role: "switch", "data-diag": name });
    input.checked = state[name] === true;
    input.addEventListener("change", () => {
      state = setDiagFlag(state, name, input.checked);
      syncInputs();
      if (typeof onChange === "function") onChange(effectiveDiagFlags(state));
      refresh();
    });
    inputs[name] = input;
    toggles.append(h("label", { class: "adiag-switch" }, input, h("span", {}, label)));
  });

  function syncInputs() {
    TOGGLES.forEach(({ name }) => {
      inputs[name].checked = state[name] === true;
      inputs[name].setAttribute("aria-checked", state[name] === true ? "true" : "false");
    });
  }

  // Динамика.
  const dyn = {};
  const dynRows = [
    ["position", "Вопрос"],
    ["answered", "Отвечено"],
    ["correct", "Правильно"],
    ["incorrect", "Неправильно"],
    ["accuracy", "Точность"],
    ["elapsed", "Время"],
    ["progress", "Прогресс"]
  ];
  const dynList = h("dl", { class: "adiag-list adiag-dyn" });
  dynRows.forEach(([name, label]) => {
    dyn[name] = h("dd", { "data-adiag-field": name }, "—");
    dynList.append(h("dt", {}, label), dyn[name]);
  });
  const progressBar = h("div", { class: "adiag-bar-fill" });
  const progressTrack = h("div", {
    class: "adiag-bar",
    role: "progressbar",
    "aria-label": "Прогресс выполнения",
    "aria-valuemin": "0",
    "aria-valuemax": "100",
    "aria-valuenow": "0"
  }, progressBar);

  // Диагностический блок (виден при «Показывать техническую информацию»).
  const tech = {};
  const techRows = [
    ["hasText", "Текст вопроса"],
    ["hasOptions", "Варианты ответа"],
    ["hasKey", "Ключ ответа"],
    ["hasExplanation", "Пояснение"],
    ["saveState", "Сохранение"],
    ["loadError", "Ошибка загрузки"],
    ["saveError", "Ошибка сохранения"],
    ["restoreError", "Ошибка восстановления"],
    ["testId", "ID теста"],
    ["attemptId", "ID попытки"]
  ];
  const techList = h("dl", { class: "adiag-list adiag-tech-list" });
  techRows.forEach(([name, label]) => {
    tech[name] = h("dd", { "data-adiag-field": name }, "—");
    techList.append(h("dt", {}, label), tech[name]);
  });
  const techBlock = h("section", { class: "adiag-block adiag-tech", "aria-label": "Диагностика вопроса" },
    h("h3", {}, "Диагностика"), techList);
  techBlock.hidden = true;

  // Live статистика.
  const live = {};
  const liveRows = [
    ["roomId", "ID комнаты"],
    ["stage", "Этап"],
    ["phase", "Фаза"],
    ["conn", "Связь"],
    ["load", "Загрузка"],
    ["save", "Сохранение"]
  ];
  const liveList = h("dl", { class: "adiag-list adiag-live-list" });
  liveRows.forEach(([name, label]) => {
    live[name] = h("dd", { "data-adiag-field": name }, "—");
    liveList.append(h("dt", {}, label), live[name]);
  });
  const liveBlock = h("section", { class: "adiag-block adiag-live", "aria-label": "Статистика Live" },
    h("h3", {}, "Live"), liveList);
  liveBlock.hidden = true;

  // Battle диагностика.
  const battle = {};
  const battleRows = [
    ["round", "Раунд"],
    ["phase", "Фаза"],
    ["status", "Статус"],
    ["teams", "Команды"],
    ["captains", "Отвечающие"],
    ["turn", "Ход"],
    ["own", "Мои действия"],
    ["scores", "Счёт"],
    ["transition", "Переход"],
    ["error", "Ошибка"]
  ];
  const battleList = h("dl", { class: "adiag-list adiag-battle-list" });
  battleRows.forEach(([name, label]) => {
    battle[name] = h("dd", { "data-adiag-field": name }, "—");
    battleList.append(h("dt", {}, label), battle[name]);
  });
  const battleBlock = h("section", { class: "adiag-block adiag-battle", "aria-label": "Диагностика Battle" },
    h("h3", {}, "Battle"), battleList);
  battleBlock.hidden = true;

  const panel = h("section", {
    class: "adiag-panel",
    id: "adiag-panel",
    role: "dialog",
    "aria-label": "Диагностика администратора"
  },
    h("div", { class: "adiag-head" }, h("h2", {}, "Диагностика"), closeBtn),
    toggles,
    h("section", { class: "adiag-block", "aria-label": "Динамика попытки" },
      h("h3", {}, "Динамика"), dynList, progressTrack),
    liveBlock,
    battleBlock,
    techBlock
  );
  panel.hidden = true;

  const root = h("div", { class: "adiag", "data-adiag": "root" }, toggleBtn, panel);

  function refresh() {
    let input = {};
    try { input = (typeof getInput === "function" ? getInput() : null) || {}; } catch (_) { input = {}; }
    const flags = effectiveDiagFlags(state);
    const questions = Array.isArray(input.questions) ? input.questions : [];
    const index = Number(input.currentIndex) || 0;

    const d = computeDynamics({
      questions,
      answers: input.answers || {},
      currentIndex: index,
      startedMs: input.startedMs,
      nowMs: Date.now()
    });

    dyn.position.textContent = d.total ? `${d.position} из ${d.total}` : "—";
    dyn.answered.textContent = d.total ? `${d.answered} из ${d.total}` : "—";
    // Правильность — это подсказка о результате: в обычном режиме и без
    // подсветки она скрыта, как у обычного ученика.
    if (!flags.highlightVerdict) {
      const hidden = "скрыто (включите подсветку правильности)";
      dyn.correct.textContent = hidden;
      dyn.incorrect.textContent = hidden;
      dyn.accuracy.textContent = hidden;
    } else {
      dyn.correct.textContent = d.correct === null ? "—" : String(d.correct);
      dyn.incorrect.textContent = d.incorrect === null ? "—" : String(d.incorrect);
      dyn.accuracy.textContent = d.accuracy === null ? "—" : `${d.accuracy}%`;
    }
    dyn.elapsed.textContent = formatClock(d.elapsedMs);
    dyn.progress.textContent = `${d.progress}%`;
    progressBar.style.width = `${d.progress}%`;
    progressTrack.setAttribute("aria-valuenow", String(d.progress));

    techBlock.hidden = !flags.showTech;
    if (flags.showTech) {
      const diag = buildDiagnostics({
        question: input.currentQuestion,
        testId: input.testId,
        attemptId: input.attemptId,
        save: input.save,
        errors: input.errors
      });
      tech.hasText.textContent = yesNo(diag.hasText);
      tech.hasOptions.textContent = yesNo(diag.hasOptions);
      tech.hasKey.textContent = yesNo(diag.hasKey);
      tech.hasExplanation.textContent = yesNo(diag.hasExplanation);
      tech.saveState.textContent = diag.saveState.text;
      tech.loadError.textContent = diag.loadError || "нет";
      tech.saveError.textContent = diag.saveError || "нет";
      tech.restoreError.textContent = diag.restoreError || "нет";
      tech.testId.textContent = diag.testId || "—";
      tech.attemptId.textContent = diag.attemptId || "—";
    }

    liveBlock.hidden = !input.live;
    if (input.live) {
      const l = input.live;
      live.roomId.textContent = l.roomId || "—";
      live.stage.textContent = l.stage || "—";
      live.phase.textContent = l.phase || "—";
      live.conn.textContent = l.connection || "—";
      live.load.textContent = Object.entries(l.loading || {})
        .map(([k, v]) => `${k}:${v ? "ok" : "..."}`).join(" ") || "—";
      live.save.textContent = input.save?.text || "—";
    }

    battleBlock.hidden = !input.battle;
    if (input.battle) {
      const b = input.battle;
      battle.round.textContent = b.roundIndex != null
        ? `${b.roundIndex + 1} из ${b.totalRounds || "—"}`
        : "—";
      battle.phase.textContent = b.phase || "—";
      battle.status.textContent = b.status || "—";
      battle.teams.textContent = b.teamNames
        ? `${b.teamNames.a} (${b.teamSizes?.a ?? "—"}) · ${b.teamNames.b} (${b.teamSizes?.b ?? "—"})`
        : "—";
      battle.captains.textContent = b.captains ? `${b.captains.a} · ${b.captains.b}` : "—";
      battle.turn.textContent = formatBattleTurn(b) || "—";
      battle.own.textContent = formatBattleOwn(b.own) || "—";
      battle.scores.textContent = Object.entries(b.scores || {})
        .map(([k, v]) => `${k}:${v}`).join(" ") || "—";
      battle.transition.textContent = b.transition || "—";
      battle.error.textContent = b.error || "—";
    }
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function setOpen(next) {
    open = next === true;
    panel.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    stopTimer();
    if (open) {
      refresh();
      timer = setInterval(refresh, 1000);
    }
  }

  toggleBtn.addEventListener("click", () => setOpen(!open));
  closeBtn.addEventListener("click", () => {
    setOpen(false);
    toggleBtn.focus?.();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && open) setOpen(false);
  });

  syncInputs();

  return {
    root,
    getFlags: () => effectiveDiagFlags(state),
    getState: () => ({ ...state }),
    isOpen: () => open,
    setOpen,
    refresh,
    destroy() {
      stopTimer();
      open = false;
      root.remove();
    }
  };
}
