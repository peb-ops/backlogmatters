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

  await step('a picked value is saved at once, alone', async () => {
    const item = await open('Pick');
    await modal.getByLabel('Status').selectOption({ label: 'In progress' });
    await saved.waitFor({ timeout: 3000 });
    const { statusId } = await item();
    assert.deepEqual(patches, [{ statusId }]);
    await modal.getByRole('radio', { name: /^Must/ }).click();
    await modal.getByRole('radio', { name: /^Should/ }).click();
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
}
