// Playwright can come from the project or the Node runtime supplied with Codex.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(require.resolve('playwright', { paths: [__dirname, process.execPath] }));
const { example, lab } = require('./lab.cjs');
const { prepareDecisions } = require('./prepare-decisions.cjs');

let browser;
before(async () => {
  const executablePath = process.env.POCKETU_BROWSER;
  const channel = !executablePath && !existsSync(chromium.executablePath()) ? 'chrome' : undefined;
  browser = await chromium.launch({ headless: true, executablePath, channel });
});
after(async () => { await browser?.close(); });

async function open(t, file, width = 1280, blockCopy = false) {
  const page = await browser.newPage({ viewport: { width, height: 800 }, acceptDownloads: true });
  const errors = [];
  page.setDefaultTimeout(4000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.route(/^https?:/, route => {
    errors.push('Unexpected request ' + route.request().url());
    return route.abort();
  });
  // Keep the host clipboard intact while exercising both user-visible branches.
  await page.addInitScript(blocked => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async str => {
        if (blocked) throw new Error('No permission');
        window.copiedInTest = str;
      } }
    });
  }, blockCopy);
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('heading', { level: 2 }).waitFor();
  return page;
}

async function save(page, file) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存副本' }).click();
  const download = await pending;
  await download.saveAs(file);
  assert.equal(await download.failure(), null);
}

test('the full course keeps the draft accessible during revision and leaves the transfer task independent', async t => {
  const { root, read } = lab(t);
  const page = await open(t, join(__dirname, '..', 'examples', '书摊几点开.html'), 375);
  const draft = '我暂时想选午间，先核对两次的时长。';
  await page.getByLabel('我的回答').fill(draft);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '下一题' }).click();
  await page.getByRole('button', { name: '切换练习' }).click();
  await page.getByRole('navigation').getByRole('button', { name: '回看作答' }).click();
  assert.ok(await page.getByRole('dialog').getByText(draft).isVisible());
  await page.keyboard.press('Escape');
  await page.getByLabel('我的回答').fill('比较单位时间，再核对联展影响。');
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: '下一题' }).click();
  assert.equal(await page.getByLabel('我的回答').inputValue(), '');
  assert.equal(await page.getByRole('button', { name: '给点提示' }).count(), 0);
  await page.getByRole('button', { name: '带回导师' }).click();
  const handoff = await page.getByRole('dialog').getByRole('textbox').inputValue();
  assert.ok(handoff.includes('维修站') && !handoff.includes(draft));
  await page.keyboard.press('Escape');
  const out = join(root, '学到独立迁移.html');
  await save(page, out);
  const state = read(out);
  assert.equal(state.current, 5);
  assert.equal(state.attempts[0].answer, draft);
  assert.equal(state.attempts[5].checkViewed, false);
});

test('answers and support history survive two generations of saved copies', async t => {
  const { generate, read, root } = lab(t);
  const plan = structuredClone(example);
  const original = generate('workbook', plan);
  const page = await open(t, original);
  const answer = page.getByLabel('我的回答');
  const first = '乙班：我需要更多证据。\n</script> & <排版> 👋';
  const second = '第二题的私人笔记';
  await answer.fill('   ');
  assert.equal(await page.getByRole('progressbar').evaluate(p => p.value), 0);
  await page.getByRole('button', { name: '给点提示' }).click();
  assert.equal(await page.getByText(plan.sessions[0].hint).isVisible(), true);
  await answer.fill(first);
  await page.getByRole('button', { name: '下一题' }).click();
  assert.equal(await answer.inputValue(), '');
  await page.getByRole('button', { name: '自检标准' }).click();
  await answer.fill(second);
  const saved = join(root, '副本 1.html');
  await save(page, saved);
  const state = read(saved);
  assert.equal(state.current, 1);
  assert.deepEqual(state.attempts, [
    { answer: first, hintViewed: true, checkViewed: false },
    { answer: second, hintViewed: false, checkViewed: true },
    { answer: '', hintViewed: false, checkViewed: false }
  ]);
  assert.ok(read(original).attempts.every(a => !a.answer));
  const reopened = await open(t, saved, 390);
  assert.equal(await reopened.getByLabel('我的回答').inputValue(), second);
  assert.equal(await reopened.getByRole('progressbar').evaluate(p => p.value), 2);
  await reopened.getByRole('button', { name: '切换练习' }).click();
  await reopened.getByRole('button', { name: /88%/ }).click();
  assert.equal(await reopened.getByLabel('我的回答').inputValue(), first);
  assert.equal(await reopened.getByText(plan.sessions[0].hint).isVisible(), false);
  await reopened.getByLabel('我的回答').fill('修改后的回答');
  const revised = join(root, '副本 2.html');
  await save(reopened, revised);
  const final = await open(t, revised);
  assert.equal(await final.getByLabel('我的回答').inputValue(), '修改后的回答');
  assert.equal(read(revised).attempts[1].answer, second);
  assert.equal(read(saved).attempts[0].answer, first);
});

test('review preserves progress and V1 handoff keeps other exercises and draft history private', async t => {
  const { root } = lab(t);
  await prepareDecisions(browser, root);
});

test('handoff is editable, scoped to one attempt, and does not expose hidden hints', async t => {
  const { generate } = lab(t);
  const page = await open(t, generate('workbook', example));
  await page.getByLabel('我的回答').fill('私人笔记');
  await page.getByRole('button', { name: '下一题' }).click();
  await page.getByRole('button', { name: '带回导师' }).click();
  const preview = page.getByRole('dialog').getByRole('textbox');
  const text = await preview.inputValue();
  assert.ok(text.startsWith('$pocket-u'));
  assert.ok(text.includes(example.sessions[1].task));
  assert.ok(!text.includes(example.sessions[1].hint) && !text.includes(example.sessions[1].check));
  assert.ok(!text.includes('私人笔记') && !text.includes(example.sessions[0].context));
  assert.equal(await page.evaluate(() => window.copiedInTest), undefined);
  await page.keyboard.press('Escape');
  await page.getByLabel('我的回答').fill('我的意见\n第二行');
  await page.getByRole('button', { name: '给点提示' }).click();
  await page.getByRole('button', { name: '带回导师' }).click();
  const current = await preview.inputValue();
  assert.ok(current.includes('我的意见') && current.includes('第二行'));
  assert.ok(current.includes(example.sessions[1].hint));
  assert.equal(current.includes(example.sessions[1].check), false);
  await preview.fill('已删去隐私内容');
  await page.getByRole('button', { name: '复制本题' }).click();
  assert.equal(await page.evaluate(() => window.copiedInTest), '已删去隐私内容');
  await page.getByRole('button', { name: '关闭' }).click();
  assert.equal(await page.getByLabel('我的回答').inputValue(), '我的意见\n第二行');
});

test('manual copy still works when clipboard permission is unavailable', async t => {
  const { generate } = lab(t);
  const page = await open(t, generate('workbook', example), 320, true);
  await page.getByRole('button', { name: '带回导师' }).click();
  await page.getByRole('button', { name: '复制本题' }).click();
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.getByRole('status').innerText());
  assert.ok(await dialog.getByRole('textbox').evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length));
  assert.equal(await page.evaluate(() => window.copiedInTest), undefined);
});

test('review revisits an unfinished exercise without assigning a grade', async t => {
  const { generate } = lab(t);
  const page = await open(t, generate('workbook', example), 390);
  await page.getByRole('button', { name: '下一题' }).click();
  await page.getByLabel('我的回答').fill('练习二');
  await page.getByRole('button', { name: '下一题' }).click();
  assert.equal(await page.getByRole('button', { name: '给点提示' }).count(), 0);
  await page.getByRole('button', { name: '回看作答' }).click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByRole('listitem').count(), 3);
  assert.equal(await dialog.getByText('尚未作答').count(), 2);
  await dialog.getByRole('button', { name: /打开.*88%/ }).click();
  assert.equal(await page.getByRole('heading', { level: 2 }).textContent(), example.sessions[0].title);
  assert.equal(await page.getByRole('progressbar').evaluate(p => p.value), 1);
});

test('long English and Chinese worksheets fit narrow screens and render markup as text', async t => {
  const { generate } = lab(t);
  const literal = '</script> <strong>one & two</strong> $&';
  const plan = {
    title: 'Editing ' + 'Story'.repeat(12), goal: 'Check the difference', lang: 'en',
    baseline: literal, defer: 'Later', timezone: 'Asia/Shanghai',
    sessions: [{ title: 'Write a title', minutes: 8, task: literal, source: 'Read the excerpt', url: 'https://example.org/',
      check: 'Use one sentence', context: '阅读'.repeat(36), start: '2027-01-05T20:00+08:00' }]
  };
  for (const spec of [example, plan]) {
    const page = await open(t, generate('workbook', spec));
    if (spec.lang === 'en') {
      assert.equal(await page.getByText(literal, { exact: true }).isVisible(), true);
      assert.equal(await page.getByRole('link').getAttribute('href'), 'https://example.org/');
      assert.equal(await page.getByLabel('My answer').isVisible(), true);
    }
    for (const width of [320, 375, 640, 720, 721, 768, 900, 920, 1280, 1440]) {
      await page.setViewportSize({ width, height: 720 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), spec.lang + ' at ' + width);
      if (width <= 720) {
        const menu = page.getByRole('button', { name: spec.lang === 'en' ? 'Exercises' : '切换练习' });
        await menu.click();
        assert.ok(await page.getByRole('navigation').isVisible());
        await menu.click();
      }
    }
  }
});
