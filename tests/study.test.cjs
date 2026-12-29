const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { readFileSync, writeFileSync } = require('node:fs');
const { lab, example, run, calendar, events } = require('./lab.cjs');

test('shipped workbooks are reproducible, fresh, and match their advertised time', t => {
  const { generate, read } = lab(t);
  for (const [source, html, minutes] of [
    ['alter-studio.json', '书摊几点开.html', 30],
    ['argument-lab.json', '写一句站得住的话.html', 25]
  ]) {
    const dir = join(__dirname, '..', 'examples');
    const file = join(dir, html);
    const plan = JSON.parse(readFileSync(join(dir, source), 'utf8'));
    assert.equal(plan.sessions.reduce((n, item) => n + item.minutes, 0), minutes);
    assert.deepEqual(readFileSync(file), readFileSync(generate('workbook', plan)));
    const state = read(file);
    assert.equal(state.current, 0);
    assert.ok(state.attempts.every(a => !a.answer && !a.checkViewed && !a.hintViewed));
  }
});

test('an offline workbook starts with intact material and no invented learner evidence', t => {
  const { generate, read } = lab(t);
  const plan = structuredClone(example);
  plan.sessions[0].context = '>"</script> & $& $1\n🔬 𠮷 漢字 \u2028';
  const saved = read(generate('workbook', plan, { bom: true }));
  assert.deepEqual(saved.plan, plan);
  assert.equal(saved.current, 0);
  assert.equal(saved.attempts.length, 3);
  for (const attempt of saved.attempts) {
    assert.deepEqual(attempt, { answer: '', hintViewed: false, checkViewed: false });
  }
});

test('incomplete lessons, unsafe links, and excess time fail before creating a file', t => {
  const { generate } = lab(t);
  const s = example.sessions[0];
  for (const session of [
    { ...s, check: '   ' }, { ...s, task: undefined }, { ...s, minutes: 26 },
    { ...s, minutes: -1 }, { ...s, minutes: 2.5 }, { ...s, title: 'too\nmany' },
    { ...s, url: 'file:///some-private-file' }, { ...s, url: 'https://person:secret@example.org' },
    { ...s, source: undefined, url: 'https://example.org' }, { ...s, hintt: 'typo' }
  ]) generate('workbook', { ...example, sessions: [session] }, { fail: true });
  generate('workbook', { ...example, sessions: [] }, { fail: true });
  generate('workbook', { ...example, budgetMinutes: 24 }, { fail: true });
});

test('saving or retrying never overwrites an existing output', t => {
  const { generate } = lab(t);
  for (const [mode, plan] of [['workbook', example], ['calendar', calendar()]]) {
    const file = generate(mode, plan);
    const original = readFileSync(file);
    generate(mode, { ...plan, title: '全新课程' }, { file, fail: true });
    assert.deepEqual(readFileSync(file), original);
  }
});

test('resume fails closed on missing, truncated, or mismatched progress', t => {
  const { root, generate } = lab(t);
  const file = generate('workbook', example);
  const original = readFileSync(file, 'utf8');
  for (const broken of [
    '<html>No data</html>', original.slice(0, original.indexOf(example.title) + 1),
    original.replace('"version":1', '"version":9'),
    original.replace('"current":0', '"current":3'),
    original.replace('"hintViewed":false', '"hintViewed":"no"')
  ]) {
    const invalid = join(root, 'broken.html');
    writeFileSync(invalid, broken);
    const r = run('resume', invalid);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

test('different offsets preserve New York wall time, elapsed minutes, and explicit alerts', t => {
  const { generate } = lab(t);
  const plan = calendar();
  const [a, b] = events(generate('calendar', plan));
  assert.deepEqual(a.DTSTART, ['20270313T003000Z']);
  assert.deepEqual(a.DTEND, ['20270313T004500Z']);
  assert.deepEqual(b.DTSTART, ['20270315T233000Z']);
  assert.deepEqual(b.DTEND, ['20270315T234500Z']);
  assert.notDeepEqual(a.UID, b.UID);
  assert.equal(a.TRIGGER, undefined);
  assert.equal(b.TRIGGER, undefined);
  plan.sessions[0].start = '2027-03-12T19:15-05:00';
  plan.sessions[0].title = '调整名称';
  plan.reminderMinutes = 20;
  const changed = events(generate('calendar', plan));
  assert.deepEqual(changed[0].UID, a.UID);
  for (const e of changed) {
    assert.deepEqual(e.ACTION, ['DISPLAY']);
    assert.deepEqual(e.TRIGGER, ['-PT20M']);
    assert.equal(e.ATTENDEE, undefined);
  }
});

test('the repeated hour has two distinct instants, and touching sessions are allowed', t => {
  const { generate } = lab(t);
  const plan = calendar();
  plan.sessions[0].start = '2027-11-07T01:30-04:00';
  plan.sessions[1].start = '2027-11-07T01:30-05:00';
  plan.sessions[0].minutes = 60;
  plan.budgetMinutes = 75;
  plan.reminderMinutes = 0;
  const [a, b] = events(generate('calendar', plan));
  assert.deepEqual(a.DTSTART, ['20271107T053000Z']);
  assert.deepEqual(a.DTEND, b.DTSTART);
  assert.deepEqual(b.DTSTART, ['20271107T063000Z']);
  assert.deepEqual(b.TRIGGER, ['PT0M']);
});

test('impossible, ambiguous, reversed, or overlapping schedules cannot silently shift', t => {
  const { generate } = lab(t);
  for (const start of [
    '2027-03-14T02:30-05:00', '2027-03-14T02:30-04:00',
    '2027-03-12T19:30-04:00', '2027-02-29T19:30-05:00',
    '2027-03-12T19:30', '2027-03-12T19:30-00:00', '2027-03-12T24:00-05:00',
    '2027-03-15T19:25-04:00', '2027-03-15T19:31-04:00', undefined
  ]) {
    const plan = calendar();
    plan.sessions[0].start = start;
    generate('calendar', plan, { fail: true });
  }
  const duplicate = calendar();
  duplicate.sessions[1].id = 'a';
  generate('calendar', duplicate, { fail: true });
  for (const diff of [{ timezone: 'Not/A_Zone' }, { reminderMinutes: -3 }, { id: 'a.b' }, { id: undefined }]) {
    generate('calendar', { ...calendar(), ...diff }, { fail: true });
  }
});

test('calendar text survives UTF-8 folding without importing extra data or fields', t => {
  const { generate } = lab(t);
  const title = '书写,'.repeat(12) + '看清；分号;与\\斜杠📚';
  const plan = {
    id: 'writing', title, reminderMinutes: 1440, baseline: '私人学习记录',
    sessions: [{
      id: 'a', title: '演练', start: '2028-02-29T23:55Z', minutes: 15,
      task: '任务\r\nLOCATION:not a location\n,;\\', hint: '私下提示'
    }]
  };
  const [e] = events(generate('calendar', plan));
  assert.deepEqual(e.DTEND, ['20280301T001000Z']);
  assert.deepEqual(e.SUMMARY, ['书写\\,'.repeat(12) + '看清；分号\\;与\\\\斜杠📚 · 演练']);
  assert.equal(e.LOCATION, undefined);
  assert.deepEqual(e.DESCRIPTION, ['任务\\nLOCATION:not a location\\n\\,\\;\\\\', e.SUMMARY[0]]);
  assert.deepEqual(e.TRIGGER, ['-PT1440M']);
  assert.doesNotMatch(JSON.stringify(e), /私人学习记录|私下提示/);
});
