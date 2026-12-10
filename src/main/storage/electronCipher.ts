import { safeStorage } from 'electron';
import type { Cipher } from './secretStore';

/** safeStorage-backed cipher. Call after app 'ready'. */
export function electronCipher(): Cipher {
  const available = safeStorage.isEncryptionAvailable();
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'os';
  const mode: Cipher['mode'] = !available ? 'none' : backend === 'basic_text' ? 'basic' : 'os';
  if (mode === 'none') {
    return {
      mode,
      encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'),
      decrypt: (s) => Buffer.from(s, 'base64').toString('utf8'),
    };
  }
  return {
    mode,
    encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')),
  };
}
