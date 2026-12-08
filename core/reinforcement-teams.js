export function normalizeName(name) {
  return String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function validPct(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function rosterEntries(roster) {
  const seen = new Set();
  return (Array.isArray(roster) ? roster : []).filter(person => {
    const uid = String(person?.uid ?? "");
    if (seen.has(uid)) return false;
    seen.add(uid);
    return true;
  }).map(person => ({ uid: String(person?.uid ?? ""), name: String(person?.name ?? "") }));
}

export function matchResultsToRoster({ results, roster }) {
  const people = rosterEntries(roster);
  const source = Array.isArray(results) ? results : [];
  const pctByUid = {};
  let matched = 0;
  for (const person of people) {
    const found = source.find(result => normalizeName(result?.name) === normalizeName(person.name));
    const pct = validPct(found?.pct) ? found.pct : null;
    pctByUid[person.uid] = pct;
    if (pct !== null) matched += 1;
  }
  return { pctByUid, matched };
}

function byNameUid(a, b) {
  const na = a.name || "", nb = b.name || "";
  const cmp = na.localeCompare(nb, "ru");
  if (cmp !== 0) return cmp;
  return (a.uid || "").localeCompare(b.uid);
}

export function teamStats({ uids, namesById, pctByUid }) {
  const ids = Array.isArray(uids) ? [...uids] : [];
  const members = ids.map(uid => ({
    uid,
    name: String(namesById?.[uid] ?? ""),
    pct: validPct(pctByUid?.[uid]) ? pctByUid[uid] : null
  }));
  members.sort((a, b) => {
    const ap = a.pct, bp = b.pct;
    if (ap === null && bp === null) return byNameUid(a, b);
    if (ap === null) return 1;      // null в конец
    if (bp === null) return -1;
    const pc = bp - ap;            // по убыванию pct
    if (pc !== 0) return pc;
    return byNameUid(a, b);
  });
  const withPct = members.filter(member => member.pct !== null);
  const sum = withPct.reduce((total, member) => total + member.pct, 0);
  return { uids: ids, count: ids.length, withPct: withPct.length, sum, avg: withPct.length ? sum / withPct.length : 0, members };
}

export function teamsDiff(statsA, statsB) {
  return {
    sumDiff: Math.abs((statsA?.sum || 0) - (statsB?.sum || 0)),
    avgDiff: Math.abs((statsA?.avg || 0) - (statsB?.avg || 0)),
    countDiff: Math.abs((statsA?.count || 0) - (statsB?.count || 0))
  };
}

export function distributeTeams({ algorithm, results, roster, manual } = {}) {
  const selected = algorithm === "odd_even" ? "odd_even" : "correct_percent";
  const people = rosterEntries(roster);
  const { pctByUid } = matchResultsToRoster({ results, roster: people });
  const namesById = Object.fromEntries(people.map(person => [person.uid, person.name]));
  const teams = { a: [], b: [] };
  const assigned = {};
  const manualIds = new Set();
  // Apply manual first (only for uid in roster, first occurrence)
  for (const person of people) {
    const team = manual?.[person.uid];
    if (team !== "a" && team !== "b") continue;
    if (manualIds.has(person.uid)) continue;
    manualIds.add(person.uid);
    teams[team].push(person.uid);
    assigned[person.uid] = team;
  }
  // Build pool: participants with valid pct AND not manually assigned
  const pool = people.filter(person => !manualIds.has(person.uid) && validPct(pctByUid[person.uid]))
    .sort((a, b) => (pctByUid[b.uid] - pctByUid[a.uid]) || byNameUid(a, b));
  // Distribute according to algorithm
  if (selected === "odd_even") {
    pool.forEach((person, index) => {
      const team = index % 2 === 0 ? "a" : "b";
      teams[team].push(person.uid);
      assigned[person.uid] = team;
    });
  } else {
    // correct_percent: start sums with manual pct values
    let sumA = 0, sumB = 0;
    // Add manual participants' pct to respective team sums
    for (const uid of teams.a) if (validPct(pctByUid[uid])) sumA += pctByUid[uid];
    for (const uid of teams.b) if (validPct(pctByUid[uid])) sumB += pctByUid[uid];
    pool.forEach((person, index) => {
      const pct = pctByUid[person.uid];
      // Send to team with LESSER current sum pct; on tie → team with fewer members; on full tie → a
      const less = sumA < sumB || (sumA === sumB && teams.a.length <= teams.b.length);
      const team = less ? "a" : "b";
      teams[team].push(person.uid);
      assigned[person.uid] = team;
      if (team === "a") sumA += pct; else sumB += pct;
    });
  }
  // Unassigned: anyone not in assigned (no result + no manual)
  const unassigned = people.filter(person => !assigned[person.uid]).map(p => p.uid);
  return { algorithm: selected, teams, unassigned, assigned, results: pctByUid,
    stats: { a: teamStats({ uids: teams.a, namesById, pctByUid }), b: teamStats({ uids: teams.b, namesById, pctByUid }) } };
}

// Фолбэк распределения. Входной тест не дал процентов (initialTestResults
// пуст или ни один результат не совпал с ростером), поэтому distributeTeams
// оставил команды пустыми — а раздельный формат без команд не работает:
// участник не получает документ blitz/{teamId} и не видит свой набор вопросов.
//
// Чередование по ростеру: участники идут в порядке ростера, первый уходит
// в команду, которой не хватает людей до равных размеров. Уже назначенные
// НЕ трогаем — повторный запуск с подтверждённым составом даёт тот же
// результат. Наблюдатели в распределение не попадают, uid не может
// оказаться в обеих командах.
export function fillEmptyTeams({ roster, teams } = {}) {
  const a = [...new Set(Array.isArray(teams?.a) ? teams.a : [])];
  const b = [...new Set(Array.isArray(teams?.b) ? teams.b : [])];
  // Обе команды уже заняты — состав трогать нельзя.
  if (a.length && b.length) return { a, b };
  const taken = new Set([...a, ...b]);
  const source = (Array.isArray(roster) ? roster : [])
    .filter(person => person && person.observer !== true && person.role !== "observer");
  const pending = rosterEntries(source).filter(person => !taken.has(person.uid));
  if (!pending.length) return { a, b };
  const total = a.length + b.length + pending.length;
  const half = Math.round(total / 2);
  let needA = Math.max(0, half - a.length);
  let needB = Math.max(0, total - half - b.length);
  let next = needA >= needB ? "a" : "b";
  for (const person of pending) {
    let team;
    if (needA > 0 && needB > 0) team = next;
    else if (needA > 0) team = "a";
    else team = "b";
    if (team === "a") { a.push(person.uid); needA -= 1; } else { b.push(person.uid); needB -= 1; }
    next = team === "a" ? "b" : "a";
  }
  return { a, b };
}

// Состав закрепления из уже сформированных команд Battle.
// players: [{ uid, name, observer, teamId }] — teamId пишет запуск Battle:
// "a" | "b" | "reserve". Наблюдатели не играют и пропускаются.
// Участник без корректного teamId НЕ получает команду автоматически — возвращаем
// список проблемных участников, чтобы преподаватель исправил состав в Battle.
// Резерв не попадает в A или B. Возвращает { teams, reserve } или { error, problems }.
export function teamsFromBattleFields(players = []) {
  const teams = { a: [], b: [] };
  const reserve = [];
  const problems = [];
  const active = (players || []).filter((p) => p && !p.observer);
  for (const p of active) {
    if (p.teamId === "a" || p.teamId === "b") teams[p.teamId].push(p.uid);
    else if (p.teamId === "reserve") reserve.push(p.uid);
    else problems.push({ uid: p.uid, name: p.name || p.uid });
  }
  // Команд A и B нет совсем — Battle не проводился или состав не сохранён.
  // Это главная причина, поэтому говорим о ней, а не о отдельном участнике.
  if (!teams.a.length || !teams.b.length) {
    return { error: "Сначала завершите распределение команд в Battle: команды A и B ещё не сформированы." };
  }
  if (problems.length) {
    const names = problems.slice(0, 5).map((x) => x.name).join(", ");
    const more = problems.length > 5 ? ` и ещё ${problems.length - 5}` : "";
    return {
      error: `У участников не задана команда в Battle: ${names}${more}. Проверьте состав в Battle и запустите закрепление снова.`,
      problems
    };
  }
  return { teams, reserve };
}
