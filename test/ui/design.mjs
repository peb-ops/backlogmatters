// The look of the main pages, with one project that shows every kind of chip and row.
import assert from 'node:assert/strict';
import path from 'node:path';
import { drag } from './harness.mjs';

const PAGES = ['backlog', 'board', 'map', 'plan', 'epics', 'health', 'settings'];

/** Runs in the page: every visible text with less than 4.5:1 contrast. Disabled controls are left out, as in WCAG. */
export function lowContrast() {
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  // Drawing the colour turns every notation, also color-mix, into plain numbers.
  const rgba = (colour) => {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = colour;
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const light = (c) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const behind = (el) => {
    const parents = [];
    for (let e = el; e; e = e.parentElement) parents.unshift(getComputedStyle(e));
    // A gradient puts several colours behind the text; each of them must give enough contrast.
    return parents.reduce((unders, { backgroundColor, backgroundImage }) => {
      const tops = backgroundImage.match(/(?:rgba?|color)\([^)]*\)/g) ?? [backgroundColor];
      return tops.flatMap((top) => unders.map((under) => over(rgba(top), under)));
    }, [[255, 255, 255]]);
  };
  const found = new Set();
  const check = (el, colour, text) => {
    if (!text.trim() || el.closest(':disabled') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
    const ratios = behind(el).map((back) => {
      const [a, b] = [light(over(rgba(colour), back)), light(back)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
    const ratio = Math.min(...ratios);
    if (ratio < 4.5) found.add(`${ratio.toFixed(2)} ${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''} "${text.trim().slice(0, 30)}"`);
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (el.closest('option, script, style')) continue;
    const style = getComputedStyle(el);
    check(el, el instanceof SVGElement ? style.fill : style.color, walker.currentNode.data);
  }
  for (const el of document.querySelectorAll('input, textarea, select')) {
    if (el.value) check(el, getComputedStyle(el).color, el.type === 'checkbox' || el.type === 'radio' ? '' : String(el.value));
    else if (el.placeholder) check(el, getComputedStyle(el, '::placeholder').color, el.placeholder);
  }
  return [...found];
}

/** Runs in the page: buttons, fields and menus that are not 36 px high. Links, cards and row headings are no such controls. */
export function oddHeights() {
  const skip = '[type=checkbox], [type=radio], [type=color], [type=file], .link, .chip *, .menu-list *, .card-item *, .swatches *, .pill, .epic-bar';
  return [...document.querySelectorAll('button, .button, input, select')]
    .filter((el) => !el.matches(skip) && el.checkVisibility() && Math.abs(el.getBoundingClientRect().height - 36) > 0.5)
    .map((el) => `${el.getBoundingClientRect().height} ${el.tagName.toLowerCase()}.${el.className} "${(el.getAttribute('aria-label') ?? el.textContent).trim().slice(0, 25)}" in .${el.parentElement.className}`);
}

/** Runs in the page: targets smaller than 44 px. A checkbox counts with its label, and links inside a sentence are left out, as in WCAG. */
export function smallTargets() {
  return [...document.querySelectorAll('button, a[href], input, select, textarea, summary')]
    .filter((el) => el.checkVisibility() && !el.closest('p'))
    .map((el) => [el, (el.matches('[type=checkbox], [type=radio]') && el.closest('label')) || el])
    .map(([el, target]) => [el, target.getBoundingClientRect()])
    .filter(([, box]) => box.height < 43.5 || box.width < 43.5)
    .map(([el, box]) => `${Math.round(box.width)}x${Math.round(box.height)} ${el.tagName.toLowerCase()}.${el.className} "${(el.getAttribute('aria-label') ?? el.textContent).trim().slice(0, 25)}" in .${el.parentElement.className}`);
}

/** Runs in the page: buttons and tabs that are narrower than their own text, so that it runs into the next one. */
export function squeezed() {
  return [...document.querySelectorAll('button, .button, .sidebar a, .topbar a')]
    .filter((el) => el.checkVisibility() && getComputedStyle(el).overflowX === 'visible' && el.scrollWidth > el.clientWidth + 1)
    .map((el) => `squeezed ${el.tagName.toLowerCase()}.${el.className} "${el.textContent.trim().slice(0, 25)}"`);
}

export async function design({ page, base, step, outDir }) {
  const api = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
      body: body && JSON.stringify(body),
    });
    assert(res.ok, `${method} ${path}: ${res.status} ${res.ok ? '' : await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  const { id } = await api('POST', '/projects', { name: 'Design', key: 'DES' });
  const { statuses } = await (await fetch(`${base}/api/projects/${id}/board`)).json();
  const epic = await api('POST', `/projects/${id}/epics`, { title: 'Checkout' });
  const sprint = await api('POST', `/projects/${id}/releases`, { name: 'Sprint 1', startDate: '2026-01-05', endDate: '2026-01-16' });
  const make = (title, more) => api('POST', `/projects/${id}/items`, { title, ...more });
  const story = await make('Pay by card', { type: 'story', epicId: epic.id, moscow: 'must', releaseId: sprint.id });
  const moscow = ['must', 'should', 'could', 'wont'];
  const urgency = ['now', 'soon', 'wait', null];
  const tasks = [];
  for (const [i, status] of statuses.entries()) {
    tasks.push(
      await make(`Task ${i + 1} of the card form`, {
        storyId: story.id, epicId: epic.id, releaseId: sprint.id, statusId: status.id, moscow: moscow[i % 4], urgency: urgency[i % 4], effort: 3, dueDate: '2026-01-10', labels: ['payment'],
      }),
    );
  }
  for (const [i, m] of moscow.entries()) await make(`Bug ${i + 1} on the receipt`, { type: 'bug', moscow: m, urgency: urgency[i], effort: 2 });
  await make('Something without any facts');
  await api('POST', `/items/${tasks[1].id}/dependencies`, { blockerId: tasks[0].id });

  const pages = [
    ['projects', '#/', 'a.card'],
    ...PAGES.map((name) => [name, `#/p/${id}/${name}`, '.page']),
    ['item', `#/p/${id}/backlog/${tasks[1].id}`, '.modal'],
    ['search', '#/search?q=card', 'main a'],
  ];
  let visits = 0;
  const visit = async ([, hash, ready], on = page) => {
    // The number makes the browser load the page again; another hash alone does not.
    await on.goto(`${base}/?${++visits}${hash}`);
    await on.locator(ready).first().waitFor();
    await on.waitForLoadState('networkidle');
  };

  for (const colorScheme of ['light', 'dark']) {
    await step(`text is easy to read on every page in ${colorScheme}`, async () => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const low = [];
      for (const target of pages) {
        for (const width of [390, 1366]) {
          await page.setViewportSize({ width, height: 900 });
          await visit(target);
          await page.screenshot({ path: path.join(outDir, `${target[0]}-${colorScheme}-${width}.png`), fullPage: true });
          low.push(...(await page.evaluate(lowContrast)).map((text) => `${target[0]} ${width}: ${text}`));
        }
      }
      assert(!low.length, `${low.length} texts with too little contrast: ${low.join('; ')}`);
    });
  }

  await step('buttons, fields and menus have the same height', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    const odd = [];
    for (const target of pages) {
      await visit(target);
      odd.push(...(await page.evaluate(oddHeights)).map((text) => `${target[0]}: ${text}`));
    }
    assert(!odd.length, `${odd.length} controls with another height: ${odd.join('; ')}`);
  });

  await step('keyboard focus is always visible', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    const hidden = [];
    for (const target of pages) {
      await visit(target);
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        const bad = await page.evaluate(() => {
          const el = document.activeElement;
          if (el === document.body) return null;
          const { outlineStyle, outlineWidth } = getComputedStyle(el);
          return outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2 ? '' : `${el.tagName.toLowerCase()}.${el.className} "${el.getAttribute('aria-label') ?? ''}"`;
        });
        if (bad === null) break;
        if (bad) hidden.push(`${target[0]}: ${bad}`);
      }
    }
    assert(!hidden.length, `${hidden.length} places without visible focus: ${hidden.join('; ')}`);
  });

  await step('targets are at least 44 px on a touch screen', async () => {
    const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const phone = await context.newPage();
    const small = [];
    try {
      for (const target of pages) {
        await visit(target, phone);
        await phone.screenshot({ path: path.join(outDir, `${target[0]}-touch.png`), fullPage: true });
        small.push(...[...(await phone.evaluate(smallTargets)), ...(await phone.evaluate(squeezed))].map((text) => `${target[0]}: ${text}`));
      }
      await visit(pages[1], phone);
      await phone.getByRole('button', { name: 'Project pages' }).tap();
      await phone.locator('.sidebar').waitFor();
      await phone.screenshot({ path: path.join(outDir, 'pages-touch.png') });
      small.push(...(await phone.evaluate(smallTargets)).map((text) => `pages: ${text}`));
    } finally {
      await context.close();
    }
    assert(!small.length, `${small.length} small or squeezed targets: ${small.join('; ')}`);
  });

  await step('nothing moves by itself when the PC asks for less motion', async () => {
    const duration = async (reducedMotion) => {
      await page.emulateMedia({ reducedMotion });
      // The same inline style that dragging puts on a row.
      return page.locator('.row').first().evaluate((el) => {
        el.style.transition = 'transform 250ms ease';
        return getComputedStyle(el).transitionDuration;
      });
    };
    await visit(pages[1]);
    assert.equal(await duration('no-preference'), '0.25s');
    assert.equal(await duration('reduce'), '0s');
  });

  const links = page.locator('.sidebar a');
  await step('the sidebar opens every page and marks the current one', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(pages[1]);
    assert.deepEqual(await links.locator('.name').allInnerTexts(), ['Board', 'Backlog', 'Plan', 'Epics', 'Priority map', 'Health', 'Settings']);
    assert(Number(await links.locator('.count').innerText()) > 0, 'Health has no count');
    for (const [i, name] of ['board', 'backlog', 'plan', 'epics', 'map', 'health', 'settings'].entries()) {
      await links.nth(i).click();
      await page.locator(`.sidebar a[aria-current="page"][href$="/${name}"]`).waitFor({ timeout: 3000 });
      assert.equal(new URL(page.url()).hash, `#/p/${id}/${name}`);
      assert.equal(await page.locator('.sidebar [aria-current]').count(), 1);
    }
    // Epics is a short page, so it has nothing to scroll.
    await visit(['epics', `#/p/${id}/epics`, '.page']);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 900);
  });

  await step('the sidebar folds to icons and remembers it', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(pages[1]);
    const width = async () => (await page.locator('.sidebar').boundingBox()).width;
    const shown = (i) => links.nth(i).locator('.name').evaluate((el) => el.checkVisibility({ opacityProperty: true }));
    const wide = await width();
    await page.getByRole('button', { name: 'Hide names' }).click();
    try {
      await page.reload();
      await page.getByRole('button', { name: 'Show names' }).waitFor();
      assert((await width()) < 60 && wide > 150, `${wide} px became ${await width()} px`);
      await page.mouse.move(700, 600);
      assert(!(await shown(2)), 'a name shows without hover');
      await links.nth(2).hover();
      assert(await shown(2), 'no name on hover');
      await page.screenshot({ path: path.join(outDir, 'sidebar-icons.png') });
      await page.mouse.move(700, 600);
      await links.nth(2).focus();
      await page.keyboard.press('Tab');
      assert(await shown(3), 'no name on keyboard focus');
      await page.getByRole('link', { name: 'Plan', exact: true }).waitFor({ timeout: 3000 });
    } finally {
      await page.getByRole('button', { name: 'Show names' }).click();
    }
    assert.equal(await width(), wide);
  });

  await step('another project opens from the menu in the sidebar', async () => {
    const other = await api('POST', '/projects', { name: 'Second project', key: 'SEC' });
    const old = await api('POST', '/projects', { name: 'Old project', key: 'OLD' });
    await api('PATCH', `/projects/${old.id}`, { archived: true });
    const heading = async (name) => {
      await page.locator('h1', { hasText: name }).waitFor({ timeout: 3000 });
      await page.waitForLoadState('networkidle');
    };
    const items = page.getByRole('menuitem');
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await visit(pages[1]);
      if (width === 390) await page.getByRole('button', { name: 'Project pages' }).click();
      await page.getByRole('button', { name: 'Switch project: Design' }).click();
      await items.first().waitFor();
      assert.deepEqual(await items.locator('strong').allInnerTexts(), ['Second project', 'All projects']);
      await page.screenshot({ path: path.join(outDir, `switch-${width}.png`) });
      await items.first().click();
      await heading('Second project');
      assert(new URL(page.url()).hash.startsWith(`#/p/${other.id}`));
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole('button', { name: 'Switch project: Second project' }).focus();
    await page.keyboard.press('Enter');
    await items.first().waitFor();
    await page.keyboard.press('Enter');
    await heading('Design');
    await page.getByRole('button', { name: 'Switch project: Design' }).click();
    await page.getByRole('menuitem', { name: 'All projects' }).click();
    await page.locator('a.card').first().waitFor({ timeout: 3000 });
    assert.equal(new URL(page.url()).hash, '#/');
  });

  await step('on a phone the sidebar is a menu that closes and gives focus back', async () => {
    await page.setViewportSize({ width: 390, height: 900 });
    await visit(pages[1]);
    const button = page.getByRole('button', { name: 'Project pages' });
    const sidebar = page.locator('.sidebar');
    const closed = async (how) => {
      await sidebar.waitFor({ state: 'hidden', timeout: 3000 });
      await page.waitForFunction(() => document.activeElement?.matches('.pages-button'), null, { timeout: 3000 }).catch(() => assert.fail(`no focus on the button after ${how}`));
    };
    assert(!(await sidebar.isVisible()), 'the sidebar is open at the start');
    await button.click();
    assert.equal((await sidebar.boundingBox()).height, 900);
    await links.filter({ hasText: 'Plan' }).click();
    await closed('a choice');
    assert(new URL(page.url()).hash.endsWith('/plan'));
    await button.press('Enter');
    await page.keyboard.press('Tab');
    assert(await sidebar.evaluate((el) => el.contains(document.activeElement)), 'Tab does not go into the menu');
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem').first().waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem').first().waitFor({ state: 'hidden' });
    assert(await sidebar.isVisible(), 'Escape in the project list closed the sidebar too');
    await page.keyboard.press('Escape');
    await closed('Escape');
    await button.click();
    await sidebar.waitFor();
    await page.mouse.click(370, 500);
    await closed('a tap outside');
  });

  await step('nothing but the board scrolls sideways on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 900 });
    const wide = [];
    for (const target of pages) {
      await visit(target);
      const found = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('body *:not(input, textarea, select)')]
          .filter((el) => el.scrollWidth > el.clientWidth + 1 && !el.closest('.kanban') && (el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowX)))
          .map((el) => `${el.tagName.toLowerCase()}.${el.className} ${el.scrollWidth} > ${el.clientWidth}`),
      );
      wide.push(...found.map((text) => `${target[0]}: ${text}`));
    }
    assert(!wide.length, wide.join('; '));
  });

  await step('a project opens on the last page used, and first on the Board', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    const fresh = await api('POST', '/projects', { name: 'Fresh project', key: 'FRE' });
    const at = (hash, on = page) => on.waitForURL((url) => url.hash === hash, { timeout: 3000 });
    const card = async (name, on = page) => {
      await on.goto(`${base}/#/`);
      await on.locator('a.card', { hasText: name }).click();
    };
    await card('Fresh project');
    await at(`#/p/${fresh.id}/board`);
    await links.filter({ hasText: 'Plan' }).click();
    await at(`#/p/${fresh.id}/plan`);
    // The address changes just before the page does, and only a page that was shown is remembered.
    await page.locator('.sidebar a[aria-current="page"]', { hasText: 'Plan' }).waitFor();
    await card('Fresh project');
    await at(`#/p/${fresh.id}/plan`);
    await page.locator('.sidebar a[aria-current="page"]', { hasText: 'Plan' }).waitFor();
    await page.goBack();
    await at('#/');

    // Another project has its own page, and a full link wins.
    await visit(['health', `#/p/${id}/health`, '.page']);
    await card('Fresh project');
    await at(`#/p/${fresh.id}/plan`);
    await visit(['item', `#/p/${id}/backlog/${tasks[1].id}`, '.modal']);
    assert.equal(new URL(page.url()).hash, `#/p/${id}/backlog/${tasks[1].id}`);

    const context = await page.context().browser().newContext();
    try {
      await context.addInitScript(() => Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('blocked', 'SecurityError'); } }));
      const blocked = await context.newPage();
      await card('Fresh project', blocked);
      await at(`#/p/${fresh.id}/board`, blocked);
      await blocked.locator('.kanban').waitFor({ timeout: 3000 });
    } finally {
      await context.close();
    }
  });

  await step('Backlog columns have headings and line up in all rows', async () => {
    const long = 'A long title that explains in many words what a customer wants to do on the payment page before the order is sent';
    await make(long, { type: 'bug', moscow: 'could', effort: 1 });
    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(pages[1]);
    await page.getByRole('button', { name: 'Tasks of Pay by card: 1 of 4 done' }).click();
    const columns = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.item-heads > *')];
      // Titles of tasks move in under their story, so only the titles of stories and loose items are compared.
      const cells = ['.position', '.title', '.priority', '.size', '.score', 'select, .status'];
      return heads.map((head, i) => {
        const right = i === 0 || i === 3 || i === 4;
        const edge = (el) => Math.round(el.getBoundingClientRect()[right ? 'right' : 'left']);
        const all = [...document.querySelectorAll(i === 1 ? 'ol.rows > li > .row' : 'ol.rows .row')].map((row) => edge(row.querySelector(cells[i])));
        return { name: head.textContent, edges: [...new Set([edge(head), ...all])] };
      });
    });
    assert.deepEqual(columns.map((c) => c.name), ['Order', 'Title', 'Priority', 'Size', 'Score', 'Status']);
    for (const { name, edges } of columns) assert(Math.max(...edges) - Math.min(...edges) <= 1, `${name} is at ${edges.join(', ')} px`);

    await page.setViewportSize({ width: 390, height: 900 });
    await visit(pages[1]);
    const row = page.locator('ol.rows > li', { hasText: long });
    const title = row.locator('.title');
    await row.screenshot({ path: path.join(outDir, 'long-title-390.png') });
    assert((await title.boundingBox()).width >= 200, 'the title is narrow');
    const menus = await page.locator('ol.rows .row > select').evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((box) => `${Math.round(box.left)} ${box.width >= 140}`));
    assert.equal(new Set(menus).size, 1, 'the status menus do not line up');
    assert(menus[0].endsWith('true'), 'the status menu is too narrow for its text');
    assert(await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), 'the title is cut off');
    const { height } = await page.locator('ol.rows > li', { hasText: 'Bug 1' }).boundingBox();
    assert(height <= 130, `an item with a short title is ${height} px high`);
  });

  await step('tasks fold under their story in the Backlog', async () => {
    const p = await api('POST', '/projects', { name: 'Folding', key: 'FOL' });
    const { statuses: all } = await (await fetch(`${base}/api/projects/${p.id}/board`)).json();
    const done = all.find((s) => s.category === 'done').id;
    const add = (title, more) => api('POST', `/projects/${p.id}/items`, { title, ...more });
    const trip = await add('Trip', { type: 'story', moscow: 'must' });
    const old = await add('Old story', { type: 'story' });
    await add('Loose task', { type: 'task' });
    await add('Pack bags', { storyId: trip.id, moscow: 'could' });
    await add('Book hotel', { storyId: trip.id, statusId: done });
    const left = await add('Left over', { storyId: old.id });
    const shown = async () => (await page.locator('ol.rows .title').allInnerTexts()).map((t) => t.replace(/^\S+ /, ''));
    const fold = page.getByRole('button', { name: 'Tasks of Trip: 1 of 2 done' });
    await page.setViewportSize({ width: 1366, height: 900 });
    const target = ['folding', `#/p/${p.id}/backlog`, 'ol.rows li'];
    await visit(target);
    assert.deepEqual(await shown(), ['Trip', 'Old story', 'Loose task']);
    await fold.click();
    assert.deepEqual(await shown(), ['Trip', 'Pack bags', 'Old story', 'Loose task']);
    await page.screenshot({ path: path.join(outDir, 'folding.png') });
    await visit(target);
    assert.deepEqual(await shown(), ['Trip', 'Pack bags', 'Old story', 'Loose task'], 'the fold is not remembered');
    await fold.click();

    const search = page.getByPlaceholder('Search title or key');
    await search.fill('pack');
    assert.deepEqual(await shown(), ['Trip', 'Pack bags']);
    await search.fill('');
    assert.deepEqual(await shown(), ['Trip', 'Old story', 'Loose task'], 'the search changed the folds');
    await page.getByLabel('Filter by priority').selectOption('could');
    assert.deepEqual(await shown(), ['Trip', 'Pack bags']);

    // A story is finished when its tasks are.
    await api('PATCH', `/items/${left.id}`, { statusId: done });
    await add('Forgotten', { storyId: old.id, statusId: done });
    await visit(target);
    assert.deepEqual(await shown(), ['Trip', 'Loose task']);
    await page.getByLabel('Show done').check();
    assert.deepEqual(await shown(), ['Trip', 'Old story', 'Loose task']);
  });

  await step('a story moves with its tasks in the Backlog', async () => {
    const p = await api('POST', '/projects', { name: 'Ranking', key: 'RAN' });
    const board = async () => (await fetch(`${base}/api/projects/${p.id}/board`)).json();
    const done = (await board()).statuses.find((s) => s.category === 'done').id;
    const add = (title, more) => api('POST', `/projects/${p.id}/items`, { title, ...more });
    const a = await add('A', { type: 'story' });
    const b = await add('B', { type: 'story' });
    await add('a1', { storyId: a.id });
    await add('b1', { storyId: b.id });
    await add('hidden', { type: 'task', statusId: done });
    await add('a2', { storyId: a.id });
    await add('loose', { type: 'task' });
    const ranking = async () => (await board()).items.sort((x, y) => x.rank - y.rank).map((i) => i.title).join(' ');
    const ranked = async (expected, how) => {
      for (let i = 0; i < 30 && (await ranking()) !== expected; i++) await page.waitForTimeout(100);
      assert.equal(await ranking(), expected, how);
      await page.waitForLoadState('networkidle');
    };
    const handle = (title) => page.getByRole('button', { name: `Reorder ${title}`, exact: true });
    const start = await ranking();
    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(['ranking', `#/p/${p.id}/backlog`, 'ol.rows li']);
    await page.getByRole('button', { name: /^Tasks of A:/ }).click();
    assert.equal(start, 'A B a1 b1 hidden a2 loose');
    await ranked(start, 'opening the Backlog changed the order');

    await drag(page, handle('B'), handle('A'));
    await ranked('B b1 A a1 hidden a2 loose', 'dragging a story');
    await drag(page, handle('a2'), handle('a1'));
    await ranked('B b1 A a2 hidden a1 loose', 'dragging a task');
    await drag(page, handle('a2'), handle('B'));
    await page.waitForTimeout(300);
    assert(!(await ranking()).startsWith('a2'), 'a task left its story');

    await visit(['ranking', `#/p/${p.id}/backlog`, 'ol.rows li']);
    const before = await ranking();
    await page.locator('ol.rows > li', { hasText: 'loose' }).getByRole('button', { name: 'Move to top' }).click();
    await ranked(`loose B b1 A hidden ${before.split(' ').filter((t) => /^a/.test(t)).join(' ')}`, 'moving to the top');

    await handle('loose').focus();
    for (const key of ['Space', 'ArrowDown', 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
    }
    await ranked(`B b1 loose A hidden ${before.split(' ').filter((t) => /^a/.test(t)).join(' ')}`, 'moving by keyboard');

    await page.getByLabel('Sort').selectOption('score');
    assert.equal(await page.getByRole('button', { name: /^Reorder/, disabled: false }).count(), 0, 'dragging is on in the suggested order');
    assert.equal(await page.getByRole('button', { name: 'Move to top' }).count(), 0, 'Move to top is on in the suggested order');
  });

  await step('the Backlog has one compact toolbar', async () => {
    const top = async (selector) => (await page.locator(selector).first().boundingBox()).y;
    // Where the list began before the toolbar was made compact.
    for (const [width, before] of [[1366, 277], [390, 393]]) {
      await page.setViewportSize({ width, height: 900 });
      await visit(pages[1]);
      const list = await top('ol.rows');
      await page.screenshot({ path: path.join(outDir, `toolbar-${width}.png`) });
      assert(list < before - 15, `at ${width} px the list starts at ${list} px`);
      const { width: field } = await page.getByPlaceholder('Search title or key').boundingBox();
      assert(field >= 140, `at ${width} px the search field is ${field} px wide`);
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    const clear = page.getByRole('button', { name: 'Clear filters' });
    const search = page.getByPlaceholder('Search title or key');
    assert.equal(await clear.count(), 0, 'Clear filters shows without a filter');
    const rows = await page.locator('ol.rows .title').count();
    await search.fill('receipt');
    await page.getByLabel('Filter by epic').selectOption('none');
    await page.getByLabel('Filter by priority').selectOption('must');
    const middles = await page.locator('.backlog-bar > *').evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((b) => Math.round(b.top + b.height / 2)));
    assert(Math.max(...middles) - Math.min(...middles) <= 2, `the toolbar is not one line: ${middles.join(', ')}`);
    assert.equal(await page.locator('ol.rows .title').count(), 1);
    await clear.click();
    assert.equal(await page.locator('ol.rows .title').count(), rows);
    assert.deepEqual([await search.inputValue(), await page.getByLabel('Filter by epic').inputValue(), await page.getByLabel('Filter by priority').inputValue()], ['', 'all', 'all']);
    assert.equal(await clear.count(), 0);
    await page.getByRole('button', { name: 'How priority and scores work' }).click();
    await page.getByRole('dialog').getByText('Suggested order', { exact: true }).waitFor({ timeout: 3000 });
    await page.screenshot({ path: path.join(outDir, 'scores-help.png') });
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  });

  await step('board options work by mouse and keyboard', async () => {
    const p = await api('POST', '/projects', { name: 'Options', key: 'OPT' });
    const get = async () => (await fetch(`${base}/api/projects/${p.id}/board`)).json();
    const { statuses: all } = await get();
    await api('POST', `/projects/${p.id}/items`, { title: 'Ready', type: 'story', statusId: all.find((s) => s.category === 'done').id });
    const options = page.getByRole('button', { name: 'Board options' });
    const items = page.getByRole('menuitem');
    const dialog = page.getByRole('dialog');
    const target = ['options', `#/p/${p.id}/board`, '.toolbar'];
    await page.setViewportSize({ width: 390, height: 900 });
    await visit(target);
    await options.click();
    assert.deepEqual(await items.allInnerTexts(), ['New board', 'Configure board', 'Clear done']);
    const box = await page.locator('.toolbar .menu-list').boundingBox();
    assert(box.x >= 0 && box.x + box.width <= 390, 'the menu runs off the phone');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1366, height: 900 });
    for (const [i, name] of ['New board', 'Configure board'].entries()) {
      await options.click();
      if (i === 0) await page.screenshot({ path: path.join(outDir, 'board-options.png') });
      await items.nth(i).click();
      await page.getByRole('dialog', { name }).waitFor({ timeout: 3000 });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await options.press('Enter');
      await items.first().waitFor();
      for (let n = 0; n < i; n++) await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name }).waitFor({ timeout: 3000 });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
    await options.press('Enter');
    await items.first().waitFor();
    page.once('dialog', (d) => d.accept());
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.waitForLoadState('networkidle');
    await options.click();
    await items.nth(2).waitFor({ state: 'detached', timeout: 3000 });
    await page.keyboard.press('Escape');

    for (const b of (await get()).boards) {
      const res = await fetch(`${base}/api/projects/${p.id}/boards/${b.id}`, { method: 'DELETE', headers: { 'X-Requested-With': 'bm' } });
      assert(res.ok, `deleting the board gave ${res.status}`);
    }
    await visit(target);
    await page.getByRole('button', { name: 'New board' }).click();
    await page.getByRole('dialog', { name: 'New board' }).waitFor({ timeout: 3000 });
  });

  await step('the board shows more story rows, on the full width', async () => {
    const p = await api('POST', '/projects', { name: 'Rows', key: 'ROW' });
    const group = await api('POST', `/projects/${p.id}/epics`, { title: 'Travel' });
    for (let i = 1; i <= 16; i++) {
      const row = await api('POST', `/projects/${p.id}/items`, { title: `Story ${i}`, type: 'story', epicId: group.id, moscow: 'must' });
      await api('POST', `/projects/${p.id}/items`, { title: `Task ${i}`, storyId: row.id, epicId: group.id, moscow: 'should', effort: 2, labels: ['travel'] });
    }
    const kanban = page.locator('.kanban');
    await page.setViewportSize({ width: 1366, height: 850 });
    await visit(['rows', `#/p/${p.id}/board`, '.kanban']);
    const fitting = await kanban.evaluate((el) => {
      const bottom = el.getBoundingClientRect().bottom;
      return [...el.querySelectorAll('.story-cell')].filter((row) => row.getBoundingClientRect().bottom <= bottom).length;
    });
    await page.screenshot({ path: path.join(outDir, 'board-rows.png') });
    // Five rows fitted before they were made lower.
    assert(fitting >= 5 * 1.3, `only ${fitting} story rows fit`);
    assert(await kanban.evaluate((el) => el.scrollWidth <= el.clientWidth), 'four columns do not fit');

    const heads = page.locator('.lane-heads');
    await kanban.evaluate((el) => (el.scrollTop = 500));
    const [board, head] = [await kanban.boundingBox(), await heads.boundingBox()];
    assert(Math.abs(head.y - board.y) <= 2, 'the column headings scroll away');

    await page.setViewportSize({ width: 2200, height: 850 });
    const wide = await kanban.boundingBox();
    assert(wide.x + wide.width >= 2200 - 60, `the board ends at ${wide.x + wide.width} px`);
  });

  await step('the facts of an item are grouped, fit the screen and save by keyboard', async () => {
    const plain = await make('Plain item', { type: 'task' });
    await page.setViewportSize({ width: 1366, height: 850 });
    await visit(['plain', `#/p/${id}/backlog/${plain.id}`, '.modal']);
    const facts = await page.locator('.fact').evaluateAll((all) =>
      all.map((el) => {
        const [name, value] = [el.children[0].getBoundingClientRect(), el.children[1].getBoundingClientRect()];
        return { name: el.children[0].textContent, bottom: el.getBoundingClientRect().bottom, beside: value.left >= name.right - 1 && Math.abs(value.top - name.top) < 10 };
      }),
    );
    assert.deepEqual(facts.map((f) => f.name), ['Status', 'Assignee', 'Priority', 'Urgency', 'Size', 'Due date', 'Release', 'Epic', 'Story', 'Type', 'Labels', 'Blocked by']);
    assert.deepEqual(facts.filter((f) => !f.beside || f.bottom > 850), []);
    assert.equal(await page.locator('.fact-group').count(), 3);

    const modal = page.locator('.modal');
    const field = (name) => modal.locator('.fact', { has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).locator('select, input, .menu > button').first();
    const get = async () => (await (await fetch(`${base}/api/projects/${id}/board`)).json()).items.find((i) => i.id === plain.id);
    const before = await get();
    const fields = { Status: 'statusId', Assignee: 'assigneeName', Priority: 'moscow', Urgency: 'urgency', Size: 'effort', 'Due date': 'dueDate', Release: 'releaseId', Epic: 'epicId', Story: 'storyId', Type: 'type', Labels: 'labelIds' };
    for (const [name, key] of Object.entries(fields)) {
      if (name === 'Due date') {
        // Reached with Tab, as an empty date once lost its focus right away.
        await field('Size').focus();
        await page.keyboard.press('Tab');
      } else await field(name).focus();
      if (['Priority', 'Urgency', 'Size'].includes(name)) {
        await page.keyboard.press('Enter');
        await modal.getByRole('menuitemradio').first().waitFor();
        // The menu starts on the present value, "Not set".
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
      } else if (name === 'Assignee') await page.keyboard.type('Robin');
      else if (name === 'Due date') await page.keyboard.type('10102030');
      else if (name === 'Labels') await page.keyboard.type('new label');
      else await page.keyboard.press('ArrowDown');
      // Typed values are saved when their field is left.
      if (['Assignee', 'Due date'].includes(name)) await field('Status').focus();
      if (name === 'Labels') await page.keyboard.press('Enter');
      let now;
      for (let i = 0; i < 30; i++) {
        now = await get();
        if (JSON.stringify(now[key]) !== JSON.stringify(before[key])) break;
        await page.waitForTimeout(100);
      }
      assert.notDeepEqual(now[key], before[key], `${name} is not saved`);
    }
    await page.screenshot({ path: path.join(outDir, 'facts.png') });
  });

  await step('the item window fills a phone, with its messages in view', async () => {
    const big = await make('Phone window', { type: 'story', description: 'Line\n'.repeat(30) });
    // Its own window, as the failed save below is meant to fail.
    const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const phone = await context.newPage();
      await visit(['window', `#/p/${id}/backlog/${big.id}`, '.modal'], phone);
      const modal = phone.locator('.modal');
      await phone.screenshot({ path: path.join(outDir, 'window-touch.png') });
      const box = await modal.boundingBox();
      assert(box.x === 0 && box.y === 0 && box.width === 390 && box.height >= 844, `the window is at ${JSON.stringify(box)}`);

      const parts = { Title: modal.getByLabel('Title'), Status: modal.getByLabel('Status'), Description: modal.getByLabel('Description'), Tasks: modal.getByLabel('Add a task'), Files: modal.getByRole('button', { name: 'Add files' }), Comment: modal.getByLabel('Comment', { exact: true }), Priority: modal.getByRole('button', { name: /^Priority/ }), Epic: modal.getByLabel('Epic') };
      const tops = [];
      for (const part of Object.values(parts)) tops.push((await part.boundingBox()).y);
      assert.deepEqual(tops, [...tops].sort((a, b) => a - b), `not in the order ${Object.keys(parts).join(', ')}`);

      const inView = async (locator, what) => {
        await locator.waitFor({ timeout: 3000 });
        const { y, height } = await locator.boundingBox();
        // The keyboard of a phone takes about the lower half.
        assert(y >= 0 && y + height <= 422, `${what} is at ${y} px`);
      };
      await parts.Epic.scrollIntoViewIfNeeded();
      await inView(modal.getByRole('button', { name: 'Close' }), 'the close button');
      await phone.screenshot({ path: path.join(outDir, 'window-end-touch.png') });
      const wide = await phone.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('.overlay').scrollWidth));
      assert(wide <= 390, `content is ${wide} px wide`);

      await parts.Epic.selectOption({ label: 'Checkout' });
      await inView(phone.locator('.saved', { hasText: 'Saved' }), 'the Saved message');
      await phone.route('**/api/items/*', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 400, json: { error: 'Not today' } }) : route.continue()));
      await parts.Description.fill('Changed');
      await parts.Title.focus();
      await inView(phone.locator('.toast', { hasText: 'Not today' }), 'the error');
      await phone.screenshot({ path: path.join(outDir, 'window-error-touch.png') });
    } finally {
      await context.close();
    }
  });

  await step('Plan shows readable titles and moves items from a menu', async () => {
    const p = await api('POST', '/projects', { name: 'Planning', key: 'PLA' });
    const release = (name, more) => api('POST', `/projects/${p.id}/releases`, { name, ...more });
    const next = await release('Next', { capacity: 2 });
    await release('Later');
    const old = await release('Past', { status: 'done' });
    const add = (title, more) => api('POST', `/projects/${p.id}/items`, { title, type: 'task', effort: 3, moscow: 'must', ...more });
    const long = 'A customer wants to see every payment of the last few months';
    assert.equal(long.length, 60);
    const item = await add(long);
    await add(`B${long.slice(1)}`, { releaseId: next.id });
    await add('Finished work', { releaseId: old.id });
    const target = ['planning', `#/p/${p.id}/plan`, '.plan'];
    const column = (name) => page.locator('section.column', { has: page.locator('h2', { hasText: name }) });
    const inColumn = (name) => column(name).locator('.title', { hasText: long }).waitFor({ timeout: 3000 });
    const menu = page.getByRole('button', { name: `Move ${long} to` });
    const pick = (name, on = page) => on.getByRole('menuitemradio', { name });

    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(target);
    const lines = await page.locator('.plan li .title').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))));
    assert(lines.length === 2 && Math.max(...lines) <= 2, `titles take ${lines.join(', ')} lines`);
    const [left, right] = [await column('Unscheduled').boundingBox(), await column('Next').boundingBox()];
    assert(left.x + left.width <= right.x, 'Unscheduled is not on the left');
    await column('Next').getByText('Over capacity by 1 pt').waitFor({ timeout: 3000 });
    assert.equal(await page.getByText('Finished work').count(), 0, 'a finished sprint is not folded');
    await page.getByRole('button', { name: 'Items of Past: 1' }).click();
    await page.getByText('Finished work').waitFor({ timeout: 3000 });

    await menu.click();
    await page.screenshot({ path: path.join(outDir, 'plan-menu.png') });
    await pick('Next').click();
    await inColumn('Next');
    await column('Next').getByText('Over capacity by 4 pt').waitFor({ timeout: 3000 });
    await page.waitForFunction((name) => document.activeElement?.getAttribute('aria-label')?.startsWith(name), `Move ${long} to`, { timeout: 3000 });
    // The menu starts on the present place, and "Later" comes after "Next".
    await page.keyboard.press('Enter');
    await pick('Next').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await inColumn('Later');

    const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const phone = await context.newPage();
      await visit(target, phone);
      await phone.getByRole('button', { name: `Move ${long} to` }).tap();
      const list = await phone.locator('.plan .menu-list').boundingBox();
      assert(list.x >= 0 && list.x + list.width <= 390, 'the menu runs off the phone');
      await phone.screenshot({ path: path.join(outDir, 'plan-touch-menu.png') });
      await pick('Unscheduled', phone).tap();
      await phone.locator('section.column', { hasText: 'Unscheduled' }).first().locator('.title', { hasText: long }).waitFor({ timeout: 3000 });
    } finally {
      await context.close();
    }
    const { items } = await (await fetch(`${base}/api/projects/${p.id}/board`)).json();
    assert.equal(items.find((i) => i.id === item.id).releaseId, null);
  });

  await step('items are dragged between sprints on the Plan page', async () => {
    const p = await api('POST', '/projects', { name: 'Dragging', key: 'DRA' });
    await api('POST', `/projects/${p.id}/releases`, { name: 'One' });
    const two = await api('POST', `/projects/${p.id}/releases`, { name: 'Two' });
    const item = await api('POST', `/projects/${p.id}/items`, { title: 'Moving item', type: 'task' });
    const target = ['dragging', `#/p/${p.id}/plan`, '.plan li'];
    const column = (name, on = page) => on.locator('section.column', { has: on.locator('h2', { hasText: name }) });
    const landed = async (name, on = page) => {
      await column(name, on).locator('li', { hasText: 'Moving item' }).waitFor({ timeout: 3000 });
      await on.waitForLoadState('networkidle');
    };
    const saved = async () => (await (await fetch(`${base}/api/projects/${p.id}/board`)).json()).items.find((i) => i.id === item.id).releaseId;
    const handle = page.getByRole('button', { name: 'Drag Moving item' });

    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(target);
    await drag(page, handle, column('Two'));
    await landed('Two');
    assert.equal(await saved(), two.id);

    await handle.focus();
    for (const key of ['Space', 'ArrowUp', 'ArrowUp', 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
    }
    await landed('Unscheduled');
    assert.equal(await saved(), null);
    await page.waitForFunction(() => document.activeElement?.matches('.handle'), null, { timeout: 3000 });

    // Its own window, as the failed save is meant to fail.
    const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const phone = await context.newPage();
      await visit(target, phone);
      const cdp = await context.newCDPSession(phone);
      const swipe = async (name) => {
        const middle = async (locator) => {
          const { x, y, width, height } = await locator.boundingBox();
          return { x: x + width / 2, y: y + height / 2 };
        };
        const from = await middle(phone.getByRole('button', { name: 'Drag Moving item' }));
        const to = await middle(column(name, phone));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
        for (let i = 1; i <= 10; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 }] });
          await phone.waitForTimeout(20);
        }
        if (name === 'One') await phone.screenshot({ path: path.join(outDir, 'plan-drag-touch.png') });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      await swipe('One');
      await landed('One', phone);
      assert.notEqual(await saved(), null);
      await phone.route('**/api/items/*', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 400, json: { error: 'Not today' } }) : route.continue()));
      await swipe('Two');
      await phone.locator('.toast', { hasText: 'Not today' }).waitFor({ timeout: 3000 });
      await landed('One', phone);
    } finally {
      await context.close();
    }
  });

  await step('Projects and Search are clear, also when empty', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await visit(['projects', '#/', '.card.project']);
    const size = (locator) => locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const card = page.locator('.card.project').first();
    assert((await size(card.locator('.meta strong'))) > (await size(card.locator('h2'))), 'the number of open items does not stand out');
    const backup = page.getByRole('link', { name: 'Download backup' });
    assert.equal(await backup.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: path.join(outDir, 'projects-clear.png') });

    const all = await (await fetch(`${base}/api/projects`)).json();
    for (const [list, text] of [[[], /Create one with .New project./], [[{ ...all[0], archived: true }], /Tick .Show archived./]]) {
      await page.route('**/api/projects', (route) => route.fulfill({ json: list }));
      await page.reload();
      await page.locator('.empty', { hasText: text }).waitFor({ timeout: 3000 });
      await page.unroute('**/api/projects');
    }
    await page.getByText('Show archived (1)').click();
    await card.waitFor({ timeout: 3000 });

    await visit(['search', '#/search', '.empty']);
    await page.locator('.empty', { hasText: 'search box at the top' }).waitFor({ timeout: 3000 });
    await visit(['nothing', '#/search?q=nothinghasthisname', '[role="status"]']);
    await page.getByText('Try fewer words or another filter.').waitFor({ timeout: 3000 });
  });

  await step('Epics, Priority map and Health say what to do next, without repeating', async () => {
    await page.setViewportSize({ width: 1366, height: 900 });
    const p = await api('POST', '/projects', { name: 'Clear pages', key: 'CLE' });
    const empty = async (name, text) => {
      await visit([name, `#/p/${p.id}/${name}`, '.empty']);
      await page.locator('.empty', { hasText: text }).waitFor({ timeout: 3000 });
    };
    await empty('epics', 'Create one with “New epic”');
    await empty('map', 'Add items on the Backlog page');
    await empty('health', 'Add items on the Backlog page');

    const add = (more) => api('POST', `/projects/${p.id}/items`, { title: 'Pay the invoice', type: 'task', ...more });
    await add({ moscow: 'should', effort: 2 });
    await empty('health', 'All 1 open items are in good shape. Start with');
    const story = await add({ type: 'story' });
    await visit(['health', `#/p/${p.id}/health`, 'section.card']);
    const row = (heading) => page.locator('section.card', { has: page.locator('h2', { hasText: heading }) }).locator('li').first();
    for (const heading of ['No priority', 'No size', 'No acceptance criteria', 'Not in an epic']) assert.equal(await row(heading).locator(':scope > .muted').count(), 0, `${heading} is repeated`);
    assert.equal(await row('Possible duplicate').locator(':scope > .muted').innerText(), `Title is similar to #${story.number}`);
  });

  await step('Settings links go to their sections', async () => {
    await page.setViewportSize({ width: 1366, height: 700 });
    await visit(['settings', `#/p/${id}/settings`, '.section-links']);
    const names = await page.locator('.section-links button').allInnerTexts();
    assert.deepEqual(names, ['Project details', 'Workflow', 'Labels', 'Import and export', 'Backup', 'Webhook']);
    assert.deepEqual(await page.locator('.settings-section h2').allInnerTexts(), names);
    const address = page.url();
    for (const name of names) {
      await page.getByRole('button', { name, exact: true }).first().focus();
      await page.keyboard.press('Enter');
      const target = await page.evaluate(() => ({ name: document.activeElement.getAttribute('aria-label'), top: document.activeElement.getBoundingClientRect().top }));
      assert.equal(target.name, name);
      assert(target.top >= 0 && target.top < 700, `${name} is at ${target.top} px`);
      assert.equal(page.url(), address);
    }
    // The next Tab goes into the section.
    await page.keyboard.press('Tab');
    assert(await page.evaluate(() => !!document.activeElement.closest('[id="settings-Webhook"]')), 'Tab leaves the section');
  });

  await step('status names in Settings can be read and edited on a phone', async () => {
    const p = await api('POST', '/projects', { name: 'Statuses', key: 'STA' });
    const long = 'Waiting for the customer reply';
    assert.equal(long.length, 30);
    await page.setViewportSize({ width: 390, height: 844 });
    await visit(['statuses', `#/p/${p.id}/settings`, '.section-links']);
    const name = page.getByLabel(/^Name of /).first();
    await name.fill(long);
    await name.press('Enter');
    const renamed = page.getByLabel(`Name of ${long}`);
    await renamed.waitFor({ timeout: 3000 });
    const narrow = await page.getByLabel(/^Name of /).evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth || el.clientWidth < 200).map((el) => `${el.value}: ${el.clientWidth} px`));
    assert.deepEqual(narrow, []);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    assert(wide <= 390, `content is ${wide} px wide`);
    await page.getByLabel(`Category of ${long}`).selectOption('in_progress');
    const names = () => page.getByLabel(/^Name of /).evaluateAll((all) => all.map((el) => el.value));
    const [first, second] = await names();
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: `Reorder ${first}` }).focus();
    for (const key of ['Space', 'ArrowDown', 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
    }
    await page.waitForLoadState('networkidle');
    assert.deepEqual((await names()).slice(0, 2), [second, first]);
    await page.screenshot({ path: path.join(outDir, 'statuses-phone.png') });
    const { statuses: saved } = await (await fetch(`${base}/api/projects/${p.id}/board`)).json();
    assert.equal(saved.find((s) => s.name === long).category, 'in_progress');
  });
}
