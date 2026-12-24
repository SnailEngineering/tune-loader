import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

const LIGHT = 'rgb(255, 248, 231)';
const DARK = 'rgb(27, 25, 22)';

test('a grown-up picks dark, and it is still dark next time', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  song(join(userData, 'music'), 'Band/Sunshine/01 - One.mp3');
  const first = await launch({ userData, keep: true });
  try {
    const { page, app } = first;
    const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
    expect(await source()).toBe('system');
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(join(userData, 'music'));
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'Add kid' }).click();
    await page.getByRole('button', { name: 'Grown-ups' }).click();

    await page.getByRole('button', { name: 'Settings' }).click();
    const root = page.locator('html');
    await page.getByRole('button', { name: 'Light', exact: false }).click();
    await expect(root).toHaveCSS('background-color', LIGHT);
    const dark = page.getByRole('button', { name: /Dark/ });
    await dark.click();
    await expect(root).toHaveCSS('background-color', DARK);
    await expect(dark).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await first.close();
  }

  const { page, close } = await launch({ userData });
  try {
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    await expect(page.locator('html')).toHaveCSS('background-color', DARK);
  } finally {
    await close();
  }
});

test("text on a kid's yellow button is dark", async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  song(join(userData, 'music'), 'Band/Sunshine/01 - One.mp3');
  const { page, close } = await launch({ userData });
  try {
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(join(userData, 'music'));
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'color #F5B800' }).click();
    await page.getByRole('button', { name: 'Add kid' }).click();
    await page.getByRole('button', { name: 'Just look around' }).click();
    await page.getByRole('button', { name: /Ava/ }).click();
    const chip = page.getByRole('button', { name: /Ava's music/ });
    await expect(chip).toHaveCSS('background-color', 'rgb(245, 184, 0)');
    await expect(chip).toHaveCSS('color', 'rgb(27, 27, 31)');
  } finally {
    await close();
  }
});
