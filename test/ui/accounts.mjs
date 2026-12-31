// Screens that exist only with accounts on: setup, administration, sharing, account, sign-in, and a viewer's read-only view.
import path from 'node:path';
import { lowContrast, oddHeights, smallTargets, squeezed } from './design.mjs';
import { assert } from './harness.mjs';

/** Pictures of a page in light and dark, wide and narrow, with everything that is hard to read, uneven or too wide. */
async function look(page, name, outDir) {
  const found = [];
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: path.join(outDir, `${name}-${colorScheme}-${width}.png`), fullPage: true });
      found.push(...(await page.evaluate(lowContrast)), ...(await page.evaluate(oddHeights)));
      // Also inside the cards, where a table used to scroll by itself.
      found.push(...(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.card')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.className || 'page'} scrolls sideways`))));
    }
  }
  assert(!found.length, `${name}: ${[...new Set(found)].join('; ')}`);
}

export async function accounts({ page, base, step, outDir }) {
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
    await look(page, 'setup', outDir);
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
    await page.locator('.sidebar a', { hasText: 'Backlog' }).click();
    await page.getByLabel('Type', { exact: true }).selectOption('story');
    await page.getByPlaceholder('Add an item and press Enter').fill('First item');
    await page.keyboard.press('Enter');
    await page.locator('ol.rows li').first().waitFor();
    await page.locator('.sidebar a', { hasText: 'Settings' }).click();
    await page.getByRole('heading', { name: 'Who has access' }).waitFor();
    assert(!(await page.locator('section.card', { hasText: /^Backup/ }).count()), 'project settings offer backup with accounts on');
    const add = page.getByLabel('Add a person');
    const option = (await add.locator('option').allInnerTexts()).find((t) => t.includes('viewer1'));
    await add.selectOption({ label: option });
    await page.getByLabel('Access for viewer1 Name').selectOption('viewer');
    await page.waitForTimeout(400);
  });

  await step('board: "Only mine" shows the items assigned to me', async () => {
    await page.locator('.sidebar a', { hasText: 'Backlog' }).click();
    await page.getByPlaceholder('Add an item and press Enter').fill('Second item');
    await page.keyboard.press('Enter');
    await page.locator('ol.rows li .title', { hasText: 'First item' }).click();
    await modal.getByLabel('Assignee').selectOption({ label: 'Admin Person' });
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.locator('.sidebar a', { hasText: 'Board' }).click();
    await page.locator('.card-item').nth(1).waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: 'Only mine' }).click();
    const titles = await page.locator('.card-item .card-title').allInnerTexts();
    assert(titles.join() === 'First item', `only mine: ${titles.join()}`);
    await page.getByRole('button', { name: 'Only mine' }).click();
  });

  await step('add a task to a story', async () => {
    await page.locator('.sidebar a', { hasText: 'Backlog' }).click();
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

  await step('sign-in, account and administration have the shared look', async () => {
    // So the table of tokens is looked at too.
    const made = await page.evaluate(() => fetch('/api/auth/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'bm' }, body: JSON.stringify({ name: 'Report that runs every night', readOnly: false, expiresInDays: 90 }) }).then((r) => r.ok));
    assert(made, 'no token was made');
    const browser = page.context().browser();
    const signedIn = await page.context().storageState();
    const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
    for (const [name, hash, ready, storageState] of [
      ['sign-in', '#/', 'Stay signed in on this PC', undefined],
      ['account', '#/account', 'Access tokens', signedIn],
      ['administration', '#/admin', 'All projects', signedIn],
    ]) {
      for (const options of [{}, phone]) {
        const context = await browser.newContext({ ...options, storageState });
        try {
          const on = await context.newPage();
          await on.goto(`${base}/${hash}`);
          await on.getByText(ready).first().waitFor({ timeout: 5000 });
          await on.waitForLoadState('networkidle');
          if (options === phone) {
            const small = [...(await on.evaluate(smallTargets)), ...(await on.evaluate(squeezed))];
            assert(!small.length, `${name} by touch: ${small.join('; ')}`);
          } else await look(on, name, outDir);
        } finally {
          await context.close();
        }
      }
    }
  });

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
    await page.locator('.sidebar a', { hasText: 'Backlog' }).click();
    await page.locator('ol.rows li').first().waitFor();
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
    await page.locator('.sidebar a', { hasText: 'Board' }).click();
    const card = page.locator('.card-item', { hasText: 'Part one' });
    await card.waitFor({ timeout: 3000 });
    assert(!(await page.getByRole('button', { name: 'Board options' }).count()), 'viewer sees Board options');
    assert((await card.getAttribute('aria-disabled')) === 'true', 'viewer can drag cards');
    for (const name of ['New board', 'Add a story']) assert(!(await page.getByRole('button', { name }).count()), `viewer sees ${name}`);
  });

  await step('a viewer gets links only to the settings they can see', async () => {
    await page.locator('.sidebar a', { hasText: 'Settings' }).click();
    await page.locator('.section-links').waitFor({ timeout: 3000 });
    const names = (await page.locator('.section-links button').allInnerTexts()).join();
    assert(names === 'Workflow,Labels,Import and export', `viewer sees links to ${names}`);
  });

  await step('a viewer cannot drag or move items on the Plan page', async () => {
    await page.locator('.sidebar a', { hasText: 'Plan' }).click();
    await page.locator('.plan li .title').first().waitFor({ timeout: 3000 });
    assert(!(await page.locator('.plan .handle').count()), 'viewer sees handles');
    assert(!(await page.getByRole('button', { name: /^Move / }).count()), 'viewer sees Move to');
    await page.locator('.sidebar a', { hasText: 'Board' }).click();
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

  await step('the bell counts, opens the item and counts down', async () => {
    // The administrator works in another browser while the viewer looks at the project.
    const other = await page.context().browser().newContext();
    try {
      const call = async (url, data) => {
        const res = await other.request.post(base + '/api' + url, { data, headers: { 'x-requested-with': 'bm' } });
        assert(res.ok(), `${url} gave ${res.status()}`);
        return res.json();
      };
      await call('/auth/login', { username: 'admin', password: 'correct-horse-1' });
      const members = await (await other.request.get(base + '/api/projects/1/members')).json();
      const assigneeId = members.find((m) => m.username === 'viewer1').id;
      const bell = page.getByRole('button', { name: /^Notifications/ });
      const count = (n) => page.getByRole('button', { name: `Notifications: ${n} unread`, exact: true }).waitFor({ timeout: 3000 });

      await page.goto(base + '/#/p/1/board');
      await count(0);
      await bell.click();
      await page.getByRole('menuitem', { name: 'No notifications yet' }).press('Escape');

      // Made after this page loaded its board.
      const first = await call('/v1/projects/1/items', { title: 'Fresh from the administrator', assigneeId });
      await call(`/v1/projects/1/items/${first.id}/comments`, { body: 'Please look' });
      const second = await call('/v1/projects/1/items', { title: `Long${'-title-without-spaces'.repeat(6)}`, assigneeId });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await count(3);
      for (const width of [1400, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await bell.click();
        const box = await page.getByRole('menu', { name: 'Notifications' }).boundingBox();
        assert(box.x >= 0 && box.x + box.width <= width, `the list runs off the screen at ${width}: ${JSON.stringify(box)}`);
        await page.keyboard.press('Escape');
      }
      await page.setViewportSize({ width: 1400, height: 900 });

      // By keyboard: the newest is first, the comment is second.
      await bell.press('Enter');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await modal.getByText(`ST-${first.number}`, { exact: true }).waitFor({ timeout: 3000 });
      // Both about this item are read.
      await count(1);
      await modal.getByRole('button', { name: 'Close' }).click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      await bell.click();
      await page.getByRole('menuitem', { name: new RegExp(`-${second.number} `) }).click();
      await modal.waitFor({ timeout: 3000 });
      await count(0);
      await page.keyboard.press('Escape');
    } finally {
      await other.close();
    }
  });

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
