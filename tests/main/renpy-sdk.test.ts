import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { SpawnOptions } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRenpyWindows,
  detectRenpySdk,
  generateRenpyTemplate,
  launchRenpyGame,
  lintRenpyProject,
  resolveRenpySdk,
  type RenpyCommandReport,
  type RenpySdk,
  type RenpySpawnFn
} from '../../src/main/renpy/sdk';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'inkscene-renpy-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface SdkFixture {
  root: string;
  executable: string;
  script: string;
  launcherDir: string;
  guiDir: string;
  sdk: RenpySdk;
}

function makeSdk(options: {
  rootName?: string;
  version?: string;
  versionFile?: boolean;
  runtime?: string;
  buildSource?: string | null;
} = {}): SdkFixture {
  const base = tempDir();
  const root = options.rootName ? path.join(base, options.rootName) : base;
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'renpy.py'), '# fixture renpy.py\n', 'utf8');
  const script = path.join(root, 'renpy.py');

  fs.mkdirSync(path.join(root, 'launcher', 'game'), { recursive: true });
  fs.mkdirSync(path.join(root, 'gui', 'game'), { recursive: true });
  fs.mkdirSync(path.join(root, 'renpy'), { recursive: true });

  const runtime = options.runtime ?? 'py3-windows-x86_64';
  const runtimeDir = path.join(root, 'lib', runtime);
  fs.mkdirSync(runtimeDir, { recursive: true });
  const executable = path.join(runtimeDir, 'python.exe');
  fs.writeFileSync(executable, 'fixture python', 'utf8');

  if (options.versionFile !== false) {
    fs.writeFileSync(
      path.join(root, 'renpy', 'version.py'),
      `version = "${options.version ?? '8.6.1'}"\nversion_tuple = (8, 6, 1)\n`,
      'utf8'
    );
  }
  if (options.buildSource !== null) {
    fs.writeFileSync(
      path.join(root, 'renpy', 'build.py'),
      options.buildSource ?? 'def package_win(self):\n    pass\ndef package_linux(self):\n    pass\n',
      'utf8'
    );
  }

  const launcherDir = path.join(root, 'launcher');
  const guiDir = path.join(root, 'gui');
  return {
    root,
    executable,
    script,
    launcherDir,
    guiDir,
    sdk: {
      root,
      version: options.version ?? '8.6.1',
      executable,
      script,
      launcherDir,
      guiDir,
      pythonRuntime: runtime
    }
  };
}

function makeProject(name = 'project with space'): string {
  const project = path.join(tempDir(), name);
  fs.mkdirSync(path.join(project, 'game'), { recursive: true });
  return project;
}

it('defaults to the bundled SDK and preserves an explicit custom SDK choice', async () => {
  const bundled = makeSdk({ rootName: '内置 SDK' });
  const custom = makeSdk({ rootName: '自选 SDK', version: '8.5.3' });
  expect(await resolveRenpySdk(' ', bundled.root)).toMatchObject({ root: bundled.root, version: '8.6.1' });
  expect(await resolveRenpySdk(custom.root, bundled.root)).toMatchObject({ root: custom.root, version: '8.5.3' });
  await expect(resolveRenpySdk('', path.join(bundled.root, 'missing'))).rejects.toThrow(/内置 Ren’Py SDK 不可用/);
  await expect(resolveRenpySdk(path.join(custom.root, 'missing'), bundled.root)).rejects.toThrow(/目录不存在/);
});

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  readonly killCalls: number[] = [];
  readonly kill = vi.fn((_signal?: NodeJS.Signals | number) => {
    this.killCalls.push(1);
    if (this.exitCode === null) this.exitCode = 0;
    return true;
  });
}

interface FakePlan {
  stdout?: string;
  stderr?: string;
  code?: number;
  signal?: NodeJS.Signals | null;
  error?: Error;
  delayMs?: number;
  onComplete?: () => void;
}

interface SpawnCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function makeRunner(handler: (args: string[], options: SpawnOptions) => FakePlan) {
  const calls: SpawnCall[] = [];
  const children: FakeChild[] = [];
  const spawnFn: RenpySpawnFn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new FakeChild();
    children.push(child);
    const plan = handler(args, options);
    if (plan.error) {
      setImmediate(() => child.emit('error', plan.error));
      return child as never;
    }
    const complete = () => {
      plan.onComplete?.();
      if (plan.stdout) child.stdout.write(plan.stdout);
      if (plan.stderr) child.stderr.write(plan.stderr);
      setImmediate(() => {
        child.exitCode = plan.code ?? 0;
        child.emit('close', plan.code ?? 0, plan.signal ?? null);
      });
    };
    if (plan.delayMs !== undefined) setTimeout(complete, plan.delayMs);
    else setImmediate(complete);
    return child as never;
  };
  return { spawnFn, calls, children };
}

const HELP = {
  lint: 'usage: renpy.py <project> lint [--error-code]\n',
  run: 'usage: renpy.py <project> run\n',
  generate: 'usage: renpy.py launcher generate_gui <project> --start [--language LANG]\n',
  distribute: 'usage: renpy.py <project> distribute --destination DIR --package PACKAGE\n',
  version: 'usage: renpy.py [--version]\n'
};

function commandHelpText(args: string[]): string {
  if (args.includes('generate_gui')) return HELP.generate;
  if (args.includes('lint')) return HELP.lint;
  if (args.includes('distribute')) return HELP.distribute;
  if (args.includes('run')) return HELP.run;
  return HELP.version;
}

function assertSafeSpawn(call: SpawnCall, cwd: string, windowsHide: boolean) {
  expect(call.options.shell).toBe(false);
  expect(call.options.cwd).toBe(cwd);
  expect(call.options.windowsHide).toBe(windowsHide);
  expect(call.options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
  expect(call.options.env?.PYTHONIOENCODING).toBe('utf-8');
  expect(call.options.env?.PYTHONUTF8).toBe('1');
  expect(call.options.env?.PYTHONPATH).toBeUndefined();
  expect(call.options.env?.PYTHONHOME).toBeUndefined();
  expect(call.options.env?.RENPY_SAVE_DIR).toBeUndefined();
  expect(call.options.env?.RENPY_PATH).toBeUndefined();
}

describe('detectRenpySdk', () => {
  it('detects the exact SDK read-only from official metadata', async () => {
    const fixture = makeSdk({ version: '8.6.1' });
    const sdk = await detectRenpySdk(fixture.root);
    expect(sdk.root).toBe(fixture.root);
    expect(sdk.version).toBe('8.6.1');
    expect(sdk.executable).toBe(fixture.executable);
    expect(sdk.script).toBe(fixture.script);
    expect(sdk.launcherDir).toBe(fixture.launcherDir);
    expect(sdk.guiDir).toBe(fixture.guiDir);
    expect(sdk.pythonRuntime).toBe('py3-windows-x86_64');
  });

  it('discovers alternate SDK Python runtime directories', async () => {
    const fixture = makeSdk({ runtime: 'py3-windows-arm64' });
    const sdk = await detectRenpySdk(fixture.root);
    expect(sdk.executable).toBe(fixture.executable);
    expect(sdk.pythonRuntime).toBe('py3-windows-arm64');
  });

  it('fails closed listing every missing SDK component', async () => {
    const fixture = makeSdk();
    fs.rmSync(path.join(fixture.root, 'gui', 'game'), { recursive: true, force: true });
    fs.rmSync(fixture.executable);
    await expect(detectRenpySdk(fixture.root)).rejects.toThrow(/gui\/game.*python\.exe|python\.exe.*gui\/game/);
  });

  it('never accepts a system Python or a SDK without renpy.py', async () => {
    const fixture = makeSdk();
    fs.rmSync(path.join(fixture.root, 'renpy.py'));
    await expect(detectRenpySdk(fixture.root)).rejects.toThrow(/renpy\.py/);
  });

  it('probes --version through the SDK Python with a stripped environment', async () => {
    const fixture = makeSdk({ versionFile: false });
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.version };
      if (args.includes('--version')) return { stdout: "Ren'Py 8.5.3\n" };
      return { stdout: '' };
    });
    const sdk = await detectRenpySdk(fixture.root, {
      spawnFn: runner.spawnFn,
      env: { PATH: 'C:\\Windows', PYTHONPATH: 'C:\\evil', RENPY_SAVE_DIR: 'C:\\evil' }
    });
    expect(sdk.version).toBe('8.5.3');
    expect(runner.calls).toHaveLength(2);
    expect(runner.calls[0].args).toEqual(['-B', fixture.script, '--help']);
    expect(runner.calls[1].args).toEqual(['-B', fixture.script, '--version']);
    assertSafeSpawn(runner.calls[1], fixture.root, true);
  });

  it('rejects an unsupported Python 2 era version', async () => {
    const fixture = makeSdk({ version: '7.6.3' });
    await expect(detectRenpySdk(fixture.root)).rejects.toThrow(/不受支持/);
  });

  it('rejects an unverifiable version when metadata is absent and --version is unsupported', async () => {
    const fixture = makeSdk({ versionFile: false });
    const runner = makeRunner(() => ({ stdout: 'usage: renpy.py' }));
    await expect(detectRenpySdk(fixture.root, { spawnFn: runner.spawnFn })).rejects.toThrow(/无法验证/);
  });
});

describe('lintRenpyProject', () => {
  it('requires --error-code help validation and persists UTF-8 output', async () => {
    const fixture = makeSdk();
    const project = makeProject('项目 目录');
    const logDir = tempDir('logs 目录 ');
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.lint };
      return {
        stdout: 'Warnings:\ngame/script.rpy:12: unused image tag\n警告：测试中文输出\nStatistics:\n  lines 10\n',
        code: 0
      };
    });

    const report = await lintRenpyProject(fixture.sdk, project, logDir, {
      spawnFn: runner.spawnFn,
      env: { PATH: 'C:\\Windows', PYTHONPATH: 'C:\\evil', RENPY_SAVE_DIR: 'C:\\evil' }
    });

    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([
      'game/script.rpy:12: unused image tag',
      '警告：测试中文输出'
    ]);
    expect(report.command?.slice(0, 5)).toEqual([
      fixture.executable, '-B', fixture.script, project, 'lint'
    ]);
    expect(report.command?.[5]).toBe('--error-code');
    expect(runner.calls).toHaveLength(2);
    assertSafeSpawn(runner.calls[1], fixture.root, true);
    const log = fs.readFileSync(report.logPath, 'utf8');
    expect(log).toContain('game/script.rpy:12: unused image tag');
    expect(log).toContain('警告：测试中文输出');
    expect(log).toContain('--error-code');
    expect(path.isAbsolute(report.logPath)).toBe(true);
  });

  it('fails closed without running lint when --error-code is not advertised', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const logDir = tempDir();
    const runner = makeRunner(() => ({ stdout: 'usage: renpy.py <project> lint\n' }));

    const report = await lintRenpyProject(fixture.sdk, project, logDir, {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/--error-code/);
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].args).toContain('--help');
    expect(fs.readFileSync(report.logPath, 'utf8')).toContain('--error-code');
  });

  it('reports nonzero lint failures with errors and warnings', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.lint };
      return {
        stderr: 'Warnings:\ngame/script.rpy:3: deprecated show\nErrors:\ngame/script.rpy:5: error: invalid statement\n',
        code: 1
      };
    });

    const report = await lintRenpyProject(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.exitCode).toBe(1);
    expect(report.errors).toEqual([
      'game/script.rpy:5: error: invalid statement'
    ]);
    expect(report.warnings).toEqual(['game/script.rpy:3: deprecated show']);
    expect(report.detail).toMatch(/退出码 1/);
  });

  it('never claims zero errors when an explicit error line accompanies exit 0', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.lint };
      return { stdout: 'error: contradictory failure\n', code: 0 };
    });

    const report = await lintRenpyProject(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/error/);
  });

  it('times out by killing only its own child and persists the result', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.lint };
      return { stdout: 'still working\n', delayMs: 150 };
    });

    const report = await lintRenpyProject(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn,
      timeoutMs: 25
    });

    expect(report.ok).toBe(false);
    expect(report.timedOut).toBe(true);
    expect(runner.children[1].killCalls).toHaveLength(1);
    expect(fs.readFileSync(report.logPath, 'utf8')).toContain('timedOut=true');
  });

  it('bounds persisted output', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.lint };
      return { stdout: `Warnings:\n${'x'.repeat(500)}\n`, code: 0 };
    });

    const report = await lintRenpyProject(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn,
      maxStreamBytes: 64,
      helpTimeoutMs: 10_000
    });

    expect(fs.readFileSync(report.logPath, 'utf8')).toContain('[输出超出上限');
  });
});

describe('generateRenpyTemplate', () => {
  it('runs the official launcher generator with --start and Chinese localization', async () => {
    const fixture = makeSdk();
    const project = path.join(tempDir(), 'staging 项目');
    fs.mkdirSync(project, { recursive: true });
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.generate };
      return {
        code: 0,
        onComplete: () => {
          fs.mkdirSync(path.join(project, 'game'), { recursive: true });
          for (const file of ['options.rpy', 'gui.rpy', 'screens.rpy']) {
            fs.writeFileSync(path.join(project, 'game', file), '# generated\n', 'utf8');
          }
        }
      };
    });

    const report = await generateRenpyTemplate(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(true);
    expect(report.command).toEqual([
      fixture.executable, '-B', fixture.script,
      fixture.launcherDir, 'generate_gui', project, '--start',
      '--language', 'simplified_chinese'
    ]);
    expect(runner.calls).toHaveLength(2);
    assertSafeSpawn(runner.calls[1], fixture.root, true);
    expect(report.detail).toContain('options.rpy');
    expect(fs.readFileSync(report.logPath, 'utf8')).toContain('generate_gui');
  });

  it('only omits localization when the SDK help does not advertise it', async () => {
    const fixture = makeSdk();
    const project = path.join(tempDir(), 'staging');
    fs.mkdirSync(project, { recursive: true });
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: 'usage: generate_gui <project> --start\n' };
      return {
        code: 0,
        onComplete: () => {
          fs.mkdirSync(path.join(project, 'game'), { recursive: true });
          for (const file of ['options.rpy', 'gui.rpy', 'screens.rpy']) {
            fs.writeFileSync(path.join(project, 'game', file), '# generated\n', 'utf8');
          }
        }
      };
    });

    const report = await generateRenpyTemplate(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(true);
    expect(report.command).not.toContain('--language');
    expect(report.warnings.join('')).toMatch(/--language/);
  });

  it('fails after generation when required template files are missing or empty', async () => {
    const fixture = makeSdk();
    const project = path.join(tempDir(), 'staging');
    fs.mkdirSync(project, { recursive: true });
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.generate };
      return {
        code: 0,
        onComplete: () => {
          fs.mkdirSync(path.join(project, 'game'), { recursive: true });
          fs.writeFileSync(path.join(project, 'game', 'options.rpy'), '# ok\n', 'utf8');
          fs.writeFileSync(path.join(project, 'game', 'gui.rpy'), '', 'utf8');
        }
      };
    });

    const report = await generateRenpyTemplate(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/gui\.rpy/);
    expect(report.detail).toMatch(/screens\.rpy/);
  });

  it('refuses to write a staging project inside the SDK', async () => {
    const fixture = makeSdk();
    const project = path.join(fixture.root, 'staging');
    fs.mkdirSync(project, { recursive: true });
    const runner = makeRunner(() => ({ stdout: HELP.generate }));

    const report = await generateRenpyTemplate(fixture.sdk, project, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/SDK/);
    expect(runner.calls).toHaveLength(0);
    expect(fs.existsSync(path.join(project, 'game'))).toBe(false);
  });
});

describe('buildRenpyWindows', () => {
  it('requires distribute flags, package win source support, and a generated win zip', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const destination = path.join(tempDir(), 'release 目录');
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.distribute };
      return {
        code: 0,
        onComplete: () => {
          fs.writeFileSync(path.join(destination, 'MyGame-win.zip'), Buffer.from('zip fixture'));
        }
      };
    });

    const report = await buildRenpyWindows(fixture.sdk, project, destination, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(true);
    expect(report.command).toEqual([
      fixture.executable, '-B', fixture.script, path.join(fixture.root, 'launcher'), 'distribute', project,
      '--destination', destination, '--package', 'win'
    ]);
    expect(report.detail).toContain('MyGame-win.zip');
    expect(runner.calls).toHaveLength(2);
    assertSafeSpawn(runner.calls[1], fixture.root, true);
  });

  it('fails on a nonzero build even if a zip exists', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const destination = path.join(tempDir(), 'release');
    const runner = makeRunner(args => {
      if (args.includes('--help')) return { stdout: HELP.distribute };
      return {
        code: 3,
        onComplete: () => {
          fs.writeFileSync(path.join(destination, 'MyGame-win.zip'), Buffer.from('zip fixture'));
        }
      };
    });

    const report = await buildRenpyWindows(fixture.sdk, project, destination, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.exitCode).toBe(3);
  });

  it('fails when the build exits 0 but no Windows zip was generated', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const destination = path.join(tempDir(), 'release');
    const runner = makeRunner(args =>
      args.includes('--help') ? { stdout: HELP.distribute } : { code: 0, stdout: 'built\n' });

    const report = await buildRenpyWindows(fixture.sdk, project, destination, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/Windows 发行包|win.zip/);
  });

  it('rejects an SDK build source that does not declare package win', async () => {
    const fixture = makeSdk({ buildSource: 'def package_linux(self):\n    pass\n' });
    const project = makeProject();
    const destination = path.join(tempDir(), 'release');
    const runner = makeRunner(() => ({ stdout: HELP.distribute }));

    const report = await buildRenpyWindows(fixture.sdk, project, destination, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/win/);
    expect(runner.calls).toHaveLength(0);
  });

  it('refuses a destination inside the SDK before creating it', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const destination = path.join(fixture.root, 'release');
    const runner = makeRunner(() => ({ stdout: HELP.distribute }));

    const report = await buildRenpyWindows(fixture.sdk, project, destination, tempDir(), {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(fs.existsSync(destination)).toBe(false);
    expect(runner.calls).toHaveLength(0);
  });
});

describe('launchRenpyGame', () => {
  it('runs in a visible window, handles async exit, and calls onExit once', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args =>
      args.includes('--help')
        ? { stdout: HELP.run }
        : { stdout: 'game stdout\n', code: 0 });
    const onExit = vi.fn();

    const report = await launchRenpyGame(fixture.sdk, project, tempDir(), onExit, {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(true);
    expect(report.command).toEqual([
      fixture.executable, '-B', fixture.script, project, 'run'
    ]);
    expect(runner.calls).toHaveLength(2);
    assertSafeSpawn(runner.calls[0], fixture.root, true);
    assertSafeSpawn(runner.calls[1], fixture.root, false);
    expect(onExit).toBeCalledTimes(1);
    expect(onExit.mock.calls[0][0]).toMatchObject({ ok: true, logPath: report.logPath });
  });

  it('reports spawn errors through both the promise and callback', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args =>
      args.includes('--help')
        ? { stdout: HELP.run }
        : { error: new Error('spawn EACCES') });
    const onExit = vi.fn();

    const report = await launchRenpyGame(fixture.sdk, project, tempDir(), onExit, {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/EACCES/);
    expect(onExit).toBeCalledTimes(1);
    expect(onExit.mock.calls[0][0].ok).toBe(false);
  });

  it('handles a fast exit and calls the callback exactly once', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args =>
      args.includes('--help')
        ? { stdout: HELP.run }
        : { code: 0 });
    const onExit = vi.fn();

    const report = await launchRenpyGame(fixture.sdk, project, tempDir(), onExit, {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(true);
    expect(onExit).toBeCalledTimes(1);
  });

  it('applies any launch timeout only to the owned child', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const runner = makeRunner(args =>
      args.includes('--help')
        ? { stdout: HELP.run }
        : { delayMs: 120, stdout: 'running\n' });
    const onExit = vi.fn();

    const report = await launchRenpyGame(fixture.sdk, project, tempDir(), onExit, {
      spawnFn: runner.spawnFn,
      launchTimeoutMs: 25
    });

    expect(report.ok).toBe(false);
    expect(report.timedOut).toBe(true);
    expect(runner.children[1].killCalls).toHaveLength(1);
    expect(onExit).toBeCalledTimes(1);
  });

  it('rejects callers that substitute a dangerous executable before spawning', async () => {
    const fixture = makeSdk();
    const project = makeProject();
    const evil = path.join(tempDir(), 'evil.bat');
    fs.writeFileSync(evil, '@echo off\n', 'utf8');
    const runner = makeRunner(() => ({ stdout: HELP.run }));
    const onExit = vi.fn();
    const badSdk: RenpySdk = {
      root: fixture.root,
      version: '8.6.1',
      executable: path.join(path.dirname(fixture.root), 'python.exe'),
      script: fixture.script
    };
    fs.writeFileSync(badSdk.executable, 'outside', 'utf8');

    const report = await launchRenpyGame(badSdk, project, tempDir(), onExit, {
      spawnFn: runner.spawnFn
    });

    expect(report.ok).toBe(false);
    expect(report.detail).toMatch(/python\.exe/);
    expect(onExit).toBeCalledTimes(1);
    expect(runner.calls).toHaveLength(0);
  });
});
