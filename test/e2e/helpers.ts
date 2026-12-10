import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

export interface Launched {
  app: ElectronApplication;
  page: Page;
  userData: string;
  close: () => Promise<void>;
}

/** Launch the built app with a throwaway userData dir. */
export async function launch(
  userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-')),
  keep = false,
): Promise<Launched> {
  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', TUNE_LOADER_USER_DATA: userData },
  });
  const page = await app.firstWindow();
  return {
    app,
    page,
    userData,
    close: async () => {
      await app.close();
      if (!keep) rmSync(userData, { recursive: true, force: true });
    },
  };
}
