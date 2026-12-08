// ui/components/battle-scroll.js — прокрутка к вопросу Battle
// с учётом предпочтений пользователя (reduced-motion) и
// состояния вьюпорта (вопрос уже видим — не скроллим).
//
// createBattleQuestionScroll(target) → sync(key):
//   target — функция () => элемент | сам элемент;
//   key — уникальный идентификатор вопроса (например, "main:1:q123").
//   Если key === null или "none" — обновить lastKey и НЕ скроллить.
//   Если key === lastKey — выйти без действий (тот же вопрос).
//   Иначе: lastKey = key; вычислить и выполнить прокрутку.
//
// Безопасно в Node: typeof window === "undefined" || typeof window.scrollTo !== "function" → выйти;
// элемент без getBoundingClientRect → выйти; всё в try/catch (тихо).
export function createBattleQuestionScroll(target) {
  let lastKey = null;
  return function sync(key) {
    if (key === null || key === "none") { lastKey = key; return; }
    if (key === lastKey) return;
    lastKey = key;
    try {
      if (typeof window === "undefined" || typeof window.scrollTo !== "function") return;
      const el = typeof target === "function" ? target() : target;
      if (!el || typeof el.getBoundingClientRect !== "function") return;
      const vh = Number(window.innerHeight) || (document?.documentElement?.clientHeight) || 0;
      if (vh === 0) return;
      const rect = el.getBoundingClientRect();
      if (rect.top >= 0 && rect.bottom <= vh) return;
      const top = Math.max(0, (Number(window.scrollY) || 0) + rect.top - 12);
      let behavior = "smooth";
      try {
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches === true) behavior = "auto";
      } catch { /* игнорируем */ }
      window.scrollTo({ top, behavior });
    } catch { /* тихо */ }
  };
}