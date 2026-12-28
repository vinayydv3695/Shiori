import { test, expect } from '@playwright/test';

test('Android selection bar keeps notes centered when the keyboard opens', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?simulated_frame=true&android=true');
  await page.getByRole('button', { name: /^Read / }).first().click();
  const resume = page.getByRole('button', { name: 'Resume Reading', exact: true });
  const paragraph = page.locator('.premium-chapter-content p').filter({ hasText: 'He whispered' }).first();
  await expect(resume.or(paragraph).first()).toBeVisible({ timeout: 15000 });
  if (await resume.isVisible()) await resume.click();
  await expect(page.locator('.premium-top-bar').first()).toBeAttached({ timeout: 15000 });
  // Wait for the initial reading position to settle before selecting a passage.
  await expect(page.locator('.premium-top-bar').first()).toHaveClass(/--hidden/, { timeout: 10000 });
  await paragraph.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });

  const toolbar = page.locator('.text-selection-toolbar');
  await toolbar.getByRole('button', { name: 'Note', exact: true }).click({ timeout: 5000 });
  const note = page.getByRole('textbox', { name: 'Note' });
  await note.fill('Test note');
  const sheet = page.locator('.text-selection-toolbar--note-active');
  for (const size of [{ width: 390, height: 844 }, { width: 320, height: 390 }]) {
    await page.setViewportSize(size);
    await expect.poll(async () => {
      const box = await sheet.boundingBox();
      return box && box.x >= 10 && box.y >= 0 &&
        Math.abs(box.x * 2 + box.width - size.width) < 2 &&
        box.y + box.height <= size.height;
    }).toBe(true);
    await expect(sheet.getByRole('button', { name: 'Save Note' })).toBeInViewport();
    await expect(note).toHaveValue('Test note');
  }
});

test('Android holds and their release clicks leave the reading position alone', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 392, height: 820 });
  await page.goto('/?simulated_frame=true&android=true');
  await page.getByRole('button', { name: /^Read / }).first().click();
  const resume = page.getByRole('button', { name: 'Resume Reading', exact: true });
  const canvas = page.locator('.premium-reading-canvas:not(.paper-copy)');
  await expect(resume.or(canvas).first()).toBeVisible({ timeout: 20000 });
  if (await resume.isVisible()) await resume.click();
  await expect(page.locator('.premium-top-bar').first()).toHaveClass(/--hidden/, { timeout: 15000 });
  await expect(canvas).toHaveClass(/opacity-100/);
  await page.evaluate(async () => { await document.fonts.ready; });
  // Let the saved-position retry finish before simulating a new gesture.
  await page.waitForTimeout(650);
  const position = () => canvas.evaluate(el => [el.scrollTop, el.scrollLeft]);
  await canvas.evaluate(el => { el.scrollTop = 60; });
  await expect.poll(position).toEqual([60, 0]);
  const touch = { identifier: 1, clientX: 320, clientY: 360 };
  await canvas.dispatchEvent('touchstart', { touches: [touch] });
  // Hold past the old 550 ms activation threshold, then simulate WebView's compatibility click.
  await page.waitForTimeout(1100);
  await expect(position()).resolves.toEqual([60, 0]);
  await canvas.dispatchEvent('touchend', { changedTouches: [touch] });
  await canvas.dispatchEvent('click', touch);
  await expect(page.locator('.paper-copy')).toHaveCount(0);
  await expect(position()).resolves.toEqual([60, 0]);
});
