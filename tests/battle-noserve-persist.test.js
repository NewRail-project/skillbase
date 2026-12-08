// tests/battle-noserve-persist.test.js — сохранение и восстановление настройки
// «Не использовать запасных игроков» (noReserve) в rooms/{code}.battleSettings.
//
// Дефект d1bed66: галочка меняла form.noReserve, но notify() не передавала
// флаг в onSaveSettings, saveBattleSettings() не писала его в документ, а
// battlePrepPanel() не возвращала его в панель — после перезагрузки страницы
// настройка терялась. Здесь проверяется цепочка целиком: галочка → сохранённый
// объект (round-trip) → новая панель → положение галочки, плюс поведение
// распределения. Проводка в ui/pages/room.js (браузерный код, в Node не
// импортируется) проверяется анализом исходника — паттерн tests/room-launch.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom, findAll } from "./helpers/fake-dom.js";
import { buildBattlePrep } from "../ui/components/battle-prep.js";

installFakeDom();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const players = Array.from({ length: 9 }, (_, i) => ({ uid: "u" + (i + 1), displayName: "Игрок " + (i + 1) }));
const ranking = players.map((p, i) => ({ uid: p.uid, score: 100 - i * 5 }));

// Чекбокс в fake-dom хранится в свойстве checked (shared/dom.js BOOLEAN_PROPS),
// а не в attrs. Панель перерисовывается после распределения — после каждого
// действия чекбокс ищется заново в свежем root.
const checkbox = (root) => findAll(root, (e) => e.tag === "input" && e.attrs?.type === "checkbox")[0];
const group = (root, team) => findAll(root, (e) => e.attrs?.["data-team"] === team)[0];
const count = (root, team) => findAll(group(root, team), (e) => e.tag === "li").length;
const distributeBtn = (root) => findAll(root, (e) => e.tag === "button" && /распределить/i.test(e.textContent))[0];

test("настройка noReserve: включение галочки сохраняет true", () => {
  let saved = null;
  const root = buildBattlePrep({ players, ranking, onSaveSettings: (s) => { saved = s; } });
  const cb = checkbox(root);
  assert.equal(cb.checked, false, "по умолчанию галочка снята");
  cb.checked = true;
  cb.dispatch("change");
  assert.equal(saved.noReserve, true, "включённая галочка уходит в onSaveSettings как true");
  // Прежние поля сохранения не потеряны (для Firestore это один объект).
  assert.equal(typeof saved.battleTestId, "string");
  assert.equal(typeof saved.questionCount, "number");
  assert.equal(typeof saved.questionSeconds, "number");
});

test("настройка noReserve: повторная загрузка комнаты восстанавливает true", () => {
  // 1) Ведущий включил галочку — ушло в onSaveSettings (→ saveBattleSettings).
  let saved = null;
  const first = buildBattlePrep({ players, ranking, onSaveSettings: (s) => { saved = s; } });
  const cb = checkbox(first);
  cb.checked = true;
  cb.dispatch("change");
  assert.equal(saved.noReserve, true);
  // 2) Перезагрузка: rooms/{code}.battleSettings приходит как settings новой панели.
  const reloaded = buildBattlePrep({ players, ranking, settings: { ...saved } });
  assert.equal(checkbox(reloaded).checked, true, "после перезагрузки галочка снова включена");
  // Прямая подача сохранённого значения (то, что battlePrepPanel берёт из saved).
  const direct = buildBattlePrep({ players, ranking, settings: { noReserve: true } });
  assert.equal(checkbox(direct).checked, true);
});

test("настройка noReserve: выключение сохраняет false", () => {
  let saved = null;
  const root = buildBattlePrep({ players, ranking, settings: { noReserve: true }, onSaveSettings: (s) => { saved = s; } });
  const cb = checkbox(root);
  assert.equal(cb.checked, true, "сохранённое true восстановлено");
  cb.checked = false;
  cb.dispatch("change");
  assert.equal(saved.noReserve, false, "выключение уходит в сохранение как false");
});

test("настройка noReserve: старая комната без поля грузится с false и резерв прежний", () => {
  // Старые документы содержат только battleTestId/questionCount/questionSeconds —
  // поля noReserve в них нет, поведение должно остаться прежним (4/4/1).
  const root = buildBattlePrep({ players, ranking, settings: {} });
  assert.equal(checkbox(root).checked, false, "без поля в документе галочка снята");
  distributeBtn(root).click();
  assert.deepEqual([count(root, "a"), count(root, "b"), count(root, "reserve")], [4, 4, 1],
    "при выключенной настройке лишний игрок уходит в резерв");
});

test("настройка noReserve: распределение 9 игроков при включённой настройке — 5/4 без резерва", () => {
  const root = buildBattlePrep({ players, ranking, settings: { noReserve: true } });
  distributeBtn(root).click();
  assert.deepEqual([count(root, "a"), count(root, "b"), count(root, "reserve")], [5, 4, 0],
    "все участники в командах, резерв пуст");
});

test("room.js: saveBattleSettings пишет noReserve в battleSettings, battlePrepPanel возвращает его в панель", () => {
  // ui/pages/room.js — браузерный код: проверяем проводку по исходнику
  // (паттерн tests/room-launch.test.js), вырезая каждую функцию целиком.
  const src = readFileSync(path.join(ROOT, "ui/pages/room.js"), "utf8");
  const fnBody = (name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `функция ${name} найдена в room.js`);
    const end = src.indexOf("\nfunction ", start + 1);
    return src.slice(start, end === -1 ? src.length : end);
  };
  assert.match(fnBody("saveBattleSettings"), /noReserve: settings\.noReserve === true/,
    "noReserve сохраняется в rooms/{code}.battleSettings");
  assert.match(fnBody("battlePrepPanel"), /noReserve: saved\.noReserve === true/,
    "noReserve из saved передаётся в buildBattlePrep");
});
