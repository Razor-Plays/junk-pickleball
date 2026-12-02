/*
 * Monthly awards for the stats page, worked out from attendance alone.
 * Shared by the page (window.JA) and the tests (require).
 *
 *   sessions: [{ date: 'YYYY-MM-DD', players: ['Ann', ...] }], oldest first
 *
 * Each finished month gives up to three awards:
 *   - Player of the Month: played every session (if nobody did, the most sessions).
 *   - Most Improved: biggest jump in sessions on the month before (at least +2).
 *   - Welcome Back: played at least twice after missing the whole month before.
 * Nobody wins two awards in the same month: the next award goes to the next best.
 */
(function (root) {
  const JA = {};

  const monthOf = (date) => String(date).slice(0, 7);
  JA.prevMonth = (month) => {
    const [y, m] = month.split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  };

  // how many of the month's sessions each player played
  const counts = (sessions) => {
    const map = new Map();
    for (const s of sessions) for (const p of s.players) map.set(p, (map.get(p) || 0) + 1);
    return map;
  };
  const byName = (a, b) => a.localeCompare(b);

  /** Months that have sessions and are over (before the month `today` is in), oldest first. */
  JA.finishedMonths = (sessions, today) => {
    const now = monthOf(today);
    return [...new Set(sessions.map((s) => monthOf(s.date)))].filter((m) => m < now).sort();
  };

  /** The awards for one month. Any award nobody earned is null. */
  JA.monthly = (sessions, month) => {
    const inMonth = sessions.filter((s) => monthOf(s.date) === month);
    const before = sessions.filter((s) => monthOf(s.date) === JA.prevMonth(month));
    const out = { month, sessions: inMonth.length, potm: null, improved: null, back: null };
    if (!inMonth.length) return out;
    const now = counts(inMonth);
    const taken = new Set();

    // Player of the Month (needs at least two sessions, or one night would crown everyone)
    if (inMonth.length >= 2) {
      const best = Math.max(...now.values());
      const names = [...now].filter(([, n]) => n === best).map(([p]) => p).sort(byName);
      out.potm = { names, played: best, of: inMonth.length, perfect: best === inMonth.length };
      names.forEach((p) => taken.add(p));
    }
    if (!before.length) return out;   // nothing to compare with
    const prev = counts(before);
    // the winners: best score among people without an award yet that month; ties share
    const pick = (list, score) => {
      const pool = list.filter((x) => !taken.has(x.name));
      if (!pool.length) return [];
      const top = Math.max(...pool.map(score));
      return pool.filter((x) => score(x) === top).sort((a, b) => byName(a.name, b.name));
    };

    // Most Improved
    const risers = [...now].map(([name, n]) => ({ name, to: n, from: prev.get(name) || 0 }))
      .filter((x) => x.from >= 1 && x.to - x.from >= 2);
    const improved = pick(risers, (x) => x.to - x.from);
    if (improved.length) {
      out.improved = { names: improved.map((x) => x.name), delta: improved[0].to - improved[0].from, from: improved[0].from, to: improved[0].to };
      improved.forEach((x) => taken.add(x.name));
    }

    // Welcome Back: how many sessions in a row they had missed before returning
    const firstIdx = sessions.findIndex((s) => monthOf(s.date) === month);
    const returners = [...now].filter(([name]) => !prev.has(name)).map(([name, n]) => {
      let i = firstIdx - 1;
      while (i >= 0 && !sessions[i].players.includes(name)) i -= 1;
      return i < 0 ? null : { name, played: n, away: firstIdx - 1 - i };   // null: never played before, so a new face
    }).filter((x) => x && x.played >= 2);   // one visit isn't a comeback yet
    const back = pick(returners, (x) => x.played * 1000 + x.away);
    if (back.length) out.back = { names: back.map((x) => x.name), played: back[0].played, of: inMonth.length, away: back[0].away };
    return out;
  };

  /**
   * Every finished month's awards, newest first, plus how many Player of the
   * Month titles each player has (most first).
   */
  JA.history = (sessions, today) => {
    const months = JA.finishedMonths(sessions, today).map((m) => JA.monthly(sessions, m)).reverse();
    const titles = new Map();
    for (const m of months) for (const p of (m.potm ? m.potm.names : [])) titles.set(p, (titles.get(p) || 0) + 1);
    return {
      months,
      titles: [...titles].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || byName(a.name, b.name)),
    };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = JA;
  else root.JA = JA;
})(typeof window !== 'undefined' ? window : this);
