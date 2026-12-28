// Every screen with accounts off (the default): projects, backlog, item dialog, map, plan, epics, health, settings.
import fs from 'node:fs';
import path from 'node:path';
import { assert, drag } from './harness.mjs';

export async function singleUser({ page, base, step, outDir }) {
  const tab = (name) => page.locator('.tabs a', { hasText: name }).click();
  const rows = page.locator('ol.rows li');
  const rowTitles = () => page.locator('ol.rows li .title').allInnerTexts();
  const modal = page.locator('.modal');
  const toast = async () => ((await page.locator('.toast').count()) ? (await page.locator('.toast').innerText()).trim() : '');
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'WS' : undefined));

  await step('projects page shows the empty state and no account controls', async () => {
    await page.goto(base);
    await page.getByText('No projects yet').waitFor({ timeout: 5000 });
    for (const text of ['Sign out', 'Administration']) assert(!(await page.getByText(text).count()), `${text} is visible with accounts off`);
  });

  await step('backup downloads from the projects page', async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download backup' }).click()]);
    assert(/^backlogmatters-backup-\d{4}-\d{2}-\d{2}\.db$/.test(download.suggestedFilename()), `file name ${download.suggestedFilename()}`);
    const file = path.join(outDir, 'backup.db');
    await download.saveAs(file);
    assert(fs.readFileSync(file).subarray(0, 15).toString() === 'SQLite format 3', 'backup is not a SQLite database');
  });

  await step(
    'a bad project key shows a readable error',
    async () => {
      await page.getByRole('button', { name: 'New project' }).click();
      await modal.locator('input').first().fill('Web Shop');
      assert((await modal.locator('input').nth(1).inputValue()) === 'WS', 'key was not suggested from the name');
      await modal.locator('input').nth(1).fill('1X');
      await page.getByRole('button', { name: 'Create project' }).click();
      await modal.locator('.error').waitFor({ timeout: 3000 });
      const text = await modal.locator('.error').innerText();
      assert(text.includes('starting with a letter'), `error text: ${text}`);
    },
    { expectErrors: true },
  );

  await step('create a project', async () => {
    await modal.locator('input').nth(1).fill('WS');
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.locator('.tabs').waitFor({ timeout: 5000 });
  });

  const titles = ['Checkout page', 'Payment provider integration', 'Order emails', 'Wishlist', 'Dark mode', 'Gift cards'];
  await step('quick add items', async () => {
    for (const t of titles) {
      await page.getByPlaceholder('Add an item and press Enter').fill(t);
      await page.keyboard.press('Enter');
      await page.locator('ol.rows li', { hasText: t }).waitFor({ timeout: 3000 });
    }
    assert((await rows.count()) === titles.length, `expected ${titles.length} rows`);
    // Stories keep to their own column on the board; the steps below move cards between columns.
    await page.evaluate(async () => {
      const headers = { 'content-type': 'application/json', 'x-requested-with': 'bm' };
      for (let id = 1; id <= 6; id++) {
        const res = await fetch(`/api/items/${id}`, { method: 'PATCH', headers, body: '{"type":"task"}' });
        if (!res.ok) throw new Error(`item ${id}: ${res.status}`);
      }
    });
    await page.reload();
    await rows.first().waitFor();
  });

  await step('create an epic', async () => {
    await tab('Epics');
    await page.getByRole('button', { name: 'New epic' }).click();
    await modal.locator('input').first().fill('Checkout');
    await modal.locator('[role=radiogroup] button').nth(2).click();
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.getByText('Checkout', { exact: true }).first().waitFor();
  });

  async function editItem(title, { moscow, urgency, size, epic, due }) {
    await page.locator('ol.rows li .title', { hasText: title }).click();
    await modal.waitFor();
    const pick = async (fact, option) => {
      await modal.getByRole('button', { name: new RegExp(`^${fact}`) }).click();
      await modal.getByRole('menuitemradio', { name: new RegExp(`^${option}\\b`) }).click();
    };
    if (moscow) await pick('Priority', moscow);
    if (urgency) await pick('Urgency', urgency);
    if (size) await pick('Size', size);
    if (epic) await modal.getByLabel('Epic').selectOption({ label: epic });
    if (due) await modal.locator('input[type=date]').fill(due);
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
  }

  await step('item dialog sets priority, urgency, size, epic and due date', async () => {
    await tab('Backlog');
    await rows.first().waitFor();
    const inThreeDays = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
    await editItem('Checkout page', { moscow: 'Must', urgency: 'Soon', size: 'M', epic: 'Checkout', due: inThreeDays });
    await editItem('Payment provider', { moscow: 'Must', urgency: 'Now', size: 'XL', epic: 'Checkout' });
    await editItem('Order emails', { moscow: 'Should', urgency: 'Can wait', size: 'S' });
    await editItem('Wishlist', { moscow: 'Could', size: 'L' });
    await editItem('Dark mode', { moscow: 'Won', size: 'XS' });
    assert(!(await toast()), `error: ${await toast()}`);
    const row = (await page.locator('ol.rows li', { hasText: 'Checkout page' }).innerText()).replace(/\s+/g, ' ');
    // A due date three days away raises "Soon" to "Now".
    for (const part of ['Must', 'Checkout', 'Now', 'M']) assert(row.includes(part), `checkout row lacks ${part}: ${row}`);
  });

  await step('scoring help opens', async () => {
    await page.locator('details.help summary').first().click();
    await page.locator('details.help dl').first().waitFor();
    await page.locator('details.help summary').first().click();
  });

  await step('drag to reorder is saved', async () => {
    const before = await rowTitles();
    await drag(page, rows.nth(4).locator('.handle'), rows.nth(0));
    await page.waitForTimeout(500);
    const after = await rowTitles();
    assert(before.join() !== after.join(), 'order did not change');
    await page.reload();
    await rows.first().waitFor();
    assert((await rowTitles()).join() === after.join(), 'order was not saved');
  });

  await step('move to top', async () => {
    const last = rows.last();
    const title = await last.locator('.title').innerText();
    await last.getByRole('button', { name: 'Move to top' }).click();
    await page.waitForTimeout(600);
    assert((await page.locator('ol.rows li .title').first().innerText()) === title, 'item did not move to the top');
  });

  await step('filters, search and suggested order', async () => {
    await page.getByLabel('Filter by priority').selectOption('must');
    assert((await rows.count()) === 2, 'must filter should show 2 rows');
    await page.getByLabel('Filter by priority').selectOption('all');
    await page.getByLabel('Sort').selectOption('score');
    const suggested = await rowTitles();
    assert(suggested[0].includes('Checkout page') && suggested.at(-1).includes('Dark mode'), `suggested order: ${suggested.join(' | ')}`);
    assert(!(await page.locator('ol.rows button.handle').count()), 'drag handles shown in suggested order');
    await page.getByLabel('Sort').selectOption('rank');
    await page.getByPlaceholder('Search title or key').fill('wish');
    assert((await rows.count()) === 1, 'search did not narrow to one item');
    await page.getByPlaceholder('Search title or key').fill('');
  });

  await step('status change hides done items until "Show done"', async () => {
    await page.locator('ol.rows li', { hasText: 'Order emails' }).getByLabel('Status').selectOption({ label: 'Done' });
    await page.waitForTimeout(500);
    assert(!(await page.locator('ol.rows li', { hasText: 'Order emails' }).count()), 'done item still visible');
    await page.getByLabel('Show done').check();
    await page.locator('ol.rows li', { hasText: 'Order emails' }).waitFor();
    await page.getByLabel('Show done').uncheck();
  });

  await step('assign an item by name; the name is suggested next time', async () => {
    await page.locator('ol.rows li .title', { hasText: 'Wishlist' }).click();
    await modal.getByLabel('Assignee').fill('Sam Lee');
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    const avatar = page.locator('ol.rows li', { hasText: 'Wishlist' }).getByRole('img', { name: 'Assigned to Sam Lee' });
    assert((await avatar.innerText()) === 'SL', 'initials not shown');
    await page.locator('ol.rows li .title', { hasText: 'Gift cards' }).click();
    assert((await modal.locator('#assignee-names option').getAttribute('value')) === 'Sam Lee', 'name not suggested');
    await page.keyboard.press('Escape');
  });

  await step('labels: add in the dialog, duplicates collapse, max two chips plus "+n"', async () => {
    await page.locator('ol.rows li .title', { hasText: 'Wishlist' }).click();
    const input = modal.getByLabel('Labels');
    for (const name of ['Frontend', 'frontend', 'customer-x', 'mobile']) {
      await input.fill(name);
      await input.press('Enter');
    }
    assert((await modal.locator('.tokens .chip').count()) === 3, 'case duplicate was not collapsed');
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    const chips = await page.locator('ol.rows li', { hasText: 'Wishlist' }).locator('.labels .chip').allInnerTexts();
    assert(chips.join() === 'customer-x,Frontend,+1', `label chips: ${chips.join()}`);
    await page.locator('ol.rows li .title', { hasText: 'Gift cards' }).click();
    const suggested = await modal.locator('.tokens datalist option').evaluateAll((os) => os.map((o) => o.value));
    assert(suggested.includes('Frontend'), `labels not suggested: ${suggested.join()}`);
    await page.keyboard.press('Escape');
    await tab('Settings');
    await page.locator('section.card', { hasText: 'Labels' }).getByText('1 item').first().waitFor();
    await tab('Backlog');
    await rows.first().waitFor();
  });

  const column = (name) => page.locator('section.kanban-column', { has: page.locator('header', { hasText: new RegExp(`^${name}`) }) });
  const card = (title) => page.locator('.card-item', { hasText: title });
  const keyMove = async (title, keys) => {
    await card(title).focus();
    // dnd-kit starts listening for the move keys a moment after pick-up.
    for (const key of ['Space', ...keys, 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
    }
  };
  await step('board: cards sit in their status columns and move by keyboard and mouse', async () => {
    await tab('Board');
    await column('New').locator('.card-item').first().waitFor({ timeout: 3000 });
    assert(await column('Done').locator('.card-item', { hasText: 'Order emails' }).count(), 'done item not in Done');
    assert(await column('New').locator('.card-item', { hasText: 'Gift cards' }).count(), 'Gift cards not in New');
    // Keyboard: pick up with Space, move right to the empty Ready column, drop with Space.
    await keyMove('Gift cards', ['ArrowRight']);
    await column('Ready').locator('.card-item', { hasText: 'Gift cards' }).waitFor({ timeout: 3000 });
    await drag(page, card('Dark mode'), column('In progress').locator('ol'));
    await column('In progress').locator('.card-item', { hasText: 'Dark mode' }).waitFor({ timeout: 3000 });
    assert(!(await toast()), `error: ${await toast()}`);
    await page.reload();
    await column('Ready').locator('.card-item', { hasText: 'Gift cards' }).waitFor({ timeout: 3000 });
    await column('In progress').locator('.card-item', { hasText: 'Dark mode' }).waitFor();
    await card('Wishlist').getByRole('img', { name: 'Assigned to Sam Lee' }).waitFor();
    await tab('Backlog');
    const status = page.locator('ol.rows li', { hasText: 'Dark mode' }).getByLabel('Status');
    assert((await status.locator('option:checked').innerText()) === 'In progress', 'Backlog does not show the new status');
  });

  await step('activity: the drag is listed, and leaving a field unchanged adds nothing', async () => {
    await tab('Board');
    await card('Dark mode').click();
    await modal.getByRole('button', { name: /history$/i }).click();
    const rows = modal.locator('.activity li');
    await rows.first().waitFor({ timeout: 3000 });
    const first = await rows.first().innerText();
    assert(/You changed status from “New” to “In progress”/.test(first), `activity: ${first}`);
    const count = await rows.count();
    await modal.getByLabel('Title').focus();
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.waitFor({ state: 'hidden' });
    await card('Dark mode').click();
    await modal.getByRole('button', { name: /history$/i }).click();
    await rows.first().waitFor({ timeout: 3000 });
    assert((await rows.count()) === count, `an unchanged field added activity (${count} → ${await rows.count()})`);
    await page.keyboard.press('Escape');
  });

  await step('comments: add, edit, shown as text, counted on the card', async () => {
    await card('Dark mode').click();
    await modal.getByRole('button', { name: /history$/i }).click();
    await modal.getByLabel('Comment', { exact: true }).fill('<b>x</b>\nsecond line');
    await page.keyboard.press('Control+Enter');
    const top = modal.locator('.activity li').first();
    await top.locator('.comment-body').waitFor({ timeout: 3000 });
    assert((await top.locator('.comment-body').innerText()) === '<b>x</b>\nsecond line', `comment body: ${await top.locator('.comment-body').innerText()}`);
    assert(!(await top.locator('b').count()), 'comment rendered as HTML');
    await top.getByRole('button', { name: 'Edit' }).click();
    await modal.getByLabel('Edit comment').fill('Looks good');
    await modal.getByRole('button', { name: 'Save comment' }).click();
    await top.getByText('(edited)').waitFor({ timeout: 3000 });
    assert((await top.locator('.comment-body').innerText()) === 'Looks good', 'edit not shown');
    await page.keyboard.press('Escape');
    await card('Dark mode').getByRole('img', { name: '1 comment' }).waitFor({ timeout: 3000 });
  });

  await step('board: moving a card within a column changes the backlog order', async () => {
    await tab('Board');
    const titles = () => column('New').locator('.card-title').allInnerTexts();
    const [first, second] = await titles();
    await keyMove(first, ['ArrowDown']);
    await page.waitForTimeout(500);
    assert((await titles()).slice(0, 2).join() === [second, first].join(), `column order: ${(await titles()).join(' | ')}`);
    await tab('Backlog');
    await rows.first().waitFor();
    const backlog = await rowTitles();
    assert(backlog.findIndex((t) => t.includes(second)) < backlog.findIndex((t) => t.includes(first)), `backlog order: ${backlog.join(' | ')}`);
    // Put it back: later steps rely on the original order.
    await tab('Board');
    await keyMove(first, ['ArrowUp']);
    await page.waitForTimeout(500);
    assert((await titles()).slice(0, 2).join() === [first, second].join(), 'order not restored');
  });

  await step(
    'board: a failed move goes back and shows the error',
    async () => {
      await tab('Board');
      await page.route('**/api/items/*', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"Move refused"}' }));
      await keyMove('Gift cards', ['ArrowRight']);
      await page.locator('.toast', { hasText: 'Move refused' }).waitFor({ timeout: 3000 });
      await column('Ready').locator('.card-item', { hasText: 'Gift cards' }).waitFor({ timeout: 3000 });
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.locator('.toast button').click();
    },
    { expectErrors: true },
  );

  await step('board: Enter on a card opens the item', async () => {
    await tab('Board');
    await card('Wishlist').focus();
    await page.keyboard.press('Enter');
    await modal.waitFor({ timeout: 2000 });
    await page.keyboard.press('Escape');
  });

  await step('board: search and quick filters narrow the cards', async () => {
    const cards = page.locator('.card-item');
    const total = await cards.count();
    assert(!(await page.getByRole('button', { name: 'Only mine' }).count()), '"Only mine" shown with accounts off');
    await page.getByLabel('Search cards').fill('ws-4');
    assert((await cards.count()) === 1 && (await cards.first().innerText()).includes('Wishlist'), 'search by key');
    await page.getByLabel('Search cards').fill('');
    await page.getByRole('button', { name: 'Only bugs' }).click();
    await page.getByText('No items match these filters.').waitFor();
    await page.getByRole('button', { name: 'Clear quick filters' }).click();
    assert((await cards.count()) === total, 'quick filters not cleared');
  });

  await step('board: a saved filter (Task and label Frontend) survives a reload', async () => {
    await page.getByRole('button', { name: 'Configure board' }).click();
    await modal.getByLabel('Type: Task').check();
    await modal.getByLabel('Label: Frontend').check();
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.reload();
    await page.locator('.toolbar .chip', { hasText: 'Filtered' }).waitFor({ timeout: 3000 });
    const titles = await page.locator('.card-item .card-title').allInnerTexts();
    assert(titles.join() === 'Wishlist', `filtered cards: ${titles.join()}`);
    // Counts follow what is shown.
    assert((await column('New').locator('header .num').innerText()).trim() === '1', 'column count ignores the filter');
    await page.getByRole('button', { name: 'Configure board' }).click();
    await modal.getByLabel('Type: Task').uncheck();
    await modal.getByLabel('Label: Frontend').uncheck();
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    assert(!(await page.locator('.toolbar .chip', { hasText: 'Filtered' }).count()), 'filter not cleared');
  });

  const setSwimlanes = async (value) => {
    await page.getByRole('button', { name: 'Configure board' }).click();
    await modal.getByLabel('Swimlanes').selectOption(value);
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
  };
  const lane = (name) => page.locator('section.lane', { has: page.locator('header button', { hasText: new RegExp(`^\\W*${name}$`) }) });
  await step('board: swimlanes by epic and assignee; dragging across lanes changes the field', async () => {
    const before = (await column('New').locator('header .num').innerText()).trim();
    await setSwimlanes('epic');
    const names = await page.locator('section.lane > header button').allInnerTexts();
    assert(names.map((n) => n.replace(/^\W+/, '')).join() === 'Checkout,No epic', `epic lanes: ${names.join()}`);
    assert((await column('New').locator('header .num').innerText()).trim() === before, 'column count changed with swimlanes');
    // Wishlist and Checkout page are both in New, so only the epic changes; later steps rely on the statuses.
    await drag(page, lane('No epic').locator('.card-item', { hasText: 'Wishlist' }), lane('Checkout').locator('.card-item', { hasText: 'Checkout page' }));
    await lane('Checkout').locator('.card-item', { hasText: 'Wishlist' }).waitFor({ timeout: 3000 });
    await page.reload();
    await lane('Checkout').locator('.card-item', { hasText: 'Wishlist' }).waitFor({ timeout: 3000 });

    await setSwimlanes('assignee');
    await drag(page, lane('Sam Lee').locator('.card-item', { hasText: 'Wishlist' }), lane('Unassigned').locator('.card-item', { hasText: 'Checkout page' }));
    await lane('Unassigned').locator('.card-item', { hasText: 'Wishlist' }).waitFor({ timeout: 3000 });
    assert(!(await lane('Sam Lee').count()), 'empty "Sam Lee" lane still shown');

    const toggle = lane('Unassigned').locator('header button');
    await toggle.click();
    assert((await toggle.getAttribute('aria-expanded')) === 'false', 'lane not collapsed');
    assert(!(await lane('Unassigned').locator('.card-item').count()), 'collapsed lane shows cards');
    assert(Number((await lane('Unassigned').locator('header .num').innerText()).trim()) > 0, 'collapsed lane lost its count');
    await toggle.click();
    await setSwimlanes('none');
    assert(!(await toast()), `error: ${await toast()}`);
  });

  await step(
    'board: create a board, add a column with a WIP limit, delete the board',
    async () => {
      // A Kanban board, so the columns show without a sprint; a Scrum board would show "No active sprint" here.
      await page.getByRole('button', { name: 'New board' }).click();
      await modal.getByLabel('Name').fill('Sprint');
      await modal.getByRole('button', { name: 'Create' }).click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      assert((await page.getByLabel('Board').locator('option:checked').innerText()) === 'Sprint', 'new board not selected');

      // Turn the per-status columns into To do / In progress / Done, like the Scrum template.
      await page.getByRole('button', { name: 'Configure board' }).click();
      const rowsIn = modal.locator('.config-column');
      await rowsIn.nth(0).getByLabel('Column name').fill('To do');
      await rowsIn.nth(1).getByLabel('Ready', { exact: true }).uncheck();
      await rowsIn.nth(0).getByLabel('Ready', { exact: true }).check();
      await rowsIn.nth(1).getByRole('button', { name: /^Remove/ }).click();
      await modal.getByRole('button', { name: 'Save' }).click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      const headers = await page.locator('.kanban-column header .grow').allInnerTexts();
      assert(headers.join() === 'Stories,To do,In progress,Done', `columns: ${headers.join()}`);

      await page.getByRole('button', { name: 'Configure board' }).click();
      await modal.getByRole('button', { name: 'Add column' }).click();
      await modal.getByRole('button', { name: 'Save' }).click();
      const error = await modal.locator('.error').innerText({ timeout: 3000 });
      assert(error.includes('at least one status'), `empty column error: ${error}`);
      const added = modal.locator('.config-column').last();
      await added.getByLabel('Column name').fill('Waiting');
      await modal.locator('.config-column').first().getByLabel('Ready').uncheck();
      await added.getByLabel('Ready').check();
      await added.getByLabel('WIP limit of Waiting').fill('1');
      await modal.getByLabel('WIP limit of To do').fill('1');
      await modal.getByRole('button', { name: 'Save' }).click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      await column('Waiting').locator('.card-item', { hasText: 'Gift cards' }).waitFor({ timeout: 3000 });
      assert((await column('Waiting').locator('header .num').innerText()).trim() === '1 / 1', 'WIP count');
      const overLimit = column('To do').locator('header .num.over-limit');
      assert(/^\d+ \/ 1 over limit$/.test((await overLimit.innerText()).trim()), 'To do column not shown over its limit');

      // Reorder columns in the dialog with the keyboard: move Waiting up one place.
      await page.getByRole('button', { name: 'Configure board' }).click();
      await modal.getByRole('button', { name: 'Reorder Waiting' }).focus();
      for (const key of ['Space', 'ArrowUp', 'Space']) {
        await page.keyboard.press(key);
        await page.waitForTimeout(200);
      }
      await modal.getByRole('button', { name: 'Save' }).click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      await page.reload();
      await column('Waiting').waitFor({ timeout: 3000 });
      const order = await page.locator('.kanban-column header .grow').allInnerTexts();
      assert(order.join() === 'Stories,To do,In progress,Waiting,Done', `column order after reorder: ${order.join()}`);

      // Clear done hides the Done cards on this board only.
      assert(await column('Done').locator('.card-item').count(), 'no done cards to clear');
      let message = '';
      page.once('dialog', (d) => (message = d.message()));
      await page.getByRole('button', { name: 'Clear done' }).click();
      await column('Done').locator('.card-item').first().waitFor({ state: 'detached', timeout: 3000 });
      assert(/^Hide \d+ done items? from this board\? They stay in the backlog\.$/.test(message), `confirm text: ${message}`);
      assert(await page.getByRole('button', { name: 'Clear done' }).isDisabled(), 'Clear done still enabled with nothing to clear');

      await page.getByRole('button', { name: 'Configure board' }).click();
      await modal.getByRole('button', { name: 'Delete board' }).click();
      await modal.waitFor({ state: 'detached', timeout: 3000 });
      assert((await page.getByLabel('Board').locator('option:checked').innerText()) === 'Kanban', 'did not fall back to Kanban');
      await column('Done').locator('.card-item', { hasText: 'Order emails' }).waitFor({ timeout: 3000 });
      await tab('Backlog');
      await rows.first().waitFor();
      assert((await rows.count()) === 5, `deleting a board changed the items: ${(await rowTitles()).join(' | ')}`);
    },
    { expectErrors: true },
  );

  await step('settings: add, rename and delete a workflow status', async () => {
    await tab('Settings');
    const workflow = page.locator('section.card', { hasText: 'Workflow' });
    await workflow.getByLabel('New status name').fill('Review');
    await workflow.getByLabel('New status category').selectOption({ label: 'In progress' });
    await workflow.getByRole('button', { name: 'Add status' }).click();
    const name = workflow.getByLabel('Name of Review');
    await name.fill('Code review');
    await name.press('Enter');
    await workflow.getByLabel('Name of Code review').waitFor();
    await tab('Backlog');
    await page.locator('ol.rows li', { hasText: 'Wishlist' }).getByLabel('Status').selectOption({ label: 'Code review' });
    await page.waitForTimeout(300);
    await tab('Settings');
    await workflow.locator('li', { has: page.getByLabel('Name of Code review') }).getByText('1 item').waitFor();
    await workflow.getByRole('button', { name: 'Delete Code review' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/1 item has status Code review/).selectOption({ label: 'New' });
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert(!(await workflow.getByLabel('Name of Code review').count()), 'deleted status still listed');
    assert(!(await toast()), `error: ${await toast()}`);
    await tab('Backlog');
  });

  await step('add a blocker', async () => {
    await page.locator('ol.rows li .title', { hasText: 'Checkout page' }).click();
    await modal.getByLabel('Add a blocker').selectOption({ label: 'WS-2 Payment provider integration' });
    await modal.getByRole('button', { name: 'Remove blocker WS-2' }).waitFor({ timeout: 3000 });
    await modal.getByRole('button', { name: 'Close' }).click();
    await page.locator('ol.rows li', { hasText: 'Checkout page' }).getByText('Blocked').waitFor();
  });

  const cell = (row, col) => page.locator('.map-cell').nth(row * 5 + col); // rows Must..Won't, columns XS..XL
  await step('map: drag between squares and from the tray', async () => {
    await tab('Map');
    await page.locator('.map').waitFor();
    await drag(page, page.locator('.map .pill', { hasText: 'Wishlist' }), cell(1, 1));
    await cell(1, 1).locator('.pill', { hasText: 'Wishlist' }).waitFor({ timeout: 3000 });
    await drag(page, page.locator('.tray .pill', { hasText: 'Gift cards' }), cell(2, 0));
    await cell(2, 0).locator('.pill', { hasText: 'Gift cards' }).waitFor({ timeout: 3000 });
    assert(!(await page.locator('.tray').count()), 'tray still shown after placing the last item');
  });

  await step('map: clicking an item opens it', async () => {
    await page.locator('.map .pill', { hasText: 'Wishlist' }).click();
    await modal.waitFor({ timeout: 2000 });
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'detached', timeout: 2000 });
  });

  await step('plan: release capacity and must-have warning', async () => {
    await tab('Plan');
    await page.getByRole('button', { name: 'New release' }).click();
    await modal.locator('input').first().fill('Release 1');
    await modal.getByLabel('Capacity (points)').fill('10');
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    for (const title of ['Checkout page', 'Payment provider integration']) {
      await page.getByLabel(`Release for ${title}`).selectOption({ label: 'Release 1' });
      await page.waitForTimeout(400);
    }
    const column = page.locator('section.column').filter({ has: page.locator('h2', { hasText: /^Release 1$/ }) });
    const text = (await column.innerText()).replace(/\s+/g, ' ');
    assert(text.includes('11 pt of 10 capacity') && text.includes('over by 1'), `capacity: ${text}`);
    assert(text.includes('Must-haves take 110% of capacity'), `must warning: ${text}`);
  });

  await step('board: start and complete a sprint on a Scrum board', async () => {
    await tab('Board');
    await page.getByRole('button', { name: 'New board' }).click();
    await modal.getByLabel('Name').fill('Team sprint');
    await modal.getByLabel(/^Scrum/).check();
    await modal.getByRole('button', { name: 'Create' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.getByText('No active sprint.').waitFor({ timeout: 3000 });
    assert(!(await page.getByRole('button', { name: 'Clear done' }).count()), 'Clear done shown on a Scrum board');
    await page.getByLabel('Release to start').selectOption({ label: 'Release 1' });
    await page.getByRole('button', { name: 'Start sprint' }).click();
    const bar = page.locator('.sprint-bar');
    await bar.waitFor({ timeout: 3000 });
    const text = (await bar.innerText()).replace(/\s+/g, ' ');
    assert(text.includes('Release 1') && text.includes('0 / 11 points done'), `sprint bar: ${text}`);
    const titles = (await page.locator('.card-item .card-title').allInnerTexts()).sort();
    assert(titles.join() === 'Checkout page,Payment provider integration', `sprint cards: ${titles.join()}`);
    await bar.getByRole('button', { name: 'Burndown' }).click();
    await modal.getByText('Set start and end dates on the Plan tab to see a burndown.').waitFor({ timeout: 3000 });
    await page.keyboard.press('Escape');

    await bar.getByRole('button', { name: 'Complete sprint' }).click();
    await modal.getByText('2 open items').waitFor();
    await modal.getByRole('button', { name: 'Complete sprint' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.getByText('No active sprint.').waitFor({ timeout: 3000 });
    await tab('Plan');
    await page.getByLabel('Release for Checkout page').waitFor();
    assert((await page.getByLabel('Release for Checkout page').locator('option:checked').innerText()) !== 'Release 1', 'open item kept the release');
    // The completed sprint keeps a burndown once it has an end date.
    const done = page.locator('section.column').filter({ has: page.locator('h2', { hasText: /^Release 1$/ }) });
    await done.getByRole('button', { name: 'Edit' }).click();
    const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    await modal.getByLabel('Start').fill(day(0));
    await modal.getByLabel('End').fill(day(3));
    await modal.getByRole('button', { name: 'Save' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await done.getByRole('button', { name: 'Burndown' }).click();
    const chart = modal.getByRole('img', { name: /points remaining/ });
    await chart.waitFor({ timeout: 3000 });
    const summary = await chart.getAttribute('aria-label');
    assert(/^0 of 11 points remaining, 3 days left$/.test(summary), `burndown label: ${summary}`);
    await page.keyboard.press('Escape');
    await tab('Board');
    await page.getByRole('button', { name: 'Configure board' }).click();
    await modal.getByRole('button', { name: 'Delete board' }).click();
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    assert(!(await toast()), `error: ${await toast()}`);
  });

  await step('health lists issues', async () => {
    await tab('Health');
    await page.waitForTimeout(300);
    const headings = await page.locator('h2').allInnerTexts();
    assert(headings.includes('Ranked above its blocker'), `health headings: ${headings.join(' | ')}`);
  });

  await step('search: find by word and key, filter, open the item, go back', async () => {
    const box = page.getByPlaceholder('Search all projects');
    const results = page.locator('ol.results li');
    await box.fill('payment INTEGRATION');
    await page.keyboard.press('Enter');
    await page.getByRole('status').filter({ hasText: '1 item' }).waitFor({ timeout: 3000 });
    const key = (await results.locator('.title .muted').innerText()).trim();
    await results.locator('a.title').click();
    await modal.waitFor({ timeout: 3000 });
    assert((await modal.getByLabel('Title').inputValue()) === 'Payment provider integration', 'the wrong item opened');
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'detached', timeout: 3000 });
    await page.goBack();
    await results.first().waitFor({ timeout: 3000 });
    assert((await box.inputValue()) === 'payment INTEGRATION', 'Back did not restore the search');
    await box.fill(key);
    await page.keyboard.press('Enter');
    // The same item is already listed, so wait for the new search itself before typing the next one.
    await page.locator(`input[type=search][value="${key}"]`).waitFor({ timeout: 3000 });
    await results.filter({ hasText: 'Payment provider integration' }).waitFor({ timeout: 3000 });
    await box.fill('no such words');
    await page.keyboard.press('Enter');
    await page.getByText('No items match.').waitFor({ timeout: 3000 });
    await box.fill('');
    await page.keyboard.press('Enter');
    await page.getByText('or pick a filter').waitFor({ timeout: 3000 });
    await page.getByLabel('Filter by label').selectOption('Frontend');
    await results.first().waitFor({ timeout: 3000 });
    await page.goto(base + '/#/p/1/health');
  });

  await step(
    'settings: export, import, bad import, backup and rename',
    async () => {
      await tab('Settings');
      assert(!(await page.getByText('Who has access').count()), 'access list visible with accounts off');
      await page.locator('section.card', { hasText: 'Backup' }).getByRole('link', { name: 'Download backup' }).waitFor();
      const fetchText = (href) => page.evaluate((u) => fetch(u).then((r) => r.text()), href);
      const csv = await fetchText(await page.getByText('Export CSV').getAttribute('href'));
      assert(csv.startsWith('Key,Type,Title'), `CSV header: ${csv.split('\n')[0]}`);
      const json = path.join(outDir, 'export.json');
      fs.writeFileSync(json, await fetchText(await page.getByText('Export BacklogMatters file').getAttribute('href')));
      await page.locator('input[type=file]').setInputFiles(json);
      await page.locator('.ok').waitFor({ timeout: 4000 });
      assert((await page.locator('.ok').innerText()).includes('Imported 6 items'), 'import result');
      const bad = path.join(outDir, 'bad.json');
      fs.writeFileSync(bad, '{"hello":1}');
      await page.locator('input[type=file]').setInputFiles(bad);
      await page.locator('.toast').waitFor({ timeout: 3000 });
      assert((await toast()).includes('not a BacklogMatters export file'), `bad import message: ${await toast()}`);
      await page.locator('.toast button').click();
      const details = page.locator('section.card', { hasText: 'Project details' });
      await details.locator('input').first().fill('Web Shop 2');
      await details.getByRole('button', { name: 'Save' }).click();
      await page.locator('h1', { hasText: 'Web Shop 2' }).waitFor({ timeout: 3000 });
    },
    { expectErrors: true },
  );

  await step('out-of-date banner when the server is an older build', async () => {
    // Pretend the server is an older build by dropping its build id from every API response.
    await page.route('**/api/**', async (route) => {
      try {
        const res = await route.fetch();
        const headers = { ...res.headers() };
        delete headers['x-bm-build'];
        await route.fulfill({ response: res, headers });
      } catch {
        // The page navigated away while this request was in flight.
      }
    });
    await page.reload();
    await page.locator('.banner').waitFor({ timeout: 4000 });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  await step(
    'archive and delete the project',
    async () => {
      await page.reload();
      await page.getByRole('button', { name: 'Archive' }).click();
      await page.locator('.heading .chip', { hasText: 'Archived' }).waitFor({ timeout: 3000 });
      await page.goto(base + '/#/');
      await page.getByText(/Show archived/).click();
      await page.locator('a.card').first().click();
      await tab('Settings');
      await page.getByRole('button', { name: 'Delete project' }).click();
      await page.waitForURL(/#\/$/, { timeout: 4000 });
      await page.getByText('No projects yet').waitFor({ timeout: 3000 });
    },
    // The open project page reloads once more after the delete and gets a 404.
    { expectErrors: true },
  );

  await step('no sideways scrolling at phone width', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(base + '/#/');
    await page.waitForTimeout(300);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert(width <= 390, `page is ${width}px wide at 390px`);
  });
}
