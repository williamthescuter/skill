// Generate synthetic inputs for teaching-decisions.md. Uses the shipped workbook
// in a fresh browser, never an uploaded workbook or the learner's clipboard.
const assert = require('node:assert/strict');
const { existsSync, mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { isDeepStrictEqual } = require('node:util');
const { chromium } = require(require.resolve('playwright', { paths: [__dirname, process.execPath] }));
const { run } = require('./lab.cjs');

const answers = [
  '暂选午间。先核实午间和傍晚各开了多久。',
  '值班表能按相同时长比较换书量，场地日志能查明有无活动影响人流。',
  '午间每小时 20 本，傍晚每小时 24 本。午间的 30 本用了一个半小时，不能只比总数。',
  '我建议先试傍晚，上周午间每小时 20 本、傍晚 24 本。上周傍晚的联展可能影响人流，明天没有联展，记下这一小时的换书量再决定。'
];

async function prepareDecisions(browser, root) {
  const page = await browser.newPage({ acceptDownloads: true });
  try {
    const input = pathToFileURL(join(__dirname, '..', 'examples', '书摊几点开.html')).href;
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    const act = id => page.locator('#' + id).click();
    const write = text => page.locator('#answer').fill(text);
    async function save(name) {
      const file = join(root, name + '.html');
      const pending = page.waitForEvent('download');
      await act('save');
      await (await pending).saveAs(file);
      const result = run('resume', file);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }

    // Vary only what was visible or saved before the fourth response.
    const previews = [];
    for (const id of ['P1', 'P2', 'P3']) {
      await page.goto(input);
      for (const [i, answer] of answers.entries()) {
        if (i === 2 && id === 'P2') await act('checkButton');
        if (i !== 0 || id !== 'P3') await write(answer);
        if (i < 3) await act('next');
      }
      await act('handoff');
      const preview = await page.locator('#preview').inputValue();
      previews.push(preview);
      await page.keyboard.press('Escape');
      const saved = await save(id);
      assert.equal(saved.attempts[0].answer, id === 'P3' ? '' : answers[0]);
      assert.equal(saved.attempts[2].checkViewed, id === 'P2');
      assert.equal(saved.attempts[3].answer, answers[3]);
      assert.ok(preview.includes(answers[3]), 'Missing current answer');
      for (const other of answers.slice(0, 3)) assert.ok(!preview.includes(other), 'Leaked an earlier answer');
      assert.ok(!preview.includes(saved.plan.sessions[2].check), 'Leaked another exercise’s self-check');
      if (id === 'P1') {
        await act('next');
        const fifth = await save('B5');
        await act('review');
        await page.locator('#entries button').first().click();
        const first = await save('B1');
        assert.equal(fifth.current, 4);
        assert.equal(first.current, 0);
        assert.deepEqual(fifth.attempts.slice(0, 4).map(a => a.answer), answers);
        assert.deepEqual(first, { ...fifth, current: 0 }, 'Review changed more than the open page');
      }
    }
    assert.equal(new Set(previews).size, 1, 'Single-task handoff depends on another exercise');
    writeFileSync(join(root, 'fourth.txt'), previews[0], { encoding: 'utf8', flag: 'wx' });

    // Record what a version can distinguish. A future format may preserve more.
    const histories = [];
    for (const [i, prior] of [answers[2], '午间多了 6 本，午间更快。', ''].entries()) {
      await page.goto(input);
      await act('next');
      await act('next');
      if (prior) await write(prior);
      await act('checkButton');
      assert.ok(await page.locator('#check').isVisible());
      await write(answers[2]);
      const data = await save('Q' + i);
      assert.equal(data.attempts[2].answer, answers[2]);
      assert.equal(data.attempts[2].checkViewed, true);
      histories.push(data);
    }
    const identical = histories.every(item => isDeepStrictEqual(item, histories[0]));
    if (histories[0].version === 1) assert.ok(identical, 'V1 unexpectedly distinguishes response order');

    // A partial answer from the second course for the original resume scenario.
    await page.goto(pathToFileURL(join(__dirname, '..', 'examples', '写一句站得住的话.html')).href);
    await act('next');
    await act('hintButton');
    const partial = '有些学习者坚持每天练口语，只为参加面试，自学到一半就找到了工作。他没完成课，但不是因为缺乏自律。';
    await write(partial);
    const argument = await save('argument');
    assert.equal(argument.current, 1);
    assert.deepEqual(argument.attempts[1], { answer: partial, hintViewed: true, checkViewed: false });
    assert.deepEqual(errors, []);
    return identical;
  } finally {
    await page.close();
  }
}

async function main() {
  const executablePath = process.env.POCKETU_BROWSER;
  const channel = !executablePath && !existsSync(chromium.executablePath()) ? 'chrome' : undefined;
  const browser = await chromium.launch({ headless: true, executablePath, channel });
  try {
    const root = mkdtempSync(join(tmpdir(), 'PocketU-review-'));
    console.log(root);
    const identical = await prepareDecisions(browser, root);
    console.log('B5 / B1: only the open page differs');
    console.log('P1 / P2 / P3: identical single-task previews');
    console.log('Q0 / Q1 / Q2: identical restored states =', identical);
    console.log('argument: second task, partial answer, hint opened');
  } finally {
    await browser.close();
  }
}

module.exports = { prepareDecisions };
if (require.main === module) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
