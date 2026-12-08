import test from "node:test";
import assert from "node:assert";
import { readFileSync } from "fs";

test("ui/pages/tests.js: admin start test button checks", () => {
    const code = readFileSync("ui/pages/tests.js", "utf8");

    // 1. admin role & published status for 'Начать' button in staff branch
    assert.match(code, /State\.profile\?\.role === "admin" && test\.status === "published"/);

    // 2. href is #quiz/... and does NOT contain trial
    assert.match(code, /href: `#quiz\/\$\{encodeURIComponent\(test\.id\)\}`/);
    assert.doesNotMatch(code, /href: `#trial/);

    // 3. existing buttons preserved
    assert.match(code, /Редактировать/);
    assert.match(code, /Запустить/);
    assert.match(code, /Открыть/);
    assert.match(code, /Удалить/);
    assert.match(code, /#create-test/);
    assert.match(code, /#launch\//);

    // 4. student branch check
    assert.match(code, /href:\s*`#quiz\//);
});

test("ui/pages/quiz.js: learner flow and admin staff actions", () => {
    const code = readFileSync("ui/pages/quiz.js", "utf8");

    // 1. learner flag
    assert.match(code, /const learner = !staff \|\| \(profile\.role === "admin" && test\.status === "published"\);/);

    // 2. intro inversion
    assert.match(code, /if\s*\(learner\)\s*\{\s*renderStudentIntro\(\);\s*\}\s*else\s*\{\s*renderStaffIntro\(\);\s*\}/);

    // 3. draft gate for non-staff
    assert.match(code, /if\s*\(!staff && test\.status !== "published"\)/);

    // 4. learner stream checks
    assert.match(code, /\}\s*else\s*if\s*\(learner && profile\?\.groupId && profile\?\.orgId\)\s*\{/);
    assert.match(code, /if\s*\(learner && assignment\)\s*\{/);
    assert.match(code, /if\s*\(learner && \(assignment\?\.kind === "training"/);
    assert.match(code, /if\s*\(learner\)\s*\{[^}]*listMyAttemptsForTest/);
    assert.match(code, /if\s*\(learner\)\s*\{[^}]*AUTO_RESUME_KEY/);
    assert.match(code, /buildAttemptOrder\(questions,\s*settings,\s*attempt\.id,\s*learner \|\| trial\)/);

    // 5. auto-save
    assert.match(code, /if\s*\(learner && !trial\)\s*writeLocal\(/);

    // 6. explanations hidden for admin-participant
    assert.match(code, /question\.explanation && !learner && !trial/);

    // 7. staff panel in renderStudentIntro
    assert.match(code, /lt\("quiz\.staffActions"\)/);
    assert.match(code, /#create-test/);
    assert.match(code, /#trial/);
    assert.match(code, /#results/);
    assert.match(code, /#launch/);

    // 8. old patterns absent
    assert.doesNotMatch(code, /buildAttemptOrder\(questions,\s*settings,\s*attempt\.id,\s*!staff \|\| trial\)/);
    assert.doesNotMatch(code, /if\s*\(!staff && !trial\)\s*writeLocal/);
    assert.doesNotMatch(code, /question\.explanation && staff && !trial/);
});
