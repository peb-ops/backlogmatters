// The look of the main pages, with one project that shows every kind of chip and row.
import assert from 'node:assert/strict';
import path from 'node:path';

const PAGES = ['backlog', 'board', 'map', 'plan', 'epics', 'health', 'settings'];

/** Runs in the page: every visible text with less than 4.5:1 contrast. Disabled controls are left out, as in WCAG. */
function lowContrast() {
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
    ...PAGES.map((name) => [name, `#/p/${id}/${name}`, '.tabs']),
    ['item', `#/p/${id}/backlog/${tasks[1].id}`, '.modal'],
    ['search', '#/search?q=card', 'main a'],
  ];
  const visit = async ([, hash, ready]) => {
    await page.goto('about:blank');
    await page.goto(`${base}/${hash}`);
    await page.locator(ready).first().waitFor();
    await page.waitForLoadState('networkidle');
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
}
