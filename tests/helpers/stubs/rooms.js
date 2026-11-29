// Заглушка core/rooms.js: закрытие брошенных комнат для тестов удаления.
import { normalizeRoomCode } from "../../../core/rooms-logic.js";
import { db, doc, getDoc } from "../../../shared/firebase.js";

export async function getRoom(code) {
  const normalized = normalizeRoomCode(code);
  if (!normalized) return null;
  const snap = await getDoc(doc(db, "rooms", normalized));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function getRoomHistory(code) {
  const normalized = normalizeRoomCode(code);
  if (!normalized) return null;
  const snap = await getDoc(doc(db, "roomHistory", normalized));
  return snap.exists() ? snap.data() : null;
}

export async function closeAbandonedRooms() {
  globalThis.__SB.calls.push(["closeAbandonedRooms"]);
}

// Функции записи комнат: в тесте только считаются (globalThis.__FS_WRITES) и
// падают. Нужны, чтобы тест «страница не пишет в Firestore» мог поймать вызов.
function writer(name) {
  return async () => {
    (globalThis.__FS_WRITES ||= []).push(name);
    throw new Error(`core/rooms.js: ${name} недоступен в тесте`);
  };
}
export const saveAnswer = writer("saveAnswer");
export const joinRoom = writer("joinRoom");
// createRoom: тест может подставить реализацию через globalThis.__SB.createRoomImpl.
export const createRoom = (...args) => (globalThis.__SB?.createRoomImpl ? globalThis.__SB.createRoomImpl(...args) : writer("createRoom")());
export const closeRoom = writer("closeRoom");
export const ensureDuelsDoc = writer("ensureDuelsDoc");
export const updateDuelsDoc = writer("updateDuelsDoc");
