import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setImmediate as yieldToWorker } from 'node:timers/promises';

it.runIf(process.platform === 'win32').each(['reading', 'visual', 'analysis', 'standard', 'analysis-format', 'scene-range', 'background-only', 'layout-fix', 'metadata-patch', 'portrait-cutout', 'prompt-clean', 'renpy', 'renpy-bundled', 'renpy-live', 'scene-reuse', 'presentation', 'image-purity', 'portrait-live-sync', 'background-continuity', 'dialogue-anchors'])('starts the newest %s package among all package locations', async newest => {
  await yieldToWorker();
  const taskRoot = path.resolve('.task');
  fs.mkdirSync(taskRoot, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(taskRoot, '视觉启动 with spaces-'));
  try {
    const locations = { standard: 'release/win-unpacked', analysis: 'release/analysis-fix/win-unpacked', visual: 'release/visual-workflow/win-unpacked', reading: 'release/reading-first/win-unpacked', 'analysis-format': 'release/analysis-format/win-unpacked', 'scene-range': 'release/scene-range/win-unpacked', 'background-only': 'release/background-only/win-unpacked', 'layout-fix': 'release/layout-fix/win-unpacked', 'metadata-patch': 'release/metadata-patch/win-unpacked', 'portrait-cutout': 'release/portrait-cutout/win-unpacked', 'prompt-clean': 'release/prompt-clean/win-unpacked', renpy: 'release/renpy/win-unpacked', 'renpy-bundled': 'release/renpy-bundled/win-unpacked', 'renpy-live': 'release/renpy-live/win-unpacked', 'scene-reuse': 'release/scene-reuse/win-unpacked', presentation: 'release/presentation/win-unpacked', 'image-purity': 'release/image-purity/win-unpacked', 'portrait-live-sync': 'release/portrait-live-sync/win-unpacked', 'background-continuity': 'release/background-continuity/win-unpacked', 'dialogue-anchors': 'release/dialogue-anchors/win-unpacked' };
    for (const [kind, folder] of Object.entries(locations)) {
      const dir = path.join(fixture, folder);
      fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(dir, '2VN.exe'), 'fixture, never executed');
      const asar = path.join(dir, 'resources/app.asar');
      fs.writeFileSync(asar, kind);
      const date = new Date(kind === newest ? '2026-02-02T00:00:00Z' : kind === 'analysis' ? '2026-02-01T00:00:00Z' : '2026-01-01T00:00:00Z');
      fs.utimesSync(asar, date, date);
    }
    const source = fs.readFileSync('启动2VN.cmd', 'utf8');
    const starts = source.match(/^\s*start\s+""[^\r\n]*$/gmi) || [];
    expect(starts).toHaveLength(1);
    // Replace only the GUI process creation; keep the real >> "%INKSCENE_LOG%" 2>&1
    // redirection so the launch branch is actually exercised with a fresh log.
    const cmd = path.join(fixture, '启动2VN.cmd');
    fs.writeFileSync(cmd, source.replace(starts[0], '  start "" /b /wait cmd /d /c "echo CHOSEN: %INKSCENE_EXE%" >> "%INKSCENE_LOG%" 2>&1'));
    const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `call "${cmd}"`], {
      cwd: taskRoot, windowsHide: true, windowsVerbatimArguments: true, input: '\r\n', encoding: 'utf8', timeout: 25000
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const logsDir = path.join(fixture, 'logs');
    const logs = fs.readdirSync(logsDir).filter(name => /^startup-.*\.log$/i.test(name));
    expect(logs).toHaveLength(1);
    const text = fs.readFileSync(path.join(logsDir, logs[0]), 'utf8');
    expect(text).toContain(path.join(fixture, locations[newest as keyof typeof locations], '2VN.exe'));
    expect(text).toContain('CHOSEN');
  } finally {
    const resolved = path.resolve(fixture);
    if (!resolved.startsWith(taskRoot + path.sep) || !path.basename(resolved).startsWith('视觉启动 with spaces-')) throw Error('Unexpected cleanup path');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}, 30000);
