import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { bookPathKey, defaultBookPath, initPortableProfile, portableSaves, resolveBookPath, storedBookPath } from '../../src/main/portable-profile';

describe('便携版', () => {
  const a = path.resolve('便携 A');
  const b = path.resolve('便携 B');
  const name = '第一卷.inkscene';
  it('书架随目录迁移，同名前缀的外部路径保持原样', () => {
    const local = path.join(a, 'Data', 'Books', name);
    const external = path.join(a + '-old', name);
    expect(resolveBookPath(storedBookPath(local, a), b)).toBe(path.join(b, 'Data', 'Books', name));
    expect(storedBookPath(external, a)).toBe(external);
    expect(resolveBookPath(external, b)).toBe(external);
  });
  it('拒绝相对引用中的目录穿越、盘符和网络路径', () => {
    for (const bad of ['../x', './x', '.. /x', 'C:/x', '/x', '//server/x', 'x\\..\\y', 'x:y', '']) {
      expect(resolveBookPath('portable:/' + bad, a)).toBe('');
    }
  });
  it('普通版默认不启用，便携版使用独立目录并保留书架标识', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-portable-'));
    try {
      const launch = (dir: string) => initPortableProfile(path.join(dir, 'app.exe'));
      expect(launch(temp)).toBeUndefined();
      expect(defaultBookPath(name)).toBe(name);
      expect(portableSaves()).toBeUndefined();
      expect(fs.existsSync(path.join(temp, 'Data'))).toBe(false);
      const keys = ['原位置', '移动后'].map(folder => {
        const root = path.join(temp, folder);
        fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
        fs.writeFileSync(path.join(root, 'resources', 'portable.flag'), '');
        const profile = launch(root)!;
        expect(fs.existsSync(profile.userData)).toBe(true);
        expect(portableSaves()).toBe(path.join(root, 'Data', 'RenPy'));
        expect(defaultBookPath(name)).toBe(path.join(root, 'Data', 'Books', name));
        return bookPathKey(defaultBookPath(name));
      });
      expect(keys[0]).toBe(keys[1]);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
