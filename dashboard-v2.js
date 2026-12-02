(() => {
  const SHEET_ID = '1pe2SvzjhPTlWaRfMWkuXmErbjPWHGIEraELYhZxgAHA';
  const BUILD_TAG = '2026-12-02.1';
  // The manager app's sheet API also serves an attendance-only feed (no money).
  const API_URL = (window.JPB_CONFIG && window.JPB_CONFIG.apiUrl) || '';
  const CSV_URL = (sheetName) => `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`;
  const SNAPSHOT_ATTENDANCE_URL = './data/attendance_export_snapshot.csv';
  const SNAPSHOT_META_URL = './data/source_meta_snapshot.csv';

  const GUEST_REGEX = /^guest\s+\d+$/i;
  const PLACEHOLDER_NAMES = new Set(['', '-', 'na', 'n/a', 'null', 'none', 'unknown', 'tbd']);

  const state = {
    rawRows: [],
    sessions: [],
    players: [],
    syncLabel: '—',
    dataSource: 'loading',
    charts: {},
  };

  const $ = (s) => document.querySelector(s);

  function showLoading(show) {
    $('#loadingState').classList.toggle('show', show);
  }

  function showError(message = '') {
    const el = $('#errorState');
    el.textContent = message;
    el.classList.toggle('show', Boolean(message));
  }

  function setDataSourceStatus(mode, detail = '') {
    state.dataSource = mode;
    const el = $('#dataSourceStatus');
    el.classList.remove('live', 'snapshot', 'error');
    // Only show the line when something's off; live data needs no label.
    el.hidden = mode === 'live';
    if (mode === 'loading') {
      el.textContent = 'Loading…';
      return;
    }
    if (mode === 'live') {
      el.classList.add('live');
      el.textContent = 'Live from the club sheet · updates as soon as players are entered';
      return;
    }
    if (mode === 'snapshot') {
      el.classList.add('snapshot');
      el.textContent = detail ? `Showing a saved copy, not live (${detail})` : 'Showing a saved copy, not live';
      return;
    }
    el.classList.add('error');
    el.textContent = 'Data source: Error loading data';
  }

  function parseCsv(url) {
    return new Promise((resolve, reject) => {
      Papa.parse(url, {
        download: true,
        header: true,
        skipEmptyLines: true,
        complete: (result) => {
          if (result.errors?.length) {
            reject(new Error(result.errors[0].message || 'CSV parse error'));
            return;
          }
          resolve(result.data || []);
        },
        error: (err) => reject(err),
      });
    });
  }

  function pickColumn(row, candidates) {
    const entries = Object.entries(row);
    for (const c of candidates) {
      const found = entries.find(([k]) => k.trim().toLowerCase() === c);
      if (found) return found[1];
    }
    return '';
  }

  function cleanPlayerName(value) {
    const n = String(value || '').trim();
    if (PLACEHOLDER_NAMES.has(n.toLowerCase())) return '';
    if (GUEST_REGEX.test(n)) return '';
    return n;
  }

  function toIsoDate(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  }

  function formatDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
  }


  function formatNames(names) {
    if (!names.length) return '—';
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} & ${names[1]}`;
    return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
  }

  function topBy(players, getValue, { minValue = -Infinity, maxLeaders = 2 } = {}) {
    if (!players.length) return { leaders: [], value: null };
    const ranked = [...players].sort((a, b) => getValue(b) - getValue(a));
    const best = getValue(ranked[0]);
    if (best == null || best < minValue) return { leaders: [], value: null };
    const leaders = ranked.filter((p) => getValue(p) === best).slice(0, maxLeaders);
    return { leaders, value: best };
  }

  const BAR_COLOR = '#0E8AA6';

  function destroyCharts() {
    Object.values(state.charts).forEach((ch) => ch?.destroy());
    state.charts = {};
  }

  function inferRows(attendanceRows) {
    const normalized = [];

    for (const row of attendanceRows) {
      const sessionDateRaw = pickColumn(row, [
        'session_date',
        'date',
        'attendance_date',
        'session day',
      ]);
      const playerRaw = pickColumn(row, [
        'player_name',
        'player',
        'name',
        'participant_name',
        'participant',
      ]);
      const sessionIdRaw = pickColumn(row, ['session_id', 'session_key', 'session']);

      const sessionDate = toIsoDate(sessionDateRaw);
      const playerName = cleanPlayerName(playerRaw);
      if (!sessionDate || !playerName) continue;

      normalized.push({
        sessionDate,
        sessionId: String(sessionIdRaw || '').trim(),
        playerName,
      });
    }

    return normalized;
  }

  function buildSessions(rows, fromDate, toDate) {
    const map = new Map();

    for (const r of rows) {
      if (fromDate && r.sessionDate < fromDate) continue;
      if (toDate && r.sessionDate > toDate) continue;

      const key = r.sessionId ? `${r.sessionDate}__${r.sessionId}` : r.sessionDate;
      if (!map.has(key)) {
        map.set(key, {
          key,
          date: r.sessionDate,
          players: new Set(),
        });
      }
      map.get(key).players.add(r.playerName);
    }

    return [...map.values()]
      .map((s) => ({ ...s, players: [...s.players].sort((a, b) => a.localeCompare(b)) }))
      .sort((a, b) => (a.date === b.date ? a.key.localeCompare(b.key) : a.date.localeCompare(b.date)));
  }

  function buildPlayerStats(sessions) {
    const totalSessions = sessions.length;
    const playerIndices = new Map();

    sessions.forEach((session, idx) => {
      for (const p of session.players) {
        if (!playerIndices.has(p)) playerIndices.set(p, []);
        playerIndices.get(p).push(idx);
      }
    });

    const players = [];

    for (const [name, indices] of playerIndices.entries()) {
      const attendedSet = new Set(indices);
      const firstIdx = indices[0];
      const lastIdx = indices[indices.length - 1];

      const eligibleSessions = Math.max(1, totalSessions - firstIdx);
      const totalAttended = indices.length;
      const attendanceRate = totalAttended / eligibleSessions;

      let longestStreak = 0;
      let run = 0;
      for (let i = firstIdx; i < totalSessions; i += 1) {
        if (attendedSet.has(i)) {
          run += 1;
          if (run > longestStreak) longestStreak = run;
        } else {
          run = 0;
        }
      }

      let currentStreak = 0;
      for (let i = totalSessions - 1; i >= 0; i -= 1) {
        if (attendedSet.has(i)) currentStreak += 1;
        else break;
      }

      const start = Math.max(0, totalSessions - 10);
      let last10 = 0;
      for (let i = start; i < totalSessions; i += 1) {
        if (attendedSet.has(i)) last10 += 1;
      }

      const prevStart = Math.max(0, totalSessions - 20);
      const prevEnd = Math.max(0, totalSessions - 10);
      let prev10 = 0;
      for (let i = prevStart; i < prevEnd; i += 1) {
        if (attendedSet.has(i)) prev10 += 1;
      }

      players.push({
        playerName: name,
        totalAttended,
        firstAttendanceDate: sessions[firstIdx]?.date || '',
        lastAttendanceDate: sessions[lastIdx]?.date || '',
        attendanceRate,
        currentStreak,
        longestStreak,
        last10,
        prev10,
        improveDelta: last10 - prev10,
      });
    }

    players.sort((a, b) => b.totalAttended - a.totalAttended || a.playerName.localeCompare(b.playerName));
    return players;
  }

  function readLastSyncLabel(metaRows) {
    if (!metaRows?.length) return '—';

    const candidates = ['last_sync_date', 'last_sync', 'sync_date', 'updated_at', 'timestamp'];

    for (const row of metaRows) {
      for (const [k, v] of Object.entries(row)) {
        const key = k.trim().toLowerCase();
        if (candidates.includes(key) && String(v || '').trim()) {
          const parsed = toIsoDate(v);
          return parsed ? formatDate(parsed) : String(v);
        }
      }

      const keyField = pickColumn(row, ['key', 'name', 'metric']);
      const valueField = pickColumn(row, ['value', 'metric_value']);
      if (String(keyField).trim().toLowerCase().includes('sync') && String(valueField).trim()) {
        const parsed = toIsoDate(valueField);
        return parsed ? formatDate(parsed) : String(valueField);
      }
    }

    return '—';
  }

  function renderKpis(sessions, players, syncLabel) {
    $('#kpiSessions').textContent = String(sessions.length);
    $('#kpiPlayers').textContent = String(players.length);
    const avg = sessions.length ? (players.reduce((acc, p) => acc + p.totalAttended, 0) / sessions.length) : 0;
    $('#kpiAvg').textContent = avg.toFixed(1);
    $('#kpiSync').textContent = syncLabel || '—';
  }

  // ---- Monthly awards (awards.js): the last finished month, plus a roll of honour.
  // Always worked out from every session, whatever the date filter says.
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthName = (m) => MONTHS[Number(m.slice(5, 7)) - 1];
  const monthLabel = (m) => `${monthName(m).slice(0, 3)} ${m.slice(0, 4)}`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  function renderMonthly() {
    const section = $('#monthSection');
    if (!section) return;   // a phone still holding last week's page
    const JA = window.JA;
    const today = localToday();
    const history = JA ? JA.history(buildSessions(state.rawRows, '', ''), today) : { months: [], titles: [] };
    const latest = history.months[0];
    section.hidden = !latest;
    if (!latest) return;
    const name = monthName(latest.month);
    const names = (list) => esc(formatNames(list));
    $('#monthTitle').textContent = `${name} Awards`;

    const cards = [];
    if (latest.potm) {
      cards.push({ name: '🏆 Player of the Month', winner: names(latest.potm.names), stat: `${latest.potm.played} of ${latest.potm.of} sessions`,
        note: latest.potm.perfect ? `Didn't miss a session in ${name}.` : `Most sessions in ${name}.` });
    }
    if (latest.improved) {
      cards.push({ name: '📈 Most Improved', winner: names(latest.improved.names), stat: `${latest.improved.from} → ${latest.improved.to} sessions`,
        note: `Biggest jump on ${monthName(JA.prevMonth(latest.month))}.` });
    }
    if (latest.back) {
      cards.push({ name: '🙌 Welcome Back', winner: names(latest.back.names), stat: `${latest.back.played} of ${latest.back.of} sessions`,
        note: `Back after ${latest.back.away} session${latest.back.away === 1 ? '' : 's'} away.` });
    }
    $('#monthGrid').innerHTML = cards.map((c) => `
      <article class="award-card">
        <div class="award-name">${c.name}</div>
        <div class="award-winner">${c.winner}</div>
        <div class="award-stat">${c.stat}</div>
        <div class="award-note">${c.note}</div>
      </article>`).join('');
    const thisMonth = today.slice(0, 7);
    const next = thisMonth.slice(5) === '12' ? `${Number(thisMonth.slice(0, 4)) + 1}-01` : `${thisMonth.slice(0, 5)}${String(Number(thisMonth.slice(5)) + 1).padStart(2, '0')}`;
    $('#monthNext').textContent = `${monthName(thisMonth)}'s winners are crowned on 1 ${monthName(next)}.`;

    // roll of honour: who has the most Player of the Month titles, then every month
    const medals = ['🥇', '🥈', '🥉'];
    let rank = 0;
    const top = history.titles.slice(0, 5).map((x, i, all) => {
      if (i === 0 || x.count !== all[i - 1].count) rank = i;
      return `<div class="cup-row"><span class="honour-medal">${medals[rank] || '🎖️'}</span><div class="grow"><span class="nm">${esc(x.name)}</span></div><b>${x.count} title${x.count === 1 ? '' : 's'}</b></div>`;
    }).join('');
    const past = history.months.map((m) => {
      const extra = [m.improved ? `📈 ${names(m.improved.names)}` : '', m.back ? `🙌 ${names(m.back.names)}` : ''].filter(Boolean).join(' · ');
      return `<div class="cup-row"><span class="honour-month">${monthLabel(m.month)}</span><div class="grow">
        <span class="nm">${m.potm ? names(m.potm.names) : '—'}</span>
        ${extra ? `<div class="sub">${extra}</div>` : ''}</div>${m.potm ? `<span class="honour-count">${m.potm.played}/${m.potm.of}</span>` : ''}</div>`;
    }).join('');
    $('#monthHonour').innerHTML = `
      <h2>Player of the Month Titles</h2>
      <div class="cup-card">${top}
        <details class="honour-past"><summary>Every month's winners (${history.months.length})</summary><div class="honour-key">📈 Most Improved · 🙌 Welcome Back</div>${past}</details>
      </div>`;
  }

  // ---- Junk Cup: only cups with a winner count. Uses app/tournament.js (window.PT).
  function renderJunkCup() {
    const section = $('#cupSection');
    const PT = window.PT;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const nice = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
    const cups = (state.cups || []).filter(() => PT).map((t) => ({ t, podium: PT.podium(t) }))
      .filter((x) => x.podium.length).sort((a, b) => b.t.date.localeCompare(a.t.date));
    if (!cups.length) { section.hidden = true; return; }
    section.hidden = false;
    const fmt = (t) => (t.format === 'americano' ? 'Rotating partners' : 'Fixed teams');
    // the players behind a podium name ("Jana & Tommy" -> both)
    const people = (t, name) => {
      const team = (t.teams || []).find((x) => PT.teamName(x.players) === name);
      return team ? team.players : [name];
    };
    const finalScore = (t) => {
      const f = (t.matches || []).find((m) => m.stage === 'final');
      return f && PT.isScored(f) ? `final ${Math.max(f.sa, f.sb)}–${Math.min(f.sa, f.sb)}` : '';
    };

    const latest = cups[0];
    $('#cupChampion').innerHTML = `
      <div class="cup-champ">
        <img src="app/junk-cup.webp" alt="Junk Cup" width="1200" height="363" />
        <div class="lbl">${latest.t.format === 'teams' ? 'Latest champions' : 'Latest champion'}</div>
        <div class="who">🏆 ${esc(latest.podium[0])}</div>
        <div class="meta">${esc(nice(latest.t.date))} · ${fmt(latest.t)}${finalScore(latest.t) ? ` · ${finalScore(latest.t)}` : ''}${latest.podium[1] ? ` · 🥈 ${esc(latest.podium[1])}` : ''}</div>
      </div>`;

    // titles: every player on a podium, ranked by wins, then runner-up, then third
    const tally = new Map();
    for (const { t, podium } of cups) {
      podium.forEach((name, place) => {
        for (const p of people(t, name)) {
          if (/^Guest \d+$/.test(p)) continue;
          const row = tally.get(p) || { name: p, gold: 0, silver: 0, bronze: 0 };
          row[['gold', 'silver', 'bronze'][place]] += 1;
          tally.set(p, row);
        }
      });
    }
    const rows = [...tally.values()].sort((a, b) => b.gold - a.gold || b.silver - a.silver || b.bronze - a.bronze || a.name.localeCompare(b.name));
    $('#cupTitles').innerHTML = rows.slice(0, 10).map((r, i) => `
      <div class="cup-row"><span class="cup-rank${r.gold && i === 0 ? ' r1' : ''}">${i + 1}</span>
        <div class="grow nm">${esc(r.name)}</div>
        <div class="cup-medals">${r.gold ? `<span>🏆 ${r.gold}</span>` : ''}${r.silver ? `<span>🥈 ${r.silver}</span>` : ''}${r.bronze ? `<span>🥉 ${r.bronze}</span>` : ''}</div></div>`).join('')
      || '<div class="cup-row"><div class="grow sub">No titles yet.</div></div>';

    $('#cupHall').innerHTML = cups.map(({ t, podium }) => {
      const [y, m, d] = t.date.split('-').map(Number);
      return `
      <div class="cup-row"><div class="cup-date">${d}<small>${MON[m - 1].toUpperCase()} ${String(y).slice(2)}</small></div>
        <div class="grow"><div class="nm">🏆 ${esc(podium[0])}</div>
          <div class="sub">${podium[1] ? `🥈 ${esc(podium[1])} · ` : ''}${t.name.trim().toLowerCase() !== 'junk cup' ? `${esc(t.name)} · ` : ''}${fmt(t)}${finalScore(t) ? ` · ${finalScore(t)}` : ''}</div></div></div>`;
    }).join('');
  }

  function renderAllTimeGreats(players, sessions) {
    const el = $('#allTimeGrid');
    const streakLegend = topBy(players, (p) => p.longestStreak, { minValue: 1 });
    const grinder = topBy(players, (p) => p.totalAttended, { minValue: 1 });
    const core5 = [...players].sort((a, b) => b.totalAttended - a.totalAttended).slice(0, 5);

    // Hot Streak: the longest run still going, and who is chasing it.
    const hot = topBy(players, (p) => p.currentStreak, { minValue: 2 });
    const chasing = hot.leaders.length ? topBy(players.filter((p) => p.currentStreak < hot.value), (p) => p.currentStreak, { minValue: 2 }) : { leaders: [] };
    const hotCard = hot.leaders.length ? `
      <article class="legacy-card hot">
        <div class="legacy-label">⚡ Hot Streak</div>
        <div class="legacy-name">${formatNames(hot.leaders.map((p) => p.playerName))}</div>
        <div class="legacy-stat">${hot.value} straight</div>
        <div class="legacy-sub">${chasing.leaders.length ? `Longest run going. Chasing: ${formatNames(chasing.leaders.map((p) => p.playerName))}, ${chasing.value} straight.` : 'Longest run going right now.'}</div>
      </article>` : '';

    // Milestone Watch: whoever is closest to their next 25 sessions, among people still turning up.
    const lastDates = [...new Set(sessions.map((s) => s.date))].slice(-6);
    const closing = players.filter((p) => lastDates.includes(p.lastAttendanceDate))
      .map((p) => ({ ...p, target: (Math.floor(p.totalAttended / 25) + 1) * 25 }))
      .map((p) => ({ ...p, toGo: p.target - p.totalAttended }));
    const mile = topBy(closing, (p) => -p.toGo);
    const mileCard = mile.leaders.length ? `
      <article class="legacy-card mile">
        <div class="legacy-label">🎯 Milestone Watch</div>
        <div class="legacy-name">${formatNames(mile.leaders.map((p) => p.playerName))}</div>
        <div class="legacy-stat">${-mile.value} to go</div>
        <div class="legacy-sub">Next stop: ${formatNames(mile.leaders.map((p) => `${p.target} sessions`).filter((x, i, all) => all.indexOf(x) === i))}.</div>
      </article>` : '';

    el.innerHTML = `
      <article class="legacy-card iron">
        <div class="legacy-label">🔥 The Iron Paddle</div>
        <div class="legacy-name">${formatNames(streakLegend.leaders.map((p) => p.playerName))}</div>
        <div class="legacy-stat">${streakLegend.value || 0} straight</div>
        <div class="legacy-sub">Longest run in group history.</div>
      </article>
      <article class="legacy-card grinder">
        <div class="legacy-label">💪 The Grinder</div>
        <div class="legacy-name">${formatNames(grinder.leaders.map((p) => p.playerName))}</div>
        <div class="legacy-stat">${grinder.value || 0} sessions</div>
        <div class="legacy-sub">Always in the mix.</div>
      </article>
      <article class="core-card">
        <div class="legacy-label">🏅 Active Core 5</div>
        <div class="legacy-name">The backbone of the group</div>
        <ol class="core-list">
          ${core5.map((p, i) => {
      const medal = ['🥇', '🥈', '🥉', '🎖️', '🎖️'][i];
      return `<li><span>${medal} ${p.playerName}</span><strong>${p.totalAttended}</strong></li>`;
    }).join('')}
        </ol>
      </article>
      ${hotCard}${mileCard}
    `;
  }

  function renderCharts(players, sessions) {
    destroyCharts();

    // One series per chart, so every bar wears the same club blue (checked for
    // contrast on the white card); axes and grid stay quiet.
    Chart.defaults.color = '#5A6E80';
    Chart.defaults.borderColor = '#EBDFC9';
    Chart.defaults.plugins.legend.display = false;
    Chart.defaults.scales.category.ticks.autoSkip = false;   // name every bar, even on a phone
    Chart.defaults.font.size = 11;
    Chart.defaults.datasets.bar.borderWidth = 0;
    Chart.defaults.datasets.bar.borderRadius = 4;
    Chart.defaults.datasets.bar.maxBarThickness = 24;

    const leaders = [...players].sort((a, b) => b.totalAttended - a.totalAttended).slice(0, 12);
    const fairness = [...players]
      .filter((p) => p.totalAttended >= 5)
      .sort((a, b) => b.attendanceRate - a.attendanceRate)
      .slice(0, 12);
    const form = [...players].sort((a, b) => b.last10 - a.last10 || b.totalAttended - a.totalAttended).slice(0, 12);
    const dowCounts = new Map([['Mon', 0], ['Tue', 0], ['Wed', 0], ['Thu', 0], ['Fri', 0], ['Sat', 0], ['Sun', 0]]);
    sessions.forEach((s) => {
      const key = new Date(s.date).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
      dowCounts.set(key, (dowCounts.get(key) || 0) + 1);
    });

    const leadersCtx = document.getElementById('leadersChart').getContext('2d');
    const rateCtx = document.getElementById('rateChart').getContext('2d');
    const formCtx = document.getElementById('formChart').getContext('2d');
    const dowCtx = document.getElementById('dowChart').getContext('2d');

    state.charts.leaders = new Chart(leadersCtx, {
      type: 'bar',
      data: {
        labels: leaders.map((x) => x.playerName),
        datasets: [{
          label: 'Sessions Attended',
          data: leaders.map((x) => x.totalAttended),
          backgroundColor: BAR_COLOR,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: { x: { beginAtZero: true, ticks: { precision: 0 } } },
      },
    });

    state.charts.rate = new Chart(rateCtx, {
      type: 'bar',
      data: {
        labels: fairness.map((x) => x.playerName),
        datasets: [{
          label: 'Attendance Rate %',
          data: fairness.map((x) => +(x.attendanceRate * 100).toFixed(1)),
          backgroundColor: BAR_COLOR,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: { x: { beginAtZero: true, max: 100 } },
      },
    });

    state.charts.form = new Chart(formCtx, {
      type: 'bar',
      data: {
        labels: form.map((x) => x.playerName),
        datasets: [{
          label: 'Last 10 Sessions',
          data: form.map((x) => x.last10),
          backgroundColor: BAR_COLOR,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { x: { beginAtZero: true, max: 10, ticks: { precision: 0 } } },
      },
    });

    state.charts.dow = new Chart(dowCtx, {
      type: 'bar',
      data: {
        labels: [...dowCounts.keys()],
        datasets: [{ label: 'Sessions', data: [...dowCounts.values()], backgroundColor: BAR_COLOR }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } },
      },
    });
  }

  function renderTable(players) {
    const body = $('#playerTableBody');
    body.innerHTML = '';

    for (const p of players) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${p.playerName}</td>
        <td>${p.totalAttended}</td>
        <td>${(p.attendanceRate * 100).toFixed(1)}%</td>
        <td>${formatDate(p.lastAttendanceDate)}</td>
        <td>${p.currentStreak}</td>
        <td>${p.longestStreak}</td>
      `;
      body.appendChild(tr);
    }
  }

  async function loadApiData() {
    const res = await fetch(`${API_URL}?view=stats&t=${Date.now()}`, { redirect: 'follow', cache: 'no-store' });
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || 'stats feed unavailable');
    // A session shows up as soon as its players are entered in the app, even the same evening.
    const rows = json.rows || [];
    const last = json.last_session || '';
    state.cups = json.tournaments || [];
    return {
      attendanceRows: rows,
      metaRows: last ? [{ last_sync_date: last }] : [],
      sourceMode: 'live',
    };
  }

  async function loadSnapshotData(reason) {
    const [attendanceRows, metaRows] = await Promise.all([
      parseCsv(SNAPSHOT_ATTENDANCE_URL),
      parseCsv(SNAPSHOT_META_URL).catch(() => []),
    ]);
    return { attendanceRows, metaRows, sourceMode: 'snapshot', sourceDetail: reason };
  }

  async function loadSheetsData() {
    if (API_URL) {
      try {
        return await loadApiData();
      } catch (apiErr) {
        return loadSnapshotData(apiErr?.message ? `live failed: ${apiErr.message}` : 'live fetch failed');
      }
    }
    try {
      const [attendanceRows, metaRows] = await Promise.all([
        parseCsv(CSV_URL('attendance_export')),
        parseCsv(CSV_URL('source_meta')).catch(() => []),
      ]);
      return { attendanceRows, metaRows, sourceMode: 'live' };
    } catch (liveErr) {
      const [attendanceRows, metaRows] = await Promise.all([
        parseCsv(SNAPSHOT_ATTENDANCE_URL),
        parseCsv(SNAPSHOT_META_URL).catch(() => []),
      ]);
      return {
        attendanceRows,
        metaRows,
        sourceMode: 'snapshot',
        sourceDetail: liveErr?.message ? `live failed: ${liveErr.message}` : 'live fetch failed',
      };
    }
  }

  function getDateFilters() {
    const from = $('#fromDate').value || '';
    const to = $('#toDate').value || '';
    return { from, to };
  }

  function applyAndRender() {
    try { renderJunkCup(); } catch (e) { $('#cupSection').hidden = true; }
    const { from, to } = getDateFilters();
    state.sessions = buildSessions(state.rawRows, from, to);
    state.players = buildPlayerStats(state.sessions);

    renderKpis(state.sessions, state.players, state.syncLabel);
    try { renderMonthly(); } catch (e) { const s = $('#monthSection'); if (s) s.hidden = true; }
    renderAllTimeGreats(state.players, state.sessions);
    renderCharts(state.players, state.sessions);
    renderTable(state.players);
  }

  async function refresh() {
    showError('');
    showLoading(true);
    setDataSourceStatus('loading');

    try {
      const { attendanceRows, metaRows, sourceMode, sourceDetail } = await loadSheetsData();
      state.rawRows = inferRows(attendanceRows);
      state.syncLabel = readLastSyncLabel(metaRows);
      setDataSourceStatus(sourceMode, sourceDetail);

      if (!state.rawRows.length) {
        throw new Error('No usable rows found in attendance_export. Verify public sheet + expected columns (session_date/player_name).');
      }

      const dates = [...new Set(state.rawRows.map((r) => r.sessionDate))].sort((a, b) => a.localeCompare(b));
      if (dates.length) {
        if (!$('#fromDate').value) $('#fromDate').value = dates[0];
        if (!$('#toDate').value) $('#toDate').value = dates[dates.length - 1];
      }

      applyAndRender();
    } catch (err) {
      showError(`Unable to load dashboard data: ${err.message || err}`);
      setDataSourceStatus('error');
      destroyCharts();
      $('#playerTableBody').innerHTML = '';
      if ($('#monthSection')) $('#monthSection').hidden = true;
      $('#allTimeGrid').innerHTML = '';
      ['#kpiSessions', '#kpiPlayers', '#kpiAvg'].forEach((sel) => { $(sel).textContent = '—'; });
      $('#kpiSync').textContent = state.syncLabel || '—';
    } finally {
      showLoading(false);
    }
  }

  function boot() {
    $('#buildTag').textContent = `Build: ${BUILD_TAG}`;
    $('#refreshBtn').addEventListener('click', refresh);
    $('#fromDate').addEventListener('change', applyAndRender);
    $('#toDate').addEventListener('change', applyAndRender);
    refresh();
  }

  boot();
})();
