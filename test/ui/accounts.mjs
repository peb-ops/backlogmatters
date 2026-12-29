// Screens that exist only with accounts on: setup, administration, sharing, account, sign-in, and a viewer's read-only view.
import { assert } from './harness.mjs';

export async function accounts({ page, base, step }) {
  const modal = page.locator('.modal');
  const signIn = async (username, password) => {
    const fields = page.locator('input:not([type=checkbox])');
    await fields.nth(0).fill(username);
    await fields.nth(1).fill(password);
    await page.locator('button.primary').click();
  };
  page.on('dialog', (d) => d.accept());

  await step('first-run setup creates the administrator', async () => {
    await page.goto(base);
    await page.getByText('Create the administrator account').waitFor({ timeout: 5000 });
    const fields = page.locator('input');
    await fields.nth(0).fill('Admin Person');
    await fields.nth(1).fill('admin');
    await fields.nth(2).fill('correct-horse-1');
    await page.locator('button.primary').click();
    await page.getByRole('button', { name: 'Sign out' }).waitFor({ timeout: 5000 });
    assert(!(await page.getByRole('link', { name: 'Download backup' }).count()), 'projects page offers backup with accounts on');
  });

  await step('administration: add a viewer and a manager, backup link', async () => {
    await page.getByRole('link', { name: 'Administration' }).click();
    await page.getByRole('link', { name: 'Download backup' }).waitFor({ timeout: 3000 });
    for (const [username, role] of [['viewer1', 'viewer'], ['manager1', 'manager']]) {
      await page.getByRole('button', { name: 'Add person' }).click();
      const fields = modal.locator('input');
      await fields.nth(0).fill(`${username} Name`);
      await fields.nth(1).fill(username);
      await fields.nth(2).fill('password-123');
      await modal.locator('select').first().selectOption(role);
      await modal.locator('button.primary').click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      await page.getByText(username, { exact: true }).first().waitFor({ timeout: 3000 });
    }
  });

  await step('create a project and share it with the viewer', async () => {
    await page.getByRole('link', { name: 'Projects' }).click();
    await page.getByRole('button', { name: 'New project' }).click();
    await modal.locator('input').first().fill('Shared Things');
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.locator('.tabs').waitFor();
    await page.getByLabel('Type', { exact: true }).selectOption('story');
    await page.getByPlaceholder('Add an item and press Enter').fill('First item');
    await page.keyboard.press('Enter');
    await page.locator('ol.rows li').first().waitFor();
    await page.locator('.tabs a', { hasText: 'Settings' }).click();
    await page.getByText('Who has access').waitFor();
    assert(!(await page.locator('section.card', { hasText: /^Backup/ }).count()), 'project settings offer backup with accounts on');
    const add = page.getByLabel('Add a person');
    const option = (await add.locator('option').allInnerTexts()).find((t) => t.includes('viewer1'));
    await add.selectOption({ label: option });
    await page.getByLabel('Access for viewer1 Name').selectOption('viewer');
    await page.waitForTimeout(400);
  });

  await step('board: "Only mine" shows the items assigned to me', async () => {
    await page.locator('.tabs a', { hasText: 'Backlog' }).click();
    await page.getByPlaceholder('Add an item and press Enter').fill('Second item');
    await page.keyboard.press('Enter');
    await page.locator('ol.rows li .title', { hasText: 'First item' }).click();
    await modal.getByLabel('Assignee').selectOption({ label: 'Admin Person' });
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.locator('.tabs a', { hasText: 'Board' }).click();
    await page.locator('.card-item').nth(1).waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: 'Only mine' }).click();
    const titles = await page.locator('.card-item .card-title').allInnerTexts();
    assert(titles.join() === 'First item', `only mine: ${titles.join()}`);
    await page.getByRole('button', { name: 'Only mine' }).click();
  });

  await step('add a task to a story', async () => {
    await page.locator('.tabs a', { hasText: 'Backlog' }).click();
    await page.locator('ol.rows li .title', { hasText: 'First item' }).click();
    await modal.getByLabel('Add a task').fill('Part one');
    await page.keyboard.press('Enter');
    await modal.getByText('0 of 1 done').waitFor({ timeout: 3000 });
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
  });

  await step('add a file to an item', async () => {
    const res = await page.evaluate(async () => {
      const headers = { 'content-type': 'application/octet-stream', 'x-requested-with': 'bm' };
      return (await fetch('/api/v1/projects/1/items/1/attachments?name=for-viewers.txt', { method: 'POST', headers, body: 'Hi' })).status;
    });
    assert(res === 201, `adding a file gave ${res}`);
  });

  await step('account page', async () => {
    await page.getByRole('link', { name: 'Admin Person' }).click();
    await page.getByText('Change password').first().waitFor({ timeout: 3000 });
  });

  const tokenStatus = (token) => page.evaluate((t) => fetch('/api/v1/projects', { headers: { authorization: `Bearer ${t}` } }).then((r) => r.status), token);
  let token;
  await step('a new access token can be copied once and is not shown again', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByLabel('Name', { exact: true }).fill('Nightly report');
    await page.getByRole('button', { name: 'Create token' }).click();
    const shown = page.getByLabel('New token');
    await shown.waitFor({ timeout: 3000 });
    token = await shown.inputValue();
    await page.getByRole('button', { name: 'Copy', exact: true }).click();
    await page.getByRole('button', { name: 'Copied' }).waitFor({ timeout: 3000 });
    assert((await page.evaluate(() => navigator.clipboard.readText())) === token, 'the clipboard does not hold the token');
    assert((await tokenStatus(token)) === 200, 'the new token does not work');
    await page.getByRole('row', { name: /Nightly report Read only/ }).waitFor({ timeout: 3000 });
    await page.reload();
    await page.getByRole('row', { name: /Nightly report/ }).waitFor({ timeout: 3000 });
    assert(!(await shown.count()) && !(await page.content()).includes(token), 'the token is shown again');
  });

  await step(
    'a revoked access token stops working at once',
    async () => {
      await page.getByRole('button', { name: 'Revoke Nightly report' }).click();
      await page.getByRole('row', { name: /Nightly report/ }).waitFor({ state: 'detached', timeout: 3000 });
      assert((await tokenStatus(token)) === 401, 'the revoked token still works');
    },
    { expectErrors: true },
  );

  await step(
    'changing the password stops the access tokens and clears the list',
    async () => {
      await page.getByText('stops all your access tokens').waitFor({ timeout: 3000 });
      await page.getByLabel('Name', { exact: true }).fill('Old script');
      await page.getByRole('button', { name: 'Create token' }).click();
      token = await page.getByLabel('New token').inputValue({ timeout: 3000 });
      await page.getByRole('row', { name: /Old script/ }).waitFor({ timeout: 3000 });
      // Back to the first password at the end, because later steps sign in with it.
      for (const [current, next] of [['correct-horse-1', 'correct-horse-2'], ['correct-horse-2', 'correct-horse-1']]) {
        await page.getByLabel('Current password').fill(current);
        await page.getByLabel('New password').fill(next);
        await page.getByRole('button', { name: 'Change password' }).click();
        await page.getByText('Password changed.').waitFor({ timeout: 3000 });
        await page.getByRole('row', { name: /Old script/ }).waitFor({ state: 'detached', timeout: 3000 });
      }
      assert(!(await page.getByLabel('New token').count()), 'the stopped token is still offered to copy');
      assert((await tokenStatus(token)) === 401, 'the token still works');
    },
    { expectErrors: true },
  );

  await step(
    'sign out returns to the project list; a wrong password is refused',
    async () => {
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL(/#\/$/, { timeout: 3000 });
      await signIn('viewer1', 'wrong-password');
      await page.locator('.error').waitFor({ timeout: 3000 });
      assert((await page.locator('.error').innerText()).includes('Incorrect username or password'), 'wrong password message');
    },
    { expectErrors: true },
  );

  await step('a viewer gets a read-only view', async () => {
    await signIn('viewer1', 'password-123');
    await page.locator('a.card').first().waitFor({ timeout: 5000 });
    assert(!(await page.getByRole('link', { name: 'Administration' }).count()), 'viewer sees Administration');
    assert(!(await page.getByRole('button', { name: 'New project' }).count()), 'viewer sees New project');
    await page.locator('a.card').first().click();
    await page.locator('.heading .chip', { hasText: 'Read only' }).waitFor({ timeout: 3000 });
    assert(!(await page.getByPlaceholder('Add an item and press Enter').count()), 'viewer sees quick add');
    assert(!(await page.locator('ol.rows button.handle').count()), 'viewer sees drag handles');
    await page.locator('ol.rows .title').first().click();
    for (const field of ['Title', 'Status', 'Description', 'Priority']) assert(await modal.getByLabel(field).first().isDisabled(), `viewer can edit ${field}`);
    assert(!(await modal.getByRole('button', { name: 'More actions' }).count()), 'viewer sees More actions');
    assert(!(await modal.getByLabel('Add a task').count()), 'viewer can add a task');
    await modal.getByRole('link', { name: 'for-viewers.txt' }).waitFor({ timeout: 3000 });
    for (const name of ['Add files', /^Delete/]) assert(!(await modal.getByRole('button', { name }).count()), `viewer sees ${name}`);
    assert(!(await modal.getByRole('button', { name: /^Take/ }).count()), 'viewer can take a task out');
    await modal.getByRole('button', { name: /Part one/ }).click();
    await modal.getByRole('button', { name: /^Part of .*First item/ }).click();
    await modal.getByText('0 of 1 done').waitFor({ timeout: 3000 });
    await modal.getByRole('button', { name: /history$/i }).click();
    await modal.locator('.activity li', { hasText: 'created the item' }).waitFor({ timeout: 3000 });
    assert(!(await modal.getByLabel('Comment', { exact: true }).count()), 'viewer can comment');
    await page.keyboard.press('Escape');
    await page.locator('.tabs a', { hasText: 'Board' }).click();
    const card = page.locator('.card-item', { hasText: 'Part one' });
    await card.waitFor({ timeout: 3000 });
    assert(!(await page.getByRole('button', { name: 'Clear done' }).count()), 'viewer sees Clear done');
    assert((await card.getAttribute('aria-disabled')) === 'true', 'viewer can drag cards');
    for (const name of ['New board', 'Configure board']) assert(!(await page.getByRole('button', { name }).count()), `viewer sees ${name}`);
  });

  await step(
    'the server refuses a viewer’s edits and backup',
    async () => {
      const status = (url, init) => page.evaluate(([u, i]) => fetch(u, i).then((r) => r.status), [url, init]);
      const patch = { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-requested-with': 'bm' }, body: '{"title":"changed"}' };
      assert((await status('/api/items/1', patch)) === 403, 'viewer edit was not refused');
      assert((await status('/api/backup')) === 403, 'viewer backup was not refused');
    },
    { expectErrors: true },
  );

  await step('no sideways scrolling at phone width', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(base + '/#/account');
    await page.getByLabel('Name', { exact: true }).fill('A-long-token-name-without-any-spaces-in-it');
    await page.getByLabel('Access').selectOption('write');
    await page.getByRole('button', { name: 'Create token' }).click();
    await page.getByLabel('New token').waitFor({ timeout: 3000 });
    const revoke = await page.getByRole('button', { name: /^Revoke A-long/ }).boundingBox();
    assert(revoke.x + revoke.width <= 370, `the Revoke button ends at ${revoke.x + revoke.width}px, outside its card`);
    for (const hash of ['#/account', '#/', '#/p/1/backlog', '#/p/1/map', '#/search?q=a']) {
      await page.goto(base + '/' + hash);
      await page.waitForTimeout(400);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(width <= 390, `${hash} is ${width}px wide at 390px`);
    }
  });
}
