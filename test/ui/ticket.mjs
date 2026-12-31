// The item dialog. Every step makes its own item, so any step can run alone.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { drag } from './harness.mjs';

export async function ticket({ page, base, step }) {
  const modal = page.locator('.modal');
  const saved = page.getByRole('status').filter({ hasText: /^Saved$/ });
  // Keeps Playwright ready for file pickers. It otherwise switches that on for each one, and now and then misses a quick one.
  page.on('filechooser', () => {});
  const patches = [];
  page.on('request', (r) => r.method() === 'PATCH' && patches.push(r.postDataJSON()));

  const api = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
      body: body && JSON.stringify(body),
    });
    assert(res.ok, `${method} ${path}: ${res.status}`);
    return res.json();
  };
  const project = await api('POST', '/projects', { name: 'Tickets', key: 'TIC' });

  const make = (more) => api('POST', `/projects/${project.id}/items`, { description: 'Old text', ...more });
  async function open(title, more) {
    const { id } = await make({ title, ...more });
    return show(id);
  }
  async function show(id) {
    // Through another page first: the board only loads new items when the project opens.
    await page.goto(`${base}/#/`);
    await page.locator('a.card').first().waitFor();
    await page.goto(`${base}/#/p/${project.id}/backlog/${id}`);
    await modal.waitFor();
    patches.length = 0;
    return () => api('GET', `/items/${id}`);
  }
  const closeTicket = async () => {
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
  };

  const fact = (name) => modal.getByRole('button', { name: new RegExp(`^${name}: `) });
  const pick = async (name, option) => {
    await fact(name).click();
    await modal.getByRole('menuitemradio', { name: new RegExp(`^${option}\\b`) }).click();
  };

  await step('a picked value is saved at once, alone', async () => {
    const item = await open('Pick');
    await modal.getByLabel('Status').selectOption({ label: 'In progress' });
    await saved.waitFor({ timeout: 3000 });
    const { statusId } = await item();
    assert.deepEqual(patches, [{ statusId }]);
    await pick('Priority', 'Must');
    await pick('Priority', 'Should');
    await closeTicket();
    assert.deepEqual(patches.slice(1), [{ moscow: 'must' }, { moscow: 'should' }]);
    const after = await item();
    assert.deepEqual([after.category, after.moscow, after.description], ['in_progress', 'should', 'Old text']);
  });

  await step('text is saved on leaving the field; Escape undoes it', async () => {
    const item = await open('Before');
    const title = modal.getByLabel('Title');
    await title.fill('After');
    assert.equal(patches.length, 0, 'saved while still typing');
    await title.press('Tab');
    await saved.waitFor({ timeout: 3000 });
    assert.deepEqual(patches, [{ title: 'After' }]);
    const text = modal.getByLabel('Description');
    await text.fill('Never mind');
    await text.press('Escape');
    assert.equal(await text.inputValue(), 'Old text');
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    const after = await item();
    assert.deepEqual([after.title, after.description, patches.length], ['After', 'Old text', 1]);
  });

  await step('closing saves the text being edited', async () => {
    const item = await open('Close');
    await modal.getByLabel('Acceptance criteria').fill('It works');
    // A press beside the dialog reaches the close handler before the field loses focus.
    await page.mouse.click(5, 400);
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    assert.equal((await item()).acceptanceCriteria, 'It works');
    assert.deepEqual(patches, [{ acceptanceCriteria: 'It works' }]);

    const labelled = await open('Close with a label');
    await modal.getByLabel('Labels').last().fill('half typed');
    await page.mouse.click(5, 400);
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    assert.equal((await labelled()).labelIds.length, 1);
    assert.deepEqual(patches, [{ labels: ['half typed'] }]);
  });

  await step(
    'a failed save keeps the ticket open and the text',
    async () => {
      const item = await open('Fail');
      const fail = (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'Disk is full' } }) : route.continue());
      await page.route('**/api/items/*', fail);
      await modal.getByLabel('Status').selectOption({ label: 'Done' });
      const alert = page.getByRole('alert').filter({ hasText: 'Disk is full' });
      await alert.waitFor({ timeout: 3000 });
      await page.waitForFunction(() => document.querySelector('.modal select:has(option:checked)') && [...document.querySelectorAll('.modal option:checked')].some((o) => o.text === 'Backlog'));
      await modal.getByLabel('Description').fill('Precious text');
      await modal.getByRole('button', { name: 'Close' }).click();
      await page.waitForTimeout(600);
      assert.equal(await modal.getByLabel('Description').inputValue(), 'Precious text');
      await page.unroute('**/api/items/*', fail);
      await closeTicket();
      const after = await item();
      assert.deepEqual([after.description, after.category], ['Precious text', 'todo']);
    },
    { expectErrors: true },
  );

  await step('an empty title is refused', async () => {
    const item = await open('Keep me');
    const title = modal.getByLabel('Title');
    await title.fill('   ');
    await title.press('Tab');
    await page.getByRole('status').filter({ hasText: 'needs a title' }).waitFor({ timeout: 3000 });
    assert.equal(await title.inputValue(), 'Keep me');
    await closeTicket();
    assert.deepEqual([(await item()).title, patches.length], ['Keep me', 0]);
  });

  await step('every fact shows its value, and Not set when empty', async () => {
    const epic = await api('POST', `/projects/${project.id}/epics`, { title: 'Checkout' });
    const release = await api('POST', `/projects/${project.id}/releases`, { name: 'Sprint 1' });
    const item = await open('Facts');
    for (const name of ['Priority', 'Urgency', 'Size']) assert.equal(await fact(name).innerText(), 'Not set', name);
    for (const name of ['Release', 'Epic']) assert.equal(await modal.getByLabel(name).locator('option:checked').innerText(), 'Not set', name);
    for (const name of ['Assignee', 'Finished when']) assert.equal(await modal.getByLabel(name).getAttribute('placeholder'), 'Not set', name);
    await pick('Priority', 'Could');
    await pick('Urgency', 'Soon');
    await pick('Size', 'L');
    await modal.getByLabel('Release').selectOption({ label: 'Sprint 1' });
    await modal.getByLabel('Epic').selectOption({ label: 'Checkout' });
    await modal.getByLabel('Type').selectOption({ label: 'Bug' });
    await modal.getByLabel('Assignee').fill('Sam Lee');
    await modal.getByLabel('Due date').fill('2030-01-15');
    await closeTicket();
    const { moscow, urgency, effort, releaseId, epicId, type, assigneeName, dueDate } = await item();
    assert.deepEqual([moscow, urgency, effort, releaseId, epicId, type, assigneeName, dueDate], ['could', 'soon', 5, release.id, epic.id, 'bug', 'Sam Lee', '2030-01-15']);
  });

  await step('menus work by keyboard, and Escape closes only the menu', async () => {
    const item = await open('Keys');
    await fact('Priority').focus();
    await page.keyboard.press('Enter');
    const menu = modal.getByRole('menu', { name: 'Priority' });
    await menu.getByText('The release fails without it').waitFor({ timeout: 3000 }).catch(() => assert.fail('options are not explained'));
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached', timeout: 3000 });
    assert(await modal.isVisible(), 'Escape closed the ticket');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await saved.waitFor({ timeout: 3000 });
    assert.equal((await item()).moscow, 'should');
    assert(await fact('Priority').evaluate((b) => b === document.activeElement), 'focus did not return to the fact');
    await pick('Priority', 'Not set');
    await closeTicket();
    assert.equal((await item()).moscow, null);
  });

  await step('delete is under More and asks first', async () => {
    const item = await open('Delete me');
    const remove = async (answer) => {
      page.once('dialog', (d) => (answer ? d.accept() : d.dismiss()));
      await modal.getByRole('button', { name: 'More actions' }).click();
      await modal.getByRole('menuitem', { name: 'Delete' }).click();
    };
    await remove(false);
    assert.equal((await item()).title, 'Delete me');
    await remove(true);
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await assert.rejects(item, /404/);
  });

  await step('on a phone the facts sit under the title and nothing runs off the side', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    try {
      await open('A long ticket title that has to wrap onto a second line');
      const top = async (locator) => (await locator.boundingBox()).y;
      const order = [await top(modal.getByLabel('Title')), await top(modal.getByLabel('Status')), await top(modal.getByLabel('Description'))];
      assert.deepEqual(order, [...order].sort((a, b) => a - b));
      for (const name of ['Priority', 'Urgency', 'Size']) {
        await fact(name).click();
        const box = await modal.getByRole('menu').boundingBox();
        assert(box.x >= 0 && box.x + box.width <= 390, `${name} menu runs off the screen`);
        await page.keyboard.press('Escape');
      }
      const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('.overlay').scrollWidth));
      assert(wide <= 390, `content is ${wide} wide`);
    } finally {
      await page.setViewportSize({ width: 1400, height: 900 });
    }
  });

  await step('comments and history unfold below the work', async () => {
    await open('Talk');
    const link = modal.getByRole('button', { name: /history$/i });
    assert.equal(await link.innerText(), 'History');
    await modal.getByLabel('Comment', { exact: true }).fill('First!');
    await modal.getByRole('button', { name: 'Add comment' }).click();
    const rows = modal.locator('.activity li');
    await rows.filter({ hasText: 'First!' }).waitFor({ timeout: 3000 });
    assert.equal(await link.innerText(), '1 comment and history');
    assert.equal(await modal.getByLabel('Comment', { exact: true }).inputValue(), '');
    const text = await modal.getByLabel('Description').boundingBox();
    const list = await modal.locator('.activity').boundingBox();
    const box = await modal.getByLabel('Comment', { exact: true }).boundingBox();
    assert(text.y < list.y && list.y < box.y, 'not in the order description, comments, comment box');
    await modal.getByLabel('Status').selectOption({ label: 'In progress' });
    await rows.filter({ hasText: 'changed status' }).waitFor({ timeout: 3000 });
    page.once('dialog', (d) => d.accept());
    await rows.filter({ hasText: 'First!' }).getByRole('button', { name: 'Delete' }).click();
    await rows.filter({ hasText: 'First!' }).waitFor({ state: 'detached', timeout: 3000 });
    await link.click();
    await modal.locator('.activity').waitFor({ state: 'detached', timeout: 3000 });
    await closeTicket();
  });

  await step('a half-written comment is not thrown away without asking', async () => {
    const item = await open('Unsent');
    const box = modal.getByLabel('Comment', { exact: true });
    await box.fill('Half a thou');
    const questions = [];
    const answer = (accept) => page.once('dialog', (d) => (questions.push(d.message()), accept ? d.accept() : d.dismiss()));
    answer(false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.equal(await box.inputValue(), 'Half a thou');
    answer(true);
    await closeTicket();
    assert.deepEqual(questions, Array(2).fill('Discard the comment you are writing?'));
    assert.equal((await item()).commentCount, 0);
  });

  const tasks = modal.getByRole('region', { name: 'Tasks' });
  const heading = (key) => modal.getByRole('heading', { name: key, exact: true }).waitFor({ timeout: 3000 });

  await step('a story lists its tasks, adds new ones and takes them out', async () => {
    const epic = await api('POST', `/projects/${project.id}/epics`, { title: 'Plans' });
    const item = await open('Big story', { type: 'story', epicId: epic.id });
    await tasks.getByText('No tasks yet').waitFor({ timeout: 3000 });
    const box = tasks.getByLabel('Add a task');
    for (const title of ['First part', 'Second part']) {
      await box.fill(title);
      await box.press('Enter');
      await tasks.getByRole('button', { name: title }).waitFor({ timeout: 3000 });
      assert.equal(await box.inputValue(), '');
    }
    await tasks.getByText('0 of 2 done').waitFor({ timeout: 3000 });
    const { id: storyId } = await item();
    const mine = (await api('GET', `/projects/${project.id}/items?limit=200`)).items.filter((i) => i.storyId === storyId);
    assert.deepEqual(mine.map((i) => [i.type, i.epicId]), [['task', epic.id], ['task', epic.id]]);
    await tasks.locator('li', { hasText: 'Second part' }).getByRole('button', { name: /^Take .* out/ }).click();
    await tasks.getByText('0 of 1 done').waitFor({ timeout: 3000 });
    assert.equal((await api('GET', `/items/${mine[1].id}`)).title, 'Second part');
    await box.fill('Half');
    page.once('dialog', (d) => d.dismiss());
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.equal(await box.inputValue(), 'Half', 'a half-written task was thrown away');
    await box.fill('');
    await closeTicket();
  });

  await step('the status of a story follows its tasks and cannot be set by hand', async () => {
    const story = await make({ title: 'Followed story', type: 'story' });
    const task = await make({ title: 'Only part', storyId: story.id });
    await show(story.id);
    for (const name of ['Status', 'Type']) assert(await modal.getByLabel(name, { exact: false }).first().isDisabled(), `${name} can be changed`);
    await modal.getByText('Follows its tasks').waitFor({ timeout: 3000 });
    // By keyboard to the task and back.
    await tasks.getByRole('button', { name: /Only part/ }).focus();
    await page.keyboard.press('Enter');
    await heading(`TIC-${task.number}`);
    await modal.getByLabel('Status').selectOption({ label: 'Done' });
    await saved.waitFor({ timeout: 3000 });
    await modal.getByRole('button', { name: /^Part of/ }).click();
    await heading(`TIC-${story.number}`);
    await tasks.getByText('1 of 1 done').waitFor({ timeout: 3000 });
    assert.equal(await modal.getByLabel('Status').locator('option:checked').innerText(), 'Done');
    await closeTicket();
    const row = (title) => page.locator('ol.rows li', { hasText: title });
    await page.getByLabel('Show done').check();
    await page.getByRole('button', { name: 'Tasks of Followed story: 1 of 1 done' }).click();
    await row('Only part').last().getByLabel('Status').waitFor({ timeout: 3000 });
    await row('Followed story').locator('> .row span.chip', { hasText: /^Done$/ }).waitFor({ timeout: 3000 });
    assert.equal(await row('Followed story').locator('> .row select').count(), 0, 'the backlog list offers a status');
    await page.getByLabel('Show done').uncheck();
  });

  await step('a task can move to another story, and becoming a story takes it out', async () => {
    const story = await make({ title: 'Home story', type: 'story' });
    const item = await open('Wanderer', { type: 'task' });
    const home = modal.locator('.fact', { has: page.locator('span', { hasText: /^Story$/ }) }).locator('select');
    assert.equal(await home.locator('option:checked').innerText(), 'Not set');
    await home.selectOption(String(story.id));
    await modal.getByRole('button', { name: /^Part of .*Home story/ }).waitFor({ timeout: 3000 });
    assert.equal((await item()).storyId, story.id);
    await modal.getByLabel('Type').selectOption({ label: 'Story' });
    await tasks.waitFor({ timeout: 3000 });
    await closeTicket();
    const after = await item();
    assert.deepEqual([after.type, after.storyId], ['story', null]);
  });

  await step('a story with tasks fits a phone', async () => {
    const story = await make({ title: 'Phone story', type: 'story' });
    await make({ title: 'A long task title that has to wrap onto a second line on a narrow phone', storyId: story.id });
    await page.setViewportSize({ width: 390, height: 800 });
    try {
      await show(story.id);
      await tasks.getByLabel('Add a task').fill('One more');
      const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('.overlay').scrollWidth));
      assert(wide <= 390, `content is ${wide} wide`);
      await tasks.getByRole('button', { name: 'Add', exact: true }).click();
      await tasks.getByText('0 of 2 done').waitFor({ timeout: 3000 });
      await closeTicket();
    } finally {
      await page.setViewportSize({ width: 1400, height: 900 });
    }
  });

  // The board steps each get their own project, with a story whose tasks are in two columns.
  async function storyBoard(name, key, withEpic = true) {
    const { id } = await api('POST', '/projects', { name, key });
    const add = (body) => api('POST', `/projects/${id}/items`, body);
    const epic = withEpic ? await api('POST', `/projects/${id}/epics`, { title: 'Travel' }) : null;
    const done = (await api('GET', `/projects/${id}/statuses`)).find((s) => s.category === 'done');
    const story = await add({ title: 'Plan a trip', type: 'story', epicId: epic?.id ?? null });
    await add({ title: 'Book hotel', type: 'task', storyId: story.id, statusId: done.id });
    const task = await add({ title: 'Pack bags', type: 'task', storyId: story.id });
    await add({ title: 'Empty idea', type: 'story' });
    await add({ title: 'Loose bug', type: 'bug' });
    const showBoard = async () => {
      await page.goto(`${base}/#/`);
      await page.locator('a.card').first().waitFor();
      await page.goto(`${base}/#/p/${id}/board`);
      await page.locator('.card-item').first().waitFor();
      patches.length = 0;
    };
    await showBoard();
    return { id, epic, story, task, showBoard };
  }
  const column = (name) => page.locator(`.lane-cell[aria-label^="${name}, "]`);
  const cell = (name) => page.locator(`.lane-cell[aria-label="${name}"]`);
  const card = (title) => page.locator('.card-item', { has: page.locator('.card-title', { hasText: title }) });
  const bar = (epic) => page.locator('.epic-bar', { hasText: epic });
  const foldedRow = (title) => page.locator('.folded-row', { hasText: title });
  const openDone = (row) => cell(`Done, ${row}`).getByRole('button', { name: / finished$/ }).click();
  const cardTitles = async (within) => (await within.locator('.card-title').allInnerTexts()).sort().join();
  const configure = async (change) => {
    await page.getByRole('button', { name: 'Configure board' }).click();
    await change();
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
  };

  await step('the board shows stories in their own column, with progress', async () => {
    await storyBoard('Story column', 'SCA');
    assert.equal(await page.locator('.kanban-column header span:first-child').first().innerText(), 'Stories');
    assert.equal(await cardTitles(column('Stories')), 'Empty idea,Plan a trip');
    assert.equal(await cardTitles(column('Backlog')), 'Loose bug,Pack bags');
    await openDone('Travel, Plan a trip');
    assert.equal(await cardTitles(column('Done')), 'Book hotel');
    await card('Plan a trip').getByText('1 of 2 done').waitFor({ timeout: 3000 });
    await card('Empty idea').getByText('No tasks yet').waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: /Pack bags, Backlog, unassigned, part of Plan a trip/ }).waitFor({ timeout: 3000 });
    await card('Empty idea').getByText('Backlog', { exact: true }).waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: /Plan a trip, In progress, unassigned, 1 of 2 done/ }).focus();
    await page.keyboard.press('Enter');
    await tasks.getByText('1 of 2 done').waitFor({ timeout: 3000 });
    await closeTicket();
  });

  await step('a story cannot be dragged, and its progress follows a dragged task', async () => {
    await storyBoard('Story drag', 'SCB');
    await drag(page, card('Empty idea'), cell('Done, No epic, Empty idea').locator('ol'));
    if (await modal.count()) await closeTicket();
    await card('Empty idea').getByRole('button').focus();
    for (const key of ['Space', 'ArrowRight', 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
    }
    if (await modal.count()) await closeTicket(); // Space opens the story, as on any button
    assert.equal(patches.length, 0, 'dragging a story saved something');
    assert.equal(await cardTitles(column('Stories')), 'Empty idea,Plan a trip');
    await drag(page, card('Pack bags'), cell('Done, Travel, Plan a trip'));
    await bar('Travel').getByText('2 of 2 tasks done').waitFor({ timeout: 3000 });
  });

  await step('stories follow search, filters, lanes, clear done and sprints', async () => {
    const { id, story, task, showBoard } = await storyBoard('Story filters', 'SCC');
    const all = page.locator('.kanban');
    await page.getByLabel('Search cards').fill('trip');
    assert.equal(await cardTitles(all), 'Plan a trip');
    await page.getByLabel('Search cards').fill('');
    await page.getByRole('button', { name: 'Only bugs' }).click();
    assert.equal(await cardTitles(all), 'Loose bug');
    await page.getByRole('button', { name: 'Only bugs' }).click();
    await configure(() => modal.getByLabel('Type: Story').check());
    assert.equal(await cardTitles(all), 'Empty idea,Plan a trip');
    await configure(() => modal.getByLabel('Type: Story').uncheck());
    assert.equal(await cardTitles(page.locator('.lane-cell[aria-label="Stories, Travel, Plan a trip"]')), 'Plan a trip');
    assert.equal(await cardTitles(page.locator('.lane-cell[aria-label="Stories, No epic, Empty idea"]')), 'Empty idea');

    // Clear done takes a finished story along with its tasks.
    await drag(page, card('Pack bags'), cell('Done, Travel, Plan a trip'));
    await bar('Travel').getByText('2 of 2 tasks done').waitFor({ timeout: 3000 });
    let message = '';
    page.once('dialog', (d) => {
      message = d.message();
      d.accept();
    });
    await page.getByRole('button', { name: 'Clear done' }).click();
    await bar('Travel').waitFor({ state: 'detached', timeout: 3000 });
    assert.match(message, /^Hide 3 done items/);
    assert.equal(await cardTitles(all), 'Empty idea,Loose bug');

    // Only one of its tasks is in the sprint, but the story still shows, with all its tasks counted.
    const release = await api('POST', `/projects/${id}/releases`, { name: 'Week 1', status: 'active' });
    await api('PATCH', `/items/${task.id}`, { releaseId: release.id });
    assert.equal((await api('GET', `/items/${story.id}`)).releaseId, null);
    await showBoard();
    await page.getByRole('button', { name: 'New board' }).click();
    await modal.getByLabel('Name').fill('Sprints');
    await modal.getByLabel(/^Scrum/).check();
    await modal.getByRole('button', { name: 'Create' }).click();
    await page.locator('.sprint-bar').waitFor({ timeout: 3000 });
    await bar('Travel').click();
    await foldedRow('Plan a trip').click();
    await openDone('Travel, Plan a trip');
    assert.equal(await cardTitles(all), 'Pack bags,Plan a trip');
    await card('Plan a trip').getByText('2 of 2 done').waitFor({ timeout: 3000 });
  });

  await step('points of a story with tasks are counted once', async () => {
    const { id, story, task } = await storyBoard('Story points', 'SCD');
    const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const release = await api('POST', `/projects/${id}/releases`, { name: 'Week 1', status: 'active', capacity: 8, startDate: day(-1), endDate: day(3) });
    await api('PATCH', `/items/${story.id}`, { releaseId: release.id, effort: 8, moscow: 'must' });
    await api('PATCH', `/items/${task.id}`, { releaseId: release.id, effort: 3, moscow: 'must' });
    const loose = await api('POST', `/projects/${id}/items`, { title: 'Whole story', type: 'story', effort: 1, releaseId: release.id });
    const tab = (name) => page.locator('.sidebar a', { hasText: name }).click();
    await page.reload();
    await tab('Plan');
    const plan = page.locator('section.column', { has: page.locator('h2', { hasText: 'Week 1' }) });
    await plan.getByText('4 pt of 8 capacity', { exact: true }).waitFor({ timeout: 3000 });
    await plan.getByText('Must 3 pt', { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await plan.getByText('Must-haves take').count(), 0);
    await plan.getByRole('button', { name: 'Burndown' }).click();
    await modal.getByRole('img', { name: /^4 of \d+ points remaining/ }).waitFor({ timeout: 3000 });
    await closeTicket();
    await tab('Epics');
    await page.getByText('0 of 0 pt').waitFor({ timeout: 3000 });
    await tab('Board');
    await page.getByRole('button', { name: 'New board' }).click();
    await modal.getByLabel('Name').fill('Sprints');
    await modal.getByLabel(/^Scrum/).check();
    await modal.getByRole('button', { name: 'Create' }).click();
    await page.locator('.sprint-bar').getByText('0 / 4 points done').waitFor({ timeout: 3000 });
    await card('Plan a trip').click();
    await modal.getByText('Its tasks carry the points').waitFor({ timeout: 3000 });
    await closeTicket();
    assert.equal((await api('GET', `/items/${loose.id}`)).effort, 1);
  });

  await step(
    'files are added, downloaded and deleted, and a failure says why',
    async () => {
      const item = await open('With files');
      const { id } = await item();
      const files = modal.getByRole('region', { name: 'Files' });
      // Not every alert: earlier steps fake an answer, after which the app also shows its banner about an older server.
      const alert = page.locator('.toast');
      const add = files.getByRole('button', { name: 'Add files' });
      const file = (name, content) => ({ name, mimeType: 'text/html', buffer: Buffer.from(content) });
      const pick = async (...picked) => {
        // By keyboard, through the button.
        await add.focus();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
        await chooser.setFiles(picked);
      };
      const names = () => files.getByRole('link').allInnerTexts();

      await pick(file('Café plan.html', '<h1>Plan</h1>'), file('notes.txt', 'x'.repeat(2048)));
      await files.getByRole('link', { name: 'notes.txt' }).waitFor({ timeout: 3000 });
      assert.deepEqual(await names(), ['Café plan.html', 'notes.txt']);
      await files.getByText('2 KB').waitFor({ timeout: 3000 });
      assert.ok(await add.evaluate((b) => b === document.activeElement), 'the focus is lost after adding');

      const link = files.getByRole('link', { name: 'Café plan.html' });
      await link.focus();
      const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
      assert.equal(download.suggestedFilename(), 'Café plan.html');
      assert.equal(await fs.readFile(await download.path(), 'utf8'), '<h1>Plan</h1>');

      // The good one of two is kept.
      await pick(file('large.bin', Buffer.alloc(10 * 1024 * 1024 + 1)), file('small.txt', 'ok'));
      await alert.getByText('large.bin was not added. This is too large. The limit is 10 MB.').waitFor({ timeout: 5000 });
      await files.getByRole('link', { name: 'small.txt' }).waitFor({ timeout: 3000 });
      await alert.getByRole('button', { name: 'Dismiss' }).click();

      const url = '**/attachments?name=*';
      await page.route(url, (route) => route.abort());
      await pick(file('offline.txt', 'x'));
      await alert.getByText('offline.txt was not added. It could not be read or sent.').waitFor({ timeout: 3000 });
      await page.unroute(url);
      await pick(file('offline.txt', 'x'));
      await files.getByRole('link', { name: 'offline.txt' }).waitFor({ timeout: 3000 });
      await alert.waitFor({ state: 'detached', timeout: 3000 });

      page.once('dialog', (d) => d.accept());
      await files.getByRole('button', { name: 'Delete notes.txt' }).press('Enter');
      await files.getByRole('link', { name: 'notes.txt' }).waitFor({ state: 'detached', timeout: 3000 });
      assert.ok(await add.evaluate((b) => b === document.activeElement), 'the focus is lost after deleting');
      const left = await api('GET', `/projects/${project.id}/items/${id}/attachments`);
      assert.deepEqual(left.map((f) => f.name), ['Café plan.html', 'small.txt', 'offline.txt']);
    },
    { expectErrors: true },
  );

  await step(
    'a webhook is set up in Settings, and its deliveries show what happened',
    async () => {
      const hooked = await api('POST', '/projects', { name: 'Hooked', key: 'HOO' });
      let status = 204;
      const receiver = http.createServer((req, res) => req.resume().on('end', () => res.writeHead(status).end()));
      await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
      try {
        // Slow, because settings that arrive late must not replace what was typed.
        await page.route('**/webhook', async (route) => {
          if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 700));
          await route.continue();
        });
        await page.goto(`${base}/#/p/${hooked.id}/settings`);
        const card = page.getByRole('region', { name: 'Webhook' });
        const address = card.getByLabel('Address');
        await address.fill('ftp://example.com');
        await address.press('Enter');
        await card.getByRole('alert').getByText('starts with http:// or https://').waitFor({ timeout: 3000 });
        await address.fill(`http://127.0.0.1:${receiver.address().port}/hook`);
        await address.press('Enter');
        await card.getByText('Nothing sent yet.').waitFor({ timeout: 3000 });
        assert.match(await card.getByLabel('Signing secret').inputValue(), /^whsec_/);

        const shows = async (row) => {
          for (let i = 0; i < 20 && !(await card.getByRole('row', { name: row }).count()); i++) {
            await page.waitForTimeout(250);
            await card.getByRole('button', { name: 'Refresh' }).click();
          }
          assert(await card.getByRole('row', { name: row }).count(), `no row ${row}: ${await card.innerText()}`);
        };
        await api('POST', `/projects/${hooked.id}/items`, { title: 'Works' });
        await shows(/Item created HOO-1 .*Sent/);
        status = 500;
        await api('POST', `/projects/${hooked.id}/releases`, { name: 'S'.repeat(100), status: 'active' });
        await shows(/Sprint started S+ .*HTTP 500.*Trying again/);

        await page.setViewportSize({ width: 390, height: 800 });
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        assert(wide <= 390, `content is ${wide} wide`);
        await page.setViewportSize({ width: 1400, height: 900 });

        page.once('dialog', (d) => d.accept());
        await card.getByRole('button', { name: 'Remove' }).click();
        await card.getByLabel('Signing secret').waitFor({ state: 'detached', timeout: 3000 });
        assert.equal(await address.inputValue(), '');
      } finally {
        await page.unroute('**/webhook');
        await page.setViewportSize({ width: 1400, height: 900 });
        receiver.closeAllConnections();
        receiver.close();
      }
    },
    { expectErrors: true },
  );

  await step('files fit a phone', async () => {
    const item = await open('Phone files');
    const { id } = await item();
    const files = modal.getByRole('region', { name: 'Files' });
    await page.setViewportSize({ width: 390, height: 800 });
    try {
      const name = `${'a-very-long-file-name-without-spaces-'.repeat(4)}.pdf`;
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), files.getByRole('button', { name: 'Add files' }).click()]);
      await chooser.setFiles([{ name, mimeType: 'application/pdf', buffer: Buffer.alloc(1536 * 1024) }]);
      await files.getByText('1.5 MB').waitFor({ timeout: 3000 });
      for (const part of [files.getByRole('link'), files.getByText('1.5 MB'), files.getByRole('button', { name: /^Delete/ })]) {
        const box = await part.boundingBox();
        assert(box.x >= 0 && box.x + box.width <= 390, `it runs off the screen: ${JSON.stringify(box)}`);
      }
      const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('.overlay').scrollWidth));
      assert(wide <= 390, `content is ${wide} wide`);
      await files.scrollIntoViewIfNeeded();
    } finally {
      await page.setViewportSize({ width: 1400, height: 900 });
    }
  });

  await step('a new item in the backlog starts as a task', async () => {
    const { id } = await api('POST', '/projects', { name: 'Quick add', key: 'SCE' });
    await page.goto(`${base}/#/p/${id}/backlog`);
    await page.getByPlaceholder('Add an item and press Enter').fill('Quick one');
    await page.keyboard.press('Enter');
    await page.locator('ol.rows li', { hasText: 'Quick one' }).waitFor({ timeout: 3000 });
    const { items } = await api('GET', `/projects/${id}/items`);
    assert.deepEqual(items.map((i) => [i.title, i.type]), [['Quick one', 'task']]);
  });

  const laneNames = async () => page.locator('section.lane').evaluateAll((ls) => ls.map((l) => l.getAttribute('aria-label')).join());

  await step('each story has its own row with its tasks', async () => {
    const { task, showBoard } = await storyBoard('Story rows', 'SCF', false);
    assert.equal(await laneNames(), 'Lane Plan a trip,Lane Empty idea,Lane Tasks without a story');
    assert.equal(await cardTitles(cell('Stories, Plan a trip')), 'Plan a trip');
    assert.equal(await cardTitles(cell('Backlog, Plan a trip')), 'Pack bags');
    await openDone('Plan a trip');
    assert.equal(await cardTitles(cell('Done, Plan a trip')), 'Book hotel');
    assert.equal(await cardTitles(cell('Backlog, Tasks without a story')), 'Loose bug');

    // Searching for a task keeps its story, so the row has a name.
    await page.getByLabel('Search cards').fill('pack');
    assert.equal(await cardTitles(page.locator('.kanban')), 'Pack bags,Plan a trip');
    await page.getByLabel('Search cards').fill('');

    // Into another story and another column at once, then out of any story.
    await drag(page, card('Pack bags'), cell('Ready to start, Empty idea').locator('ol'));
    await cell('Ready to start, Empty idea').locator('.card-item', { hasText: 'Pack bags' }).waitFor({ timeout: 3000 });
    await card('Empty idea').getByText('0 of 1 done').waitFor({ timeout: 3000 });
    await showBoard();
    assert.equal(await cardTitles(cell('Ready to start, Empty idea')), 'Pack bags');
    await drag(page, card('Pack bags'), cell('Ready to start, Tasks without a story').locator('ol'));
    await card('Empty idea').getByText('No tasks yet').waitFor({ timeout: 3000 });
    assert.equal((await api('GET', `/items/${task.id}`)).storyId, null);

    // By keyboard, one column to the right in the same row.
    await card('Pack bags').focus();
    for (const key of ['Space', 'ArrowRight', 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
    }
    await cell('In progress, Tasks without a story').locator('.card-item', { hasText: 'Pack bags' }).waitFor({ timeout: 3000 });

    // Scrolled all the way to Done, the story of each row is still in view, folded or not.
    await page.setViewportSize({ width: 900, height: 900 });
    const scrolled = await page.locator('.kanban').evaluate((k) => ((k.scrollLeft = k.scrollWidth), k.scrollLeft));
    assert.ok(scrolled > 200, `the board scrolled only ${scrolled}px`);
    const names = await Promise.all([page.locator('.kanban'), foldedRow('Plan a trip').locator('strong'), foldedRow('Plan a trip').locator('.blocks > span')].map((l) => l.boundingBox()));
    assert.ok(names[1].x >= names[0].x && names[1].x + names[1].width <= names[2].x, 'the folded name is hidden or overlaps the blocks');
    await foldedRow('Plan a trip').click();
    const [board, storyBox, doneBox] = await Promise.all([page.locator('.kanban'), card('Plan a trip'), card('Book hotel')].map((l) => l.boundingBox()));
    assert.ok(storyBox.x >= board.x && storyBox.x + storyBox.width <= doneBox.x, 'the story card is hidden or overlaps the Done column');

    await page.setViewportSize({ width: 390, height: 800 });
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.ok(width <= 390, `the page is ${width}px wide at 390px`);
  });

  await step('cards are coloured by column, show only what is set, and stay readable in dark mode', async () => {
    const { id, epic, task } = await storyBoard('Board look', 'SCH');
    const statuses = await api('GET', `/projects/${id}/statuses`);
    for (const [i, moscow] of ['must', 'should', 'could', 'wont'].entries())
      await api('POST', `/projects/${id}/items`, { title: `Full ${moscow}`, type: 'bug', moscow, effort: 3, labels: ['Frontend'], epicId: epic.id, statusId: statuses[i].id });
    await api('POST', `/items/${task.id}/dependencies`, { blockerId: (await api('GET', `/projects/${id}/items`)).items.find((i) => i.title === 'Full must').id }).catch(() => {});
    await page.reload();
    await card('Full must').waitFor({ timeout: 3000 });
    // Leaves a folded row and a folded "1 finished" for the contrast check.
    await openDone('Travel, Tasks without a story');
    await page.getByRole('button', { name: 'Fold Empty idea' }).click();
    assert.equal(await card('Loose bug').locator('.card-facts').innerText(), 'Bug');
    assert.deepEqual((await card('Full must').locator('.card-facts').innerText()).split(/\s+/), ['Bug', 'Must', 'M', 'Frontend']);

    // Text against the nearest solid background, 4.5 or more.
    const unreadable = () =>
      page.evaluate(() => {
        const rgb = (s) => s.match(/[\d.]+/g).map(Number);
        const light = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
        const solid = (el) => { const c = rgb(getComputedStyle(el).backgroundColor); return c[3] === 0 ? solid(el.parentElement) : c; };
        return [...document.querySelectorAll('.kanban *')]
          .filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && !el.closest('.avatar'))
          .map((el) => { const [a, b] = [light(rgb(getComputedStyle(el).color)), light(solid(el))]; return [el.className || el.tagName, el.textContent, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)]; })
          .filter(([, , ratio]) => ratio < 4.5).map(([c, t, r]) => `${c} "${t}" ${r.toFixed(2)}`);
      });
    const colours = () => page.locator('.lane').first().locator('.card-item:not(.story)').evaluateAll((cs) => new Set(cs.map((c) => getComputedStyle(c).backgroundColor)).size);
    try {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(200);
        await page.screenshot({ path: `test-results/ui/board-${colorScheme}.png` });
        const bad = await unreadable();
        assert.ok(!bad.length, `${colorScheme}: ${bad.join('; ')}`);
        assert.equal(await colours(), 4, `${colorScheme}: a colour per kind of column`);
      }
    } finally {
      await page.emulateMedia({ colorScheme: null });
    }
  });

  await step('long epic, story and task titles wrap inside their own space', async () => {
    const { id, epic, story, task, showBoard } = await storyBoard('Long titles', 'SCL');
    const long = (word) => `${word} with a title that goes on for much longer than one line, and a ${'very'.repeat(20)}longword`;
    await api('PATCH', `/epics/${epic.id}`, { title: long('Epic') });
    await api('PATCH', `/items/${story.id}`, { title: long('Story') });
    await api('PATCH', `/items/${task.id}`, { title: long('Task') });
    await api('POST', `/projects/${id}/items`, { title: long('Folded'), type: 'story', epicId: epic.id });
    await showBoard();
    await page.getByRole('button', { name: /^Fold Folded/ }).click();
    // No text may leave its card, or touch the text or ring next to it.
    const clashes = () =>
      page.evaluate(() => {
        const text = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
        const out = [];
        for (const box of document.querySelectorAll('.epic-bar, .folded-name, .card-main')) {
          const edge = box.getBoundingClientRect();
          const parts = [...box.children].map((el) => (el.tagName === 'svg' ? el.getBoundingClientRect() : text(el))).filter((r) => r.width);
          parts.forEach((r, i) => {
            if (r.right > edge.right + 1 || (i && r.left < parts[i - 1].right - 1)) out.push(`${box.className}: ${box.textContent.slice(0, 20)}`);
          });
        }
        return out;
      });
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const found = await clashes();
      await page.setViewportSize({ width: 1400, height: 900 });
      assert.ok(!found.length, `at ${width}px: ${found.join('; ')}`);
    }
  });

  await step('a story is added from the board, by keyboard, also into the sprint', async () => {
    const { id, epic, showBoard } = await storyBoard('Add story', 'SCI');
    await page.getByRole('button', { name: 'Add a story' }).focus();
    await page.keyboard.press('Enter');
    await modal.getByLabel('Title').waitFor({ timeout: 3000 });
    await modal.getByLabel('Epic').selectOption({ label: 'Travel' });
    await modal.getByLabel('Title').fill('Share the trip');
    await page.keyboard.press('Enter');
    await modal.getByLabel('Add a task').waitFor({ timeout: 3000 });
    await closeTicket();
    await cell('Stories, Travel, Share the trip').waitFor({ timeout: 3000 });

    const release = await api('POST', `/projects/${id}/releases`, { name: 'Week 1', status: 'active' });
    await showBoard();
    await page.getByRole('button', { name: 'New board' }).click();
    await modal.getByLabel('Name').fill('Sprints');
    await modal.getByLabel(/^Scrum/).check();
    await modal.getByRole('button', { name: 'Create' }).click();
    await page.locator('.sprint-bar').waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: 'Add a story' }).click();
    await modal.getByLabel('Title').fill('Sprint story');
    await page.keyboard.press('Enter');
    await modal.getByLabel('Add a task').waitFor({ timeout: 3000 });
    await closeTicket();
    await card('Sprint story').waitFor({ timeout: 3000 });
    const { items } = await api('GET', `/projects/${id}/items`);
    const made = (title) => items.find((i) => i.title === title);
    assert.deepEqual([made('Share the trip').type, made('Share the trip').epicId, made('Share the trip').releaseId], ['story', epic.id, null]);
    assert.equal(made('Sprint story').releaseId, release.id);
  });

  await step('finished work starts folded, choices are remembered, and search opens what it finds', async () => {
    const { id, epic, story, showBoard } = await storyBoard('Folding', 'SCJ');
    const done = (await api('GET', `/projects/${id}/statuses`)).find((s) => s.category === 'done');
    const old = await api('POST', `/projects/${id}/epics`, { title: 'Old times' });
    await api('POST', `/projects/${id}/items`, { title: 'Past trip', type: 'story', epicId: old.id, statusId: done.id });
    const ended = await api('POST', `/projects/${id}/items`, { title: 'Ended story', type: 'story', epicId: epic.id });
    await api('POST', `/projects/${id}/items`, { title: 'Ended task', type: 'task', storyId: ended.id, statusId: done.id });
    await showBoard();
    const expanded = (l) => l.getAttribute('aria-expanded');
    const doneButton = cell('Done, Travel, Plan a trip').getByRole('button');
    const blocks = (row) => foldedRow(row).locator('.blocks').evaluateAll((bs) => bs.map((b) => b.childElementCount).join());

    assert.equal(await expanded(bar('Old times')), 'false');
    assert.equal(await expanded(bar('Travel')), 'true');
    assert.equal(await blocks('Ended story'), '0,0,0,1');
    assert.equal(await doneButton.innerText(), '1 finished');
    assert.equal(await cardTitles(page.locator('.kanban')), 'Empty idea,Loose bug,Pack bags,Plan a trip');

    // By keyboard, and still so after a reload.
    await page.getByRole('button', { name: 'Fold Plan a trip' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await blocks('Plan a trip'), '1,0,0,1');
    await bar('Old times').focus();
    await page.keyboard.press('Space');
    await foldedRow('Past trip').getByText('Done', { exact: true }).waitFor({ timeout: 3000 });
    await showBoard();
    assert.equal(await expanded(bar('Old times')), 'true');
    assert.equal(await blocks('Plan a trip'), '1,0,0,1');

    // A search shows what it finds, wherever it is folded, and folds back afterwards.
    await page.getByLabel('Search cards').fill('hotel');
    await card('Book hotel').waitFor({ timeout: 3000 });
    await page.getByLabel('Search cards').fill('');
    await card('Book hotel').waitFor({ state: 'detached', timeout: 3000 });
    await foldedRow('Plan a trip').click();

    // An untouched story folds by itself when its last task is done.
    await api('PATCH', `/items/${(await api('GET', `/projects/${id}/items`)).items.find((i) => i.title === 'Pack bags').id}`, { statusId: done.id });
    await showBoard();
    assert.equal(await expanded(bar('Travel')), 'false', 'an epic folds with its last story');
    await bar('Travel').click();
    await foldedRow('Plan a trip').getByText('2 of 2 done').waitFor({ timeout: 3000 });
    assert.equal((await api('GET', `/items/${story.id}`)).category, 'done');
  });

  await step('holding a dragged task over a folded epic and row opens them', async () => {
    const { id, story } = await storyBoard('Hold to open', 'SCK');
    await page.getByRole('button', { name: 'Fold Plan a trip' }).click();
    await bar('Travel').click();
    const centre = async (l) => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const glide = async (l) => page.mouse.move(...(await centre(l)), { steps: 15 });

    // Passing over it is not enough, and letting go on it changes nothing.
    await page.mouse.move(...(await centre(card('Loose bug'))));
    await page.mouse.down();
    await glide(bar('Travel'));
    await page.mouse.up();
    await page.waitForTimeout(700);
    assert.equal(await bar('Travel').getAttribute('aria-expanded'), 'false');
    assert.equal(patches.length, 0, 'dropping on a folded epic saved something');

    await page.mouse.move(...(await centre(card('Loose bug'))));
    await page.mouse.down();
    await glide(bar('Travel'));
    await foldedRow('Plan a trip').waitFor({ timeout: 3000 });
    await glide(foldedRow('Plan a trip'));
    await cell('In progress, Travel, Plan a trip').waitFor({ timeout: 3000 });
    await glide(cell('In progress, Travel, Plan a trip'));
    await page.waitForTimeout(200);
    await page.mouse.up();
    await cell('In progress, Travel, Plan a trip').locator('.card-item', { hasText: 'Loose bug' }).waitFor({ timeout: 3000 });
    const bug = (await api('GET', `/projects/${id}/items`)).items.find((i) => i.title === 'Loose bug');
    assert.equal(bug.storyId, story.id);
  });

  await step('epics group the rows of their stories', async () => {
    const { id, epic, story, task } = await storyBoard('Epic rows', 'SCG');
    assert.equal(await laneNames(), 'Lane Travel,Lane No epic');
    // The task has no epic itself, but it sits with its story.
    await api('PATCH', `/items/${task.id}`, { epicId: null });
    await api('POST', `/projects/${id}/items`, { title: 'Loose task', type: 'task', epicId: epic.id });
    await page.reload();
    await card('Loose task').waitFor({ timeout: 3000 });
    assert.equal(await cardTitles(cell('Backlog, Travel, Plan a trip')), 'Pack bags');
    assert.equal(await cardTitles(cell('Backlog, Travel, Tasks without a story')), 'Loose task');
    assert.equal(await cardTitles(cell('Backlog, No epic, Tasks without a story')), 'Loose bug');

    await drag(page, card('Loose bug'), cell('Backlog, Travel, Plan a trip').locator('ol'));
    await cell('Backlog, Travel, Plan a trip').locator('.card-item', { hasText: 'Loose bug' }).waitFor({ timeout: 3000 });
    await card('Plan a trip').getByText('1 of 3 done').waitFor({ timeout: 3000 });
    const bug = (await api('GET', `/projects/${id}/items`)).items.find((i) => i.title === 'Loose bug');
    assert.deepEqual([bug.storyId, bug.epicId], [story.id, epic.id]);

    const fold = page.locator('section.lane[aria-label="Lane Travel"] > header button');
    await fold.click();
    assert.equal(await cardTitles(page.locator('.kanban')), 'Empty idea');
    await fold.click();
    await card('Plan a trip').waitFor({ timeout: 3000 });
  });
}
