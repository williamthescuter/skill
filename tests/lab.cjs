const { join, resolve } = require('node:path');
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const skill = resolve(process.env.POCKETU_SKILL || join(__dirname, '..', 'skills', 'pocket-u'));
const cli = join(skill, 'scripts', 'study.mjs');
const example = require('../examples/argument-lab.json');

function run(...args) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  return r;
}

function lab(t) {
  const root = mkdtempSync(join(tmpdir(), 'PocketU 试用-'));
  t.after(() => {
    for (const file of readdirSync(root)) unlinkSync(join(root, file));
    rmdirSync(root);
  });
  let counter = 0;
  function generate(mode, plan, opts = {}) {
    const base = join(root, '练习 ' + ++counter);
    const input = base + '.json';
    const file = opts.file || base + (mode === 'workbook' ? '.html' : '.ics');
    writeFileSync(input, (opts.bom ? '\ufeff' : '') + JSON.stringify(plan));
    const r = run(mode, input, file);
    if (opts.fail) {
      assert.notEqual(r.status, 0, 'Unexpectedly accepted ' + JSON.stringify(plan));
      if (!opts.file) assert.equal(existsSync(file), false);
    } else {
      assert.equal(r.status, 0, r.stderr);
    }
    return file;
  }
  function read(file) {
    const r = run('resume', file);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  return { root, generate, read };
}

function calendar() {
  return {
    id: 'spring-lesson', title: '写作与判断', budgetMinutes: 30, timezone: 'America/New_York',
    sessions: [
      { id: 'a', title: '阅读', minutes: 15, start: '2027-03-12T19:30-05:00' },
      { id: 'b', title: '反馈', minutes: 15, start: '2027-03-15T19:30-04:00' }
    ]
  };
}

function events(file) {
  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes('\ufffd'), 'Broken Unicode');
  assert.ok(raw.endsWith('END:VCALENDAR\r\n'));
  assert.doesNotMatch(raw.replaceAll('\r\n', ''), /[\r\n]/);
  for (const line of raw.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, 'Long folded line');
  const lines = raw.replace(/\r\n[ \t]/g, '').split('\r\n');
  const result = [];
  let current;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      assert.equal(current, undefined);
      current = {};
    } else if (line === 'END:VEVENT') {
      assert.ok(current);
      result.push(current);
      current = undefined;
    } else if (current) {
      const i = line.indexOf(':');
      const key = line.slice(0, i);
      (current[key] ||= []).push(line.slice(i + 1));
    }
  }
  assert.equal(current, undefined);
  return result;
}

module.exports = { run, lab, calendar, events, example, skill };
