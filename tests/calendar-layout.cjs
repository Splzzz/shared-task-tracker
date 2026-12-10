const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { join } = require('node:path');
const { chromium, webkit } = require('playwright-core');

async function main() {
  const html = await readFile(join(__dirname, '../index.html'));
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const edgePath = process.env.TRACKER_TEST_EDGE;
    const browser = edgePath
      ? await chromium.launch({ executablePath: edgePath })
      : await webkit.launch();
    try {
      for (const width of [320, 390, 430, 1440]) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          isMobile: width < 740,
          hasTouch: width < 740,
          locale: 'ru-RU'
        });
        await page.route('**/*', route =>
          route.request().url().startsWith('http://127.0.0.1:')
            ? route.continue()
            : route.abort()
        );
        await page.clock.setFixedTime(new Date(2026, 11, 11, 12));
        await page.addInitScript(() => {
          const tasks = ['lime', 'lavender'].map((theme, id) => ({
            id: String(id), title: 'Проверка календаря', date: '2026-12-10', theme,
            status: 'In progress', priority: 'Medium', tags: []
          }));
          localStorage.setItem('bento_task_tracker_ru_v2', JSON.stringify({ tasks }));
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.locator('.cal-day.has-multi').waitFor();
        await page.locator('.cal-day.is-today').click();
        assert.equal(await page.locator('.cal-day.is-today.is-selected').count(), 1);
        await checkLayout(page, width, 31);

        await page.locator('#nextMonthBtn').click();
        await page.locator('[data-date="2027-01-31"]').waitFor();
        await checkLayout(page, width, 31);
        assert.equal(await page.locator('#calendarDays > *').count(), 36);
        await page.locator('#prevMonthBtn').click();
        await page.locator('.cal-day.has-multi').waitFor();
        await page.close();
        console.log(`Calendar layout passed at ${width}px`);
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
}

async function checkLayout(page, width, days) {
  assert.equal(await page.locator('#calendarDays button').count(), days);
  const problems = await page.evaluate(() => {
    const root = document.documentElement;
    const grid = document.querySelector('#calendarDays');
    const bounds = grid.getBoundingClientRect();
    const panel = grid.closest('.panel').getBoundingClientRect();
    const headings = [...document.querySelectorAll('.calendar-weekdays span')];
    const errors = [];
    if (root.scrollWidth > root.clientWidth || innerWidth > root.clientWidth) {
      errors.push('The page extends beyond the viewport');
    }
    [...grid.children].forEach((cell, index) => {
      const rect = cell.getBoundingClientRect();
      const heading = headings[index % 7].getBoundingClientRect();
      if (Math.abs(rect.left + rect.width / 2 - heading.left - heading.width / 2) > 1 ||
          rect.left < bounds.left - 2 || rect.right > bounds.right + 2 ||
          rect.bottom > panel.bottom) {
        errors.push(`Calendar cell ${index + 1} is outside its column or panel`);
      }
    });
    return errors;
  });
  assert.deepEqual(problems, [], `Viewport ${width}px: ${problems.join(', ')}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
