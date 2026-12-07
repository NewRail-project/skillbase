// tests/top-timer.test.js — таймер в режиме просмотра ТОПа (#room/КОД/screen).
// Проверяется: какое время показывается (core/top-timer.js), что это ТОТ ЖЕ
// компонент, что в Battle (ui/components/battle-timer.js), одинаковый остаток на
// разных устройствах, звук ровно один раз и отсутствие новых интервалов/подписок.
// Не проверяется: реальные часы разных устройств и звук в браузере (autoplay).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { installFakeDom, findAll } from "./helpers/fake-dom.js";
import { topTimerState, END_GRACE_MS } from "../core/top-timer.js";
import { createBattleTimer } from "../ui/components/battle-timer.js";

installFakeDom();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const hasClass = (el, name) => String(el.className || "").split(/\s+/).includes(name);
const digitsOf = (t) => findAll(t.el, (e) => hasClass(e, "bs-timer-num"))[0].textContent;

// Автономная комната: старт плана, вопрос 20 с, шаг 30 с.
const PLAN = { startMs: 1_000_000, questionMs: 20_000, slotMs: 30_000 };
const auto = (nowMs, phase, position) => topTimerState({ auto: true, plan: PLAN, phase, position, nowMs });
const manual = (over = {}) => topTimerState({
  auto: false, phase: "opened", room: { qStartedMs: 5_000_000, currentQuestionId: 2 },
  receivedMs: 5_000_500, durationMs: 40_000, nowMs: 5_010_000, ...over
});

// ---------- состояние ----------

test("автономная комната: вопрос идёт — дедлайн от старта плана, остаток считается по серверному времени", () => {
  const st = auto(1_030_000 + 5_000, "question", 1);     // вопрос 1 стартовал в 1_030_000
  assert.equal(st.round.startedAt, 1_030_000, "старт — из плана, а не от момента открытия экрана");
  assert.equal(st.round.durationSec, 20);
  assert.equal(st.msLeft, 15_000);
  assert.equal(st.status, "open");
});

test("автономная комната: пауза между вопросами — только сразу после окончания (0:00 и сигнал), потом пусто", () => {
  const justEnded = auto(1_000_000 + 21_000, "gap", 0);
  assert.ok(justEnded && justEnded.msLeft < 0, "в первые секунды паузы показан 0:00");
  assert.equal(auto(1_000_000 + 20_000 + END_GRACE_MS + 1, "gap", 0), null, "позже — таймера нет (экран открыли в паузе)");
  assert.equal(auto(1_000_000, "idle", -1), null);
  assert.equal(auto(2_000_000, "done", 3), null, "занятие закончено");
  assert.equal(topTimerState({ auto: true, plan: { startMs: null }, phase: "question", position: 0, nowMs: 1 }), null);
});

test("ручная комната: открытый вопрос идёт от серверной метки старта; без лимита времени — нет таймера", () => {
  const st = manual();
  assert.equal(st.round.startedAt, 5_000_000);
  assert.equal(st.msLeft, 30_000);
  assert.equal(manual({ durationMs: 0 }), null);
  assert.equal(manual({ room: { currentQuestionId: 2 } }), null, "нет метки старта — нечего показывать");
  assert.equal(manual({ phase: "idle" }), null);
});

test("ручная комната: досрочно закрытый вопрос — тишина и пусто; закрыт по времени — 0:00 и сигнал", () => {
  assert.equal(manual({ phase: "closed", nowMs: 5_010_000 }), null, "все ответили раньше времени");
  const byTime = manual({ phase: "closed", nowMs: 5_040_800 });
  assert.ok(byTime && byTime.msLeft < 0 && byTime.msLeft > -END_GRACE_MS);
  assert.equal(manual({ phase: "closed", nowMs: 5_060_000 }), null);
});

test("метка старта из будущего (сбитые часы) не ломает отсчёт", () => {
  const st = manual({ room: { qStartedMs: 9_999_999_999, currentQuestionId: 0 }, receivedMs: 5_000_000, nowMs: 5_000_000 });
  assert.equal(st.round.startedAt, 5_000_000, "как в questionTimeMs: берём время получения снимка");
});

// ---------- общий компонент Battle ----------

// Устройство: свои часы (истинное время + сдвиг skewMs) и поправка к серверному
// времени offsetMs — так же, как serverNow(local.offsetMs, Date.now()) в room.js.
function makeDevice({ skewMs = 0, offsetMs = 0 } = {}, played = []) {
  let elapsed = 0;                                  // сколько реально прошло
  const tick = (ms) => { elapsed += ms; };
  const deviceClock = () => 1_001_000 + elapsed + skewMs;
  const serverNow = () => deviceClock() + offsetMs;
  const timer = createBattleTimer({ now: serverNow, playSound: (name) => played.push(name), className: "bs-timer top-timer" });
  return { timer, tick, serverNow };
}
const feed = (dev) => {
  const st = topTimerState({ auto: true, plan: PLAN, phase: "question", position: 0, nowMs: dev.serverNow() });
  dev.timer.update(st ? { round: st.round, status: st.status } : { round: null });
};

test("два устройства с разными часами показывают одинаковый остаток (после поправки на серверное время)", () => {
  const playedA = [], playedB = [];
  const a = makeDevice({ skewMs: 0, offsetMs: 0 }, playedA);
  const b = makeDevice({ skewMs: 7_300, offsetMs: -7_300 }, playedB);   // часы B спешат на 7,3 с, поправка это компенсирует
  feed(a); feed(b);
  assert.equal(digitsOf(a.timer), digitsOf(b.timer));
  assert.equal(digitsOf(a.timer), "0:19", "20 с минус 1 с от старта");
  a.tick(10_000); b.tick(10_000); feed(a); feed(b);
  assert.equal(digitsOf(a.timer), digitsOf(b.timer));
  assert.equal(digitsOf(a.timer), "0:09");
});

test("без поправки к серверному времени отсчёт расходится — выравнивание держится на синхронизации часов", () => {
  const ok = makeDevice({ skewMs: 7_300, offsetMs: -7_300 });
  const raw = makeDevice({ skewMs: 7_300, offsetMs: 0 });      // поправка ещё не получена
  feed(ok); feed(raw);
  assert.notEqual(digitsOf(ok.timer), digitsOf(raw.timer), "тест видит расхождение, если синхронизации нет");
  assert.match(read("ui/pages/room.js"), /runClockSync\(\);/, "синхронизация часов в комнате запускается");
  assert.match(read("ui/pages/room.js"), /function serverNowMs\(\) \{\s*return serverNow\(local\.offsetMs, Date\.now\(\)\);/);
});

test("тот же таймер Battle: уровни цвета и пустые цифры вне вопроса", () => {
  const played = [];
  const dev = makeDevice({}, played);
  feed(dev);
  const el = dev.timer.el;
  assert.equal(el.getAttribute("data-level"), null);
  dev.tick(15_000); feed(dev);
  assert.equal(el.getAttribute("data-level"), "warn", "последняя треть");
  dev.tick(4_000); feed(dev);
  assert.equal(el.getAttribute("data-level"), "crit", "последние секунды");
  assert.ok(hasClass(el, "bs-timer") && hasClass(el, "top-timer"), "тот же класс, что у Battle");
  dev.timer.update({ round: null });
  assert.equal(digitsOf(dev.timer), "");
});

test("звук окончания играет ровно один раз, сколько бы раз ни обновлялся экран", () => {
  const played = [];
  const dev = makeDevice({}, played);
  feed(dev);
  dev.tick(19_000); feed(dev);             // осталось 0
  assert.equal(played.length, 1);
  assert.equal(played[0], "roundEnd", "тот же сигнал, что у Battle");
  for (let i = 0; i < 20; i++) feed(dev);  // 20 обновлений интерфейса
  const gap = () => {
    const st = topTimerState({ auto: true, plan: PLAN, phase: "gap", position: 0, nowMs: dev.serverNow() });
    dev.timer.update(st ? { round: st.round, status: st.status } : { round: null });
  };
  gap(); gap();
  assert.equal(played.length, 1, "пауза после вопроса и повторные обновления не повторяют звук");
});

test("новый вопрос сбрасывает отсчёт и снова играет сигнал; экран, открытый в паузе, молчит", () => {
  const played = [];
  const dev = makeDevice({}, played);
  feed(dev); dev.tick(19_500); feed(dev);
  assert.equal(played.length, 1);
  // следующий вопрос (позиция 1) — отдельный отсчёт
  dev.tick(10_500);
  const st = topTimerState({ auto: true, plan: PLAN, phase: "question", position: 1, nowMs: dev.serverNow() });
  dev.timer.update({ round: st.round, status: st.status });
  assert.equal(digitsOf(dev.timer), "0:19");
  dev.tick(20_000);
  dev.timer.update({ round: st.round, status: st.status });
  assert.equal(played.length, 2, "второй вопрос — свой сигнал");

  // экран открыли поздно: вопрос давно закончился → таймера нет, звука нет
  const late = [];
  const l = makeDevice({}, late);
  l.tick(60_000);
  const none = topTimerState({ auto: true, plan: PLAN, phase: "gap", position: 0, nowMs: l.serverNow() });
  assert.equal(none, null);
  l.timer.update({ round: null });
  assert.equal(late.length, 0);
});

// ---------- подключение, очистка, отсутствие дублей ----------

test("экран ТОП использует общий компонент Battle, а не вторую реализацию", () => {
  const room = read("ui/pages/room.js");
  assert.match(room, /import \{ createBattleTimer \} from "\.\.\/components\/battle-timer\.js"/);
  assert.match(room, /createBattleTimer\(\{ now: serverNowMs, className: "bs-timer top-timer" \}\)/);
  assert.doesNotMatch(read("core/top-timer.js"), /setInterval|setTimeout|Date\.now/, "собственного отсчёта нет");
  assert.doesNotMatch(read("core/top-timer.js"), /new Audio|\.play\(/, "звук — только через таймер Battle");
});

test("таймер питается от общего тикера и очищается вместе с комнатой, без новых интервалов и подписок", () => {
  const room = read("ui/pages/room.js");
  assert.match(room, /if \(isScreen\) updateScreenTimer\(\);/);
  const reset = room.slice(room.indexOf("function reset()"), room.indexOf("function reset()") + 2500);
  assert.match(reset, /topTimer = null;/);
  assert.match(reset, /topTimerBox = null;/);
  const fn = room.slice(room.indexOf("function updateScreenTimer"), room.indexOf("// ---------- Автономный режим: рейтинг и виды"));
  assert.doesNotMatch(fn, /setInterval|setTimeout|subscribe|addEventListener/);
  const view = room.slice(room.indexOf("function screenView"), room.indexOf("function updateScreenTimer"));
  assert.doesNotMatch(view, /setInterval|subscribe|addEventListener/);
});

test("в режиме просмотра остаются название, список ТОП и «Вернуться»; таймер не вытесняет список", () => {
  const room = read("ui/pages/room.js");
  const view = room.slice(room.indexOf("function screenView"), room.indexOf("function updateScreenTimer"));
  assert.match(view, /top-screen-title/);
  assert.match(view, /topBoard\.el/);
  assert.match(view, /Вернуться/);
  const css = read("ui/css/top-screen.css");
  assert.match(css, /\.top-screen\[data-timer="on"\] \{ --ts-chrome: calc\(10\.5rem \+ max\(0rem, var\(--ts-timer\) - 2\.8rem\)\); \}/, "высота шапки с таймером учтена в раскладке списка");
  assert.match(css, /@media \(max-width: 520px\)/, "есть адаптация под телефон");
  assert.match(css, /\.top-screen \.bs-timer \{[^}]*--bs-timer-ring: var\(--ts-gold\)/);
});
