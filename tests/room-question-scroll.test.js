// tests/room-question-scroll.test.js — проверка интеграции прокрутки к вопросу в ui/pages/room.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("ui/pages/room.js содержит импорт createBattleQuestionScroll, создание с align: center и вызов под ролью player", () => {
  const content = fs.readFileSync("ui/pages/room.js", "utf8");

  assert.match(
    content,
    /import\s+\{\s*createBattleQuestionScroll\s*\}\s+from\s+['"]\.\.\/components\/battle-scroll\.js['"]/,
    "должен импортировать createBattleQuestionScroll из ../components/battle-scroll.js"
  );

  assert.match(
    content,
    /createBattleQuestionScroll\([\s\S]*?align:\s*['"]center['"][\s\S]*?\)/,
    "должен создавать scrollParticipantQuestion с align: 'center'"
  );

  assert.match(
    content,
    /if\s*\(\s*role\(\)\s*===\s*['"]player['"]\s*\)\s*\{\s*const\s+qid\s*=\s*liveInfo\(\)\.qid;\s*scrollParticipantQuestion\(qid\s*\?\s*`p:\$\{qid\}`\s*:\s*null\);\s*\}/,
    "должен вызывать scrollParticipantQuestion под role() === 'player' после сборки вида"
  );
});
