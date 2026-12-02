import { Entry } from '@napi-rs/keyring';
import type { SecretKey } from '@nabu/shared';

// Secrets live in the OS keychain (Windows Credential Manager, macOS Keychain,
// Secret Service on Linux). They never go into the database or into a model prompt.
const SERVICE = 'nabu';

export function getSecret(key: SecretKey): string | null {
  // Environment variables win, which keeps headless/dev runs simple.
  const envName = key.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  if (process.env[envName]) return process.env[envName]!;
  try {
    return new Entry(SERVICE, key).getPassword() ?? null;
  } catch {
    return null;
  }
}

export function setSecret(key: SecretKey, value: string | null): void {
  const entry = new Entry(SERVICE, key);
  if (value === null || value === '') {
    try {
      entry.deletePassword();
    } catch {
      /* not present */
    }
    return;
  }
  entry.setPassword(value);
}

export function hasSecret(key: SecretKey): boolean {
  return getSecret(key) !== null;
}
