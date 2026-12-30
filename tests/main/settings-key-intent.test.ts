import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { AppSettingsSchema } from '../../src/shared/schema';
import { getSessionImageKey, getSessionTextKey, saveSettings, setSessionImageKey, setSessionTextKey } from '../../src/main/settings';

// Conflicting requests must be rejected before touching the profile or safe storage.
vi.mock('electron', () => ({ app: {}, safeStorage: {} }));

it('rejects conflicting credential operations before modifying either saved value', async () => {
  const settings = AppSettingsSchema.parse({schemaVersion:1});
  const text = randomUUID(), image = randomUUID();
  setSessionTextKey(text);
  setSessionImageKey(image);
  try {
    for (const ops of [{text:randomUUID(),clearText:true},{image:randomUUID(),clearImage:true}]) {
      await expect(saveSettings(settings, ops)).rejects.toThrow('不能同时更新和清除');
      expect(getSessionTextKey()).toBe(text);
      expect(getSessionImageKey()).toBe(image);
    }
  } finally {
    setSessionTextKey('');
    setSessionImageKey('');
  }
});
