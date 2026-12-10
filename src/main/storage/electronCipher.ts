import { safeStorage } from 'electron';
import { plaintextCipher, type Cipher } from './secretStore';

/** safeStorage-backed cipher (async API, Electron 45+). Call after app 'ready'. */
export async function electronCipher(): Promise<Cipher> {
  const available = await safeStorage.isAsyncEncryptionAvailable();
  if (!available) return plaintextCipher;
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'os';
  return {
    mode: backend === 'basic_text' ? 'basic' : 'os',
    encrypt: async (s) => (await safeStorage.encryptStringAsync(s)).toString('base64'),
    decrypt: async (s) => (await safeStorage.decryptStringAsync(Buffer.from(s, 'base64'))).result,
  };
}
