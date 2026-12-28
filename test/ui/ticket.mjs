// The item dialog. Every step makes its own item, so any step can run alone.
import assert from 'node:assert/strict';

export async function ticket({ page, base, step }) {
  const modal = page.locator('.modal');
  const saved = page.getByRole('status').filter({ hasText: /^Saved$/ });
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

  async function open(title) {
    const { id } = await api('POST', `/projects/${project.id}/items`, { title, description: 'Old text' });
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
      await page.waitForFunction(() => document.querySelector('.modal select:has(option:checked)') && [...document.querySelectorAll('.modal option:checked')].some((o) => o.text === 'New'));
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
}
