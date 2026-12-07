function sortedMembers(rows, uids) {
  const allowed = new Set(uids);
  return (Array.isArray(rows) ? rows : []).filter(row => allowed.has(row?.uid)).map(row => ({
    uid: row.uid, name: row.name || "", score: Number(row.score) || 0,
    correctCount: Number(row.correctCount) || 0, answered: Number(row.answered) || 0
  })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ru") || a.uid.localeCompare(b.uid));
}

function aggregate(rows, uids) {
  const members = sortedMembers(rows, uids);
  return {
    score: members.reduce((sum, row) => sum + row.score, 0),
    max: members.reduce((sum, row) => sum + (Number(row._max) || 0), 0),
    correct: members.reduce((sum, row) => sum + row.correctCount, 0),
    answered: members.reduce((sum, row) => sum + row.answered, 0),
    finished: members.reduce((sum, row) => sum + (Number(row._finished) || 0), 0),
    members: members.map(row => ({ uid: row.uid, name: row.name, score: row.score, correctCount: row.correctCount, answered: row.answered }))
  };
}

function membersWithTotals(rows, uids) {
  const allowed = new Set(uids);
  return (Array.isArray(rows) ? rows : []).filter(row => allowed.has(row?.uid)).map(row => ({
    uid: row.uid, name: row.name || "", score: Number(row.score) || 0,
    correctCount: Number(row.correctCount) || 0, answered: Number(row.answered) || 0,
    _max: Number(row.max) || 0, _finished: Number(row.finished) || 0
  }));
}

export function teamScoreBoard({ rows, teams } = {}) {
  const source = Array.isArray(rows) ? rows : [];
  const aRows = membersWithTotals(source, teams?.a || []);
  const bRows = membersWithTotals(source, teams?.b || []);
  const build = list => ({
    score: list.reduce((s, r) => s + r.score, 0), max: list.reduce((s, r) => s + r._max, 0),
    correct: list.reduce((s, r) => s + r.correctCount, 0), answered: list.reduce((s, r) => s + r.answered, 0),
    finished: list.reduce((s, r) => s + r._finished, 0),
    members: [...list].sort((x, y) => y.score - x.score || x.name.localeCompare(y.name, "ru") || x.uid.localeCompare(y.uid))
      .map(r => ({ uid: r.uid, name: r.name, score: r.score, correctCount: r.correctCount, answered: r.answered }))
  });
  const a = build(aRows), b = build(bRows);
  const assigned = new Set([...(teams?.a || []), ...(teams?.b || [])]);
  const unassigned = source.filter(row => !assigned.has(row?.uid)).map(row => ({ uid: row.uid, name: row.name || "", score: Number(row.score) || 0 }))
    .sort((x, y) => y.score - x.score || x.name.localeCompare(y.name, "ru") || x.uid.localeCompare(y.uid));
  return { a, b, unassigned, winner: a.score > b.score ? "a" : b.score > a.score ? "b" : null, tie: a.score === b.score, diff: Math.abs(a.score - b.score) };
}

// computeScores writes results as a positional array (each entry also has qid).
// We therefore use results[i] for position i; the qid is retained by the core only
// as metadata and is not needed for the position-based blitz aggregate.
export function teamQuestionResults({ rows, teams, questionCount } = {}) {
  const source = Array.isArray(rows) ? rows : [];
  const aSet = new Set(teams?.a || []), bSet = new Set(teams?.b || []);
  const count = Math.max(0, Number(questionCount) || 0);
  return Array.from({ length: count }, (_, position) => {
    const aggregate = set => {
      const values = source.filter(row => set.has(row?.uid)).map(row => row.results?.[position] || { answered: false, correct: false, points: 0 });
      return { score: values.reduce((sum, item) => sum + (Number(item.points) || 0), 0), correct: values.filter(item => item.correct === true).length, answered: values.filter(item => item.answered === true).length, total: set.size };
    };
    return { position, a: aggregate(aSet), b: aggregate(bSet) };
  });
}

export function blitzSummary({ rows, teams, questionCount, format, algorithm } = {}) {
  const board = teamScoreBoard({ rows, teams });
  const aSet = new Set(teams?.a || []), bSet = new Set(teams?.b || []);
  const individual = (Array.isArray(rows) ? rows : []).map(row => ({
    uid: row.uid, name: row.name || "", team: aSet.has(row.uid) ? "a" : bSet.has(row.uid) ? "b" : null,
    score: Number(row.score) || 0, correct: Number(row.correctCount) || 0, answered: Number(row.answered) || 0
  })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ru") || a.uid.localeCompare(b.uid));
  return {
    format, algorithm, questionCount,
    teams: { a: board.a, b: board.b },
    questions: teamQuestionResults({ rows, teams, questionCount }),
    winner: board.winner, tie: board.tie, individual
  };
}
