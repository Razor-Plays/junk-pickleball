const test = require('node:test');
const assert = require('node:assert/strict');
const JA = require('../awards.js');

// Four Thursdays a month. Who played each one:
const month = (ym, nights) => nights.map((players, i) => ({ date: `${ym}-${String(1 + i * 7).padStart(2, '0')}`, players }));
const sessions = [
  ...month('2026-08', [['Ann', 'Ben', 'Cat', 'Eve'], ['Ann', 'Ben', 'Eve'], ['Ann', 'Ben'], ['Ann', 'Ben']]),
  ...month('2026-09', [['Ann', 'Ben', 'Cat'], ['Ann'], ['Ann', 'Cat'], ['Ann']]),          // Ben 1, Cat 2, no Eve
  ...month('2026-10', [['Ann', 'Ben', 'Eve'], ['Ann', 'Ben', 'Eve'], ['Ann', 'Ben', 'Dan'], ['Ann', 'Ben']]),
  ...month('2026-11', [['Ben'], ['Ann', 'Ben']]),
];

test('Player of the Month: everyone who played every session shares it', () => {
  assert.deepEqual(JA.monthly(sessions, '2026-08').potm, { names: ['Ann', 'Ben'], played: 4, of: 4, perfect: true });
});

test('Player of the Month: if nobody played them all, the most sessions wins', () => {
  const s = month('2026-03', [['Ann', 'Ben'], ['Ann'], ['Ben', 'Cat'], ['Cat', 'Ann']]);
  assert.deepEqual(JA.monthly(s, '2026-03').potm, { names: ['Ann'], played: 3, of: 4, perfect: false });
});

test('a month with a single session crowns nobody', () => {
  assert.equal(JA.monthly([{ date: '2026-02-05', players: ['Ann', 'Ben'] }], '2026-02').potm, null);
});

test('Most Improved: biggest jump on the month before, and never the Player of the Month', () => {
  // October: Ann 4→4 (Player of the Month, with Ben). Ben 1→4 would be most improved but already has an award.
  const oct = JA.monthly(sessions, '2026-10');
  assert.deepEqual(oct.potm.names, ['Ann', 'Ben']);
  assert.equal(oct.improved, null);
  // A month where the riser isn't the ever-present
  const s = [...month('2026-05', [['Ann', 'Ben'], ['Ann'], ['Ann'], ['Ann']]), ...month('2026-06', [['Ann', 'Ben'], ['Ann', 'Ben'], ['Ann', 'Ben'], ['Ann']])];
  assert.deepEqual(JA.monthly(s, '2026-06').improved, { names: ['Ben'], delta: 2, from: 1, to: 3 });
});

test('Most Improved needs a jump of at least two', () => {
  const s = [...month('2026-05', [['Ann', 'Ben'], ['Ann'], ['Ann'], ['Ann']]), ...month('2026-06', [['Ann', 'Ben'], ['Ann', 'Ben'], ['Ann'], ['Ann']])];
  assert.equal(JA.monthly(s, '2026-06').improved, null);
});

test('Welcome Back: played at least twice after missing the whole month before', () => {
  // Eve played in August, missed all of September, played twice in October.
  assert.deepEqual(JA.monthly(sessions, '2026-10').back, { names: ['Eve'], played: 2, of: 4, away: 6 });
});

test('Welcome Back is not for new faces or one-off visits', () => {
  // Dan's first ever game was in October; Cat came back for nothing in October.
  const oct = JA.monthly(sessions, '2026-10');
  assert.ok(!oct.back.names.includes('Dan'));
  const s = [...month('2026-01', [['Ann', 'Ben'], ['Ann']]), ...month('2026-02', [['Ann'], ['Ann']]), ...month('2026-03', [['Ann', 'Ben'], ['Ann']])];
  assert.equal(JA.monthly(s, '2026-03').back, null);   // Ben came back for one night only
});

test('no comparison awards when the month before had no sessions', () => {
  const s = [...month('2026-01', [['Ann', 'Ben'], ['Ann']]), ...month('2026-03', [['Ann', 'Ben'], ['Ann', 'Ben']])];
  const mar = JA.monthly(s, '2026-03');
  assert.deepEqual([mar.improved, mar.back], [null, null]);
  assert.deepEqual(mar.potm.names, ['Ann', 'Ben']);
});

test('history: finished months only, newest first, with a count of titles', () => {
  const h = JA.history(sessions, '2026-11-20');   // November is still being played
  assert.deepEqual(h.months.map((m) => m.month), ['2026-10', '2026-09', '2026-08']);
  assert.deepEqual(h.titles, [{ name: 'Ann', count: 3 }, { name: 'Ben', count: 2 }]);
  // once December starts, November counts
  assert.equal(JA.history(sessions, '2026-12-01').months[0].month, '2026-11');
});

test('the month before January is December of the year before', () => {
  assert.equal(JA.prevMonth('2027-01'), '2026-12');
  assert.equal(JA.prevMonth('2026-11'), '2026-10');
});
