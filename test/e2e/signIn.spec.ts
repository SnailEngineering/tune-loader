import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { devCreds, launch, proxy, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('a sign-in that ran out is explained, and a grown-up can renew it', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const out = join(userData, 'card-taken-out');
  const server = await proxy(creds!.server);
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, { ...creds!, server: server.url });
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await page.getByRole('button', { name: /Happy Songs/ }).click();
    await page.getByRole('button', { name: '➕ Put on my card' }).click();
    await page.getByRole('button', { name: '← Back' }).click();

    server.revoke();
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Ask a grown-up to sign you in again' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'OK' }).click();

    // The card again: the saved library is still there, with a word about why.
    renameSync(card, out);
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    renameSync(out, card);
    await expect(
      page.getByText('Ask a grown-up to sign you in again. You can still look around.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Happy Songs/ })).toBeVisible();

    renameSync(card, out);
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    const ava = page.getByRole('listitem').filter({ hasText: 'Ava' });
    await expect(ava).toContainText('needs to sign in again');
    await ava.getByRole('button', { name: 'Sign in again' }).click();
    const user = ava.getByLabel('Their Jellyfin username');
    const password = ava.getByLabel('Their Jellyfin password');
    await expect(user).toHaveValue(creds!.kids[0]!.name);
    const submit = ava.getByRole('button', { name: 'Sign in', exact: true });

    await password.fill('not-the-password');
    await submit.click();
    await expect(ava.getByRole('alert')).toHaveText('That username or password is not right.');

    await user.fill(creds!.kids[1]!.name);
    await password.fill(creds!.kids[1]!.password);
    await submit.click();
    await expect(ava.getByRole('alert')).toContainText("That's a different account.");
    await expect(ava).toContainText('needs to sign in again');

    await user.fill(creds!.kids[0]!.name);
    await password.fill(creds!.kids[0]!.password);
    await submit.click();
    await expect(ava).not.toContainText('needs to sign in again');
    await page.getByRole('button', { name: 'Done' }).click();

    renameSync(out, card);
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 60_000 });
    expect(readdirSync(join(card, 'Music', 'Sunny Band'))).toContain('Happy Songs (2019)');

    // The log a grown-up can open holds neither passwords nor sign-ins.
    const log = readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
    expect(log).toContain('signInKid failed');
    expect(log).toContain('unauthorized');
    expect(server.tokens.size).toBeGreaterThan(1);
    for (const secret of [...server.tokens, 'not-the-password', creds!.kids[1]!.password])
      expect(log).not.toContain(secret);
  } finally {
    await close();
    server.close();
  }
});
