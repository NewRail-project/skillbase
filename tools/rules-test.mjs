#!/usr/bin/env node
// Проверка firestore.rules через Firebase Rules API (projects.test).

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DB = "/databases/(default)/documents";
const ORG = "default-org";
const ISO = "2026-01-01T00:00:00Z";

// Публичные OAuth-реквизиты Firebase CLI.
const CLI_CLIENT_ID = "563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com";
const CLI_CLIENT_SECRET = "j9iVZfS8kkCEFUPaAeJV0sAi";

function configPath() {
    if (process.env.FIREBASE_CONFIGSTORE) {
        return process.env.FIREBASE_CONFIGSTORE;
    }

    if (process.platform === "win32" && process.env.APPDATA) {
        return join(
            process.env.APPDATA,
            "configstore",
            "firebase-tools.json"
        );
    }

    return join(
        homedir(),
        ".config",
        "configstore",
        "firebase-tools.json"
    );
}

async function accessToken() {
    if (process.env.FIREBASE_ACCESS_TOKEN) {
        return process.env.FIREBASE_ACCESS_TOKEN;
    }

    let cfg;

    try {
        cfg = JSON.parse(readFileSync(configPath(), "utf8"));
    } catch {
        throw new Error(
            "Не найден вход Firebase CLI. Выполните: firebase login"
        );
    }

    const tokens = cfg.tokens || {};

    if (
        tokens.access_token &&
        tokens.expires_at > Date.now() + 60_000
    ) {
        return tokens.access_token;
    }

    if (!tokens.refresh_token) {
        throw new Error(
            "Нет refresh token. Выполните: firebase login"
        );
    }

    const response = await fetch(
        "https://oauth2.googleapis.com/token",
        {
            method: "POST",
            headers: {
                "content-type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
                client_id: CLI_CLIENT_ID,
                client_secret: CLI_CLIENT_SECRET,
                refresh_token: tokens.refresh_token,
                grant_type: "refresh_token"
            })
        }
    );

    const json = await response.json();

    if (!response.ok || !json.access_token) {
        throw new Error(
            `Не удалось обновить токен Firebase CLI: ${
                json.error_description || json.error || response.status
            }`
        );
    }

    return json.access_token;
}

function projectId() {
    const config = JSON.parse(
        readFileSync(join(ROOT, ".firebaserc"), "utf8")
    );

    const project =
        config.projects?.default ||
        config.projects?.production;

    if (!project) {
        throw new Error(
            "Не найден project ID в .firebaserc"
        );
    }

    return project;
}

// Снимок попытки для кейсов с гейтингом материалов.
function attemptDoc(overrides = {}) {
    return {
        userId: "student1",
        userEmail: "student1@example.com",
        orgId: ORG,
        testId: "t1",
        testTitle: "Тест",
        assignmentId: "a1",
        answers: {},
        status: "in_progress",
        attemptNo: 1,
        deadlineAt: null,
        userName: "Test User",
        groupId: "default-group",
        ...overrides
    };
}

// Моки задания a1 нужного типа (training/exam).
function assignmentMocks(kind = "training") {
    return [
        {
            function: "exists",
            args: [{ exactValue: `${DB}/assignments/a1` }],
            result: { value: true }
        },
        {
            function: "get",
            args: [{ exactValue: `${DB}/assignments/a1` }],
            result: {
                value: {
                    data: { status: "active", groupId: "default-group", orgId: ORG, kind, deadline: null }
                }
            }
        }
    ];
}

function userDoc(uid, role, orgId = ORG, extra = {}) {
    return {
        uid,
        email: `${uid}@example.com`,
        role,
        orgId,
        groupId:
            extra.groupId ||
            (orgId === "default-org" ? "default-group" : ""),
        fullName: extra.fullName || "Test User",
        ui: "education",
        createdAt: ISO,
        ...extra
    };
}

function profileMocks(uid, role, orgId = ORG, extra = {}) {
    const path = `${DB}/users/${uid}`;
    const data = userDoc(uid, role, orgId, extra);

    return [
        {
            function: "exists",
            args: [{ exactValue: path }],
            result: { value: true }
        },
        {
            function: "get",
            args: [{ exactValue: path }],
            result: { value: { data } }
        }
    ];
}

// Моки комнаты r1: ведущий teacher1, вопрос открыт на номер questionId.
function roomMocks(questionId = "3", phase = "opened", overrides = {}) {
    return [
        {
            function: "get",
            args: [{ exactValue: `${DB}/rooms/r1` }],
            result: {
                value: {
                    data: {
                        hostId: "teacher1",
                        orgId: ORG,
                        status: "active",
                        phase,
                        currentQuestionId: questionId,
                        ...overrides
                    }
                }
            }
        },
        {
            function: "exists",
            args: [{ exactValue: `${DB}/rooms/r1/players/student1` }],
            result: { value: true }
        }
    ];
}

// Моки документа players/{uid} для playerDoc() внутри /answers/.
function playerMock(uid, observer) {
    const path = `${DB}/rooms/r1/players/${uid}`;
    const data = { uid, playerId: uid, observer, name: "Test User" };
    return [
        {
            function: "exists",
            args: [{ exactValue: path }],
            result: { value: true }
        },
        {
            function: "get",
            args: [{ exactValue: path }],
            result: { value: { data } }
        }
    ];
}

// ---------- Моки Skillbase Battle ----------

// Документ комнаты в battle-режиме: ведущий teacher1.
function battleRoomDocData(overrides = {}) {
    return {
        key: "ABC123",
        code: "ABC123",
        orgId: ORG,
        hostId: "teacher1",
        status: "active",
        mode: "battle",
        ...overrides
    };
}

// Моки комнаты r1 в battle-режиме.
function battleRoomMocks(overrides = {}) {
    return [
        {
            function: "get",
            args: [{ exactValue: `${DB}/rooms/r1` }],
            result: { value: { data: battleRoomDocData(overrides) } }
        }
    ];
}

// Документ battle: активный раунд 1 в фазе голосования.
function battleDocData(overrides = {}) {
    return {
        key: "battle",
        orgId: ORG,
        hostId: "teacher1",
        status: "active",
        currentRound: { index: 1, status: "voting" },
        ...overrides
    };
}

// Моки документа rooms/r1/battle.
function battleDocMocks(overrides = {}) {
    return [
        {
            function: "get",
            args: [{ exactValue: `${DB}/rooms/r1/battle/state` }],
            result: { value: { data: battleDocData(overrides) } }
        }
    ];
}

// Документ участника с battle-полями (по умолчанию — игрок team1).
function battlePlayerData(uid, overrides = {}) {
    return {
        uid,
        playerId: uid,
        name: "Player",
        observer: false,
        role: "player",
        joinedAt: ISO,
        teamId: "team1",
        isCaptain: false,
        isReserve: false,
        ...overrides
    };
}

// Моки игрока: exists + get для inRoomAnyRole/battlePlayerDoc.
function battlePlayerMocks(uid, overrides = {}) {
    const path = `${DB}/rooms/r1/players/${uid}`;
    return [
        { function: "exists", args: [{ exactValue: path }], result: { value: true } },
        { function: "get", args: [{ exactValue: path }], result: { value: { data: battlePlayerData(uid, overrides) } } }
    ];
}

// Моки «пользователь не в комнате»: оба exists ложны.
function notInRoomMocks(uid) {
    return [
        { function: "exists", args: [{ exactValue: `${DB}/rooms/r1/players/${uid}` }], result: { value: false } },
        { function: "exists", args: [{ exactValue: `${DB}/rooms/r1/observers/${uid}` }], result: { value: false } }
    ];
}

// Документ голоса "{roundId}_{uid}".
function battleVoteData(uid, overrides = {}) {
    return {
        voteId: `1_${uid}`,
        uid,
        roundId: 1,
        teamId: "team1",
        selected: [0],
        at: ISO,
        ...overrides
    };
}

function testDoc(overrides = {}) {
    return {
        id: "t1",
        title: "Тест",
        authorId: "teacher1",
        orgId: ORG,
        status: "published",
        version: 1,
        questions: [{ id: "q1" }],
        createdAt: ISO,
        ...overrides
    };
}

// Моки автономной комнаты r1: старт 00:00:00, вопрос 20 с + пауза 3 с
// (слот 23 с), 2 вопроса. overrides меняют поля комнаты.
const AUTO_START = "2026-01-01T00:00:00Z";
function autoRoomMocks(overrides = {}) {
    return roomMocks("", "idle", {
        mode: "auto",
        liveState: "in_progress",
        questionSec: 20,
        gapSec: 3,
        questionCount: 2,
        autoStartedAt: AUTO_START,
        autoEndedAt: null,
        ...overrides
    });
}

// Ответ в автономной комнате в момент at (секунды от старта).
function autoAnswerCase(name, expectation, { uid = "student1", qid = "0", atSec, observer = false, role, roomOverrides = {} }) {
    const time = new Date(Date.parse(AUTO_START) + atSec * 1000).toISOString();
    const playerData = { uid, playerId: uid, observer, name: "Test User" };
    if (role) playerData.role = role;
    const path = `${DB}/rooms/r1/players/${uid}`;
    return {
        name,
        expectation,
        request: {
            auth: { uid },
            path: `${DB}/rooms/r1/players/${uid}/answers/${qid}`,
            method: "create",
            resource: { data: { answer: "A", at: time } },
            time
        },
        functionMocks: [
            ...profileMocks(uid, "student"),
            ...autoRoomMocks(roomOverrides),
            { function: "exists", args: [{ exactValue: path }], result: { value: true } },
            { function: "get", args: [{ exactValue: path }], result: { value: { data: playerData } } }
        ]
    };
}

function joinCase(name, expectation, data, roomOverrides = {}) {
    return {
        name,
        expectation,
        request: {
            auth: { uid: "student3" },
            path: `${DB}/rooms/r1/players/student3`,
            method: "create",
            resource: {
                data: {
                    uid: "student3", playerId: "student3", name: "Иванов Иван",
                    joinedAt: ISO, updatedAt: ISO, ...data
                }
            }
        },
        functionMocks: [
            ...profileMocks("student3", "student"),
            ...roomMocks("", "idle", { mode: "auto", liveState: "waiting", ...roomOverrides })
        ]
    };
}

function liveAutoCases() {
    return [
        autoAnswerCase("Авто: ответ на текущий вопрос 0 внутри окна", "ALLOW", { qid: "0", atSec: 10 }),
        autoAnswerCase("Авто: допуск 1 с на сеть после окончания окна", "ALLOW", { qid: "0", atSec: 20.8 }),
        autoAnswerCase("Авто: ответ после окна и допуска (пауза) — отказ", "DENY", { qid: "0", atSec: 21.5 }),
        autoAnswerCase("Авто: вопрос 1 до его начала — отказ", "DENY", { qid: "1", atSec: 10 }),
        autoAnswerCase("Авто: вопрос 1 в своём слоте — разрешён", "ALLOW", { qid: "1", atSec: 28 }),
        autoAnswerCase("Авто: вопрос 0 в слоте вопроса 1 — отказ", "DENY", { qid: "0", atSec: 28 }),
        autoAnswerCase("Авто: несуществующий вопрос 2 — отказ", "DENY", { qid: "2", atSec: 47 }),
        autoAnswerCase("Авто: тест не запущен (waiting) — отказ", "DENY", {
            qid: "0", atSec: 5, roomOverrides: { liveState: "waiting", autoStartedAt: null }
        }),
        autoAnswerCase("Авто: после досрочного завершения — отказ", "DENY", {
            qid: "0", atSec: 10, roomOverrides: { autoEndedAt: "2026-01-01T00:00:05Z" }
        }),
        autoAnswerCase("Авто: комната закрыта — отказ", "DENY", {
            qid: "0", atSec: 10, roomOverrides: { status: "closed" }
        }),
        autoAnswerCase("Авто: наблюдатель (флаг observer) не отвечает", "DENY", {
            uid: "student2", qid: "0", atSec: 10, observer: true
        }),
        autoAnswerCase("Авто: наблюдатель (role=observer) не отвечает", "DENY", {
            uid: "student2", qid: "0", atSec: 10, observer: false, role: "observer"
        }),
        autoAnswerCase("Авто: участник (role=player) отвечает", "ALLOW", {
            qid: "0", atSec: 10, role: "player"
        }),
        {
            name: "Авто: чужой ответ от имени другого участника — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student2/answers/0`,
                method: "create",
                resource: { data: { answer: "A", at: "2026-01-01T00:00:10Z" } },
                time: "2026-01-01T00:00:10Z"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...autoRoomMocks(),
                ...playerMock("student2", false)
            ]
        },
        joinCase("Роли: вход участником с role=player", "ALLOW", { observer: false, role: "player" }),
        joinCase("Роли: role=observer при observer=false (рассогласование) — отказ", "DENY", { observer: false, role: "observer" }),
        joinCase("Роли: студент входит наблюдателем (role=observer, observer=true)", "ALLOW", { observer: true, role: "observer" }),
        joinCase("Роли: произвольное значение role — отказ", "DENY", { observer: false, role: "admin" }),
        joinCase("Регистрация закрыта — новый участник не входит", "DENY",
            { observer: false, role: "player" }, { registrationOpen: false }),
        joinCase("Регистрация открыта — новый участник входит", "ALLOW",
            { observer: false, role: "player" }, { registrationOpen: true }),
        joinCase("Комната закрыта — вход запрещён", "DENY",
            { observer: false, role: "player" }, { status: "closed" }),
        {
            name: "Роли: участник не меняет роль после входа",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: true, role: "observer", joinedAt: ISO }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "Иван", observer: false, role: "player",
                joinedAt: ISO, updatedAt: ISO
            },
            functionMocks: []
        },
        {
            name: "Роли: повторный вход обновляет только updatedAt (проба часов)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: false, role: "player", joinedAt: ISO }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "Иван", observer: false, role: "player",
                joinedAt: ISO, updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "Авто: участник не пишет очки (scores)",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/scores/student1`,
                method: "create",
                resource: { data: { uid: "student1", score: 9999 } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...autoRoomMocks()
            ]
        },
        {
            name: "Авто: участник не запускает тест (update комнаты)",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, status: "active", mode: "auto", liveState: "waiting" } },
            newDoc: { hostId: "teacher1", orgId: ORG, status: "active", mode: "auto", liveState: "in_progress" },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...autoRoomMocks()
            ]
        },
        {
            name: "Авто: ведущий запускает тест один раз (update комнаты)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, status: "active", mode: "auto", liveState: "waiting" } },
            newDoc: { hostId: "teacher1", orgId: ORG, status: "active", mode: "auto", liveState: "in_progress", autoStartedAt: AUTO_START },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...autoRoomMocks()
            ]
        },
        {
            name: "Авто: ведущий пишет рейтинг (scores)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/scores/student1`,
                method: "create",
                resource: { data: { uid: "student1", score: 3, max: 4, correctCount: 2 } }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...autoRoomMocks()
            ]
        },
        {
            name: "Авто: участник не читает чужие ответы",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student2/answers/0`,
                method: "get"
            },
            resource: { data: { answer: "A" } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...autoRoomMocks()
            ]
        }
    ];
}

// ---------- Предметы и темы ----------

const SUBJECT_KEYS = {
    orgId: ORG,
    title: "Электрические машины",
    description: "",
    order: 0,
    status: "active",
    createdBy: "teacher1",
    createdAt: ISO,
    updatedAt: ISO
};

function subjectDoc(overrides = {}) {
    return { ...SUBJECT_KEYS, ...overrides };
}

function topicDoc(overrides = {}) {
    return {
        orgId: ORG,
        subjectId: "s1",
        title: "Тяговые двигатели",
        description: "",
        order: 0,
        status: "active",
        createdBy: "teacher1",
        createdAt: ISO,
        updatedAt: ISO,
        ...overrides
    };
}

// Моки предмета s1 для правила create у тем.
function subjectMock(subjectId = "s1", orgId = ORG) {
    const path = `${DB}/subjects/${subjectId}`;
    return [
        {
            function: "exists",
            args: [{ exactValue: path }],
            result: { value: true }
        },
        {
            function: "get",
            args: [{ exactValue: path }],
            result: { value: { data: { orgId, title: "Предмет" } } }
        }
    ];
}

function subjectCases() {
    return [
        // ---------- чтение ----------
        {
            name: "Предметы: студент читает предмет своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/subjects/s1`,
                method: "get"
            },
            resource: { data: subjectDoc() },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Предметы: студент не читает предмет чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/subjects/s-other`,
                method: "get"
            },
            resource: { data: subjectDoc({ orgId: "other-org" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Предметы: анонимный гость не читает предметы",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/subjects/s1`,
                method: "get"
            },
            resource: { data: subjectDoc() },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Предметы: сотрудник читает отсутствующий предмет",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-none`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher")
        },
        // ---------- создание ----------
        {
            name: "Предметы: преподаватель создаёт предмет своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-new`,
                method: "create",
                resource: { data: subjectDoc() }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: администратор создаёт предмет",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/subjects/s-admin`,
                method: "create",
                resource: { data: subjectDoc({ createdBy: "admin1" }) }
            },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Предметы: преподаватель с ограничением групп управляет предметами",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher3" },
                path: `${DB}/subjects/s-grouped`,
                method: "create",
                resource: { data: subjectDoc({ createdBy: "teacher3" }) }
            },
            functionMocks: profileMocks("teacher3", "teacher", ORG, {
                teacherGroups: ["group-a"]
            })
        },
        {
            name: "Предметы: студент не создаёт предмет",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/subjects/s-student`,
                method: "create",
                resource: { data: subjectDoc({ createdBy: "student1" }) }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Предметы: нельзя создать предмет в чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-foreign`,
                method: "create",
                resource: { data: subjectDoc({ orgId: "other-org" }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: нельзя подменить автора при создании",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-spoof`,
                method: "create",
                resource: { data: subjectDoc({ createdBy: "student1" }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: пустое название — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-empty`,
                method: "create",
                resource: { data: subjectDoc({ title: "   " }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: название длиннее 120 символов — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-long`,
                method: "create",
                resource: { data: subjectDoc({ title: "Б".repeat(121) }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: некорректный тип названия (число) — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-type`,
                method: "create",
                resource: { data: subjectDoc({ title: 5 }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: дробный order — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-frac`,
                method: "create",
                resource: { data: subjectDoc({ order: 1.5 }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: отрицательный order — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-neg`,
                method: "create",
                resource: { data: subjectDoc({ order: -1 }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: строка вместо числа order — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-str`,
                method: "create",
                resource: { data: subjectDoc({ order: "1" }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: создание сразу в архиве — отказ (только active)",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-arch`,
                method: "create",
                resource: { data: subjectDoc({ status: "archived" }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: неизвестное поле — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s-hack`,
                method: "create",
                resource: { data: { ...subjectDoc(), hack: 1 } }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        // ---------- изменение ----------
        {
            name: "Предметы: преподаватель архивирует предмет",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s1`,
                method: "update",
                requestResource: true
            },
            existingDoc: subjectDoc(),
            newDoc: subjectDoc({ status: "archived", updatedAt: "2026-01-02T00:00:00Z" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: студент не изменяет предмет",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/subjects/s1`,
                method: "update",
                requestResource: true
            },
            existingDoc: subjectDoc(),
            newDoc: subjectDoc({ title: "Взлом" }),
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Предметы: преподаватель другой организации не изменяет предмет",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/subjects/s1`,
                method: "update",
                requestResource: true
            },
            existingDoc: subjectDoc({ orgId: "other-org" }),
            newDoc: subjectDoc({ orgId: "other-org", title: "Чужое" }),
            functionMocks: profileMocks("teacher2", "teacher")
        },
        {
            name: "Предметы: нельзя перенести предмет в другую организацию",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s1`,
                method: "update",
                requestResource: true
            },
            existingDoc: subjectDoc(),
            newDoc: subjectDoc({ orgId: "other-org" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: нельзя подменить автора при изменении",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s1`,
                method: "update",
                requestResource: true
            },
            existingDoc: subjectDoc(),
            newDoc: subjectDoc({ createdBy: "student1" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Предметы: изменение с пустым названием — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s1`,
                method: "update",
                requestResource: true
            },
            existingDoc: subjectDoc(),
            newDoc: subjectDoc({ title: "" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        // ---------- темы ----------
        {
            name: "Темы: студент читает тему своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t1`,
                method: "get"
            },
            resource: { data: topicDoc() },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: студент не читает тему чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-other`,
                method: "get"
            },
            resource: { data: topicDoc({ orgId: "other-org" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: преподаватель создаёт тему своего предмета",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-new`,
                method: "create",
                resource: { data: topicDoc() }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...subjectMock("s1")
            ]
        },
        {
            name: "Темы: нельзя создать тему на предмет чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-foreign`,
                method: "create",
                resource: { data: topicDoc() }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...subjectMock("s1", "other-org")
            ]
        },
        {
            name: "Темы: нельзя создать тему на несуществующий предмет",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-none`,
                method: "create",
                resource: { data: topicDoc({ subjectId: "s-none" }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/subjects/s-none` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Темы: студент не создаёт тему",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-student`,
                method: "create",
                resource: { data: topicDoc({ createdBy: "student1" }) }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...subjectMock("s1")
            ]
        },
        {
            name: "Темы: пустое название темы — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-empty`,
                method: "create",
                resource: { data: topicDoc({ title: "" }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...subjectMock("s1")
            ]
        },
        {
            name: "Темы: отрицательный order — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-neg`,
                method: "create",
                resource: { data: topicDoc({ order: -2 }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...subjectMock("s1")
            ]
        },
        {
            name: "Темы: нельзя подменить автора темы",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-spoof`,
                method: "create",
                resource: { data: topicDoc({ createdBy: "student1" }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...subjectMock("s1")
            ]
        },
        {
            name: "Темы: преподаватель архивирует тему",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ status: "archived", updatedAt: "2026-01-02T00:00:00Z" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: преподаватель меняет порядок темы (order)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ order: 3, updatedAt: "2026-01-02T00:00:00Z" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: студент не меняет порядок темы",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ order: 5 }),
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: нельзя сменить предмет темы",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ subjectId: "s2" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: нельзя перенести тему в другую организацию",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ orgId: "other-org" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: студент не изменяет тему",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ title: "Взлом" }),
            functionMocks: profileMocks("student1", "student")
        },
        {
            // ЭТАП 4: «published» теперь допустимый статус темы (набор
            // расширен: draft/planned/published/active/archived).
            name: "Темы: преподаватель публикует тему (published)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ status: "published", updatedAt: "2026-01-02T00:00:00Z" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: преподаватель создаёт тему-черновик",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-draft`,
                method: "create",
                resource: { data: topicDoc({ status: "draft", groupId: "" }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...subjectMock("s1")
            ]
        },
        {
            // Студентам черновики запрещены правилами, а не только UI.
            name: "Темы: студент не читает черновик",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-draft`,
                method: "get"
            },
            resource: { data: topicDoc({ status: "draft" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: студент не читает запланированную тему",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-planned`,
                method: "get"
            },
            resource: { data: topicDoc({ status: "planned" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: студент читает опубликованную тему своей группы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-pub`,
                method: "get"
            },
            resource: { data: topicDoc({ status: "published", groupId: "default-group" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: студент читает опубликованную тему без группы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-pub-all`,
                method: "get"
            },
            resource: { data: topicDoc({ status: "published", groupId: "" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Темы: студент не читает тему чужой группы",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t-other-group`,
                method: "get"
            },
            resource: { data: topicDoc({ status: "published", groupId: "group-2" }) },
            functionMocks: profileMocks("student1", "student")
        },
        {
            // ЭТАП 4: расписании темы — даты timestamp, группа строкой.
            name: "Темы: преподаватель задаёт расписание темы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({
                groupId: "default-group",
                lessonDate: "2026-11-20T09:00:00Z",
                openDate: "2026-11-18T00:00:00Z",
                closeDate: "2026-12-01T00:00:00Z",
                publishDate: "2026-11-17T00:00:00Z",
                dueDate: "2026-11-30T00:00:00Z",
                updatedAt: "2026-01-02T00:00:00Z"
            }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: даты расписания строками — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ openDate: "2026-11-18" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: groupId не строкой — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ groupId: 42 }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: неизвестное поле расписания — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ startDate: "2026-11-18T00:00:00Z" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: недопустимый статус bogus — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: topicDoc(),
            newDoc: topicDoc({ status: "bogus" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Темы: администратор организации удаляет тему",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/topics/t1`,
                method: "delete"
            },
            resource: { data: topicDoc() },
            functionMocks: profileMocks("admin1", "admin")
        }
    ];
}

// Кейсы правил Skillbase Battle: battle-документ, голоса, решения
// капитанов, замены, события, battle-поля players, очки, ключи вопросов.
function battleCases() {
    const at = ISO;
    return [
        // ---------- rooms/r1/battle ----------
        {
            name: "Battle: ведущий создаёт battle-документ",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "create",
                resource: {
                    data: { key: "battle", orgId: ORG, hostId: "teacher1", status: "active" }
                }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: студент не создаёт battle-документ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "create",
                resource: {
                    data: { key: "battle", orgId: ORG, hostId: "student1", status: "active" }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: преподаватель не-ведущий не создаёт battle-документ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "create",
                resource: {
                    data: { key: "battle", orgId: ORG, hostId: "teacher2", status: "active" }
                }
            },
            functionMocks: [
                ...profileMocks("teacher2", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: ведущий обновляет battle-документ",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "update",
                requestResource: true
            },
            resource: { data: battleDocData() },
            newDoc: battleDocData({ status: "finished" }),
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: участник не меняет battle-документ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "update",
                requestResource: true
            },
            resource: { data: battleDocData() },
            newDoc: battleDocData({ status: "finished" }),
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: пользователь чужой организации не читает battle-документ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "get"
            },
            resource: { data: battleDocData({ orgId: "other-org" }) },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...notInRoomMocks("student1")
            ]
        },
        {
            name: "Battle: участник комнаты читает battle-документ",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battle/state`,
                method: "get"
            },
            resource: { data: battleDocData() },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        // ---------- rooms/r1/votes ----------
        {
            name: "Battle: участник голосует за свою команду",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1") },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: голос за чужую команду — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1", { teamId: "team2" }) },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: голос от имени другого пользователя — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1", { uid: "student2" }) },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: голос после закрытия раунда — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1") },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "revealing" } }),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: смена своего голоса пока голосование открыто — разрешено",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "update",
                requestResource: true,
                time: at
            },
            resource: { data: battleVoteData("student1") },
            newDoc: battleVoteData("student1", { selected: [1] }),
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: смена голоса после закрытия раунда — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "update",
                requestResource: true,
                time: at
            },
            resource: { data: battleVoteData("student1") },
            newDoc: battleVoteData("student1", { selected: [1] }),
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "revealing" } }),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: смена чужого голоса — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student2`,
                method: "update",
                requestResource: true,
                time: at
            },
            resource: { data: battleVoteData("student2") },
            newDoc: battleVoteData("student2", { selected: [1] }),
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: смена голоса с переносом в другую команду — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "update",
                requestResource: true,
                time: at
            },
            resource: { data: battleVoteData("student1") },
            newDoc: battleVoteData("student1", { teamId: "team2" }),
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: удаление голоса — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "delete"
            },
            resource: { data: battleVoteData("student1") },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: запасной не голосует",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1") },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1", { isReserve: true })
            ]
        },
        {
            name: "Battle: наблюдатель не голосует",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1") },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1", { observer: true, role: "observer" })
            ]
        },
        {
            name: "Battle: пользователь вне комнаты не голосует",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "create",
                resource: { data: battleVoteData("student1") },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...notInRoomMocks("student1")
            ]
        },
        {
            name: "Battle: капитан читает голос своей команды",
            expectation: "ALLOW",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "get"
            },
            resource: { data: battleVoteData("student1") },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: капитан чужой команды не читает голос",
            expectation: "DENY",
            request: {
                auth: { uid: "captain2" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "get"
            },
            resource: { data: battleVoteData("student1") },
            functionMocks: [
                ...profileMocks("captain2", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("captain2", { isCaptain: true, teamId: "team2" })
            ]
        },
        {
            name: "Battle: обычный участник не читает чужой голос",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/votes/1_student1`,
                method: "get"
            },
            resource: { data: battleVoteData("student1") },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("student2")
            ]
        },
        // ---------- rooms/r1/captainDecisions ----------
        {
            name: "Battle: капитан создаёт решение в фазе ответа",
            expectation: "ALLOW",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/captainDecisions/1_captain1`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_captain1",
                        uid: "captain1",
                        roundId: 1,
                        teamId: "team1",
                        decision: 0,
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "answering" } }),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: капитан-гость (анонимный вход) создаёт решение в фазе ответа",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guestcap", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1/captainDecisions/1_guestcap`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_guestcap",
                        uid: "guestcap",
                        roundId: 1,
                        teamId: "team1",
                        decision: 0,
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guestcap` }], result: { value: false } },
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "answering" } }),
                ...battlePlayerMocks("guestcap", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: гость-не капитан не создаёт решение",
            expectation: "DENY",
            request: {
                auth: { uid: "guestplayer", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1/captainDecisions/1_guestplayer`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_guestplayer",
                        uid: "guestplayer",
                        roundId: 1,
                        teamId: "team1",
                        decision: 0,
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guestplayer` }], result: { value: false } },
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "answering" } }),
                ...battlePlayerMocks("guestplayer", { teamId: "team1" })
            ]
        },
        {
            name: "Battle: капитан-гость не пишет решение за чужую команду",
            expectation: "DENY",
            request: {
                auth: { uid: "guestcap2", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1/captainDecisions/1_guestcap2`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_guestcap2",
                        uid: "guestcap2",
                        roundId: 1,
                        teamId: "team1",
                        decision: 0,
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guestcap2` }], result: { value: false } },
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "answering" } }),
                ...battlePlayerMocks("guestcap2", { isCaptain: true, teamId: "team2" })
            ]
        },
        {
            name: "Battle: не-капитан не создаёт решение",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/captainDecisions/1_student1`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_student1",
                        uid: "student1",
                        roundId: 1,
                        teamId: "team1",
                        decision: 0,
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "answering" } }),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: капитан не пишет решение за чужую команду",
            expectation: "DENY",
            request: {
                auth: { uid: "captain2" },
                path: `${DB}/rooms/r1/captainDecisions/1_captain2`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_captain2",
                        uid: "captain2",
                        roundId: 1,
                        teamId: "team1",
                        decision: 0,
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain2", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "answering" } }),
                ...battlePlayerMocks("captain2", { isCaptain: true, teamId: "team2" })
            ]
        },
        {
            name: "Battle: капитан выбирает способ ответа, пока открыто голосование",
            expectation: "ALLOW",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/captainDecisions/1_captain1`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_captain1",
                        uid: "captain1",
                        roundId: 1,
                        teamId: "team1",
                        decision: { mode: "vote" },
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "voting" } }),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: капитан решает спор в статусе tiebreak",
            expectation: "ALLOW",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/captainDecisions/1_tb_captain1`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_tb_captain1",
                        uid: "captain1",
                        roundId: 1,
                        teamId: "team1",
                        decision: { mode: "vote" },
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "tiebreak" } }),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: решение спора вне статуса tiebreak — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/captainDecisions/1_tb_captain1`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_tb_captain1",
                        uid: "captain1",
                        roundId: 1,
                        teamId: "team1",
                        decision: { mode: "vote" },
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "voting" } }),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: выбор способа ответа в статусе tiebreak — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/captainDecisions/1_captain1`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_captain1",
                        uid: "captain1",
                        roundId: 1,
                        teamId: "team1",
                        decision: { mode: "vote" },
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "tiebreak" } }),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        {
            name: "Battle: капитан не пишет решение чужого игрока (id другого uid)",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/captainDecisions/1_tb_captain2`,
                method: "create",
                resource: {
                    data: {
                        decisionId: "1_tb_captain2",
                        uid: "captain1",
                        roundId: 1,
                        teamId: "team1",
                        decision: { mode: "vote" },
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks({ currentRound: { index: 1, status: "tiebreak" } }),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" })
            ]
        },
        // ---------- rooms/r1/battleKeys ----------
        {
            name: "Battle: ведущий читает ключи вопросов битвы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/battleKeys/q0`,
                method: "get"
            },
            resource: { data: { questionId: "q0", correct: [1] } },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: ведущий пишет ключи вопросов битвы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/battleKeys/q0`,
                method: "create",
                resource: { data: { questionId: "q0", correct: [1] } }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: участник не читает ключи вопросов битвы",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battleKeys/q0`,
                method: "get"
            },
            resource: { data: { questionId: "q0", correct: [1] } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: капитан не читает ключи вопросов битвы",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/battleKeys/q0`,
                method: "get"
            },
            resource: { data: { questionId: "q0", correct: [1] } },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("captain1", { isCaptain: true })
            ]
        },
        {
            name: "Battle: участник не пишет ключи вопросов битвы",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battleKeys/q0`,
                method: "create",
                resource: { data: { questionId: "q0", correct: [0] } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: ведущий пишет полную запись раунда",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/battleRounds/main_0`,
                method: "create",
                resource: { data: { index: 0, kind: "main" } }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: ведущий читает полные записи раундов",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/battleRounds/main_0`,
                method: "get"
            },
            resource: { data: { index: 0, kind: "main" } },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: участник не читает полные записи раундов",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/battleRounds/main_0`,
                method: "get"
            },
            resource: { data: { index: 0, kind: "main" } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("student1")
            ]
        },
        {
            name: "Battle: капитан не пишет записи раундов",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/battleRounds/main_0`,
                method: "create",
                resource: { data: { index: 0, kind: "main" } }
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battlePlayerMocks("captain1", { isCaptain: true })
            ]
        },
        {
            name: "История: ведущий дописывает снимок битвы один раз",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ROOM01`,
                method: "update",
                requestResource: true
            },
            resource: { data: { code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 } },
            newDoc: { ...{ code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 }, battle: { version: 1 } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: повторная запись снимка битвы — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ROOM01`,
                method: "update",
                requestResource: true
            },
            resource: { data: { ...{ code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 }, battle: { version: 1 } } },
            newDoc: { ...{ code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 }, battle: { version: 2 } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: нельзя менять другие поля вместе с battle",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ROOM01`,
                method: "update",
                requestResource: true
            },
            resource: { data: { code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 } },
            newDoc: { ...{ code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 }, testId: "other", battle: { version: 1 } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: чужой преподаватель не дописывает битву",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/roomHistory/ROOM01`,
                method: "update",
                requestResource: true
            },
            resource: { data: { code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 } },
            newDoc: { ...{ code: "ROOM01", key: "ROOM01", orgId: ORG, hostId: "teacher1", testId: "t1", version: 1 }, battle: { version: 1 } },
            functionMocks: profileMocks("teacher2", "teacher")
        },
        // ---------- rooms/r1/substitutions ----------
        {
            name: "Battle: ведущий делает замену",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/substitutions/1_teacher1_x`,
                method: "create",
                resource: {
                    data: {
                        subId: "1_teacher1_x",
                        roundId: 1,
                        fromUid: "player1",
                        toUid: "reserve1",
                        teamId: "team1",
                        by: "teacher1",
                        reason: "strategy",
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("player1", { teamId: "team1", isReserve: false }),
                ...battlePlayerMocks("reserve1", { teamId: "team1", isReserve: true })
            ]
        },
        {
            name: "Battle: капитан делает замену в своей команде",
            expectation: "ALLOW",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/substitutions/1_captain1_x`,
                method: "create",
                resource: {
                    data: {
                        subId: "1_captain1_x",
                        roundId: 1,
                        fromUid: "player1",
                        toUid: "reserve1",
                        teamId: "team1",
                        by: "captain1",
                        reason: "strategy",
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" }),
                ...battlePlayerMocks("player1", { teamId: "team1", isReserve: false }),
                ...battlePlayerMocks("reserve1", { teamId: "team1", isReserve: true })
            ]
        },
        {
            name: "Battle: обычный участник не делает замену",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/substitutions/1_student1_x`,
                method: "create",
                resource: {
                    data: {
                        subId: "1_student1_x",
                        roundId: 1,
                        fromUid: "player1",
                        toUid: "reserve1",
                        teamId: "team1",
                        by: "student1",
                        reason: "strategy",
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("student1"),
                ...battlePlayerMocks("player1", { teamId: "team1", isReserve: false }),
                ...battlePlayerMocks("reserve1", { teamId: "team1", isReserve: true })
            ]
        },
        {
            name: "Battle: замена от имени другого пользователя — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" },
                path: `${DB}/rooms/r1/substitutions/1_captain1_x`,
                method: "create",
                resource: {
                    data: {
                        subId: "1_captain1_x",
                        roundId: 1,
                        fromUid: "player1",
                        toUid: "reserve1",
                        teamId: "team1",
                        by: "student1",
                        reason: "strategy",
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("captain1", "student"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("captain1", { isCaptain: true, teamId: "team1" }),
                ...battlePlayerMocks("player1", { teamId: "team1", isReserve: false }),
                ...battlePlayerMocks("reserve1", { teamId: "team1", isReserve: true })
            ]
        },
        {
            name: "Battle: нельзя вывести запасного вместо активного игрока",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/substitutions/1_teacher1_y`,
                method: "create",
                resource: {
                    data: {
                        subId: "1_teacher1_y",
                        roundId: 1,
                        fromUid: "reserve1",
                        toUid: "reserve2",
                        teamId: "team1",
                        by: "teacher1",
                        reason: "strategy",
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("reserve1", { teamId: "team1", isReserve: true }),
                ...battlePlayerMocks("reserve2", { teamId: "team1", isReserve: true })
            ]
        },
        {
            name: "Battle: нельзя вывести активного игрока вместо запасного",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/substitutions/1_teacher1_z`,
                method: "create",
                resource: {
                    data: {
                        subId: "1_teacher1_z",
                        roundId: 1,
                        fromUid: "player1",
                        toUid: "player2",
                        teamId: "team1",
                        by: "teacher1",
                        reason: "strategy",
                        at
                    }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks(),
                ...battleDocMocks(),
                ...battlePlayerMocks("player1", { teamId: "team1", isReserve: false }),
                ...battlePlayerMocks("player2", { teamId: "team1", isReserve: false })
            ]
        },
        // ---------- rooms/r1/events ----------
        {
            name: "Battle: ведущий пишет событие",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/events/1_x`,
                method: "create",
                resource: {
                    data: { eventId: "1_x", type: "round_start", roundId: 1, data: {}, at }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: участник не пишет событие",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/events/1_x`,
                method: "create",
                resource: {
                    data: { eventId: "1_x", type: "round_start", roundId: 1, data: {}, at }
                },
                time: at
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks()
            ]
        },
        // ---------- battle-поля players ----------
        {
            name: "Battle: ведущий пишет battle-поля участника",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: battlePlayerData("student1", { teamId: null, isCaptain: false, isReserve: false })
            },
            newDoc: battlePlayerData("student1", { teamId: "team1", isCaptain: true, updatedAt: at }),
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: участник не пишет battle-поля себе",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: battlePlayerData("student1", { teamId: null, isCaptain: false, isReserve: false })
            },
            newDoc: battlePlayerData("student1", { teamId: "team1", isCaptain: true, updatedAt: at }),
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks()
            ]
        },
        // ---------- очки ----------
        {
            name: "Battle: участник не меняет свой балл",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/scores/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { uid: "student1", score: 10 } },
            newDoc: { uid: "student1", score: 100, updatedAt: at },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...battleRoomMocks()
            ]
        },
        {
            name: "Battle: ведущий начисляет battle-балл",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/scores/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { uid: "student1", score: 10 } },
            newDoc: { uid: "student1", score: 85, updatedAt: at },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...battleRoomMocks()
            ]
        },
        // ---------- закрытые ключи вопросов ----------
        {
            name: "Решения преподавателя (testKeys/lessondec__): сотрудник организации создаёт — разрешено",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/testKeys/lessondec__ABCD23`, method: "create", requestResource: true },
            newDoc: { kind: "lessonDecisions", code: "ABCD23", orgId: ORG, authorId: "teacher1", decisions: { u1: { grade: 5, reason: "ok" } }, updatedAt: ISO },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Решения преподавателя: сотрудник организации читает — разрешено",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/testKeys/lessondec__ABCD23`, method: "get" },
            resource: { data: { kind: "lessonDecisions", orgId: ORG, authorId: "teacher1", decisions: { u1: { grade: 5, reason: "ok" } } } },
            functionMocks: [...profileMocks("teacher1", "teacher")]
        },
        {
            name: "Решения преподавателя: сотрудник другой организации не читает — отказ",
            expectation: "DENY",
            request: { auth: { uid: "admin2" }, path: `${DB}/testKeys/lessondec__ABCD23`, method: "get" },
            resource: { data: { kind: "lessonDecisions", orgId: ORG, authorId: "teacher1", decisions: { u1: { grade: 5, reason: "ok" } } } },
            functionMocks: [...profileMocks("admin2", "admin", "org-other")]
        },
        {
            name: "Решения преподавателя: студент не читает оценки — отказ",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/testKeys/lessondec__ABCD23`, method: "get" },
            resource: { data: { kind: "lessonDecisions", orgId: ORG, authorId: "teacher1", decisions: { u1: { grade: 5, reason: "ok" } } } },
            functionMocks: [...profileMocks("student1", "student"), {
                function: "get",
                args: [{ exactValue: `${DB}/tests/lessondec__ABCD23` }],
                result: { value: null }
            }]
        },
        {
            name: "Результат закрепления (testKeys/lessonreinf__): сотрудник организации создаёт — разрешено",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/testKeys/lessonreinf__ABCD23`, method: "create", requestResource: true },
            newDoc: { kind: "reinforcementResult", code: "ABCD23", orgId: ORG, authorId: "teacher1", snapshot: { studentsDetail: [{ uid: "u1", name: "Иван" }] }, updatedAt: ISO },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Результат закрепления: сотрудник организации читает — разрешено",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/testKeys/lessonreinf__ABCD23`, method: "get" },
            resource: { data: { kind: "reinforcementResult", orgId: ORG, authorId: "teacher1", snapshot: { studentsDetail: [{ uid: "u1", name: "Иван" }] } } },
            functionMocks: [...profileMocks("teacher1", "teacher")]
        },
        {
            name: "Результат закрепления: сотрудник другой организации не читает — отказ",
            expectation: "DENY",
            request: { auth: { uid: "admin2" }, path: `${DB}/testKeys/lessonreinf__ABCD23`, method: "get" },
            resource: { data: { kind: "reinforcementResult", orgId: ORG, authorId: "teacher1", snapshot: { studentsDetail: [{ uid: "u1", name: "Иван" }] } } },
            functionMocks: [...profileMocks("admin2", "admin", "org-other")]
        },
        {
            name: "Результат закрепления: студент не читает оценки — отказ",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/testKeys/lessonreinf__ABCD23`, method: "get" },
            resource: { data: { kind: "reinforcementResult", orgId: ORG, authorId: "teacher1", snapshot: { studentsDetail: [{ uid: "u1", name: "Иван" }] } } },
            functionMocks: [...profileMocks("student1", "student"), {
                function: "get",
                args: [{ exactValue: `${DB}/tests/lessonreinf__ABCD23` }],
                result: { value: null }
            }]
        },
        {
            name: "Battle: игрок без попытки не читает testKeys",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", items: { q1: "A" } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { settings: { showCorrectAfterQuestion: true }, orgId: ORG, status: "published" } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: { data: { testId: "t2" } } }
                }
            ]
        }
    ];
}

function testCases() {
    return [
        ...learningDeleteCases(),
        {
            name: "Студент читает свой профиль",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/users/student1`,
                method: "get"
            },
            resource: {
                data: userDoc("student1", "student")
            }
        },
        {
            name: "Пользователь читает публичный профиль своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student2`,
                method: "get"
            },
            resource: {
                data: {
                    displayName: "Student Two",
                    orgId: ORG
                }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Студент читает опубликованный тест",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/tests/t1`,
                method: "get"
            },
            resource: {
                data: testDoc()
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Студент не читает тест чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/tests/t2`,
                method: "get"
            },
            resource: {
                data: testDoc({ orgId: "other-org" })
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Тесты: анонимный гость читает опубликованный тест",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/tests/t1`,
                method: "get"
            },
            resource: {
                data: testDoc({ status: "published" })
            },
            functionMocks: []
        },
        {
            name: "Тесты: анонимный гость не читает черновик",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/tests/t1`,
                method: "get"
            },
            resource: {
                data: testDoc({ status: "draft" })
            },
            functionMocks: []
        },
        {
            name: "Тесты: сотрудник читает отсутствующий тест",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/tests/t-none`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Тесты: преподаватель не читает тест чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/tests/t-other`,
                method: "get"
            },
            resource: {
                data: testDoc({ orgId: "other-org" })
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Преподаватель читает свой ключ теста",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: {
                    authorId: "teacher1",
                    orgId: ORG,
                    answers: { q1: "A" }
                }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Публикация теста создаёт снимок версии",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/tests/t1/versions/2`,
                method: "create",
                resource: {
                    data: {
                        id: "t1",
                        authorId: "teacher1",
                        orgId: ORG,
                        status: "published",
                        version: 2,
                        questions: [{ id: "q1" }]
                    }
                }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: {
                            data: { authorId: "teacher1", orgId: ORG }
                        }
                    }
                }
            ]
        },
        {
            name: "Регистрация с чужим orgId запрещена",
            expectation: "DENY",
            request: {
                auth: { uid: "student-out" },
                path: `${DB}/users/student-out`,
                method: "create",
                resource: {
                    data: userDoc("student-out", "student", "other-org")
                }
            }
        },
        {
            name: "Преподаватель читает пользователя своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/users/student2`,
                method: "get"
            },
            resource: {
                data: userDoc("student2", "student")
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Преподаватель не читает пользователя чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/users/outsider`,
                method: "get"
            },
            resource: {
                data: userDoc("outsider", "student", "other-org")
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Админ меняет роль пользователю своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/users/student2`,
                method: "update",
                requestResource: true
            },
            existingDoc: userDoc("student2", "student"),
            newDoc: userDoc("student2", "teacher"),
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Админ не меняет роль себе",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/users/admin1`,
                method: "update",
                requestResource: true
            },
            existingDoc: userDoc("admin1", "admin"),
            newDoc: userDoc("admin1", "student"),
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Студент не читает ключи теста",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: {
                    authorId: "teacher1",
                    orgId: ORG,
                    answers: { q1: "A" }
                }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "testKeys: студент с активной попыткой и showCorrectAfterQuestion == true — ALLOW",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", items: { q1: "A" } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { settings: { showCorrectAfterQuestion: true }, orgId: ORG, status: "published" } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: { data: { testId: "t1" } } }
                }
            ]
        },
        {
            name: "testKeys: студент с попыткой другого теста — DENY",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1" }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { settings: { showCorrectAfterQuestion: true }, orgId: ORG, status: "published" } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: { data: { testId: "t2" } } }
                }
            ]
        },
        {
            name: "testKeys: студент при выключенном showCorrectAfterQuestion — DENY",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1" }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { settings: { showCorrectAfterQuestion: false }, orgId: ORG, status: "published" } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: { data: { testId: "t1" } } }
                }
            ]
        },
        {
            name: "testKeys: анонимный гость — DENY",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1" }
            },
            functionMocks: []
        },
        {
            name: "testKeys: преподаватель другой организации — DENY",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/testKeys/t1`,
                method: "get"
            },
            resource: {
                data: { orgId: "other-org", authorId: "other-teacher" }
            },
            functionMocks: profileMocks("teacher2", "teacher")
        },
        {
            name: "Студент не читает версии теста",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/tests/t1/versions/2`,
                method: "get"
            },
            resource: {
                data: { authorId: "teacher1", orgId: ORG, status: "published" }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: {
                            data: { authorId: "teacher1", orgId: ORG }
                        }
                    }
                }
            ]
        },
        {
            name: "Студент создаёт попытку на опубликованный тест",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-ok`,
                method: "create",
                resource: {
                    data: {
                        userId: "student1",
                        userEmail: "student1@example.com",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        userName: "Test User",
                        groupId: "default-group"
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: {
                            data: { status: "published", orgId: ORG }
                        }
                    }
                }
            ]
        },
        {
            name: "Студент не создаёт попытку на неопубликованный тест",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-draft`,
                method: "create",
                resource: {
                    data: {
                        userId: "student1",
                        orgId: ORG,
                        testId: "t1",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        userName: "Test User",
                        groupId: "default-group"
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: {
                            data: { status: "draft", orgId: ORG }
                        }
                    }
                }
            ]
        },
        {
            name: "Студент не создаёт попытку на просроченное задание",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-past`,
                method: "create",
                time: "2026-01-01T00:00:00Z",
                resource: {
                    data: {
                        userId: "student1",
                        orgId: ORG,
                        testId: "t1",
                        assignmentId: "past-assign",
                        answers: {},
                        status: "in_progress",
                        deadlineAt: null,
                        userName: "Test User",
                        groupId: "default-group"
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: {
                            data: { status: "published", orgId: ORG }
                        }
                    }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/assignments/past-assign` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/assignments/past-assign` }],
                    result: {
                        value: {
                            data: {
                                status: "active",
                                groupId: "default-group",
                                orgId: ORG,
                                deadline: "2025-01-01T00:00:00.000000001Z"
                            }
                        }
                    }
                }
            ]
        },
        {
            name: "Гость создаёт свою попытку на опубликованный тест",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest`,
                method: "create",
                resource: {
                    data: {
                        userId: "guest1",
                        userEmail: "",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        startedAt: ISO,
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "Гость Петров",
                        guest: true,
                        testAuthorId: "teacher1",
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Гость не создаёт попытку под чужим uid",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest2`,
                method: "create",
                resource: {
                    data: {
                        userId: "student2",
                        userEmail: "",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "Гость Петров",
                        guest: true,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Гость не создаёт попытку на неопубликованный тест",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest3`,
                method: "create",
                resource: {
                    data: {
                        userId: "guest1",
                        userEmail: "",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "Гость Петров",
                        guest: true,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "draft", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Гость не пишет оценку в свою попытку",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest4`,
                method: "create",
                resource: {
                    data: {
                        userId: "guest1",
                        userEmail: "",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "Гость Петров",
                        guest: true,
                        score: 5,
                        total: 10,
                        percent: 50,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Гость не проходит тест через задание",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest5`,
                method: "create",
                resource: {
                    data: {
                        userId: "guest1",
                        userEmail: "",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "a1",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "Гость Петров",
                        guest: true,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Гость без ФИО не создаёт попытку",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest6`,
                method: "create",
                resource: {
                    data: {
                        userId: "guest1",
                        userEmail: "",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "",
                        guest: true,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Гость не подменяет организацию попытки",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/attempts/a-guest7`,
                method: "create",
                resource: {
                    data: {
                        userId: "guest1",
                        userEmail: "",
                        orgId: "other-org",
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        userName: "Гость Петров",
                        guest: true,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Попытки: отправка с подменным временем отправки — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-ok`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ assignmentId: "", status: "in_progress" }),
            // Правило требует submittedAt/finishedAt == request.time; в тестах
            // Rules API request.time не задаётся, фиксированное значение его
            // не совпадает — защита от fabricated-времени и повторных отправок.
            newDoc: attemptDoc({
                assignmentId: "",
                status: "submitted", submittedAt: ISO, finishedAt: ISO,
                answers: { "0": "A" }, updatedAt: ISO
            })
        },
        {
            name: "Попытки: студент сохраняет ответы незавершённой попытки",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-ok`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ assignmentId: "", status: "in_progress" }),
            newDoc: attemptDoc({
                assignmentId: "", status: "in_progress",
                answers: { "0": "A" }, updatedAt: ISO
            })
        },
        {
            name: "Попытки: повторная отправка после submitted — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-ok`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ assignmentId: "", status: "submitted", submittedAt: ISO, finishedAt: ISO }),
            newDoc: attemptDoc({
                assignmentId: "", status: "submitted",
                submittedAt: ISO, finishedAt: ISO,
                answers: { "0": "B" }, updatedAt: ISO
            })
        },
        {
            name: "Попытки: студент не пишет оценку при создании",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-score`,
                method: "create",
                resource: {
                    data: {
                        ...attemptDoc({ assignmentId: "" }),
                        score: 10, total: 10, percent: 100
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { status: "published", orgId: ORG } } }
                }
            ]
        },
        {
            name: "Попытки: снимок предмета и темы сохраняется в попытке",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-snap`,
                method: "create",
                resource: {
                    data: {
                        ...attemptDoc({ assignmentId: "" }),
                        subjectId: "s1",
                        topicId: "t-topic"
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { status: "published", orgId: ORG } } }
                }
            ]
        },
        {
            name: "Попытки: администратор удаляет проверенную попытку своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded" }),
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Попытки: администратор удаляет отправленную (ожидающую проверки) попытку",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "submitted" }),
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Попытки: удалить незавершённую попытку нельзя никому — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "in_progress" }),
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Попытки: преподаватель без ограничения групп удаляет завершённую попытку",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Попытки: преподаватель удаляет попытку своей группы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher3" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded", groupId: "group-a" }),
            functionMocks: profileMocks("teacher3", "teacher", ORG, { teacherGroups: ["group-a"] })
        },
        {
            name: "Попытки: преподаватель не удаляет попытку чужой группы — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher3" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded", groupId: "group-b" }),
            functionMocks: profileMocks("teacher3", "teacher", ORG, { teacherGroups: ["group-a"] })
        },
        {
            name: "Попытки: преподаватель с ограничением не удаляет попытку без группы — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher3" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded", groupId: null }),
            functionMocks: profileMocks("teacher3", "teacher", ORG, { teacherGroups: ["group-a"] })
        },
        {
            name: "Попытки: сотрудник другой организации не удаляет попытку — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "admin2" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded" }),
            functionMocks: profileMocks("admin2", "admin", "org-other")
        },
        {
            name: "Попытки: студент не удаляет даже свою завершённую попытку — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-del`,
                method: "delete"
            },
            existingDoc: attemptDoc({ status: "graded" }),
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Попытки: преподаватель оценивает отправленную попытку",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/attempts/a-ok`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ assignmentId: "", status: "submitted", submittedAt: ISO, finishedAt: ISO }),
            newDoc: attemptDoc({
                assignmentId: "", status: "graded",
                score: 4, total: 5, percent: 80,
                review: { "0": true },
                submittedAt: ISO, finishedAt: ISO, gradedAt: ISO, gradedBy: "teacher1",
                updatedAt: ISO
            }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Попытки: оценка больше суммы баллов — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/attempts/a-ok`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ assignmentId: "", status: "submitted", submittedAt: ISO, finishedAt: ISO }),
            newDoc: attemptDoc({
                assignmentId: "", status: "graded",
                score: 9, total: 5, percent: 180,
                submittedAt: ISO, finishedAt: ISO, gradedAt: ISO, gradedBy: "teacher1",
                updatedAt: ISO
            }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Попытки: студент не может оценивать попытку",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/a-ok`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ assignmentId: "", status: "submitted", submittedAt: ISO, finishedAt: ISO }),
            newDoc: attemptDoc({
                assignmentId: "", status: "graded",
                score: 5, total: 5, percent: 100,
                submittedAt: ISO, finishedAt: ISO, gradedAt: ISO, gradedBy: "student1",
                updatedAt: ISO
            }),
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: training с привязанным materialId — гейт по materialId (не прочитан)",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/att-t1`,
                method: "create",
                resource: {
                    data: attemptDoc()
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: {
                        value: {
                            data: { status: "active", groupId: "default-group", orgId: ORG, kind: "training", deadline: null }
                        }
                    }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { status: "published", orgId: ORG, materialId: "m-lib" } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materialProgress/student1_m-lib` }],
                    result: { value: { data: { completed: false } } }
                }
            ]
        },
        {
            name: "Материалы: training с привязанным materialId — прочитан привязанный материал",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/att-t1`,
                method: "create",
                resource: {
                    data: attemptDoc()
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: {
                        value: {
                            data: { status: "active", groupId: "default-group", orgId: ORG, kind: "training", deadline: null }
                        }
                    }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { status: "published", orgId: ORG, materialId: "m-lib" } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materialProgress/student1_m-lib` }],
                    result: { value: { data: { completed: true } } }
                }
            ]
        },
        {
            name: "Гость создаёт маркер активной попытки",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/activeAttempts/guest1`,
                method: "create",
                resource: {
                    data: { uid: "guest1", attemptId: "att-g1", testId: "t1", deadlineAt: null, startedAt: ISO }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                },
                {
                    function: "existsAfter",
                    args: [{ exactValue: `${DB}/attempts/att-g1` }],
                    result: { value: true }
                },
                {
                    function: "getAfter",
                    args: [{ exactValue: `${DB}/attempts/att-g1` }],
                    result: {
                        value: { data: { userId: "guest1", status: "in_progress", guest: true } }
                    }
                }
            ]
        },
        {
            name: "Маркер гостя требует гостевую попытку из того же batch",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/activeAttempts/guest1`,
                method: "create",
                resource: {
                    data: { uid: "guest1", attemptId: "att-g2", testId: "t1", deadlineAt: null, startedAt: ISO }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                },
                {
                    function: "existsAfter",
                    args: [{ exactValue: `${DB}/attempts/att-g2` }],
                    result: { value: true }
                },
                {
                    function: "getAfter",
                    args: [{ exactValue: `${DB}/attempts/att-g2` }],
                    result: {
                        value: { data: { userId: "guest1", status: "in_progress" } }
                    }
                }
            ]
        },
        {
            name: "Гость не пишет маркер под чужим uid",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/activeAttempts/student2`,
                method: "create",
                resource: {
                    data: { uid: "student2", attemptId: "att-g3", testId: "t1", deadlineAt: null, startedAt: ISO }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Комнаты: участник пишет ответ на текущий вопрос",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1/answers/3`,
                method: "create",
                resource: {
                    data: { answer: "A", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Комнаты: ответ на не текущий вопрос — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1/answers/2`,
                method: "create",
                resource: {
                    data: { answer: "A", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Комнаты: перезапись собственного ответа (update) — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1/answers/3`,
                method: "update",
                requestResource: true
            },
            existingDoc: { answer: "A", at: "2026-01-01T00:00:01Z" },
            newDoc: { answer: "B", at: "2026-01-01T00:00:02Z" },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Комнаты: наблюдатель не пишет ответ",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/players/student2/answers/3`,
                method: "create",
                resource: {
                    data: { answer: "A", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...roomMocks("3"),
                ...playerMock("student2", true)
            ]
        },
        {
            name: "Комнаты: at не равен request.time — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1/answers/3`,
                method: "create",
                resource: {
                    data: { answer: "A", at: "2025-12-31T00:00:00Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Комнаты: второй независимый участник отвечает на тот же вопрос",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/players/student2/answers/3`,
                method: "create",
                resource: {
                    data: { answer: "C", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...roomMocks("3"),
                ...playerMock("student2", false)
            ]
        },
        {
            name: "Комнаты: участник не читает ответы другого участника",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student2/answers/3`,
                method: "get"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/student1` }],
                    result: { value: true }
                }
            ]
        },
        {
            name: "Комнаты: ведущий читает ответы участника",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/players/student1/answers/3`,
                method: "get"
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: наблюдатель читает таблицу очков",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/scores/student1`,
                method: "get"
            },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...roomMocks("3"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/student2` }],
                    result: { value: true }
                }
            ]
        },
        {
            name: "Комнаты: reveal нельзя переписать даже ведущему",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/reveals/3`,
                method: "update",
                requestResource: true
            },
            existingDoc: { qid: "3", reveal: { correct: [0] }, points: 1 },
            newDoc: { qid: "3", reveal: { correct: [1] }, points: 5 },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: гость входит наблюдателем (свой players-документ)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1/players/guest1`,
                method: "create",
                resource: {
                    data: {
                        uid: "guest1", playerId: "guest1",
                        name: "Гость Петров", avatar: "preset:fox",
                        observer: true, role: "observer", joinedAt: ISO
                    }
                }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Комнаты: гость-наблюдатель не пишет observers-документ (нужен профиль)",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1/observers/guest1`,
                method: "create",
                resource: { data: { uid: "guest1", updatedAt: ISO } }
            },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Комнаты: студент читает комнату до входа (вход по коду)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1`,
                method: "get"
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, status: "active", code: "R1XK2M" } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/rooms/r1` }],
                    result: { value: { data: { hostId: "teacher1", orgId: ORG, status: "active" } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/student1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/observers/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Комнаты: вошедший без профиля не читает комнату",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1`,
                method: "get"
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, status: "active" } },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/student1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/student1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/observers/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Комнаты: анонимный гость читает комнату",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1`,
                method: "get"
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, status: "active", code: "R1XK2M" } },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/guest1` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/observers/guest1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "players: участник комнаты читает список players (чужой документ)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "get"
            },
            resource: { data: { uid: "student1", playerId: "student1", name: "Player One", observer: false } },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...roomMocks("3"),
                ...playerMock("student2", false)
            ]
        },
        {
            name: "players: посторонний с профилем не читает чужой players",
            expectation: "DENY",
            request: {
                auth: { uid: "student3" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "get"
            },
            resource: { data: { uid: "student1", playerId: "student1", name: "Player One", observer: false } },
            functionMocks: [
                ...profileMocks("student3", "student"),
                ...roomMocks("3"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/student3` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/observers/student3` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "players: повторный вход — участник обновляет свой документ",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: false, joinedAt: "2026-01-01T00:00:00Z" }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "Иван", observer: false,
                joinedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "players: повторный вход гостя — меняет имя и аватар",
            expectation: "ALLOW",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1/players/guest1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "guest1", playerId: "guest1", name: "Гость", avatar: "preset:cat", observer: false, joinedAt: "2026-01-01T00:00:00Z" }
            },
            newDoc: {
                uid: "guest1", playerId: "guest1", name: "Гость Петров", avatar: "preset:fox", observer: false,
                joinedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "players: повторный вход не меняет роль (observer)",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: false, joinedAt: "2026-01-01T00:00:00Z" }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "Иван", observer: true,
                joinedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "players: повторный вход не переписывает joinedAt",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: false, joinedAt: "2026-01-01T00:00:00Z" }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "Иван", observer: false,
                joinedAt: "2026-01-01T00:05:00Z", updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "players: чужой players-документ не обновляется",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: false, joinedAt: "2026-01-01T00:00:00Z" }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "Взлом", observer: false,
                joinedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "players: повторный вход с пустым именем — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "update",
                requestResource: true
            },
            resource: {
                data: { uid: "student1", playerId: "student1", name: "Иван", observer: false, joinedAt: "2026-01-01T00:00:00Z" }
            },
            newDoc: {
                uid: "student1", playerId: "student1", name: "", observer: false,
                joinedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:05:00Z"
            },
            functionMocks: []
        },
        {
            name: "Реакции: участник пишет свой документ с пресетом",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/reactions/student1`,
                method: "create",
                resource: {
                    data: { emoji: "🔥", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Реакции: чужой документ не пишется",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/reactions/student1`,
                method: "create",
                resource: {
                    data: { emoji: "🔥", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Реакции: не из списка пресетов — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/reactions/student1`,
                method: "create",
                resource: {
                    data: { emoji: "🐍", at: "2026-01-01T00:00:01Z" }
                },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Реакции: чаще раза в секунду — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/reactions/student1`,
                method: "update",
                requestResource: true,
                time: "2026-01-01T00:00:02Z"
            },
            existingDoc: { emoji: "👍", at: "2026-01-01T00:00:01.5Z" },
            newDoc: { emoji: "🔥", at: "2026-01-01T00:00:02Z" },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Реакции: через секунду — можно",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/reactions/student1`,
                method: "update",
                requestResource: true,
                time: "2026-01-01T00:00:03Z"
            },
            existingDoc: { emoji: "👍", at: "2026-01-01T00:00:01Z" },
            newDoc: { emoji: "🔥", at: "2026-01-01T00:00:03Z" },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Аватары: пресет разрешён",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "preset:fox",
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: собственное фото (JPEG data-URL в пределах лимита) — разрешено",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "data:image/jpeg;base64," + "A".repeat(8000),
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: JPEG ровно на границе лимита (24 000 символов) — разрешено",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "data:image/jpeg;base64," + "A".repeat(24000 - "data:image/jpeg;base64,".length),
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: JPEG длиннее лимита — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "data:image/jpeg;base64," + "A".repeat(24000),
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: SVG data-URL — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: JPEG с недопустимыми символами — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "data:image/jpeg;base64,AA<script>",
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: чужой URL изображения — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "https://example.com/a.jpg",
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Аватары: PNG data-URL (разрешён только JPEG) — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/publicProfiles/student1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { displayName: "Student One", orgId: ORG } },
            newDoc: {
                displayName: "Student One",
                orgId: ORG,
                avatar: "data:image/png;base64,AAAA",
                updatedAt: ISO
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Комнаты: третий участник входит при свободной ёмкости",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student3" },
                path: `${DB}/rooms/r1/players/student3`,
                method: "create",
                resource: {
                    data: {
                        uid: "student3", playerId: "student3",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student3", "student"),
                ...roomMocks("3", "opened", { playersCount: 2, maxPlayers: 97 })
            ]
        },
        {
            name: "Комнаты: вход в заполненную комнату — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student3" },
                path: `${DB}/rooms/r1/players/student3`,
                method: "create",
                resource: {
                    data: {
                        uid: "student3", playerId: "student3",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student3", "student"),
                ...roomMocks("3", "opened", { playersCount: 100, maxPlayers: 100 })
            ]
        },
        {
            name: "Комнаты: преподаватель-не-ведущий входит наблюдателем",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/rooms/r1/players/teacher2`,
                method: "create",
                resource: {
                    data: {
                        uid: "teacher2", playerId: "teacher2",
                        name: "Test User", observer: true,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("teacher2", "teacher"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: преподаватель-не-ведущий не входит участником",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/rooms/r1/players/teacher2`,
                method: "create",
                resource: {
                    data: {
                        uid: "teacher2", playerId: "teacher2",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("teacher2", "teacher"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: админ создаёт players без isAdminPlayer в активной комнате своей org",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/rooms/r1/players/admin1`,
                method: "create",
                resource: {
                    data: {
                        uid: "admin1", playerId: "admin1",
                        name: "Admin User", observer: false, role: "player",
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: админ создаёт players с isAdminPlayer: true",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/rooms/r1/players/admin1`,
                method: "create",
                resource: {
                    data: {
                        uid: "admin1", playerId: "admin1",
                        name: "Admin User", observer: false, role: "player",
                        isAdminPlayer: true,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: админ создаёт players с isAdminPlayer: false — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/rooms/r1/players/admin1`,
                method: "create",
                resource: {
                    data: {
                        uid: "admin1", playerId: "admin1",
                        name: "Admin User", observer: false, role: "player",
                        isAdminPlayer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: студент создаёт players с isAdminPlayer: true — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student3" },
                path: `${DB}/rooms/r1/players/student3`,
                method: "create",
                resource: {
                    data: {
                        uid: "student3", playerId: "student3",
                        name: "Student User", observer: false, role: "player",
                        isAdminPlayer: true,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student3", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: преподаватель-не-ведущий не входит участником (observer false, role player)",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/rooms/r1/players/teacher2`,
                method: "create",
                resource: {
                    data: {
                        uid: "teacher2", playerId: "teacher2",
                        name: "Test User", observer: false, role: "player",
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("teacher2", "teacher"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: админ входит наблюдателем (observer true, role observer)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/rooms/r1/players/admin1`,
                method: "create",
                resource: {
                    data: {
                        uid: "admin1", playerId: "admin1",
                        name: "Admin User", observer: true, role: "observer",
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: ведущий не меняет hostId (playersCount обновляется)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, playersCount: 3 } },
            newDoc: { hostId: "teacher1", orgId: ORG, playersCount: 4 },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: ведущий не может переписать hostId",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { hostId: "teacher1", orgId: ORG } },
            newDoc: { hostId: "teacher2", orgId: ORG },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("3")
            ]
        },
        // Кейс «чужие players не читаются» (DENY) заменён на два кейса
        // нового контракта: участник комнаты читает список players,
        // посторонний с профилем — нет.
        {
            name: "Студент читает активное задание своей группы",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/assignments/a1`,
                method: "get"
            },
            resource: {
                data: {
                    teacherId: "teacher1",
                    groupId: "default-group",
                    orgId: ORG,
                    testId: "t1",
                    status: "active"
                }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: сотрудник читает отсутствующий материал (книги нет)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/t1`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: преподаватель читает существующий материал своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/t1`,
                method: "get"
            },
            resource: { data: { orgId: ORG, authorId: "teacher1", pageCount: 3 } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: материал чужой организации по-прежнему закрыт",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/t1`,
                method: "get"
            },
            resource: { data: { orgId: "other-org", authorId: "other-teacher", pageCount: 3 } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: существующий пустой документ без orgId — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/t-empty`,
                method: "get"
            },
            resource: { data: {} },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: студент читает отсутствующий прогресс",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: студент читает материал до попытки",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/t1`,
                method: "get"
            },
            resource: { data: { orgId: ORG, authorId: "teacher1", pageCount: 3 } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент другой организации не читает материал",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/t-other`,
                method: "get"
            },
            resource: { data: { orgId: "other-org", authorId: "other-teacher", pageCount: 3 } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент с активной попыткой не читает материал",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/t1`,
                method: "get"
            },
            resource: { data: { orgId: ORG, authorId: "teacher1", pageCount: 3 } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: true }
                }
            ]
        },
        {
            name: "Материалы: сотрудники читают даже с маркером студента",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/materials/t1/pages/0`,
                method: "get"
            },
            resource: { data: { blocks: [] } },
            functionMocks: [
                ...profileMocks("teacher2", "teacher"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/t1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher2", pageCount: 3 } } }
                }
            ]
        },
        {
            name: "Материалы: студент читает страницу без маркера",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/t1/pages/0`,
                method: "get"
            },
            resource: { data: { blocks: [] } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/t1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 3 } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент другой организации не читает страницу",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/t1/pages/0`,
                method: "get"
            },
            resource: { data: { blocks: [] } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/t1` }],
                    result: { value: { data: { orgId: "other-org", authorId: "other-teacher", pageCount: 3 } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент пишет свой прогресс чтения",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "create",
                resource: {
                    data: {
                        uid: "student1", testId: "t1",
                        lastPage: 2, completed: true, updatedAt: ISO
                    }
                }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: студент продолжает чтение — обновляет свой прогресс",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "update",
                requestResource: true
            },
            existingDoc: {
                uid: "student1", testId: "t1",
                lastPage: 0, completed: false, updatedAt: ISO
            },
            newDoc: {
                uid: "student1", testId: "t1",
                lastPage: 3, completed: false, updatedAt: "2026-01-02T00:00:00Z"
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: чужой прогресс не пишется",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "create",
                resource: {
                    data: {
                        uid: "student1", testId: "t1",
                        lastPage: 2, completed: true, updatedAt: ISO
                    }
                }
            },
            functionMocks: profileMocks("student2", "student")
        },
        // ---------- Этап 6: сотрудник читает прогресс чтения ----------
        // Аналитике тем нужен материал «завершили чтение»: сотрудник
        // организации читает progressDoc ученика, владелец сверяется по
        // users/{uid}.orgId. Межорганизационный доступ и студенческий
        // доступ к чужому прогрессу запрещены.
        {
            name: "Прогресс: преподаватель организации читает прогресс ученика",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "get"
            },
            resource: {
                data: { uid: "student1", testId: "t1", lastPage: 2, completed: true, updatedAt: ISO }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/users/student1` }],
                    result: { value: { data: userDoc("student1", "student") } }
                }
            ]
        },
        {
            name: "Прогресс: преподаватель другой организации не читает прогресс",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher-out" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "get"
            },
            resource: {
                data: { uid: "student1", testId: "t1", lastPage: 2, completed: true, updatedAt: ISO }
            },
            functionMocks: [
                ...profileMocks("teacher-out", "teacher", "other-org"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/users/student1` }],
                    result: { value: { data: userDoc("student1", "student") } }
                }
            ]
        },
        {
            name: "Прогресс: студент не читает чужой прогресс",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "get"
            },
            resource: {
                data: { uid: "student1", testId: "t1", lastPage: 2, completed: true, updatedAt: ISO }
            },
            functionMocks: [
                ...profileMocks("student2", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/users/student1` }],
                    result: { value: { data: userDoc("student1", "student") } }
                }
            ]
        },
        // ---------- Этап 3: статусы материалов ----------
        // Книги тестов не имеют поля status — они по-прежнему читаются
        // студентами; самостоятельный материал обязан быть published.
        {
            name: "Материалы: студент читает опубликованный самостоятельный материал",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", pageCount: 3, status: "published" }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент не читает черновик",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", pageCount: 3, status: "draft" }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент не читает материал в архиве",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1`,
                method: "get"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", pageCount: 3, status: "archived" }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент не читает страницу черновика",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1/pages/0`,
                method: "get"
            },
            resource: { data: { blocks: [] } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 3, status: "draft" } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент читает страницу опубликованного материала",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1/pages/0`,
                method: "get"
            },
            resource: { data: { blocks: [] } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 3, status: "published" } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент не пишет материал",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1`,
                method: "create",
                resource: {
                    data: { orgId: ORG, authorId: "student1", pageCount: 1, status: "published" }
                }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Материалы: автор пишет карточку с привязкой к предмету и теме",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/m-1`,
                method: "create",
                resource: {
                    data: {
                        orgId: ORG, authorId: "teacher1", pageCount: 1,
                        status: "draft", subjectId: "s1", topicId: "t1",
                        order: 3, title: "Инструктаж"
                    }
                }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: патч снимает привязку (null в subjectId) разрешён",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/m-1`,
                method: "update",
                resource: {
                    data: { orgId: ORG, authorId: "teacher1", pageCount: 1, subjectId: null, topicId: null, order: 0 }
                }
            },
            existingDoc: { orgId: ORG, authorId: "teacher1", pageCount: 1, subjectId: "s1", topicId: "t1", order: 3 },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: недопустимый статус правилами отклоняется",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/m-1`,
                method: "create",
                resource: {
                    data: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "hidden" }
                }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: subjectId числом правилами отклоняется",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/m-1`,
                method: "create",
                resource: {
                    data: { orgId: ORG, authorId: "teacher1", pageCount: 1, subjectId: 42 }
                }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Материалы: не-автор не изменяет материал",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/materials/m-1`,
                method: "update",
                resource: {
                    data: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "published" }
                }
            },
            existingDoc: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "draft" },
            functionMocks: profileMocks("teacher2", "teacher")
        },
        {
            name: "Материалы: администратор организации изменяет чужой материал",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/materials/m-1`,
                method: "update",
                requestResource: true
            },
            existingDoc: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "draft" },
            newDoc: {
                orgId: ORG, authorId: "teacher1", pageCount: 1,
                status: "published", subjectId: null, topicId: null, order: 0,
                updatedAt: ISO
            },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Материалы: администратор не переписывает authorId чужого материала",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/materials/m-1`,
                method: "update",
                requestResource: true
            },
            existingDoc: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "published" },
            newDoc: {
                orgId: ORG, authorId: "admin1", pageCount: 1,
                status: "published", updatedAt: ISO
            },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Материалы: администратор другой организации не изменяет материал",
            expectation: "DENY",
            request: {
                auth: { uid: "admin2" },
                path: `${DB}/materials/m-1`,
                method: "update",
                requestResource: true
            },
            existingDoc: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "published" },
            newDoc: {
                orgId: ORG, authorId: "teacher1", pageCount: 1,
                status: "archived", updatedAt: ISO
            },
            functionMocks: profileMocks("admin2", "admin", "other-org")
        },
        // ---------- Этап 3: PDF-вложения (materials/{id}/files/{n}) ----------
        {
            name: "Материалы: сотрудник пишет кусочек PDF опубликованного материала",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/materials/m-1/files/0`,
                method: "create",
                resource: { data: { data: "JVBERi0xLjQ=" } }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "published" } } }
                }
            ]
        },
        {
            name: "Материалы: студент читает кусочек PDF опубликованного материала",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1/files/0`,
                method: "get"
            },
            resource: { data: { data: "JVBERi0xLjQ=" } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "published" } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент не читает PDF черновика",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1/files/0`,
                method: "get"
            },
            resource: { data: { data: "JVBERi0xLjQ=" } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "draft" } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: студент не пишет PDF",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1/files/0`,
                method: "create",
                resource: { data: { data: "JVBERi0xLjQ=" } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: ORG, authorId: "teacher1", pageCount: 1, status: "published" } } }
                }
            ]
        },
        {
            name: "Материалы: PDF чужой организации не читается",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/materials/m-1/files/0`,
                method: "get"
            },
            resource: { data: { data: "JVBERi0xLjQ=" } },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materials/m-1` }],
                    result: { value: { data: { orgId: "other-org", authorId: "teacher1", pageCount: 1, status: "published" } } }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/activeAttempts/student1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Материалы: попытка по training без прочтения запрещена",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/att-t1`,
                method: "create",
                resource: {
                    data: attemptDoc()
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: { value: true }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { status: "published", orgId: ORG } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materialProgress/student1_t1` }],
                    result: { value: { data: { completed: false } } }
                }
            ]
        },
        {
            name: "Материалы: попытка по training после прочтения разрешена",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/attempts/att-t1`,
                method: "create",
                resource: {
                    data: attemptDoc()
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/assignments/a1` }],
                    result: {
                        value: {
                            data: { status: "active", groupId: "default-group", orgId: ORG, kind: "training", deadline: null }
                        }
                    }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: { status: "published", orgId: ORG } } }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/materialProgress/student1_t1` }],
                    result: { value: { data: { completed: true } } }
                }
            ]
        },
        {
            name: "Материалы: маркер снимается после отправки попытки",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/activeAttempts/student1`,
                method: "delete"
            },
            resource: {
                data: { uid: "student1", attemptId: "att-t2", testId: "t1", deadlineAt: null }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "getAfter",
                    args: [{ exactValue: `${DB}/attempts/att-t2` }],
                    result: { value: { data: { status: "submitted", userId: "student1" } } }
                }
            ]
        },
        {
            name: "Материалы: маркер не снимается, пока попытка в работе и срок не прошёл",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/activeAttempts/student1`,
                method: "delete"
            },
            resource: {
                data: { uid: "student1", attemptId: "att-t3", testId: "t1", deadlineAt: null }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "getAfter",
                    args: [{ exactValue: `${DB}/attempts/att-t3` }],
                    result: { value: { data: { status: "in_progress", userId: "student1" } } }
                }
            ]
        },
        {
            name: "Пользователь создаёт собственный студенческий профиль",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student-new" },
                path: `${DB}/users/student-new`,
                method: "create",
                resource: {
                    data: userDoc("student-new", "student", ORG)
                }
            }
        },
        {
            name: "Регистрация с пустым именем запрещена",
            expectation: "DENY",
            request: {
                auth: { uid: "student-empty" },
                path: `${DB}/users/student-empty`,
                method: "create",
                resource: {
                    data: userDoc("student-empty", "student", ORG, {
                        fullName: "   "
                    })
                }
            }
        },
        // ---------- Live-комнаты: регрессия входа (Этап 4) ----------
        {
            name: "Комнаты: преподаватель своей организации создаёт комнату",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/live-1`,
                method: "create",
                resource: {
                    data: {
                        orgId: ORG,
                        hostId: "teacher1",
                        testId: "t1",
                        testTitle: "Тест",
                        status: "active",
                        phase: "opened",
                        maxPlayers: 100,
                        playersCount: 0,
                        createdAt: ISO
                    }
                }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Комнаты: преподаватель не создаёт комнату с чужим orgId",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/live-2`,
                method: "create",
                resource: {
                    data: {
                        orgId: "other-org",
                        hostId: "teacher1",
                        testId: "t1",
                        status: "active",
                        maxPlayers: 100
                    }
                }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Комнаты: студент другой организации не входит в комнату",
            expectation: "DENY",
            request: {
                auth: { uid: "student-out" },
                path: `${DB}/rooms/r1/players/student-out`,
                method: "create",
                resource: {
                    data: {
                        uid: "student-out", playerId: "student-out",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student-out", "student", "other-org"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: студент не меняет настройки комнаты",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { hostId: "teacher1", orgId: ORG, maxPlayers: 100 } },
            newDoc: { hostId: "teacher1", orgId: ORG, maxPlayers: 1 },
            functionMocks: [
                ...profileMocks("student1", "student"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/rooms/r1` }],
                    result: { value: { data: { hostId: "teacher1", orgId: ORG, maxPlayers: 100 } } }
                }
            ]
        },
        {
            name: "Комнаты: студент не пишет reveal (не управляет тестированием)",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/reveals/3`,
                method: "create",
                resource: {
                    data: { qid: "3", reveal: { type: "single", correct: [1] }, points: 1 }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: студент не пишет таблицу очков",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/scores/student1`,
                method: "create",
                resource: {
                    data: { uid: "student1", name: "Test User", score: 999, max: 0, correctCount: 0 }
                }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: нельзя подменить UID другого участника",
            expectation: "DENY",
            request: {
                auth: { uid: "stranger" },
                path: `${DB}/rooms/r1/players/student1`,
                method: "create",
                resource: {
                    data: {
                        uid: "student1", playerId: "student1",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: profileMocks("stranger", "student")
        },
        {
            name: "Комнаты: нельзя подменить playerId при входе",
            expectation: "DENY",
            request: {
                auth: { uid: "stranger" },
                path: `${DB}/rooms/r1/players/stranger`,
                method: "create",
                resource: {
                    data: {
                        uid: "student1", playerId: "stranger",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("stranger", "student"),
                ...roomMocks("3")
            ]
        },
        {
            name: "Комнаты: нельзя отправить ответ от имени другого пользователя",
            expectation: "DENY",
            request: {
                auth: { uid: "stranger" },
                path: `${DB}/rooms/r1/players/student1/answers/3`,
                method: "create",
                resource: { data: { answer: "A", at: "2026-01-01T00:00:01Z" } },
                time: "2026-01-01T00:00:01Z"
            },
            functionMocks: [
                ...profileMocks("stranger", "student"),
                ...roomMocks("3"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Комнаты: закрытая комната не принимает новые подключения",
            expectation: "DENY",
            request: {
                auth: { uid: "student3" },
                path: `${DB}/rooms/r1/players/student3`,
                method: "create",
                resource: {
                    data: {
                        uid: "student3", playerId: "student3",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student3", "student"),
                ...roomMocks("3", "opened", { status: "closed" })
            ]
        },
        {
            name: "Комнаты: завершённая комната не принимает подключения",
            expectation: "DENY",
            request: {
                auth: { uid: "student3" },
                path: `${DB}/rooms/r1/players/student3`,
                method: "create",
                resource: {
                    data: {
                        uid: "student3", playerId: "student3",
                        name: "Test User", observer: false,
                        joinedAt: ISO, updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("student3", "student"),
                ...roomMocks("3", "opened", { status: "ended" })
            ]
        },
        {
            name: "Комнаты: гость не обновляет комнату (не ведущий, нет профиля)",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/rooms/r1`,
                method: "update",
                requestResource: true
            },
            resource: { data: { hostId: "teacher1", orgId: ORG } },
            newDoc: { hostId: "guest1", orgId: ORG },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Комнаты: гость не читает пользователей организации",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/users/student1`,
                method: "get"
            },
            resource: { data: userDoc("student1", "student") },
            functionMocks: [
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/users/guest1` }],
                    result: { value: false }
                }
            ]
        },
        // ---------- Администратор проходит тесты как ученик ----------
        {
            name: "Администратор создаёт собственную попытку опубликованного теста",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/att-admin`,
                method: "create",
                resource: {
                    data: {
                        userId: "admin1",
                        userName: "Test User",
                        groupId: "default-group",
                        userEmail: "admin1@example.com",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор не создаёт попытку от имени другого пользователя",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/att-admin`,
                method: "create",
                resource: {
                    data: {
                        userId: "student1",
                        userName: "Test User",
                        groupId: "default-group",
                        userEmail: "admin1@example.com",
                        orgId: ORG,
                        testId: "t1",
                        testTitle: "Тест",
                        assignmentId: "",
                        answers: {},
                        status: "in_progress",
                        attemptNo: 1,
                        deadlineAt: null,
                        testVersion: 1,
                        createdAt: ISO,
                        updatedAt: ISO
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор не записывает оценку при создании",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/a-score`,
                method: "create",
                resource: {
                    data: {
                        ...attemptDoc({ assignmentId: "" }),
                        score: 10,
                        percent: 100
                    }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор не проходит черновик",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/att-admin`,
                method: "create",
                resource: {
                    data: attemptDoc({ userId: "admin1", assignmentId: "" })
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "draft", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор не проходит тест другой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/att-admin`,
                method: "create",
                resource: {
                    data: attemptDoc({ userId: "admin1", assignmentId: "" })
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: "other-org" } }
                    }
                }
            ]
        },
        {
            name: "Администратор сохраняет ответы своей попытки",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/att-admin`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ userId: "admin1", assignmentId: "", status: "in_progress" }),
            newDoc: attemptDoc({
                userId: "admin1",
                assignmentId: "", status: "in_progress",
                answers: { "0": "A" }, updatedAt: ISO
            }),
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор не пишет оценку в существующую попытку",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/attempts/att-admin`,
                method: "update",
                requestResource: true
            },
            existingDoc: attemptDoc({ userId: "admin1", assignmentId: "", status: "in_progress" }),
            newDoc: attemptDoc({
                userId: "admin1",
                assignmentId: "", status: "in_progress",
                answers: { "0": "A" }, score: 10, percent: 100, updatedAt: ISO
            }),
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор создаёт свой activeAttempts",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/activeAttempts/admin1`,
                method: "create",
                resource: {
                    data: { uid: "admin1", attemptId: "att-admin", testId: "t1", deadlineAt: null, startedAt: ISO }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                },
                {
                    function: "existsAfter",
                    args: [{ exactValue: `${DB}/attempts/att-admin` }],
                    result: { value: true }
                },
                {
                    function: "getAfter",
                    args: [{ exactValue: `${DB}/attempts/att-admin` }],
                    result: {
                        value: { data: { userId: "admin1", status: "in_progress" } }
                    }
                }
            ]
        },
        {
            name: "Администратор удаляет свой activeAttempts после отправки",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/activeAttempts/admin1`,
                method: "delete"
            },
            resource: {
                data: { uid: "admin1", attemptId: "att-admin2", testId: "t1", deadlineAt: null }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "getAfter",
                    args: [{ exactValue: `${DB}/attempts/att-admin2` }],
                    result: {
                        value: { data: { status: "submitted" } }
                    }
                }
            ]
        },
        {
            name: "Администратор не ставит маркер на чужой ownerId",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/activeAttempts/student1`,
                method: "create",
                resource: {
                    data: { uid: "student1", attemptId: "att-admin", testId: "t1", deadlineAt: null }
                }
            },
            functionMocks: [
                ...profileMocks("admin1", "admin"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        },
        {
            name: "Администратор пишет свой прогресс чтения",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/materialProgress/admin1_t1`,
                method: "create",
                resource: {
                    data: { uid: "admin1", testId: "t1", lastPage: 2, completed: true, updatedAt: ISO }
                }
            },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Администратор не пишет чужой прогресс чтения",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/materialProgress/student1_t1`,
                method: "create",
                resource: {
                    data: { uid: "student1", testId: "t1", lastPage: 2, completed: true, updatedAt: ISO }
                }
            },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Преподаватель не создаёт попытку",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/attempts/att-teacher`,
                method: "create",
                resource: {
                    data: attemptDoc({ userId: "teacher1", assignmentId: "" })
                }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: true }
                },
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: {
                        value: { data: { status: "published", orgId: ORG } }
                    }
                }
            ]
        }
        ,
        ...subjectCases(),
        ...liveAutoCases(),
        ...duelCases(),
        ...roomHistoryCases(),
        ...practicalCases(),
        ...lessonHistoryCases(),
        ...battleCases(),
        ...blitzCases()
    ];
}

// Кейсы правил командного блица закрепления.
function blitzCases() {
    const host = [...profileMocks("teacher1", "teacher"), ...battleRoomMocks()];
    const playerA = [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a", reinfTeamId: "a" })];
    const playerB = [...profileMocks("student2", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student2", { teamId: "b", reinfTeamId: "b" })];
    const observer = [...profileMocks("observer1", "observer"), ...battleRoomMocks(), { function: "exists", args: [{ exactValue: `${DB}/rooms/r1/observers/observer1` }], result: { value: true } }];
    const doc = (teamId, extra = {}) => ({ data: { teamId, format: "separate", questions: [], reveals: {}, questionCount: 3, updatedAt: ISO, ...extra } });
    const read = (uid, team, mocks) => ({ name: `${uid} читает blitz/${team}`, expectation: "ALLOW", request: { auth: { uid }, path: `${DB}/rooms/r1/blitz/${team}`, method: "get" }, resource: doc(team), functionMocks: mocks });
    return [
        read("teacher1", "a", host), read("teacher1", "b", host),
        read("student1", "a", playerA), read("student2", "b", playerB),
        read("observer1", "a", observer),
        { name: "Ведущий создаёт blitz/a", expectation: "ALLOW", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/blitz/a`, method: "create", requestResource: true }, newDoc: doc("a").data, functionMocks: host },
        { name: "Ведущий обновляет reveals в blitz/b", expectation: "ALLOW", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/blitz/b`, method: "update", requestResource: true }, resource: doc("b"), newDoc: doc("b", { reveals: { "0": { text: "ok" } } }).data, functionMocks: host },
        read("student1", "a", playerA),
        { name: "Участник A читает чужой blitz/b", expectation: "DENY", request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/blitz/b`, method: "get" }, resource: doc("b"), functionMocks: playerA },
        { name: "Участник без reinfTeamId читает blitz/a", expectation: "DENY", request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/blitz/a`, method: "get" }, resource: doc("a"), functionMocks: [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a", reinfTeamId: "" })] },
        { name: "Участник без reinforcementTeams читает blitz/a", expectation: "DENY", request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/blitz/a`, method: "get" }, resource: doc("a"), functionMocks: [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a" })] },
        { name: "Посторонний участник читает blitz/a", expectation: "DENY", request: { auth: { uid: "student3" }, path: `${DB}/rooms/r1/blitz/a`, method: "get" }, resource: doc("a"), functionMocks: [...profileMocks("student3", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student3", { teamId: "team1" })] },
        { name: "Участник пытается создать blitz/a", expectation: "DENY", request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/blitz/a`, method: "create", requestResource: true }, newDoc: doc("a").data, functionMocks: playerA },
        { name: "Ведущий создаёт blitz/a с keys", expectation: "DENY", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/blitz/a`, method: "create", requestResource: true }, newDoc: doc("a", { keys: ["answer"] }).data, functionMocks: host },
        { name: "Ведущий создаёт blitz/a с неверным teamId", expectation: "DENY", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/blitz/a`, method: "create", requestResource: true }, newDoc: doc("b").data, functionMocks: host },
        { name: "Ведущий читает blitz/c", expectation: "DENY", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/blitz/c`, method: "get" }, resource: doc("c"), functionMocks: host },
        { name: "Ведущий удаляет blitz/a", expectation: "DENY", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/blitz/a`, method: "delete" }, resource: doc("a"), functionMocks: host },
        { name: "Ведущий пишет reinfTeamId=a", expectation: "ALLOW", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/players/student1`, method: "update", requestResource: true }, resource: { data: battlePlayerData("student1", { teamId: "a" }) }, newDoc: battlePlayerData("student1", { teamId: "a", reinfTeamId: "a" }), functionMocks: host },
        { name: "Участник пишет reinfTeamId", expectation: "DENY", request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/players/student1`, method: "update", requestResource: true }, resource: { data: battlePlayerData("student1", { teamId: "a" }) }, newDoc: battlePlayerData("student1", { teamId: "a", reinfTeamId: "a" }), functionMocks: playerA },
        { name: "Ведущий пишет reinfTeamId=z", expectation: "DENY", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/players/student1`, method: "update", requestResource: true }, resource: { data: battlePlayerData("student1", { teamId: "a" }) }, newDoc: battlePlayerData("student1", { teamId: "a", reinfTeamId: "z" }), functionMocks: host },
        { name: "Ведущий меняет observer вместе с reinfTeamId", expectation: "DENY", request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/players/student1`, method: "update", requestResource: true }, resource: { data: battlePlayerData("student1", { teamId: "a" }) }, newDoc: battlePlayerData("student1", { teamId: "a", reinfTeamId: "a", observer: true }), functionMocks: host }
    ];
}

// Кейсы правил истории завершённых Live-комнат (roomHistory/{код}).
function historyDocData(overrides = {}) {
    return {
        key: "ABC123",
        code: "ABC123",
        orgId: ORG,
        hostId: "teacher1",
        hostName: "Преподаватель",
        testId: "test1",
        testTitle: "Тест",
        subjectName: "",
        topicName: "",
        createdAtMs: 1,
        finishedAtMs: 2,
        version: 1,
        overview: { participants: 2, observers: 1, averageGrade: 50, averagePercent: 50, finished: 1, verdict: null },
        rating: [{ uid: "student1", name: "Ученик", place: 1, score: 3, streak: 1, trail: "111" }],
        duels: null,
        report: { group: {}, questions: [], students: [], topics: [], recommendations: [], verdict: null },
        studentsDetail: [],
        journal: [],
        savedAt: ISO,
        ...overrides
    };
}


// ---------- Практическая диагностика и история занятий ----------
// Мок задания команды: статус открытия читает правило practicalCaptainWrite.
function practicalTaskMock(team = "a", status = "open") {
    return [{
        function: "get",
        args: [{ exactValue: `${DB}/rooms/r1/practicalTasks/${team}` }],
        result: { value: { data: { team, status } } }
    }];
}

function practicalSubData(team = "a", uid = "captain1", overrides = {}) {
    return { team, cells: { r0c1: "ответ" }, status: "draft", by: uid, updatedAt: ISO, ...overrides };
}

const captainA = (uid = "captain1") => battlePlayerMocks(uid, { teamId: "a", isCaptain: true });

function practicalCases() {
    const hostMocks = [...profileMocks("teacher1", "teacher"), ...battleRoomMocks()];
    return [
        {
            name: "Практика: ведущий читает задание команды",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/practicalTasks/a`, method: "get" },
            resource: { data: { team: "a", status: "open" } },
            functionMocks: hostMocks
        },
        {
            name: "Практика: участник читает задание СВОЕЙ команды",
            expectation: "ALLOW",
            request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/practicalTasks/a`, method: "get" },
            resource: { data: { team: "a", status: "open" } },
            functionMocks: [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a" })]
        },
        {
            name: "Практика: участник НЕ читает задание чужой команды",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/practicalTasks/b`, method: "get" },
            resource: { data: { team: "b", status: "open" } },
            functionMocks: [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a" })]
        },
        {
            name: "Практика: ведущий создаёт задание команды",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/practicalTasks/a`, method: "create",
                resource: { data: { team: "a", title: "Т", description: "", columns: ["П", "З"], rows: [], status: "draft", updatedAt: ISO } }
            },
            functionMocks: hostMocks
        },
        {
            name: "Практика: участник не создаёт и не правит задание",
            expectation: "DENY",
            request: {
                auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalTasks/a`, method: "create",
                resource: { data: { team: "a", title: "Т", columns: [], rows: [], status: "open", updatedAt: ISO } }
            },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA()]
        },
        {
            name: "Практика: в задании нельзя хранить посторонние поля (ключи)",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/practicalTasks/a`, method: "create",
                resource: { data: { team: "a", title: "Т", columns: [], rows: [], status: "draft", updatedAt: ISO, keys: { r0c1: "ответ" } } }
            },
            functionMocks: hostMocks
        },
        {
            name: "Практика: ключи (battleKeys/practical_a) читает ведущий",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/battleKeys/practical_a`, method: "get" },
            resource: { data: { kind: "practical", team: "a", cells: { r0c1: { mode: "text", accept: ["x"] } } } },
            functionMocks: hostMocks
        },
        {
            name: "Практика: ключи не читает даже капитан",
            expectation: "DENY",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/battleKeys/practical_a`, method: "get" },
            resource: { data: { kind: "practical", team: "a", cells: {} } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA()]
        },
        {
            name: "Практика: капитан создаёт черновик таблицы, пока задание открыто",
            expectation: "ALLOW",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "create", resource: { data: practicalSubData() } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: капитан отправляет таблицу (status submitted)",
            expectation: "ALLOW",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "create", resource: { data: practicalSubData("a", "captain1", { status: "submitted", submittedAt: ISO }) } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: не капитан не заполняет таблицу",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "create", resource: { data: practicalSubData("a", "student1") } },
            functionMocks: [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a", isCaptain: false }), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: капитан не пишет таблицу чужой команды",
            expectation: "DENY",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/b`, method: "create", resource: { data: practicalSubData("b") } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("b", "open")]
        },
        {
            name: "Практика: капитан не пишет, когда задание закрыто",
            expectation: "DENY",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "create", resource: { data: practicalSubData() } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("a", "closed")]
        },
        {
            name: "Практика: запасной не заполняет таблицу",
            expectation: "DENY",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "create", resource: { data: practicalSubData() } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("captain1", { teamId: "a", isCaptain: true, isReserve: true }), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: в таблице нельзя передать посторонние поля",
            expectation: "DENY",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "create", resource: { data: practicalSubData("a", "captain1", { accept: ["x"] }) } },
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: капитан правит черновик",
            expectation: "ALLOW",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "update", requestResource: true },
            resource: { data: practicalSubData() },
            newDoc: practicalSubData("a", "captain1", { cells: { r0c1: "другой" } }),
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: отправленная таблица заморожена — капитан её не правит",
            expectation: "DENY",
            request: { auth: { uid: "captain1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "update", requestResource: true },
            resource: { data: practicalSubData("a", "captain1", { status: "submitted", submittedAt: ISO }) },
            newDoc: practicalSubData("a", "captain1", { cells: { r0c1: "правка после отправки" }, status: "submitted" }),
            functionMocks: [...profileMocks("captain1", "student"), ...battleRoomMocks(), ...captainA(), ...practicalTaskMock("a", "open")]
        },
        {
            name: "Практика: ведущий возвращает таблицу на доработку",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "update", requestResource: true },
            resource: { data: practicalSubData("a", "captain1", { status: "submitted", submittedAt: ISO }) },
            newDoc: practicalSubData("a", "captain1", { status: "draft", submittedAt: ISO }),
            functionMocks: hostMocks
        },
        {
            name: "Практика: ведущий не переписывает ответы команды",
            expectation: "DENY",
            request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "update", requestResource: true },
            resource: { data: practicalSubData("a", "captain1", { status: "submitted", submittedAt: ISO }) },
            newDoc: practicalSubData("a", "captain1", { status: "draft", cells: { r0c1: "подмена" }, submittedAt: ISO }),
            functionMocks: hostMocks
        },
        {
            name: "Практика: участник не читает таблицу чужой команды",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/rooms/r1/practicalSubmissions/b`, method: "get" },
            resource: { data: practicalSubData("b", "captain2") },
            functionMocks: [...profileMocks("student1", "student"), ...battleRoomMocks(), ...battlePlayerMocks("student1", { teamId: "a" })]
        },
        {
            name: "Практика: удалить таблицу нельзя никому",
            expectation: "DENY",
            request: { auth: { uid: "teacher1" }, path: `${DB}/rooms/r1/practicalSubmissions/a`, method: "delete" },
            resource: { data: practicalSubData() },
            functionMocks: hostMocks
        }
    ];
}

function lessonHistoryDoc(overrides = {}) {
    return {
        key: "ABC123", code: "ABC123", version: 1, orgId: ORG, hostId: "teacher1", hostName: "П",
        topic: "Тема", subjectName: "", createdAtMs: 1, finishedAtMs: 2, finalCode: "",
        report: { lesson: { topic: "Тема" }, people: [] }, savedAt: ISO, ...overrides
    };
}

function lessonHistoryCases() {
    return [
        {
            name: "История занятий: ведущий сохраняет снимок своего занятия",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/ABC123`, method: "create", resource: { data: lessonHistoryDoc() } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История занятий: нельзя сохранить от имени другого ведущего",
            expectation: "DENY",
            request: { auth: { uid: "teacher2" }, path: `${DB}/lessonHistory/ABC123`, method: "create", resource: { data: lessonHistoryDoc() } },
            functionMocks: profileMocks("teacher2", "teacher")
        },
        {
            name: "История занятий: id документа должен совпадать с кодом",
            expectation: "DENY",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/OTHER1`, method: "create", resource: { data: lessonHistoryDoc() } },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История занятий: студент не сохраняет снимок",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/lessonHistory/ABC123`, method: "create", resource: { data: lessonHistoryDoc({ hostId: "student1" }) } },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "История занятий: ведущий читает свой снимок",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/ABC123`, method: "get" },
            resource: { data: lessonHistoryDoc() },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История занятий: администратор организации читает снимок",
            expectation: "ALLOW",
            request: { auth: { uid: "admin1" }, path: `${DB}/lessonHistory/ABC123`, method: "get" },
            resource: { data: lessonHistoryDoc() },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "История занятий: студент не читает снимок",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/lessonHistory/ABC123`, method: "get" },
            resource: { data: lessonHistoryDoc() },
            functionMocks: profileMocks("student1", "student")
        },
        {
            // Гость Live-комнаты: профиля нет → isStaff() ложно → отказ и на
            // существующем снимке (security-аудит: кейса не хватало).
            name: "История занятий: гость не читает существующий снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/lessonHistory/ABC123`,
                method: "get"
            },
            resource: { data: lessonHistoryDoc() },
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guest1` }], result: { value: false } }
            ]
        },
        {
            // Ведущий ЧУЖОЙ организации с совпадающим hostId: первая часть
            // условия (isStaffOf по orgId) не пропускает — orgId не подделать.
            name: "История занятий: ведущий чужой организации с совпадающим hostId не читает снимок",
            expectation: "DENY",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/FOREIG1`, method: "get" },
            resource: { data: lessonHistoryDoc({ code: "FOREIG1", key: "FOREIG1", orgId: "other-org", hostId: "teacher1" }) },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            // Студент чужой организации: и своя организация, и роль не совпадают.
            name: "История занятий: студент чужой организации не читает существующий снимок",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/lessonHistory/ABC123`, method: "get" },
            resource: { data: lessonHistoryDoc() },
            functionMocks: profileMocks("student1", "student", "other-org")
        },
        {
            name: "История занятий: снимок неизменяем (update запрещён)",
            expectation: "DENY",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/ABC123`, method: "update", requestResource: true },
            resource: { data: lessonHistoryDoc() },
            newDoc: lessonHistoryDoc({ topic: "Подмена" }),
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История занятий: удаление запрещено",
            expectation: "DENY",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/ABC123`, method: "delete" },
            resource: { data: lessonHistoryDoc() },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        // ---------- отсутствующий документ (resource == null) ----------
        // Клиент перед записью и при первом рендере страницы отчёта спрашивает
        // «уже сохранено?». Без ветки resource == null getDoc на несуществующем
        // документе падал с permission-denied (resource.data.orgId на null) —
        // ни отчёт не открывался, ни история не сохранялась. Ветка ограничена
        // только get и сотрудником: студент, гость и аноним не читают.
        {
            name: "История занятий: ведущий читает отсутствующий снимок (проверка перед записью)",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/NOSNAP1`, method: "get" },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История занятий: администратор читает отсутствующий снимок",
            expectation: "ALLOW",
            request: { auth: { uid: "admin1" }, path: `${DB}/lessonHistory/NOSNAP1`, method: "get" },
            resource: null,
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "История занятий: студент не читает отсутствующий снимок",
            expectation: "DENY",
            request: { auth: { uid: "student1" }, path: `${DB}/lessonHistory/NOSNAP1`, method: "get" },
            resource: null,
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "История занятий: гость не читает отсутствующий снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/lessonHistory/NOSNAP1`,
                method: "get"
            },
            resource: null,
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guest1` }], result: { value: false } }
            ]
        },
        {
            name: "История занятий: без авторизации отсутствующий снимок не читается",
            expectation: "DENY",
            request: { auth: null, path: `${DB}/lessonHistory/NOSNAP1`, method: "get" },
            resource: null
        },
        {
            // Отсутствующий документ данных не содержит, поэтому ветка не
            // привязана к организации: сотрудник другой организации узнаёт
            // только факт отсутствия снимка с таким кодом.
            name: "История занятий: сотрудник другой организации читает отсутствующий снимок (только факт отсутствия)",
            expectation: "ALLOW",
            request: { auth: { uid: "teacher1" }, path: `${DB}/lessonHistory/NOSNAP1`, method: "get" },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher", "other-org")
        }
    ];
}

function roomHistoryCases() {
    return [
        // ---------- чтение ----------
        {
            name: "История: преподаватель-ведущий читает свой снимок",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "get"
            },
            resource: { data: historyDocData() },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: администратор организации читает снимок",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "get"
            },
            resource: { data: historyDocData() },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "История: преподаватель не читает чужую комнату (не владелец)",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/roomHistory/ABC123`,
                method: "get"
            },
            resource: { data: historyDocData() },
            functionMocks: profileMocks("teacher2", "teacher")
        },
        {
            name: "История: преподаватель не читает снимок чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/OTHER`,
                method: "get"
            },
            resource: { data: historyDocData({ code: "OTHER", key: "OTHER", orgId: "other-org" }) },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: администратор не читает снимок чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/roomHistory/OTHER`,
                method: "get"
            },
            resource: { data: historyDocData({ code: "OTHER", key: "OTHER", orgId: "other-org" }) },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "История: студент не читает снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "get"
            },
            resource: { data: historyDocData() },
            functionMocks: profileMocks("student1", "student")
        },
        {
            // Гость Live-комнаты: профиля нет → isStaff() ложно → отказ и на
            // существующем снимке (security-аудит: кейса не хватало).
            name: "История: гость не читает существующий снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/roomHistory/ABC123`,
                method: "get"
            },
            resource: { data: historyDocData() },
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guest1` }], result: { value: false } }
            ]
        },
        {
            // Ведущий ЧУЖОЙ организации с совпадающим hostId: первая часть
            // условия (isStaffOf по orgId) не пропускает — orgId не подделать.
            name: "История: ведущий чужой организации с совпадающим hostId не читает снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/FOREIG1`,
                method: "get"
            },
            resource: { data: historyDocData({ code: "FOREIG1", key: "FOREIG1", orgId: "other-org", hostId: "teacher1" }) },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            // Студент чужой организации: и своя организация, и роль не совпадают.
            name: "История: студент чужой организации не читает существующий снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "get"
            },
            resource: { data: historyDocData() },
            functionMocks: profileMocks("student1", "student", "other-org")
        },
        // ---------- создание ----------
        {
            name: "История: ведущий сохраняет снимок своей комнаты",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "create",
                resource: { data: historyDocData() }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: код документа не совпадает с id — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/OTHER`,
                method: "create",
                resource: { data: historyDocData() }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: подмена hostId — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "create",
                resource: { data: historyDocData({ hostId: "teacher2" }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: ведущий не пишет снимок в чужую организацию — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "create",
                resource: { data: historyDocData({ orgId: "other-org" }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: студент не сохраняет снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "create",
                resource: { data: historyDocData({ hostId: "student1" }) }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "История: лишние поля снимка — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "create",
                resource: { data: historyDocData({ keys: { "0": [0] } }) }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        // ---------- изменение и удаление ----------
        {
            name: "История: снимок неизменяем — даже ведущий не обновляет",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "update",
                resource: { data: historyDocData() }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: студент не изменяет отчёт",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "update",
                resource: { data: historyDocData() }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "История: удаление запрещено даже администратору",
            expectation: "DENY",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/roomHistory/ABC123`,
                method: "delete"
            },
            resource: { data: historyDocData() },
            functionMocks: profileMocks("admin1", "admin")
        },
        // ---------- отсутствующий документ (resource == null) ----------
        // Клиент перед записью снимка спрашивает «уже есть?». Без ветки
        // resource == null getDoc на несуществующем документе падал с
        // permission-denied (resource.data.orgId на null) — история
        // Live-комнаты не сохранялась, отчёт занятия блокировался.
        // Ветка ограничена только get и сотрудником: студент, гость и
        // аноним отсутствующий снимок не читают.
        {
            name: "История: ведущий читает отсутствующий снимок (проверка перед записью)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/NOSNAP1`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "История: администратор читает отсутствующий снимок",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/roomHistory/NOSNAP1`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "История: студент не читает отсутствующий снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/roomHistory/NOSNAP1`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "История: гость не читает отсутствующий снимок",
            expectation: "DENY",
            request: {
                auth: { uid: "guest1", token: { firebase: { sign_in_provider: "anonymous" } } },
                path: `${DB}/roomHistory/NOSNAP1`,
                method: "get"
            },
            resource: null,
            functionMocks: [
                { function: "exists", args: [{ exactValue: `${DB}/users/guest1` }], result: { value: false } }
            ]
        },
        {
            name: "История: без авторизации отсутствующий снимок не читается",
            expectation: "DENY",
            request: { auth: null, path: `${DB}/roomHistory/NOSNAP1`, method: "get" },
            resource: null
        },
        {
            // Отсутствующий документ данных не содержит, поэтому ветка не
            // привязана к организации: сотрудник другой организации узнаёт
            // только факт отсутствия снимка с таким кодом.
            name: "История: сотрудник другой организации читает отсутствующий снимок (только факт отсутствия)",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/roomHistory/NOSNAP1`,
                method: "get"
            },
            resource: null,
            functionMocks: profileMocks("teacher1", "teacher", "other-org")
        }
    ];
}

// Кейсы правил дуэлей за места (duels/final и answers раундов).
function duelDocData(overrides = {}) {
    return {
        key: "final",
        status: "running",
        groups: [{ id: "g0", uids: ["student1", "student2"], status: "running" }],
        order: ["student1", "student2"],
        computedAt: ISO,
        computedBy: "teacher1",
        version: 1,
        ...overrides
    };
}

function duelCases() {
    const answerTime = "2026-01-01T00:10:00Z";
    return [
        {
            name: "Дуэли: ведущий создаёт документ дуэлей",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "create",
                resource: { data: duelDocData() }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Дуэли: ключ документа не совпадает с id — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "create",
                resource: { data: duelDocData({ key: "other" }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Дуэли: лишние поля документа — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "create",
                resource: { data: duelDocData({ verdicts: { student1: "x" } }) }
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Дуэли: участник не создаёт документ дуэлей",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "create",
                resource: { data: duelDocData() }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Дуэли: участник не обновляет документ дуэлей",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "update",
                resource: { data: duelDocData() }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Дуэли: участник читает состояние дуэлей",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "get"
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("", "idle")
            ]
        },
        {
            name: "Дуэли: посторонний не читает состояние дуэлей",
            expectation: "DENY",
            request: {
                auth: { uid: "student9" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "get"
            },
            functionMocks: [
                ...profileMocks("student9", "student"),
                ...roomMocks("", "idle"),
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/players/student9` }],
                    result: { value: false }
                },
                {
                    function: "exists",
                    args: [{ exactValue: `${DB}/rooms/r1/observers/student9` }],
                    result: { value: false }
                }
            ]
        },
        {
            name: "Дуэли: участник пишет свой ответ на раунд",
            expectation: "ALLOW",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/duels/final/answers/g0__1__student1`,
                method: "create",
                resource: { data: { answer: "A", at: answerTime } },
                time: answerTime
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("", "idle"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Дуэли: чужой ответ от имени другого участника — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/duels/final/answers/g0__1__student2`,
                method: "create",
                resource: { data: { answer: "A", at: answerTime } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("", "idle"),
                ...playerMock("student2", false)
            ]
        },
        {
            name: "Дуэли: наблюдатель не отвечает на раунд — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student2" },
                path: `${DB}/rooms/r1/duels/final/answers/g0__1__student2`,
                method: "create",
                resource: { data: { answer: "A", at: answerTime } }
            },
            functionMocks: [
                ...profileMocks("student2", "student"),
                ...roomMocks("", "idle"),
                ...playerMock("student2", true)
            ]
        },
        {
            name: "Дуэли: участник не перезаписывает свой ответ — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/rooms/r1/duels/final/answers/g0__1__student1`,
                method: "update",
                resource: { data: { answer: "B", at: answerTime } }
            },
            functionMocks: [
                ...profileMocks("student1", "student"),
                ...roomMocks("", "idle"),
                ...playerMock("student1", false)
            ]
        },
        {
            name: "Дуэли: ведущий не удаляет документ дуэлей — отказ",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/rooms/r1/duels/final`,
                method: "delete"
            },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                ...roomMocks("", "idle")
            ]
        }
    ];
}

// ---------- физическое удаление учебных объектов ----------
// Новые правила: тесты и ключи удаляет автор/админ организации,
// версии — вместе с тестом, темы и предметы — сотрудник организации.
// Студентам и гостям удаление по-прежнему запрещено.
function learningDeleteCases() {
    return [
        {
            name: "Удаление: автор удаляет свой тест",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/tests/t1`,
                method: "delete"
            },
            resource: { data: testDoc() },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Удаление: чужой преподаватель не удаляет тест",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/tests/t-other`,
                method: "delete"
            },
            resource: { data: testDoc({ authorId: "teacher2" }) },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Удаление: админ организации удаляет тест автора",
            expectation: "ALLOW",
            request: {
                auth: { uid: "admin1" },
                path: `${DB}/tests/t1`,
                method: "delete"
            },
            resource: { data: testDoc() },
            functionMocks: profileMocks("admin1", "admin")
        },
        {
            name: "Удаление: студент не удаляет тест",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/tests/t1`,
                method: "delete"
            },
            resource: { data: testDoc() },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Удаление: сотрудник организации удаляет ключи теста",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/testKeys/t1`,
                method: "delete"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", items: { q1: "A" } }
            },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Удаление: студент не удаляет ключи теста",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/testKeys/t1`,
                method: "delete"
            },
            resource: {
                data: { orgId: ORG, authorId: "teacher1", items: { q1: "A" } }
            },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Удаление: публикатор удаляет версию теста",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/tests/t1/versions/1`,
                method: "delete"
            },
            resource: { data: { orgId: ORG, authorId: "teacher1", status: "published" } },
            functionMocks: [
                ...profileMocks("teacher1", "teacher"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: testDoc() } }
                }
            ]
        },
        {
            name: "Удаление: чужой сотрудник не удаляет версию теста",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher2" },
                path: `${DB}/tests/t1/versions/1`,
                method: "delete"
            },
            resource: { data: { orgId: ORG, authorId: "teacher1", status: "published" } },
            functionMocks: [
                ...profileMocks("teacher2", "teacher"),
                {
                    function: "get",
                    args: [{ exactValue: `${DB}/tests/t1` }],
                    result: { value: { data: testDoc() } }
                }
            ]
        },
        {
            name: "Удаление: преподаватель удаляет тему своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t1`,
                method: "delete"
            },
            resource: { data: topicDoc() },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Удаление: преподаватель не удаляет тему чужой организации",
            expectation: "DENY",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/topics/t-other`,
                method: "delete"
            },
            resource: { data: topicDoc({ orgId: "other-org" }) },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Удаление: студент не удаляет тему",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/topics/t1`,
                method: "delete"
            },
            resource: { data: topicDoc() },
            functionMocks: profileMocks("student1", "student")
        },
        {
            name: "Удаление: преподаватель удаляет предмет своей организации",
            expectation: "ALLOW",
            request: {
                auth: { uid: "teacher1" },
                path: `${DB}/subjects/s1`,
                method: "delete"
            },
            resource: { data: subjectDoc() },
            functionMocks: profileMocks("teacher1", "teacher")
        },
        {
            name: "Удаление: студент не удаляет предмет",
            expectation: "DENY",
            request: {
                auth: { uid: "student1" },
                path: `${DB}/subjects/s1`,
                method: "delete"
            },
            resource: { data: subjectDoc() },
            functionMocks: profileMocks("student1", "student")
        }
    ];
}

async function main() {
    const rules = readFileSync(
        join(ROOT, "firestore.rules"),
        "utf8"
    );

    const project = projectId();
    const token = await accessToken();
    const cases = testCases();

    const testSuite = cases.map((item) => {
        const request = { ...item.request };
        delete request.requestResource;
        const result = {
            expectation: item.expectation,
            request
        };

        if (item.request.requestResource && item.newDoc) {
            result.request.resource = { data: item.newDoc };
        }

        if (item.existingDoc) {
            result.resource = { data: item.existingDoc };
        }

        if (item.hasOwnProperty("resource")) {
            result.resource = item.resource;
        }

        if (item.functionMocks) {
            result.functionMocks = item.functionMocks;
        }

        return result;
    });

    const body = {
        source: {
            files: [
                {
                    name: "firestore.rules",
                    content: rules
                }
            ]
        },
        testSuite: {
            testCases: testSuite
        }
    };

    // Rules API принимает не более 250 кейсов на запрос: большой набор
    // отправляется партиями, результаты агрегируются.
    const CHUNK = 200;
    const chunks = [];
    for (let i = 0; i < testSuite.length; i += CHUNK) {
        chunks.push({
            ...body,
            testSuite: { testCases: testSuite.slice(i, i + CHUNK) }
        });
    }

    let results = [];
    for (const chunk of chunks) {
        const response = await fetch(
            `https://firebaserules.googleapis.com/v1/projects/${project}:test`,
            {
                method: "POST",
                headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json"
                },
                body: JSON.stringify(chunk)
            }
        );

        const json = await response.json();

        if (!response.ok) {
            console.error(
                "Rules API:",
                response.status,
                JSON.stringify(json, null, 2)
            );
            process.exitCode = 1;
            return;
        }

        if (json.issues?.length) {
            for (const issue of json.issues) {
                console.error(
                    `Проблема правил [${issue.severity || "UNKNOWN"}]:`,
                    issue.description || JSON.stringify(issue)
                );
            }

            if (json.issues.some((issue) => issue.severity === "ERROR")) {
                process.exitCode = 1;
                return;
            }
        }

        results = results.concat(json.testResults || []);
    }

    let failed = 0;

    console.log(`Проект: ${project}`);
    console.log(
        `Получено результатов API: ${results.length} из ${cases.length}\n`
    );

    results.forEach((result, index) => {
        const item = cases[index];

        if (!item) {
            console.log(
                `✖ Лишний результат API #${index + 1}:`,
                JSON.stringify(result)
            );
            failed++;
            return;
        }

        const debug = (result.debugMessages || []).join("; ");
        const passed = result.state === "SUCCESS";

        console.log(
            `${passed ? "✓" : "✖"} ${item.name}: ` +
            `ожидалось ${item.expectation}, ` +
            `состояние API: ${result.state ?? "не указано"}` +
            (debug ? ` — ${debug}` : "") +
            (result.error ? ` — error: ${result.error}` : "")
        );

        if (!passed) failed++;
    });

    if (results.length !== cases.length) {
        console.error(
            "\nКоличество результатов не совпадает с количеством тестов."
        );

        failed += Math.abs(cases.length - results.length);
    }

    console.log(
        `\nИтог: ${cases.length - failed}/${cases.length} тестов пройдено.`
    );

    if (failed) process.exitCode = 1;
}

main().catch((error) => {
    console.error("Ошибка запуска тестов:", error);
    process.exitCode = 1;
});
