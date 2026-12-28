import { crc32, deflateSync } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RenpyAction, RenpyInspection, RenpyJobStatus, RenpyMode } from '../../shared/renpy-api';
import { createRenpyStory, type RenpyStory } from './story';
import { renderRenpyFiles } from './script';
import { readerIcons } from './reader-art';
import { appIcon } from '../brand';
import readerGlass from './reader-glass.rpy?raw';
import portraitStage from './portrait-stage.rpy?raw';
import presentationScreen from './presentation-screen.rpy?raw';
import { installRenpyFontFallback, RENPY_PRIMARY_FONT as FONT_NAME } from './fonts';
import {
  buildRenpyWindows, generateRenpyGuiImages, generateRenpyTemplate, launchRenpyGame, lintRenpyProject,
  type RenpyCommandReport, type RenpySdk
} from './sdk';

interface JobDependencies {
  dataDirectory: string;
  fontResources: () => string;
  settings: () => Promise<{ sdkDirectory: string; exportDirectory: string }>;
  resolveSdk: (directory: string) => Promise<RenpySdk>;
  chooseDestination: () => Promise<string | null>;
  validateImage?: (bytes: Buffer, cutout?: boolean) => boolean;
}

function ramp(width: number, height: number, alpha: (x: number, y: number) => number) {
  const chunk = (tag: string, data: Buffer) => {
    const payload = Buffer.concat([Buffer.from(tag), data]);
    const length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, crc]);
  };
  const header = Buffer.from('00000001000002d00806000000', 'hex');
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  const stride = width * 4 + 1;
  const rows = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rows.set([6, 14, 21, Math.round(alpha(x, y) * 255)], y * stride + 1 + x * 4);
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

function ease(p: number) {
  const t = Math.max(0, Math.min(1, p));
  return t * t * (3 - 2 * t);
}

// Shared by new exports and existing live-v6 workspaces.
export function portraitFiles(): [string, Buffer][] {
  return [
    ...readerIcons(),
    ['2vn-icon.png', appIcon],
    ['inkscene_glass.rpy', Buffer.from(readerGlass)],
    // Nine-slice alpha masks. A one-pixel antialiased edge stays sharp at any width.
    ...[10, 24].map((r): [string, Buffer] => {
      const n = 2 * r + 2;
      return [`ink_ui_round_${r}.png`, ramp(n, n, (x, y) => {
        const dx = Math.max(0, Math.abs(x + .5 - n / 2) - 1);
        const dy = Math.max(0, Math.abs(y + .5 - n / 2) - 1);
        return Math.min(1, Math.max(0, r + .5 - Math.hypot(dx, dy)));
      })];
    }),
    ['inkscene_portrait_stage.rpy', Buffer.from(portraitStage)],
    ['inkscene_cine_left.png', ramp(1280, 1, x => .96 * (1 - ease((x-260)/560)))],
    ['inkscene_cine_right.png', ramp(1280, 1, x => .96 * ease((x-460)/560))],
    ['inkscene_cine_bottom.png', ramp(1, 720, (_, y) => .98 * ease((y-254)/318))],
    ['inkscene_cine_top.png', ramp(1, 720, (_, y) => .98 * (1 - ease((y-148)/318)))],
    ['inkscene_adv.png', ramp(1, 720, (_, y) => 0.92 * ease((y - 306) / 300))],
    ['inkscene_dialogue_veil.png', ramp(320, 180, (x, y) =>
      .46 * (1 - ease((x - 120) / 208)) * ease((y - 72) / 48) * (1 - ease((y - 148) / 32)))],
    ['inkscene_feather.png', ramp(1, 256, (_, y) => 1 - ease(y / 255))],
    ['inkscene_shadow.png', ramp(129, 65, (x, y) =>
      0.28 * (1 - ease(Math.hypot((x - 64) / 64, (y - 32) / 32))))]
  ];
}

export function renpySaveId(id:string, source:string, mode:string) {
  const saveMode = mode === 'text' || mode === 'visual' ? mode+'-presentation-v3' : mode;
  return 'inkscene-'+digest(id).slice(0,16)+'-'+source.slice(0,12)+'-'+saveMode;
}

function digest(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function within(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function existingDirectory(directory: string) {
  if (!path.isAbsolute(directory)) throw new Error('请选择有效的本地绝对目录。');
  const real = await fs.realpath(directory);
  if (!(await fs.stat(real)).isDirectory()) throw new Error('选择的路径不是目录。');
  return real;
}

async function regularFile(file: string) {
  const info = await fs.lstat(file).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  return info?.isFile() ? info : null;
}

export async function writeFiles(stage: string, files: Map<string, string | Buffer>) {
  for (const [relative, contents] of files) {
    if (relative.split('/').some(part => !/^[\w-][\w.-]*$/.test(part) || part.endsWith('.'))) {
      throw new Error(`无效的 Ren’Py 资源相对路径：${relative}`);
    }
    const target = path.join(stage, ...relative.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    const parent = await fs.realpath(path.dirname(target));
    if (!within(stage, parent)) throw new Error('导出资源路径越过了项目目录。');
    await fs.writeFile(target, contents, { flag: 'wx' });
  }
}

function replaceDefinition(source: string, key: string, value: string) {
  const escaped = key.replace(/\./g, '\\.');
  const pattern = new RegExp(`^([ \\t]*define[ \\t]+${escaped}[ \\t]*=)[^\\r\\n]*`, 'm');
  if (!pattern.test(source)) throw new Error(`当前 SDK 模板缺少 ${key}。请使用兼容的 Ren’Py 8 SDK。`);
  return source.replace(pattern, (_line, prefix) => `${prefix} ${value}`);
}

function displayTitle(title: string) {
  return JSON.stringify(title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\[{〖]/gu, '$&$&'));
}

/**
 * Replace only the SDK's official `screen say(who, what)` definition with the
 * shared 2VN presentation screen. Everything else in screens.rpy (history,
 * preferences, quick menu, hide/auto-forward and save/load) is left untouched.
 */
export function applyPresentationScreen(source: string): string {
  const lines = source.split(/\r?\n/);
  const replacement = presentationScreen.trim().split(/\r?\n/);
  // Replace the entire previously injected block on an existing live workspace.
  const installed = lines.findIndex(line => line === '# InkScene shared presentation screen.' || line === '# 2VN shared presentation screen.');
  const last = lines.indexOf('screen inkscene_pending_background():', installed);
  if (installed >= 0 && last > installed) {
    let end = last + 1;
    while (end < lines.length && (lines[end].trim() === '' || /^[ \t]/.test(lines[end]))) end++;
    return [...lines.slice(0, installed), ...replacement, '', ...lines.slice(end)].join('\n');
  }
  const start = lines.findIndex(line => /^screen\s+say\s*\(/.test(line));
  if (start < 0) throw new Error('当前 SDK 模板缺少官方 say 画面，请使用兼容的 Ren\'Py 8 SDK。');
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^[ \t]/.test(lines[end]))) end++;
  return [...lines.slice(0, start), ...replacement, '', ...lines.slice(end)].join('\n');
}

/**
 * Live reading is a template/save-identity mode, not a new `RenpyMode`.
 * Keeping the shared API type unchanged avoids splitting export behaviour.
 */
export type RenpyTemplateMode = RenpyMode | `live-${string}`;

export async function configureTemplate(
  stage: string,
  sdk: RenpySdk,
  story: RenpyStory,
  mode: RenpyTemplateMode,
  fontResources: string
) {
  const game = path.join(stage, 'game');
  const fontCandidates = [path.join(game, FONT_NAME), ...[
    'launcher/game/sdk-fonts', 'sdk-fonts', 'tutorial/game', 'renpy/common', 'gui/game'
  ].map(relative => path.join(sdk.root, relative, FONT_NAME))];
  let font: string | undefined;
  for (const file of fontCandidates) {
    const info = await regularFile(file);
    if (info && info.size > 100_000 && info.size <= 64 * 1024 * 1024) {
      font = file;
      break;
    }
  }
  if (!font) throw new Error('当前 SDK 缺少官方中文字体 SourceHanSansLite.ttf，请选用完整的 Ren’Py 8 SDK。');
  const fontDirectory = path.join(game, 'fonts');
  await fs.mkdir(fontDirectory, { recursive: true });
  await fs.copyFile(font, path.join(fontDirectory, FONT_NAME), constants.COPYFILE_EXCL);
  let licenseFound = false;
  for (const relative of ['doc/license.html', 'doc/html/license.html', 'LICENSE.txt', 'LICENSE']) {
    const license = path.join(sdk.root, relative);
    if (!(await regularFile(license))) continue;
    const contents = await fs.readFile(license, 'utf8');
    if (!/Source Han Sans/i.test(contents) || !/SIL OPEN FONT LICENSE/i.test(contents)) continue;
    const extension = path.extname(relative) === '.html' ? 'html' : 'txt';
    await fs.writeFile(path.join(fontDirectory, `renpy-license.${extension}`), contents, { flag: 'wx' });
    licenseFound = true;
    break;
  }
  if (!licenseFound) throw new Error('当前 SDK 缺少中文字体许可说明，请选用完整的 Ren’Py SDK。');

  const guiPath = path.join(game, 'gui.rpy');
  let gui = await fs.readFile(guiPath, 'utf8');
  for (const variable of ['gui.text_font', 'gui.name_text_font', 'gui.interface_text_font']) {
    gui = replaceDefinition(gui, variable, `"fonts/${FONT_NAME}"`);
  }
  // Allow the SDK history viewport to fit variable-height CJK entries.
  gui = gui.replace(/^define gui\.history_height = .*$/m, 'define gui.history_height = None');
  await fs.writeFile(guiPath, gui, 'utf8');
  await installRenpyFontFallback(game, fontResources);

  const nvl = ramp(1, 720, (_, y) => ease(y / 280) * (0.87 - 0.36 * ease((y - 555) / 200)));
  await fs.writeFile(path.join(game, 'inkscene_nvl.png'), nvl);
  await Promise.all(portraitFiles().map(([name, bytes]) => fs.writeFile(path.join(game, name), bytes)));
  const screensPath = path.join(game, 'screens.rpy');
  const quickLabels: Record<string, string> = {
    Back: '回退', History: '历史', Skip: '快进', Auto: '自动', Save: '存档', 'Q.Save': '快存', 'Q.Load': '快读', Prefs: '偏好'
  };
  const screens = applyPresentationScreen(await fs.readFile(screensPath, 'utf8'))
    .replace(/screen history\(\):(?:\n(?:[ \t].*|(?=\n)))+/, block =>
      block.replace(/^( +)tag menu$/m, '$&\n$1add Solid("#101314fa")')
        .replace(/^( +)text what:$/m, '$&\n$1    properties inkscene_type(22, 400)')
        .replace(/^( +)label h\.who:$/m, '$&\n$1    text_font inkscene_type(22, 600)["font"]\n$1    text_shaper "harfbuzz"\n$1    text_axis inkscene_type(22, 600)["axis"]'))
    .replace(/screen quick_menu\(\):(?:\n(?:[ \t].*|(?=\n)))+/g, block =>
      block.replace(/^([ \t]+)if quick_menu:/m, '$1use inkscene_cinema_edge\n$1if quick_menu and (not inkscene_stage or inkscene_tools):')
        .replace(/textbutton _\("([^"]+)"\)/g, (button, label) =>
        Object.hasOwn(quickLabels, label) ? 'textbutton "' + quickLabels[label] + '"' : button));
  await fs.writeFile(screensPath, screens, 'utf8');

  const optionsPath = path.join(game, 'options.rpy');
  const gameId = `inkscene-${digest(story.projectId).slice(0, 16)}`;
  const saveId = renpySaveId(story.projectId,story.sourceSha256,mode);
  let options = await fs.readFile(optionsPath, 'utf8');
  options = replaceDefinition(options, 'config.name', displayTitle(story.title));
  options = replaceDefinition(options, 'build.name', JSON.stringify(gameId));
  options = replaceDefinition(options, 'config.save_directory', JSON.stringify(saveId));
  options += '\n# 2VN export\ndefine config.old_substitutions = True\ndefault preferences.skip_unseen = False\n';
  await fs.writeFile(optionsPath, options, 'utf8');

  // The official starter sample supplies its own start label. Our exporter owns this file.
  for (const sample of ['script.rpy', 'script.rpyc', 'gui.rpyc', 'options.rpyc', 'screens.rpyc']) {
    const file = path.join(game, sample);
    if (await regularFile(file)) await fs.unlink(file);
  }
}

export function inspectRenpyProject(input: unknown, validateImage?: JobDependencies['validateImage']): RenpyInspection {
  const story = createRenpyStory(input, 'visual', validateImage);
  return {
    paragraphCount: story.paragraphCount,
    chapterCount: story.chapters.length,
    assetCount: story.assets.length,
    issueCount: story.issues.length,
    issues: story.issues.slice(0, 100)
  };
}

export class RenpyJobs {
  private status: RenpyJobStatus = { phase: 'idle', message: '等待操作。' };
  private active = false;
  private last: { story: RenpyStory; mode: RenpyMode } | null = null;

  constructor(private readonly dependencies: JobDependencies) {}

  getStatus(): RenpyJobStatus { return { ...this.status }; }

  start(input: unknown, action: RenpyAction, mode: RenpyMode) {
    if (this.active) throw new Error('已有 Ren’Py 任务正在进行。请等待完成或关闭游戏窗口。');
    const story = createRenpyStory(input, mode, this.dependencies.validateImage);
    this.last = { story, mode };
    return this.begin(story, mode, action);
  }

  relint() {
    if (this.active) throw new Error('已有 Ren’Py 任务正在进行。');
    if (!this.last) throw new Error('请先导出或预览一次，再重新检查。');
    return this.begin(this.last.story, this.last.mode, 'lint', this.status.outputDir);
  }

  private begin(story: RenpyStory, mode: RenpyMode, action: RenpyAction | 'lint', previousOutput?: string) {
    this.active = true;
    this.status = { phase: 'checking', action, projectId: story.projectId, message: '正在检查 Ren’Py SDK。',
      ...(previousOutput ? { outputDir: previousOutput } : {}) };
    const initial = this.getStatus();
    void this.execute(story, mode, action);
    return initial;
  }

  private update(patch: Partial<RenpyJobStatus>) {
    this.status = { ...this.status, ...patch };
  }

  private requireReport(report: RenpyCommandReport) {
    this.update({ logPath: report.logPath, detail: report.detail,
      warnings: [...(this.status.warnings ?? []), ...report.warnings].slice(0, 50) });
    if (!report.ok) throw new Error('Ren’Py 命令执行失败。请查看错误详情和运行日志。');
  }

  private async execute(story: RenpyStory, mode: RenpyMode, action: RenpyAction | 'lint') {
    let stage: string | undefined;
    let parent: string | undefined;
    let retainStage = false;
    let terminal: Partial<RenpyJobStatus> | undefined;
    try {
      const settings = await this.dependencies.settings();
      const sdk = await this.dependencies.resolveSdk(settings.sdkDirectory);
      this.update({ sdkVersion: sdk.version });
      const privateRoot = path.join(this.dependencies.dataDirectory, 'renpy');
      const logRoot = path.join(privateRoot, 'logs');
      await fs.mkdir(logRoot, { recursive: true });
      const logDir = await fs.mkdtemp(path.join(logRoot, 'job-'));
      const privateJob = action === 'preview' || action === 'lint';
      let requested = settings.exportDirectory;
      if (privateJob) {
        requested = path.join(privateRoot, 'projects');
        await fs.mkdir(requested, { recursive: true });
      } else if (!requested) {
        requested = await this.dependencies.chooseDestination() ?? '';
        if (!requested) {
          terminal = { phase: 'idle', message: '已取消选择导出目录。' };
          return;
        }
      }
      parent = await existingDirectory(requested);
      if (within(sdk.root, parent)) throw new Error('导出目录不能位于 Ren’Py SDK 内，请在设置中另选目录。');
      stage = await fs.mkdtemp(path.join(parent, 'inkscene-staging-'));
      await fs.mkdir(path.join(stage, 'game'));
      this.update({ phase: 'exporting', message: '正在生成 Ren’Py 项目。' });
      this.requireReport(await generateRenpyTemplate(sdk, stage, logDir));
      await configureTemplate(stage, sdk, story, mode, this.dependencies.fontResources());
      await writeFiles(stage, renderRenpyFiles(story));
      await writeFiles(stage, new Map([['export_manifest.json', JSON.stringify({
        formatVersion: 1, projectId: story.projectId, sdkVersion: sdk.version, mode,
        sourceSha256: story.sourceSha256, paragraphCount: story.paragraphCount,
        chapterCount: story.chapters.length, assetCount: story.assets.length,
        sourceManifest: 'source_manifest.json', generatedAt: new Date().toISOString(),
        engineLicense: 'https://www.renpy.org/doc/html/license.html'
      }, null, 2) + '\n']]));

      // The SDK CLI creates the template first, then fills in the standard
      // controls using the project's GUI definitions.
      this.requireReport(await generateRenpyGuiImages(sdk, stage, logDir));

      this.update({ phase: 'linting', message: '正在运行 Ren’Py Lint。' });
      this.requireReport(await lintRenpyProject(sdk, stage, logDir));
      if (action === 'lint') {
        terminal = { phase: 'done', message: '最近一次生成的项目快照已通过 Lint。' };
        return;
      }
      if (action === 'preview') {
        const previewDir = stage;
        this.update({ phase: 'checking', message: '正在启动 Ren’Py 游戏。' });
        const report = await launchRenpyGame(sdk, previewDir, logDir, () => {}, {
          onStarted: () => {
            retainStage = true;
            this.update({ phase: 'running', message: 'Ren’Py 游戏正在独立窗口运行。', outputDir: previewDir });
          }
        });
        this.requireReport(report);
        terminal = { phase: 'exited', message: 'Ren’Py 游戏已退出。' };
        return;
      }
      if (action === 'build') {
        this.update({ phase: 'building', message: '正在构建 Windows 游戏发行包。' });
        const destination = path.join(stage, 'distributions');
        await fs.mkdir(destination);
        this.requireReport(await buildRenpyWindows(sdk, stage, destination, logDir));
        const built = (await fs.readdir(destination, { withFileTypes: true }))
          .filter(item => item.isFile() && item.name.toLowerCase().endsWith('-win.zip'));
        if (!built.length) throw new Error('官方构建未生成 Windows ZIP 发行包。');
      }
      const output = path.join(parent, `2VN-${digest(story.projectId).slice(0, 10)}-${randomUUID()}`);
      await fs.rename(stage, output);
      stage = undefined;
      terminal = { phase: 'done', outputDir: output, message: action === 'build'
        ? 'Windows 发行包已生成。打开输出目录中的 distributions 查看 ZIP。' : 'Ren’Py 项目已导出并通过 Lint。' };
    } catch (error) {
      terminal = { phase: 'error', message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (stage && parent && !retainStage) {
        try {
          const real = await fs.realpath(stage);
          if (path.dirname(real) === parent && path.basename(real).startsWith('inkscene-staging-')) {
            await fs.rm(real, { force: true, recursive: true });
          }
        } catch (error) {
          this.update({ warnings: [...(this.status.warnings ?? []), `暂存目录清理失败：${String(error)}`] });
        }
      }
      this.active = false;
      if (terminal) this.update(terminal);
    }
  }
}
