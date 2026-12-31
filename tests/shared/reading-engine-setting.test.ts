import { describe, expect, it } from 'vitest';
import { AppSettingsSchema } from '@shared/schema';

describe('默认阅读引擎设置（向后兼容）', () => {
  it('旧版设置对象没有 readingEngine 时按默认 live 读取', () => {
    const parsed = AppSettingsSchema.parse({ schemaVersion: 1 });
    expect(parsed.readingEngine).toBe('live');
    expect(parsed.schemaVersion).toBe(1);
  });

  it('迁移旧版阅读偏好，保留窗口设置并移除旧字号', () => {
    const parsed = AppSettingsSchema.parse({ schemaVersion: 1, readingEngine: 'classic', fontSize:18, separateReader:true });
    expect(parsed.readingEngine).toBe('live');
    expect(parsed.separateReader).toBe(true);
    expect(parsed).not.toHaveProperty('fontSize');
  });

  it('可以保存并再次解析实时阅读设置，不改变其他既有字段', () => {
    const settings = AppSettingsSchema.parse({
      schemaVersion: 1,
      readingEngine: 'live',
      textProvider: { model: 'local-model', baseUrl: 'http://127.0.0.1:11434/v1' },
      renpy: { sdkDirectory: '', exportDirectory: 'D:\\Exports' }
    });
    const again = AppSettingsSchema.parse({ ...settings });
    expect(again.readingEngine).toBe('live');
    expect(again.renpy.exportDirectory).toBe('D:\\Exports');
    expect(again.textProvider.model).toBe('local-model');
  });

  it('拒绝未知引擎值，避免静默回退到错误模式', () => {
    expect(AppSettingsSchema.safeParse({ schemaVersion: 1, readingEngine: 'renpy' }).success).toBe(false);
  });
});
