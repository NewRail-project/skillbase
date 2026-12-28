import { h } from "../../shared/dom.js";
import { State, logout, refreshProfile, createOwnProfile, saveOwnProfile } from "../../core/auth.js";
import { displayName, initialsAvatar, validateFullName, saveProfile, computeProfileStats, processAvatarFile } from "../../core/profile.js";
import { avatarPreset, avatarSvg, DEFAULT_AVATAR_VALUE, isImageAvatar } from "../../shared/avatars.js";
import { avatarPicker } from "../components/avatar.js";
import { authAvatarUrl } from "../../core/registration.js";
import { needsFullName } from "../../core/registration.js";
import { listMyAttempts } from "../../core/attempts.js";
import { getSubjects, getTopics } from "../../core/subjects.js";
import { computeStudentProgress } from "../../core/progress.js";
import { icons } from "../../shared/icons.js";
import { getThemeMode, setThemeMode, subscribeTheme } from "../../shared/theme.js";
import { toast } from "../../ui/components/toast.js";
import { modal } from "../../ui/components/modal.js";
import { brandLockup } from "../../ui/components/brand.js";
import { authErrorMessage } from "../../shared/errors.js";
import { t as tr, lt, roleLabel } from "../../core/i18n.js";

const MODE_LABEL = { light: "Светлая", dark: "Тёмная", system: "Как в системе" };

function formatDate(value) {
  if (!value) return "—";
  const date = typeof value.toDate === "function"
    ? value.toDate()
    : value.seconds
      ? new Date(value.seconds * 1000)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("ru-RU", { day: "2-digit", month: "long", year: "numeric" });
}

/* ---------- Состояния страницы ---------- */

function stateCard({ icon, title, text, actions = [], tone = "" }) {
  return h("div", { class: "panel" },
    h("div", { class: "empty-state" + (tone ? " " + tone : "") },
      h("div", { class: "empty-state-icon", innerHTML: icon || icons.users }),
      h("h2", {}, title),
      text ? h("p", { class: "muted" }, text) : null,
      actions.length ? h("div", { class: "btn-row" }, ...actions) : null
    )
  );
}

function loadingState() {
  return h("div", { class: "page" },
    h("div", { class: "panel" },
      h("div", { class: "skeleton-line", style: "height:28px;width:240px;margin-bottom:16px" }),
      h("div", { class: "skeleton-line", style: "height:84px;width:84px;border-radius:50%;margin-bottom:16px" }),
      h("div", { class: "skeleton-line", style: "height:16px;width:70%;margin-bottom:8px" }),
      h("div", { class: "skeleton-line", style: "height:16px;width:45%" })
    ),
    h("p", { class: "muted", role: "status" }, "Загружаем профиль…")
  );
}

function signedOutState() {
  return h("div", { class: "page" },
    stateCard({
      icon: icons.users,
      title: "Вы не вошли в аккаунт",
      text: lt("prof.notSignedIn"),
      actions: [
        h("a", { class: "btn primary", href: "#login" }, "Войти"),
        h("a", { class: "btn secondary", href: "#register" }, "Создать аккаунт")
      ]
    })
  );
}

function errorState() {
  const retry = h("button", {
    type: "button",
    class: "btn primary",
    onclick: async () => {
      retry.disabled = true;
      retry.textContent = "Повторяем…";
      try {
        await refreshProfile();
      } catch (e) {
        console.error("Повторная загрузка профиля не удалась:", e);
        retry.disabled = false;
        retry.textContent = "Повторить";
      }
    }
  }, "Повторить");

  return h("div", { class: "page" },
    stateCard({
      icon: icons.users,
      title: "Не удалось загрузить профиль",
      text: State.profileError || "Проверьте подключение к интернету и попробуйте снова.",
      actions: [retry]
    })
  );
}

// Документа users/{uid} нет: предлагаем создать его самостоятельно.
// Роль и организацию назначает администратор, поэтому здесь только ФИО и скин.
function missingProfileState() {
  const errors = h("div", { class: "form-error", role: "alert" });
  const input = h("input", {
    type: "text",
    id: "fullName",
    autocomplete: "name",
    placeholder: "Иванов Иван Иванович",
    "aria-describedby": "fullName-hint"
  });
  const uiSelect = h("select", { id: "ui" },
    h("option", { value: "education" }, "Education — базовый"),
    h("option", { value: "operations" }, "Operations — операционный"),
    h("option", { value: "depot" }, "Depot — депо")
  );
  const submit = h("button", { type: "submit", class: "btn primary" }, "Создать профиль");

  const form = h("form", { class: "panel", novalidate: "novalidate" },
    h("div", { class: "eyebrow" }, "Профиль не создан"),
    h("h1", { style: "margin:0 0 8px" }, "Заполните профиль"),
    h("p", { class: "muted" }, lt("prof.leadEmpty")),
    errors,
    h("div", { class: "form-field" },
      h("label", { for: "fullName" }, "ФИО"),
      input,
      h("div", { class: "form-hint", id: "fullName-hint" }, "От 2 до 120 символов")
    ),
    h("div", { class: "form-field" },
      h("label", { for: "ui" }, "Стиль интерфейса"),
      uiSelect,
      h("div", { class: "form-hint" }, "Можно изменить позже")
    ),
    h("div", { class: "btn-row" }, submit)
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errors.textContent = "";
    const check = validateFullName(input.value);
    if (!check.ok) {
      errors.textContent = check.error;
      input.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = "Создаём…";
    try {
      await createOwnProfile({ fullName: check.value, ui: uiSelect.value });
      toast("Профиль создан", "success");
    } catch (err) {
      console.error("Не удалось создать профиль:", err);
      errors.textContent = err && err.message ? err.message : authErrorMessage(err);
      submit.disabled = false;
      submit.textContent = "Создать профиль";
    }
  });

  return h("div", { class: "page" }, h("div", { class: "panel" }, brandLockup({ size: 34 })), form);
}

/* ---------- Основной профиль ---------- */

// Старый аккаунт без ФИО: просим заполнить поле, но не создаём новый профиль
// и не трогаем роль, организацию, группу и историю попыток.
function missingNameBlock(profile) {
  const errors = h("div", { class: "form-error", role: "alert" });
  const input = h("input", {
    type: "text",
    id: "required-fullName",
    autocomplete: "name",
    placeholder: "Иванов Иван Иванович",
    "aria-describedby": "required-fullName-hint"
  });
  const submit = h("button", { type: "submit", class: "btn primary" }, "Сохранить ФИО");

  const form = h("form", { class: "panel", novalidate: "novalidate" },
    h("div", { class: "eyebrow" }, "Не хватает данных"),
    h("h2", { style: "margin:0 0 8px" }, "Укажите ФИО"),
    h("p", { class: "muted" }, "Аккаунт уже существует, но в профиле нет ФИО. Добавьте его — остальные данные и история попыток сохранятся."),
    errors,
    h("div", { class: "field" },
      h("label", { for: "required-fullName" }, "ФИО"),
      input,
      h("div", { class: "form-hint", id: "required-fullName-hint" }, "От 2 до 120 символов")
    ),
    h("div", { class: "btn-row" }, submit)
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errors.textContent = "";
    const check = validateFullName(input.value);
    if (!check.ok) {
      errors.textContent = check.error;
      input.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = "Сохраняем…";
    try {
      await saveOwnProfile({ fullName: check.value });
      toast("ФИО сохранено", "success");
    } catch (err) {
      console.error("Не удалось сохранить ФИО:", err);
      errors.textContent = err && err.message ? err.message : "Не удалось сохранить ФИО.";
      submit.disabled = false;
      submit.textContent = "Сохранить ФИО";
    }
  });

  return form;
}

function avatarNode(profile, avatarUrl) {
  const node = h("div", { class: "profile-avatar", "aria-hidden": "true" });
  // Аватар: пресет "preset:<id>" или собственное фото (JPEG data-URL).
  const preset = avatarPreset(avatarUrl);
  if (preset) {
    if (avatarSvg(preset, 96)) node.innerHTML = avatarSvg(preset, 96); // статичный SVG из констант
    else node.textContent = preset.emoji;
    node.style.background = preset.bg;
    node.classList.add("avatar-preset");
  } else if (isImageAvatar(avatarUrl) || authAvatarUrl(avatarUrl)) {
    const img = h("img", { alt: "", src: avatarUrl, referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => {
      node.replaceWith(avatarNode(profile, ""));
    }, { once: true });
    node.appendChild(img);
  } else {
    const { initials } = initialsAvatar(profile.fullName || profile.email, profile.uid);
    node.textContent = initials;
    node.style.background = "var(--accent)";
    node.style.color = "var(--on-accent)";
  }
  return node;
}

function themeControl() {
  const group = h("div", { class: "segmented", role: "group", "aria-label": "Тема оформления" });
  const render = () => {
    group.textContent = "";
    for (const mode of ["light", "dark", "system"]) {
      const btn = h("button", {
        type: "button",
        "aria-pressed": String(getThemeMode() === mode),
        onclick: () => {
          setThemeMode(mode);
          render();
        }
      }, MODE_LABEL[mode]);
      group.appendChild(btn);
    }
  };
  render();
  return group;
}

function attemptsBlock(profile, attemptsPromise) {
  const wrap = h("div", { class: "panel" },
    h("div", { class: "section-title" },
      h("h2", {}, lt("prof.history")),
      h("span", { class: "muted", id: "attempts-count" }, "")
    ),
    h("div", { id: "attempts-body" }, h("div", { class: "skeleton-line", style: "height:64px" }))
  );

  const body = wrap.querySelector("#attempts-body");
  const count = wrap.querySelector("#attempts-count");

  (async () => {
    let attempts = [];
    try {
      attempts = await attemptsPromise;
    } catch (e) {
      console.error("Не удалось загрузить попытки:", e);
      body.replaceChildren(h("p", { class: "muted" },
        "История пока недоступна: нет доступа к результатам или отсутствует подключение."));
      return;
    }

    if (!attempts.length) {
      body.replaceChildren(h("div", { class: "empty-state" },
        h("div", { class: "empty-state-icon", innerHTML: icons.trophy }),
        h("p", {}, lt("prof.historyEmpty")),
        h("a", { class: "btn secondary", href: "#assignments" }, lt("prof.toAssignments"))
      ));
      return;
    }

    count.textContent = `${attempts.length} ${attempts.length === 1 ? "попытка" : "попыток"}`;
    const list = h("div", { class: "list" });
    attempts.slice(0, 8).forEach(a => {
      const graded = a.status === "graded";
      const inProgress = a.status === "in_progress";
      const percent = graded && a.total ? Math.round((a.score / a.total) * 100) : null;
      const badge = graded
        ? h("span", { class: "badge badge-success" }, `${percent}%`)
        : inProgress
          ? h("span", { class: "badge badge-warning" }, "Не завершена")
          : h("span", { class: "badge badge-info" }, "На проверке");
      list.appendChild(h("div", { class: "list-row" },
        h("span", { class: "dot " + (graded ? (percent >= 60 ? "ok" : "warn") : "muted") }),
        h("div", { class: "list-row-main" },
          h("div", { class: "list-row-title" }, a.testTitle || lt("home.row.untitledTest")),
          h("div", { class: "list-row-sub" }, formatDate(a.submittedAt || a.startedAt))
        ),
        h("div", { class: "list-row-end" }, badge)
      ));
    });
    body.replaceChildren(list);
  })();

  return wrap;
}

function learningProgressBlock(profile, attemptsPromise) {
  const block = h("div", { class: "panel" },
    h("div", { class: "section-title" }, h("h2", {}, "Прогресс обучения")),
    h("div", { id: "learning-progress-body" }, h("div", { class: "skeleton-line", style: "height:64px" }))
  );
  const body = block.querySelector("#learning-progress-body");

  (async () => {
    try {
      const [attempts, subjects, topics] = await Promise.all([
        attemptsPromise,
        getSubjects(),
        getTopics()
      ]);
      const res = computeStudentProgress(attempts, subjects, topics, new Map());

      body.replaceChildren();

      // Сводка: завершённые тесты, лучший результат, динамика последних
      // результатов (хронология всех завершённых попыток).
      const d = res.dynamics;
      const dynamicsLabel = d.direction === "up" ? `рост +${d.delta}%`
        : d.direction === "down" ? `снижение ${d.delta}%`
        : d.direction === "flat" ? "без изменений"
        : d.direction === "single" ? "один результат"
        : "";
      const tail = d.series.slice(-5).join(" → ");
      body.appendChild(h("div", { class: "quick-actions", style: "margin-bottom:16px" },
        h("div", { class: "quick-action" },
          h("b", {}, String(res.gradedAttempts)), h("span", {}, "завершено тестов")),
        h("div", { class: "quick-action" },
          h("b", {}, `${res.bestScore}%`), h("span", {}, "лучший результат")),
        d.direction !== "none"
          ? h("div", { class: "quick-action" },
              h("b", {}, dynamicsLabel), h("span", {}, tail ? `последние: ${tail}` : "динамика"))
          : null
      ));

      // Достижения
      if (res.achievements.length) {
        const achWrap = h("div", { style: "margin-bottom:16px" },
          h("h3", { style: "margin:0 0 8px;font-size:1rem" }, "Достижения"),
          h("div", { class: "btn-row", style: "gap:8px;flex-wrap:wrap" },
            ...res.achievements.map(a => h("div", {
              class: "chip",
              style: "display:inline-flex;align-items:center;gap:6px;padding:6px 12px;background:var(--surface-sunken)"
            },
              h("span", { style: "font-size:1.2rem" }, a.icon),
              h("span", {}, a.title)
            ))
          )
        );
        body.appendChild(achWrap);
      }

      // Прогресс по предметам
      if (res.subjectsProgress.length) {
        const subWrap = h("div", { style: "margin-bottom:16px" },
          h("h3", { style: "margin:0 0 8px;font-size:1rem" }, "Успеваемость по предметам"),
          h("div", { class: "list" },
            ...res.subjectsProgress.map(s => h("div", { class: "list-row" },
              h("div", { class: "list-row-main" },
                h("div", { class: "list-row-title" }, s.title),
                h("div", { class: "list-row-sub" }, `Попыток: ${s.attemptsCount}`)
              ),
              h("div", { class: "list-row-end" },
                s.averageScore !== null
                  ? h("span", { class: `badge ${s.averageScore >= 60 ? "badge-success" : "badge-warning"}` }, `${s.averageScore}%`)
                  : h("span", { class: "muted" }, "Нет данных")
              )
            ))
          )
        );
        body.appendChild(subWrap);
      }

      // Прогресс по темам: все темы с попытками, слабые (<60%) — с меткой
      // «требует повторения». Прогресс по предметам — выше.
      if (res.topicsProgress.length) {
        const weakWrap = h("div", {},
          h("h3", { style: "margin:0 0 8px;font-size:1rem" }, "Прогресс по темам"),
          h("div", { class: "list" },
            ...res.topicsProgress.map(w => h("div", { class: "list-row" },
              h("div", { class: "list-row-main" },
                h("div", { class: "list-row-title" }, w.title),
                h("div", { class: "list-row-sub" }, `Попыток: ${w.attemptsCount}`)
              ),
              h("div", { class: "list-row-end" },
                h("span", { class: `badge ${w.averageScore >= 60 ? "badge-success" : "badge-danger"}` },
                  `${w.averageScore}%${w.averageScore < 60 ? " · повторить" : ""}`)
              )
            ))
          )
        );
        body.appendChild(weakWrap);
      } else if (!res.subjectsProgress.length && !res.achievements.length) {
        body.appendChild(h("p", { class: "muted" }, "Пройдите тесты, чтобы увидеть статистику обучения и достижения."));
      }
    } catch (e) {
      console.error("Ошибка загрузки прогресса:", e);
      body.replaceChildren(h("p", { class: "muted" }, "Не удалось загрузить прогресс обучения."));
    }
  })();

  return block;
}

function statsBlock(profile, attemptsPromise) {
  const grid = h("div", { class: "stat-grid" });
  const block = h("div", { class: "panel" },
    h("div", { class: "section-title" }, h("h2", {}, lt("prof.stats"))),
    grid
  );

  (async () => {
    let attempts = [];
    try {
      attempts = await attemptsPromise;
    } catch (e) {
      console.error("Статистика недоступна:", e);
      grid.replaceChildren(h("p", { class: "muted" }, "Данные статистики недоступны."));
      return;
    }
    const stats = computeProfileStats(attempts);
    grid.textContent = "";
    if (!stats) {
      grid.appendChild(h("p", { class: "muted" }, lt("prof.statsEmpty")));
      return;
    }
    const items = [
      { value: stats.total, label: "всего попыток", hint: "" },
      { value: stats.graded, label: "проверено", hint: "" },
      { value: stats.avg + "%", label: "средний результат", hint: "" },
      { value: stats.passed, label: "зачтено", hint: "" }
    ];
    items.forEach(item => grid.appendChild(h("div", { class: "stat" },
      h("div", { class: "stat-value" }, String(item.value)),
      h("div", { class: "stat-label" }, item.label)
    )));
  })();

  return block;
}

function editForm(profile) {
  const errors = h("div", { class: "form-error", role: "alert" });
  const nameInput = h("input", { type: "text", id: "edit-fullName", value: profile.fullName || "" });
  const positionInput = h("input", { type: "text", id: "edit-position", value: profile.position || "" });
  const departmentInput = h("input", { type: "text", id: "edit-department", value: profile.department || "" });
  const uiSelect = h("select", { id: "edit-ui" },
    h("option", { value: "education" }, "Education — базовый"),
    h("option", { value: "operations" }, "Operations — операционный"),
    h("option", { value: "depot" }, "Depot — депо")
  );
  uiSelect.value = profile.ui || "education";

  const submit = h("button", { type: "submit", class: "btn primary" }, "Сохранить");

  const form = h("form", { class: "panel" },
    h("div", { class: "section-title" }, h("h2", {}, "Личные данные")),
    errors,
    h("div", { class: "field-grid" },
      h("div", { class: "field" }, h("label", { for: "edit-fullName" }, "ФИО"), nameInput),
      h("div", { class: "field" }, h("label", { for: "edit-position" }, "Должность"), positionInput),
      h("div", { class: "field" }, h("label", { for: "edit-department" }, "Подразделение"), departmentInput),
      h("div", { class: "field" }, h("label", { for: "edit-ui" }, "Стиль интерфейса"), uiSelect)
    ),
    h("div", { class: "btn-row" }, submit)
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errors.textContent = "";
    const check = validateFullName(nameInput.value);
    if (!check.ok) {
      errors.textContent = check.error;
      nameInput.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = "Сохраняем…";
    try {
      await saveOwnProfile({
        fullName: check.value,
        position: positionInput.value.trim(),
        department: departmentInput.value.trim(),
        ui: uiSelect.value
      });
      // saveOwnProfile сам обновляет publicProfiles при смене ФИО.
      toast("Профиль сохранён", "success");
    } catch (err) {
      console.error("Ошибка сохранения профиля:", err);
      errors.textContent = err && err.message ? err.message : "Не удалось сохранить профиль.";
    } finally {
      submit.disabled = false;
      submit.textContent = "Сохранить";
    }
  });

  return form;
}

function avatarDialog(profile) {
  const dialog = modal();
  const errorBox = h("div", { class: "avatar-error", role: "alert" });
  const initial = (avatarPreset(profile.avatar) || isImageAvatar(profile.avatar)) ? profile.avatar : DEFAULT_AVATAR_VALUE;
  let pending = initial;
  const picker = avatarPicker({
    value: initial, onChange: value => { pending = value; errorBox.textContent = ""; },
    allowUpload: true, processFile: processAvatarFile
  });

  const saveBtn = h("button", {
    type: "button",
    class: "btn primary",
    onclick: async () => {
      if (!pending) {
        errorBox.textContent = "Сначала выберите пресет.";
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = "Сохраняем…";
      try {
        await saveProfile(profile.uid, {}, {
          displayName: profile.fullName || displayName(profile, { viewerIsStaff: true, uid: profile.uid }),
          avatar: pending,
          orgId: profile.orgId
        });
        toast("Аватар сохранён", "success");
        dialog.close();
      } catch (err) {
        console.error("Ошибка сохранения аватара:", err);
        errorBox.textContent = isImageAvatar(pending)
          ? "Не удалось сохранить фото. Проверьте подключение; если ошибка повторяется — выберите готовый аватар или другое фото."
          : "Не удалось сохранить аватар. Проверьте подключение.";
        saveBtn.disabled = false;
        saveBtn.textContent = "Сохранить";
      }
    }
  }, "Сохранить");

  dialog.querySelector(".modal-content").append(
    h("h2", { style: "margin-top:0" }, "Аватар"),
    h("p", { class: "muted" }, "Выберите значок железной дороги или загрузите своё фото."),
    picker.el,
    errorBox,
    h("div", { class: "btn-row" },
      saveBtn,
      h("button", { type: "button", class: "btn secondary", onclick: () => dialog.close() }, "Отмена")
    )
  );
  dialog.show();
}

function renderReady(profile, avatarUrl) {
  // Один запрос попыток на всю страницу: три блока (статистика, прогресс,
  // история) раньше делали по отдельному запросу каждый.
  const attemptsPromise = listMyAttempts(profile.uid);
  const name = displayName(profile, { viewerIsStaff: true, uid: profile.uid });

  const header = h("section", { class: "profile-hero" },
    avatarNode(profile, avatarUrl),
    h("div", { class: "profile-hero-text" },
      h("div", { class: "eyebrow" }, "Профиль"),
      h("h1", {}, name),
      h("div", { class: "profile-hero-meta" },
        h("span", { class: "badge badge-info" }, () => roleLabel(profile.role)),
        profile.position ? h("span", {}, profile.position) : null,
        profile.department ? h("span", {}, "· " + profile.department) : null,
        profile.createdAt ? h("span", { class: "muted" }, "· в Skillbase с " + formatDate(profile.createdAt)) : null
      )
    ),
    h("div", { class: "page-head-actions" },
      h("button", { type: "button", class: "btn secondary", onclick: () => avatarDialog(profile) },
        "Сменить аватар"),
      h("button", {
        type: "button",
        class: "btn danger",
        onclick: async () => {
          await logout();
          window.location.hash = "#login";
        }
      }, "Выйти")
    )
  );

  const appearance = h("section", { class: "panel" },
    h("div", { class: "section-title" }, h("h2", {}, "Оформление")),
    h("p", { class: "muted" }, "Тема сохраняется в браузере и применяется на всех страницах."),
    h("div", { class: "field" },
      h("span", { class: "muted" }, "Тема"),
      themeControl()
    ),
    h("div", { class: "field-grid", style: "margin-top:16px" },
      h("div", { class: "field" },
        h("span", { class: "muted" }, "Электронная почта"),
        h("span", { class: "value" }, profile.email || "—")
      ),
      h("div", { class: "field" },
        h("span", { class: "muted" }, "Организация"),
        h("span", { class: "value" }, profile.orgId || "—")
      ),
      h("div", { class: "field" },
        h("span", { class: "muted" }, lt("prof.group")),
        h("span", { class: "value" }, profile.groupId || "не назначена")
      ),
      h("div", { class: "field" },
        h("span", { class: "muted" }, "Идентификатор"),
        h("span", { class: "value", style: "font-family:var(--mono);font-size:.8125rem" }, profile.uid)
      )
    )
  );

  return h("div", { class: "page" },
    header,
    needsFullName(profile) ? missingNameBlock(profile) : null,
    statsBlock(profile, attemptsPromise),
    learningProgressBlock(profile, attemptsPromise),
    h("div", { class: "split" },
      editForm(profile),
      h("div", { class: "stack" },
        attemptsBlock(profile, attemptsPromise),
        appearance
      )
    )
  );
}

export default function ProfilePage() {
  switch (State.profileStatus) {
    case "loading":
    case "idle":
      return loadingState();
    case "signed-out":
      return signedOutState();
    case "missing":
      return missingProfileState();
    case "error":
      return errorState();
    case "ready":
    default:
      return State.profile
        ? renderReady(State.profile, State.profile.avatar === undefined
          ? State.profile.authPhotoUrl : State.profile.avatar)
        : errorState();
  }
}
