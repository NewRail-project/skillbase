// ui/components/battle-scroll.js — прокрутка к вопросу Battle
// с учётом предпочтений пользователя (reduced-motion) и
// состояния вьюпорта (вопрос уже видим — не скроллим).
//
// createBattleQuestionScroll(target, options) → sync(key):
//   target — функция () => элемент | сам элемент;
//   key — уникальный идентификатор вопроса (например, "main:1:q123").
//   Если key === null или "none" — обновить lastKey и НЕ скроллить.
//   Если key === lastKey — выйти без действий (тот же вопрос).
//   Иначе: lastKey = key; вычислить и выполнить прокрутку.
//   options.align === "center" — позиционировать элемент по центру рабочей
//   зоны между фиксированной шапкой (--topbar-h) и нижней панелью реакций
//   (.room-reaction-bar); дефолт (без options) — прежнее поведение Battle.
//
// Безопасно в Node: typeof window === "undefined" || typeof window.scrollTo !== "function" → выйти;
// элемент без getBoundingClientRect → выйти; всё в try/catch (тихо).
export function createBattleQuestionScroll(target, options = {}) {
  const centerAlign = options.align === "center";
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
      let top;
      if (centerAlign) {
        // Рабочая зона: под фиксированной шапкой и над нижней панелью.
        let headerH = 60;
        try {
          const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--topbar-h"));
          if (Number.isFinite(v)) headerH = v;
        } catch { /* дефолт 60 */ }
        const bar = document?.querySelector ? document.querySelector(".room-reaction-bar") : null;
        const footerH = bar && !bar.hidden && Number(bar.offsetHeight) > 0 ? bar.offsetHeight + 8 : 0;
        const zoneTop = headerH + 8;
        const zoneBottom = vh - footerH;
        if (zoneBottom <= zoneTop) return; // зоны нет (крошечный экран) — не трогаем
        const elH = Math.max(0, rect.bottom - rect.top);
        // Уже целиком в рабочей зоне — вопрос виден, прокрутка не нужна.
        if (rect.top >= zoneTop && rect.bottom <= zoneBottom) return;
        let desiredTop;
        if (elH <= zoneBottom - zoneTop) {
          if (rect.top < zoneTop) desiredTop = zoneTop;               // выше зоны — под шапку
          else if (rect.bottom > zoneBottom) desiredTop = zoneBottom - elH; // ниже — над панелью
          else desiredTop = zoneTop + (zoneBottom - zoneTop - elH) / 2;     // центр зоны
        } else {
          // Выше зоны: прижать верх к границе зоны; иначе — низ к нижней границе.
          desiredTop = rect.top < zoneTop ? zoneTop : zoneBottom - elH;
        }
        top = (Number(window.scrollY) || 0) + rect.top - desiredTop;
        const docH = Number(document?.documentElement?.scrollHeight) || 0;
        if (docH > vh) top = Math.min(top, docH - vh);
        top = Math.max(0, top);
      } else {
        if (rect.top >= 0 && rect.bottom <= vh) return;
        top = Math.max(0, (Number(window.scrollY) || 0) + rect.top - 12);
      }
      let behavior = "smooth";
      try {
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches === true) behavior = "auto";
      } catch { /* игнорируем */ }
      window.scrollTo({ top, behavior });
    } catch { /* тихо */ }
  };
}