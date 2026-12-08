import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./helpers/stub-loader.mjs", import.meta.url);
globalThis.__SB = { profile: { uid: "captain1", role: "teacher", orgId: "o1", fullName: "Иванов" }, calls: [], staff: true };

const store = new Map();
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v, (k, val) => val === undefined ? null : val)));
const snapOf = (path) => ({ id: path.split("/").pop(), exists: () => store.has(path), data: () => clone(store.get(path)) });
const writes = [];

globalThis.__FB = {
  doc: (_db, ...segs) => ({ path: segs.join("/") }),
  collection: (_db, ...segs) => ({ path: segs.join("/"), __col: true }),
  serverTimestamp: () => ({ __ts: true }),
  getDoc: async (ref) => snapOf(ref.path),
  getDocs: async (q) => {
    const col = q[0];
    const prefix = `${col.path}/`;
    const docs = [];
    for (const [path, data] of store) {
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) {
        docs.push({ id: path.slice(prefix.length), data: () => clone(data) });
      }
    }
    return { docs };
  },
  setDoc: async (ref, data) => { writes.push(["set", ref.path]); store.set(ref.path, clone(data)); },
  updateDoc: async (ref, patch) => {
    if (!store.has(ref.path)) throw new Error("not-found");
    writes.push(["update", ref.path]);
    const data = store.get(ref.path);
    for (const [k, v] of Object.entries(patch)) {
      if (k.includes(".")) {
        const [p1, p2] = k.split(".");
        data[p1] = { ...(data[p1] || {}), [p2]: clone(v) };
      } else {
        data[k] = clone(v);
      }
    }
    store.set(ref.path, data);
  },
  writeBatch: () => {
    const ops = [];
    return {
      update: (ref, patch) => ops.push(["update", ref.path, clone(patch)]),
      commit: async () => { for (const [k, path, data] of ops) { writes.push([k, path]); store.set(path, { ...(store.get(path) || {}), ...data }); } }
    };
  },
  runTransaction: async (_db, fn) => {
    const pending = [];
    const tx = {
      get: async (ref) => snapOf(ref.path),
      update: (ref, patch) => pending.push([ref.path, patch]),
      set: (ref, data) => pending.push([ref.path, data, true])
    };
    const result = await fn(tx);
    for (const [path, data, replace] of pending) store.set(path, replace ? clone(data) : { ...store.get(path), ...clone(data) });
    return result;
  }
};

const lesson = await import("../core/lesson-store.js");
const { normalizePlan } = await import("../core/lesson-plan.js");

test("startReinforcementRoom writes reinforcementFormat and fields", async () => {
  store.clear();
  const R = "RABCDE";
  const plan = normalizePlan({
    topic: "Test",
    stages: { reinforcement: true },
    reinforcement: { questions: [{ type: "single", text: "Q?", options: [{ text: "A", correct: true }] }] }
  });
  store.set(`rooms/${R}`, { code: R, lesson: { stage: "reinforcement", planId: "P1" } });
  // Состав Battle: команды A и B записаны в players/{uid}.teamId.
  store.set(`rooms/${R}/players/u1`, { name: "Player 1", teamId: "a" });
  store.set(`rooms/${R}/players/u2`, { name: "Player 2", teamId: "b" });

  await lesson.startReinforcementRoom({ entryCode: R, plan, lessonId: "P1", profile: globalThis.__SB.profile });

  const room = store.get(`rooms/${R}`);
  assert.equal(room.lesson.reinforcementFormat, "common");
  assert.equal(room.testId, "reinforce__P1");
  assert.equal(room.questionCount, 1);
  assert.deepEqual(room.order, [0]);
  assert.equal(room.liveState, "waiting");
  assert.ok(room.revealNs.startsWith("r"));
});

test("startReinforcementRoom format separate", async () => {
  store.clear();
  const R = "RBCDEF";
  const plan = normalizePlan({
    topic: "Test",
    stages: { reinforcement: true },
    reinforcement: {
      questionFormat: "separate",
      teamQuestions: {
        a: [{ type: "single", text: "QA?", options: [{ text: "A", correct: true }] }],
        b: [{ type: "single", text: "QB?", options: [{ text: "A", correct: true }] }]
      }
    }
  });
  store.set(`rooms/${R}`, { code: R, lesson: { stage: "reinforcement", planId: "P1" } });
  store.set(`rooms/${R}/players/u1`, { name: "P1", teamId: "a" });
  store.set(`rooms/${R}/players/u2`, { name: "P2", teamId: "b" });

  await lesson.startReinforcementRoom({ entryCode: R, plan, lessonId: "P1", profile: globalThis.__SB.profile });

  const room = store.get(`rooms/${R}`);
  assert.equal(room.lesson.reinforcementFormat, "separate");
  assert.ok(!room.test);
  assert.equal(room.questionCount, 1);
  assert.ok(store.has(`rooms/${R}/blitz/a`));
  assert.ok(store.has(`rooms/${R}/blitz/b`));
  assert.equal(store.get(`rooms/${R}/blitz/a`).format, "separate");
});

test("saveReinforcementTeams: only changed docs", async () => {
  store.clear();
  const R = "RCDEFG";
  store.set(`rooms/${R}`, { code: R, lesson: { stage: "reinforcement" } });
  store.set(`rooms/${R}/players/u1`, { name: "P1", reinfTeamId: "a" });
  store.set(`rooms/${R}/players/u2`, { name: "P2" });

  writes.length = 0;
  const res = await lesson.saveReinforcementTeams({ code: R, teams: { a: ["u1"], b: ["u2"] } });
  assert.equal(res.changed, 1);
  assert.equal(store.get(`rooms/${R}/players/u2`).reinfTeamId, "b");

  writes.length = 0;
  const res2 = await lesson.saveReinforcementTeams({ code: R, teams: { a: ["u1"], b: ["u2"] } });
  assert.equal(res2.changed, 0);
});

test("revealBlitzQuestion: idempotent and correct data", async () => {
  store.clear();
  const R = "RDEFGH";
  store.set(`rooms/${R}/blitz/a`, { teamId: "a", reveals: {} });

  const key = { points: 2, explanation: "Exp" };
  const ok = await lesson.revealBlitzQuestion({ code: R, team: "a", position: 0, key });
  assert.equal(ok, true);

  const blitz = store.get(`rooms/${R}/blitz/a`);
  assert.ok(blitz.reveals["0"]);
  assert.equal(blitz.reveals["0"].points, 2);

  const again = await lesson.revealBlitzQuestion({ code: R, team: "a", position: 0, key });
  assert.equal(again, false);
});
