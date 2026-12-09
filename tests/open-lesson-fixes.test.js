// tests/open-lesson-fixes.test.js — исправления открытого урока:
// 1) капитан-гость и участник могут отправлять решения/голоса (правила и клиент
//    согласованы по полям и по допуску гостя);
// 2) этапы привязаны к одной комнате занятия;
// 3) после последнего этапа открывается итоговый отчёт.
// ВАЖНО: правила Firestore здесь проверяются по их ТЕКСТУ (структурно), а не в
// эмуляторе: живую проверку даёт `npm run test:rules`. Несколько клиентов не запускаются.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const rules = read("firestore.rules");
const battleSrc = read("core/battle.js");

// Вырезает тело `match /имя/{id} { ... }` по парным скобкам.
function matchBlock(name) {
  const start = rules.indexOf(`match /${name}/`);
  assert.ok(start >= 0, `в правилах нет match /${name}/`);
  // Тело начинается после шаблона пути вида /{decisionId}.
  const bodyStart = rules.indexOf("{", rules.indexOf("}", start));
  let depth = 0;
  for (let i = bodyStart; i < rules.length; i++) {
    if (rules[i] === "{") depth++;
    else if (rules[i] === "}" && --depth === 0) return rules.slice(start, i + 1);
  }
  throw new Error("нет закрывающей скобки");
}
const createRule = (block) => block.slice(block.indexOf("allow create"), block.indexOf("allow update") > 0 ? block.indexOf("allow update") : undefined);
const allowedKeys = (rule) => {
  const m = rule.match(/keys\(\)\.hasOnly\(\s*\[([^\]]+)\]/);
  assert.ok(m, "нет списка hasOnly");
  return m[1].split(",").map((x) => x.replace(/["'\s]/g, "")).filter(Boolean).sort();
};
// Поля документа, который клиент передаёт в setDoc(...) внутри функции.
function clientKeys(fnName) {
  const start = battleSrc.indexOf(`export async function ${fnName}`);
  assert.ok(start >= 0, `нет функции ${fnName}`);
  const body = battleSrc.slice(start, battleSrc.indexOf("\n}\n", start));
  const obj = body.match(/setDoc\([^{]*\{([\s\S]*?)\}, \{ merge: false \}/);
  assert.ok(obj, `в ${fnName} не найден setDoc`);
  return obj[1].split(",").map((x) => x.split(":")[0].trim()).filter(Boolean).sort();
}

test("правила: решение капитана допускает гостя, как голос, замена и практика", () => {
  const rule = createRule(matchBlock("captainDecisions"));
  assert.match(rule, /\(hasProfile\(\) \|\| isGuest\(\)\)/, "капитан-гость не отсечён");
  assert.match(createRule(matchBlock("votes")), /\(hasProfile\(\) \|\| isGuest\(\)\)/, "голос гостя по-прежнему допущен");
});

test("правила: допуск гостя не снимает остальных условий решения капитана", () => {
  const rule = createRule(matchBlock("captainDecisions"));
  for (const cond of [
    /inRoomAnyRole\(\)/,                            // участник комнаты
    /request\.resource\.data\.uid == request\.auth\.uid/,
    /isCaptainOf\(request\.auth\.uid\)/,            // именно капитан
    /battleTeamOf\(request\.auth\.uid\)/,           // только своя команда
    /isBattleRoom\(\)/,
    /currentRound/,                                 // только текущий раунд
    /request\.resource\.data\.at == request\.time/
  ]) assert.match(rule, cond);
  assert.match(matchBlock("captainDecisions"), /allow update, delete: if false/, "решение неизменяемо");
});

test("клиент и правила согласованы по полям голоса и решения капитана", () => {
  assert.deepEqual(clientKeys("castVote"), allowedKeys(createRule(matchBlock("votes"))));
  assert.deepEqual(clientKeys("makeCaptainDecision"), allowedKeys(createRule(matchBlock("captainDecisions"))));
});

test("правила: гость не получает права ведущего в battle (ключи и раунды закрыты)", () => {
  assert.match(matchBlock("battleKeys"), /isRoomHost\(\) && isBattleRoom\(\)/);
  assert.match(matchBlock("battleRounds"), /isRoomHost\(\) && isBattleRoom\(\)/);
});

test("отказ правил превращается в понятное сообщение, а не в сырую ошибку Firestore", async () => {
  const src = battleSrc.slice(battleSrc.indexOf("export function battleWriteError"));
  const code = src.slice(0, src.indexOf("\nexport async function castVote")).replace("export function", "function");
  const fn = new Function(`${code}; return battleWriteError;`)();
  const denied = fn({ code: "permission-denied" }, "Голос");
  assert.match(denied.message, /Голос не принят.*Обновите страницу/);
  assert.doesNotMatch(denied.message, /permission-denied|Missing or insufficient/);
  assert.match(fn({ code: "unavailable" }, "Решение отвечающего").message, /нет связи/);
  const plain = new Error("своё");
  assert.equal(fn(plain), plain, "прочие ошибки не подменяются");
  assert.match(battleSrc, /catch \(err\) \{ throw battleWriteError\(err, "Голос"\); \}/);
  assert.match(battleSrc, /catch \(err\) \{ throw battleWriteError\(err, "Решение отвечающего"\); \}/);
});

// ---------- одна комната занятия ----------

test("этапы привязаны к одной комнате: итоговая комната и закрепление ссылаются на исходную", () => {
  const store = read("core/lesson-store.js");
  const attach = store.slice(store.indexOf("async function attachStageRoom"), store.indexOf("// Итоговый тест: ведущий создаёт"));
  assert.match(attach, /parentCode: entry/, "дочерняя комната знает исходную");
  assert.match(attach, /\[field\]: code/, "исходная комната знает дочернюю");
  assert.match(attach, /if \(current\[field\]\) return current\[field\]/, "второй раз комната не создаётся");
  assert.match(attach, /if \(winner !== code\)/, "при гонке лишняя комната удаляется");
  // Battle и практика идут в той же комнате: отдельных createRoom для них нет.
  for (const file of ["core/battle.js", "core/battle-practical.js", "core/practical-store.js", "ui/pages/battle-room.js", "ui/components/battle-practical.js"]) {
    assert.doesNotMatch(read(file), /createRoom\(/, `${file} не создаёт комнат`);
  }
});

test("создание комнат этапов только из сценария занятия, а не из отчёта", () => {
  assert.doesNotMatch(read("ui/pages/lesson-report.js"), /createRoom|startFinalRoom|startReinforcementRoom/);
  assert.doesNotMatch(read("core/lesson-report.js"), /createRoom/);
});

test("отчёт собирается из исходной комнаты и её итоговой комнаты", () => {
  const page = read("ui/pages/lesson-report.js");
  const store = read("core/lesson-store.js");
  // Страница и автосохранение берут источники из ОДНОГО загрузчика — разойтись они не могут.
  assert.match(page, /loadLessonReportSources\(code, run\)/);
  assert.match(store, /loadLessonReportSources\(roomCode, run\)/, "автосохранение берёт те же источники");
  assert.match(store, /soft\("входной тест", \(\) => getRoomHistory\(roomCode\)/);
  assert.match(store, /run\.finalRoomCode \? soft\("итоговый тест", \(\) => getRoomHistory\(run\.finalRoomCode\)/);
});

// ---------- итоговый отчёт ----------

test("после последнего этапа ведущего ведут в итоговый отчёт (переход и пропуск этапа)", () => {
  const room = read("ui/pages/lesson-room.js");
  assert.match(room, /openReportIfFinished\(await advanceLesson\(/);
  assert.match(room, /openReportIfFinished\(await skipLessonStage\(/);
  const fn = room.slice(room.indexOf("function openReportIfFinished"), room.indexOf("async function act"));
  assert.match(fn, /next\?\.stage === "report"/);
  assert.match(fn, /lesson-report\/\$\{encodeURIComponent\(code\)\}/);
  // Проверка поведения функции: переходит только на этапе «report».
  const make = new Function("window", "code", `${fn}; return openReportIfFinished;`);
  const win = { location: { hash: "#room/ABC123" } };
  const open = make(win, "ABC123");
  open({ stage: "final_test" });
  assert.equal(win.location.hash, "#room/ABC123", "до отчёта никуда не уходим");
  assert.deepEqual(open({ stage: "report" }), { stage: "report" }, "значение возвращается дальше");
  assert.equal(win.location.hash, "#lesson-report/ABC123");
});

test("история Live: отчёт сохраняется при закрытии комнаты и при уходе ведущего", () => {
  const room = read("ui/pages/room.js");
  assert.match(room, /maybeAutoSaveLessonHistory\(local, null\)/, "при закрытии комнаты");
  assert.match(room, /maybeAutoSaveLessonHistory\(current, histSaved\)/, "при уходе ведущего");
  const guard = room.slice(room.indexOf("function maybeAutoSaveLessonHistory"), room.indexOf("function toMs"));
  assert.match(guard, /run\.stage !== "report"/, "только на этапе «Отчёт»");
  assert.match(guard, /lesson-report\//, "не сохраняем, пока ведущий правит оценки на странице отчёта");
});

// ---------- сопоставление участников между комнатами ----------
import { alignByName, buildLessonReport } from "../core/lesson-report.js";

const det = (uid, name, c) => ({ uid, name, status: "graded", grade: c * 10, earned: c, max: 10, answered: 10, total: 10, correctCount: c });
const plan = { topic: "Тема", stages: { entry_test: true, battle: false, practical: false, final_test: true, report: true } };
const run = { id: "ABC123", stage: "report", done: { entry_test: true, final_test: true, report: true } };
const report = (entry, final, battle = null) => buildLessonReport({ plan, run, hostName: "Иванов", dateMs: 1, entry: { studentsDetail: entry }, final: { studentsDetail: final }, battle });

test("гость с другим uid в итоговой комнате соединяется по ФИО: одна строка с обоими результатами", () => {
  const r = report([det("e1", "Иванов Иван", 4)], [det("f9", "иванов  иван", 9)]);
  assert.equal(r.people.length, 1, "не две строки");
  assert.equal(r.people[0].uid, "e1");
  assert.ok(r.people[0].final, "итоговый результат подтянут");
  assert.ok(r.notes.some((n) => /соединены по ФИО/.test(n)), "преподаватель видит, что соединено по имени");
});

test("тот же uid — сопоставление по имени не нужно и заметки нет", () => {
  const r = report([det("u1", "Иванов Иван", 4)], [det("u1", "Иванов Иван", 9)]);
  assert.equal(r.people.length, 1);
  assert.ok(!r.notes.some((n) => /соединены по ФИО/.test(n)));
});

test("неоднозначные и разные имена не склеиваются", () => {
  // два однофамильца во входном тесте
  const dup = report([det("e1", "Петров Пётр", 3), det("e2", "Петров Пётр", 8)], [det("f1", "Петров Пётр", 9)]);
  assert.equal(dup.people.length, 3, "не угадываем, кто из двух");
  // совсем другое имя
  const other = report([det("e1", "Иванов Иван", 3)], [det("f1", "Сидоров Сидор", 9)]);
  assert.equal(other.people.length, 2);
  // два незнакомых с одним именем в итоговой комнате
  const loose = report([det("e1", "Иванов Иван", 3)], [det("f1", "Иванов Иван", 9), det("f2", "Иванов Иван", 5)]);
  assert.equal(loose.people.length, 3);
});

test("alignByName: не затирает запись, которая уже есть у якоря в той же комнате", () => {
  const anchor = new Map([["e1", { name: "Иванов Иван" }]]);
  const other = new Map([["e1", { name: "Иванов Иван" }], ["x9", { name: "Иванов Иван" }]]);
  const { map, matched } = alignByName(anchor, other);
  assert.equal(matched.length, 0);
  assert.equal(map.size, 2);
});

test("Battle-снимок с другим uid тоже подтягивается к участнику по ФИО", () => {
  const bp = { uid: "b7", name: "Иванов Иван", teamId: "a", isCaptain: false, isReserve: false, substituted: false, eliminated: false, availableQuestions: 5, participatedQuestions: 5, accuracyPercent: 80, participationPercent: 100, battleGrade: 80 };
  const r = buildLessonReport({
    plan: { ...plan, stages: { ...plan.stages, battle: true } }, run: { ...run, done: { ...run.done, battle: true } },
    hostName: "Иванов", dateMs: 1,
    entry: { studentsDetail: [det("e1", "Иванов Иван", 4)] }, final: null,
    battle: { winner: "a", scores: { a: 5, b: 3 }, players: [bp] }
  });
  assert.equal(r.people.length, 1);
  assert.ok(r.people[0].battle?.available, "результат Battle попал к тому же человеку");
});
