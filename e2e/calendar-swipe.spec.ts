import { expect, test } from '@playwright/test';

test.use({ hasTouch: true });

test('navigates calendar periods with touch while preserving taps and vertical scrolling', async ({
  page,
  baseURL,
}, testInfo) => {
  const registration = await page.request.post('/api/test/families', {
    headers: { Origin: baseURL! },
    data: {
      familyName: 'Gesty',
      displayName: 'Anna',
      email: `swipe-${testInfo.project.name}@example.com`,
      password: 'password123',
    },
  });
  expect(registration.ok()).toBe(true);
  await page.goto('/kalendarz');
  const calendar = page.locator('.family-calendar');
  const input = calendar.getByTestId('date-picker-input');
  await expect(input).toBeVisible();
  await expect(
    calendar.locator(
      testInfo.project.name === 'phone'
        ? '.sx__month-agenda-wrapper:not(.sx__week-agenda-wrapper)'
        : '.sx__month-grid-wrapper',
    ),
  ).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const gesture = async (
    dx: number,
    dy = 0,
    surface = calendar.locator('.sx__month-agenda-wrapper, .sx__time-grid-day, .sx__month-grid-day').first(),
  ) => {
    await surface.scrollIntoViewIfNeeded();
    const box = await surface.boundingBox();
    if (!box) throw new Error('Calendar surface missing');
    const x = box.x + box.width / 2;
    const y = Math.max(box.y, 0) + Math.min(50, box.height / 2);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 6; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x + (dx * i) / 6, y: y + (dy * i) / 6 }],
      });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const initial = await input.inputValue();
  if (testInfo.project.name === 'desktop') {
    await gesture(-100);
    await expect(input).toHaveValue(initial);
  } else {
    await input.fill('2026-12-08');
    for (const view of ['Tydzień', 'Dzień', 'Miesiąc']) {
      await calendar.getByRole('button', { name: `Wybierz widok ${view}`, exact: true }).click();
      const viewSelector =
        view === 'Dzień'
          ? '.sx__time-grid-day'
          : view === 'Tydzień'
            ? '.sx__week-agenda-wrapper'
            : '.sx__month-agenda-wrapper:not(.sx__week-agenda-wrapper)';
      await expect(calendar.locator(viewSelector).first()).toBeVisible();
      if (view !== 'Dzień') {
        const dayNumber = view === 'Miesiąc' ? '05' : '07';
        const day = calendar.getByRole('button', { name: `${Number(dayNumber)} grudnia 2026`, exact: true });
        await day.tap();
        if (view === 'Miesiąc') {
          const form = page.getByRole('form', { name: 'Dodaj wydarzenie' });
          await expect(form).toBeVisible();
          await form.getByRole('button', { name: 'Anuluj' }).click();
        }
        await expect(input).toHaveValue(`2026-12-${dayNumber}`);
        await expect(day).toHaveClass(/sx__month-agenda-day--active/);
      }
      const before = await input.inputValue();
      await gesture(-100);
      await expect(input).not.toHaveValue(before);
      await gesture(100);
      await expect(input).toHaveValue(before);
      await gesture(0, -80);
      await expect(input).toHaveValue(before);
      if (view !== 'Miesiąc') {
        // A short movement can synthesize a tap, so keep it on the already selected day.
        await gesture(-15, 0, calendar.locator('.sx__month-agenda-day--active, .sx__time-grid-day').first());
        await expect(input).toHaveValue(before);
      }
      await page.screenshot({ path: testInfo.outputPath(`calendar-${view}.png`) });
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('calendar-swipe.png') });
  await client.detach();
});
