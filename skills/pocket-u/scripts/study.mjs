#!/usr/bin/env node
// Node 18+. All I/O is local. The workbook is data on readback, never executed.
import { readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { createHash } from 'node:crypto';

const usage = [
  'node study.mjs workbook plan.json course.html',
  'node study.mjs calendar plan.json course.ics',
  'node study.mjs resume saved.html',
].join('\n');

function requireThat(ok, why) {
  if (!ok) throw new Error(why);
}

function fields(obj, path, keys) {
  requireThat(obj && typeof obj === 'object' && !Array.isArray(obj), path + ' must be an object');
  for (const field of Object.keys(obj)) {
    requireThat(keys.includes(field), path + '.' + field + ' is not supported');
  }
}

function text(value, path, singleLine = false) {
  requireThat(typeof value === 'string' && value.trim(), path + ' must be nonempty text');
  requireThat(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(value), path + ' contains invalid characters');
  requireThat(!singleLine || !/[\r\n]/.test(value), path + ' must be a single line');
}

function number(value, path, min = 1) {
  requireThat(Number.isSafeInteger(value) && value >= min, path + ' must be an integer >= ' + min);
}

function identifier(value, path) {
  text(value, path, true);
  requireThat(/^[a-zA-Z0-9_-]+$/.test(value), path + ' must use letters A-Z, digits, _ or -');
}

function zoneFormatter(zone) {
  text(zone, 'timezone', true);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
  } catch {
    throw new Error('timezone must be a valid time zone, e.g. Asia/Shanghai');
  }
}

// The written offset picks the correct occurrence in a repeated hour.
// Check the wall clock too, so a skipped hour cannot silently roll forward.
function instant(start, zone, path) {
  text(start, path, true);
  const parts = /^([1-9]\d{3}-\d\d-\d\d)T([01]\d|2[0-3]):([0-5]\d)(Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/.exec(start);
  requireThat(parts && !start.endsWith('-00:00'), path + ' needs YYYY-MM-DDTHH:mm±HH:mm or Z');
  const ms = Date.parse(start);
  const day = Date.parse(parts[1] + 'T00:00:00Z');
  requireThat(Number.isFinite(ms) && Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === parts[1],
    path + ' has an invalid date');
  if (zone) {
    const f = Object.fromEntries(zone.formatToParts(ms).map(p => [p.type, p.value]));
    const local = f.year + '-' + f.month + '-' + f.day + 'T' + f.hour + ':' + f.minute;
    requireThat(local === start.slice(0, 16), path + ' does not match timezone (check UTC offset and DST)');
  }
  return ms;
}

function validate(plan, calendar = false) {
  fields(plan, 'plan', ['title', 'goal', 'baseline', 'defer', 'lang', 'budgetMinutes', 'sessions', 'id', 'timezone', 'reminderMinutes']);
  text(plan.title, 'title', true);
  if (!calendar || 'goal' in plan) text(plan.goal, 'goal');
  for (const name of ['baseline', 'defer']) if (name in plan) text(plan[name], name);
  if ('lang' in plan) requireThat(['zh', 'en'].includes(plan.lang), 'lang must be zh or en');
  if (calendar || 'id' in plan) identifier(plan.id, 'id');
  if ('reminderMinutes' in plan) number(plan.reminderMinutes, 'reminderMinutes', 0);
  const zone = 'timezone' in plan ? zoneFormatter(plan.timezone) : null;
  requireThat(Array.isArray(plan.sessions) && plan.sessions.length, 'sessions must be a nonempty array');

  const ids = new Set();
  let total = 0;
  let lastEnd = -Infinity;
  const slots = [];
  for (const [i, s] of plan.sessions.entries()) {
    const p = 'sessions[' + i + ']';
    fields(s, p, ['id', 'title', 'minutes', 'start', 'context', 'task', 'check', 'hint', 'source', 'url']);
    text(s.title, p + '.title', true);
    number(s.minutes, p + '.minutes');
    total += s.minutes;
    requireThat(Number.isSafeInteger(total), 'Total minutes out of range');
    if (calendar || 'id' in s) {
      identifier(s.id, p + '.id');
      requireThat(!ids.has(s.id), p + '.id is duplicated');
      ids.add(s.id);
    }
    if (calendar || 'start' in s) {
      const start = instant(s.start, zone, p + '.start');
      const end = start + s.minutes * 60000;
      requireThat(start >= lastEnd, p + '.start overlaps an earlier session or is out of order');
      requireThat(end < Date.UTC(10000, 0, 1), p + ' ends beyond the calendar range');
      slots.push({ start, end });
      lastEnd = end;
    }
    for (const key of ['task', 'check']) {
      if (!calendar || key in s) text(s[key], p + '.' + key);
    }
    for (const key of ['context', 'hint', 'source']) if (key in s) text(s[key], p + '.' + key);
    if ('url' in s) {
      text(s.url, p + '.url', true);
      requireThat('source' in s, p + '.url needs source text');
      let url;
      try { url = new URL(s.url); } catch { /* checked below */ }
      requireThat(url && url.protocol === 'https:' && !url.username && !url.password &&
        /^https:\/\/[^\s\\]+$/i.test(s.url), p + '.url must be a public HTTPS link without credentials');
    }
  }
  if ('budgetMinutes' in plan) {
    number(plan.budgetMinutes, 'budgetMinutes');
    requireThat(total <= plan.budgetMinutes, 'Total ' + total + ' minutes exceeds budgetMinutes ' + plan.budgetMinutes);
  }
  return { total, slots };
}

function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function escaped(value) {
  return value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[,;]/g, '\\$&');
}

// RFC 5545 §3.1: count UTF-8 octets, including the continuation space.
function fold(line) {
  let width = 0;
  let out = '';
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (width + bytes > 75) {
      out += '\r\n ';
      width = 1;
    }
    out += ch;
    width += bytes;
  }
  return out;
}

function calendarText(plan, slots) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PocketU//Study Plan 1//EN'];
  const created = stamp(Date.now());
  for (const [i, s] of plan.sessions.entries()) {
    const summary = escaped(plan.title + ' · ' + s.title);
    lines.push('BEGIN:VEVENT', 'UID:' + plan.id + '.' + s.id + '@pocket-u.local', 'DTSTAMP:' + created,
      'DTSTART:' + stamp(slots[i].start), 'DTEND:' + stamp(slots[i].end),
      'SUMMARY:' + summary, 'CLASS:PRIVATE');
    if (s.task) lines.push('DESCRIPTION:' + escaped(s.task));
    if ('reminderMinutes' in plan) {
      const trigger = (plan.reminderMinutes === 0 ? '' : '-') + 'PT' + plan.reminderMinutes + 'M';
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:' + trigger, 'DESCRIPTION:' + summary, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

const dataTag = '<script id="pocket-u-data" type="application/json">';
function workbook(plan) {
  const template = readFileSync(new URL('../assets/workbook.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const state = {
    version: 1, plan, current: 0,
    attempts: plan.sessions.map(() => ({ answer: '', hintViewed: false, checkViewed: false }))
  };
  const script = template.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  requireThat(script && template.includes(dataTag + '</script>'), 'Incomplete workbook template');
  const hash = createHash('sha256').update(script).digest('base64');
  const data = JSON.stringify(state).replace(/</g, '\\u003c');
  return template.replace('POCKETU_SCRIPT_HASH', hash).replace(dataTag, () => dataTag + data);
}

function resume(html) {
  const start = html.indexOf(dataTag);
  const end = html.indexOf('</script>', start + dataTag.length);
  requireThat(start >= 0 && end !== -1, 'No PocketU data in this file');
  const state = JSON.parse(html.slice(start + dataTag.length, end));
  fields(state, 'workbook', ['version', 'plan', 'current', 'attempts']);
  requireThat(state.version === 1, 'Unsupported workbook version');
  validate(state.plan);
  const count = state.plan.sessions.length;
  number(state.current, 'current', 0);
  requireThat(state.current < count && Array.isArray(state.attempts) && state.attempts.length === count,
    'Progress does not match the course');
  for (const [i, a] of state.attempts.entries()) {
    const p = 'attempts[' + i + ']';
    fields(a, p, ['answer', 'hintViewed', 'checkViewed']);
    requireThat(typeof a.answer === 'string' && typeof a.hintViewed === 'boolean' &&
      typeof a.checkViewed === 'boolean', p + ' has invalid progress data');
  }
  return JSON.stringify(state, null, 2);
}

function main([mode, input, output, ...extra]) {
  if (mode === '--help') return console.log(usage);
  requireThat(input && !extra.length && (mode === 'resume' ? !output : output && ['workbook', 'calendar'].includes(mode)), usage);
  const raw = readFileSync(input, 'utf8').replace(/^\uFEFF/, '');
  if (mode === 'resume') return console.log(resume(raw));
  const calendar = mode === 'calendar';
  const suffix = calendar ? '.ics' : '.html';
  requireThat(extname(output).toLowerCase() === suffix, 'Output file must end with ' + suffix);
  const plan = JSON.parse(raw);
  const { total, slots } = validate(plan, calendar);
  const data = calendar ? calendarText(plan, slots) : workbook(plan);
  writeFileSync(output, data, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  console.log(output + ' · ' + plan.sessions.length + ' sessions · ' + total + ' min');
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error('PocketU: ' + (err.code === 'EEXIST' ? 'File exists. Choose a new output path.' : err.message));
  process.exitCode = 1;
}
