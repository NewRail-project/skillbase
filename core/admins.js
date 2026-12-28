// Работа с ролями через Firestore. Использует существующие users/{uid}.role,
// организации и группы; отдельной коллекции администраторов нет.

import {
  db, collection, doc, getDocs, query, where, updateDoc, serverTimestamp, deleteField
} from "../shared/firebase.js";
import { ALL_ROLES } from "./admin-roles.js";

// Список пользователей организации. Правила Firestore разрешают сотруднику
// читать профили только своей организации, поэтому запрос всегда с orgId.
export async function listOrgUsers(orgId) {
  if (!orgId) return [];
  const snapshot = await getDocs(query(
    collection(db, "users"),
    where("orgId", "==", orgId)
  ));
  return snapshot.docs.map(item => ({ ...item.data(), uid: item.id }));
}

// При снятии роли удаляется подтверждение её переноса в Chat.
// Администратор может менять роли только другим пользователям своей организации.
export async function setUserRole(uid, role) {
  if (!uid) throw new Error("Не указан пользователь.");
  if (!ALL_ROLES.includes(role)) throw new Error("Неизвестная роль.");
  await updateDoc(doc(db, "users", uid), {
    role,
    ...(role !== "admin" ? { nrChatAdminGrantId: deleteField() } : {}),
    updatedAt: serverTimestamp()
  });
}
