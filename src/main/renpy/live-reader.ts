import { dispatchStorage, storageEnabled } from '../storage-bridge';
import { WorkSnapshots, snapshotKey } from '../work-snapshots';
import { isDeepStrictEqual } from 'node:util';
import { displayedStoryPage } from '../../shared/story-entry';
import { projectInstance, sameBook, samePosition, readingPosition, sourceOffset } from '../../shared/reading-progress';
import { randomUUID } from 'node:crypto';
import { constants as bufferLimits } from 'node:buffer';
import { readProjectBundle, writeProjectBundle } from '../project-bundle';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LiveProgress, LiveReaderCommand, LiveReaderEvent, LiveReaderStatus, LiveStoryUnit } from '../../shared/live-reader-api';
import type { Project } from '../../shared/schema';
import { getReadingPlan, hasApprovedReadingPlan } from '../../shared/reading-flow';
import { homedir } from 'node:os';
import { portableSaves } from '../portable-profile';
import type { ReaderTarget, SlotChoice, StoryBook } from '../../shared/live-reader-api';
import { StorySaves } from './story-saves';
import { renpySaveId, applyPresentationScreen, configureTemplate, portraitFiles, writeFiles } from './jobs';
import { installRenpyFontFallback } from './fonts';
import { LiveAssetCache } from './live-assets';
import { LiveBridge } from './live-bridge';
import { createLiveStory, livePageIndex, type LivePage, LIVE_SCRIPT_VERSION } from './live-story';
import hostAdapter from './live-host.rpy?raw';
import liveAdapter from './live-client.rpy?raw';
import navigation from './live-navigation.rpy?raw';
import { atmosphereFiles } from '../../atmosphere/media';
import { generateRenpyGuiImages, generateRenpyTemplate, launchRenpyGame, type RenpySdk } from './sdk';
import { renpySha256 } from './story';

const liveClient = liveAdapter + '\n' + navigation + '\n' + hostAdapter;
const configName = 'inkscene-live-session.json';
const checkpointName = 'inkscene-reader-checkpoint.json';
const heartbeatName = 'inkscene-reader-heartbeat.json';
const recoveryName = 'recovery.2VN';
const previousBundleName = 'inkscene-recovery.inkscene';
const legacyRecoveryName = 'inkscene-recovery.json';
const recentName = 'last-reader.json';
const maxManifestBytes = 256 * 1024 * 1024;
const legacyScriptVersions = ['live-v5', 'live-v4', 'live-v3', 'live-v2', 'live-v1'];

interface Checkpoint {
  completed?: boolean;
  pages?: number[];
  ordinal: number;
  furthestOrdinal: number;
  timestamp: number;
  sourceFingerprint: string;
  pid?: number;
}

interface WindowHost {
  handle: string;
  pid: number;
  fullscreen(): boolean;
  toggle(): void;
  manage?(command:'minimize'|'maximize'|'close-window'): void;
}
interface Session {
  load?: SlotChoice;
  target?: ReaderTarget;
  host?: WindowHost;
  mounted?: boolean;
  frameTimeout?: ReturnType<typeof setTimeout>;
  terminate?: () => void;
  id: string;
  project: Project;
  directory: string;
  source: string;
  notify: (event: LiveReaderEvent) => void;
  status: LiveReaderStatus;
  bridge?: LiveBridge;
  progress?: LiveProgress;
  revision: number;
  exiting: boolean;
  closed: boolean;
  running: boolean;
  preferProject: boolean;
  incremental?: WorkSnapshots;
  recoveryQueued?: boolean;
  stopping?: Promise<void>;
  resolveStop?: () => void;
  stopTimer?: ReturnType<typeof setTimeout>;
  monitor?: ReturnType<typeof setInterval>;
}

interface Dependencies {
  dataDirectory: string;
  fontResources: () => string;
  resolveSdk: () => Promise<RenpySdk>;
  validateImage: (bytes: Buffer, cutout?: boolean) => { width: number; height: number } | null;
  validateProject: (input: unknown) => Project;
  onBackgroundAvailable?: (projectId: string) => void;
}

async function atomicWrite(file: string, value: string | Buffer) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, value, { flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

function atomicJson(file: string, value: unknown) {
  return atomicWrite(file, JSON.stringify(value));
}

async function installAtmosphere(game: string) {
  await Promise.all(Object.entries(atmosphereFiles).map(async ([name, dataUrl]) => {
    const file = path.join(game, name);
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    const existing = await fs.lstat(file).catch(() => null);
    if (!existing?.isFile() || existing.size !== bytes.length || !(await fs.readFile(file)).equals(bytes)) {
      await atomicWrite(file, bytes);
    }
  }));
}

async function readJson(file: string, maximum = 8192): Promise<unknown> {
  try {
    const metadata = await fs.lstat(file);
    if (!metadata.isFile() || metadata.size > maximum) return null;
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function checkpoint(directory: string, name: string, source: string): Promise<Checkpoint | null> {
  const data = await readJson(path.join(directory, name)) as Checkpoint | null;
  if (!data || data.sourceFingerprint !== source || !Number.isSafeInteger(data.ordinal) || data.ordinal < 0 ||
      !Number.isSafeInteger(data.furthestOrdinal) || data.furthestOrdinal < data.ordinal) return null;
  if (!Array.isArray(data.pages) || data.pages.length>96 ||
      data.pages.some(i=>!Number.isSafeInteger(i) || i<0 || i>data.furthestOrdinal)) delete data.pages;
  if (!Number.isFinite(data.timestamp)) {
    data.timestamp = (await fs.stat(path.join(directory, name)).catch(() => null))?.mtimeMs ?? 0;
  }
  return data;
}

function processAlive(pid: number | undefined) {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

async function previousPosition(directories: string[], source: string, project: Project, units: LivePage[]) {
  for (const directory of directories) {
    const saved = await checkpoint(directory, checkpointName, source);
    if (!saved) continue;
    const manifest = await readJson(path.join(directory, 'source_manifest.json'), maxManifestBytes) as {
      projectId?: string; sourceSha256?: string; units?: Pick<LiveStoryUnit, 'sourceStart'>[];
    } | null;
    if (manifest?.projectId !== projectInstance(project) || manifest.sourceSha256 !== source || !Array.isArray(manifest.units)) continue;
    const convert = (ordinal: number) => {
      const offset = manifest.units?.[ordinal]?.sourceStart;
      if (offset === undefined || !Number.isSafeInteger(offset) || offset < 0 || offset >= project.novel.fullText.length) return undefined;
      // A removed blank slice resumes at the next readable unit, or the last at EOF.
      return (units.find(unit => unit.sourceEnd > offset) ?? units.at(-1))?.ordinal;
    };
    const ordinal = convert(saved.ordinal);
    if (ordinal !== undefined) {
      return { ...saved, pages:undefined, ordinal, furthestOrdinal: Math.max(ordinal, convert(saved.furthestOrdinal) ?? ordinal) };
    }
  }
  return null;
}

export class LiveReader {
  private readonly slots = new StorySaves();

  private saveIdentity(book: StoryBook) {
    return renpySaveId(projectInstance(book), renpySha256(book.novel.fullText), LIVE_SCRIPT_VERSION);
  }

  saves(book: StoryBook) {
    const identity = this.saveIdentity(book);
    const root = portableSaves() ||
      path.join(process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'RenPy');
    return this.slots.catalog(book, [path.join(root, identity), path.join(this.directory(book), 'game', 'saves')], identity);
  }

  previews(ticket: string, slots: string[]) {
    return this.slots.previews(ticket, slots);
  }

  private session: Session | undefined;
  private recoveryWrites = Promise.resolve();

  constructor(private readonly dependencies: Dependencies) {}

  private directory(project: StoryBook, source = renpySha256(project.novel.fullText), version: string = LIVE_SCRIPT_VERSION) {
    return path.resolve(this.dependencies.dataDirectory, 'runtime-reader', renpySha256(projectInstance(project)),
      `${version}-${source}`);
  }

  private async legacyDirectories(project: Project, source: string) {
    const directories: string[] = [];
    for (const version of legacyScriptVersions) {
      const directory = this.directory(project, source, version);
      const actual = await fs.realpath(directory).catch(() => null);
      if (actual && !path.relative(directory, actual)) directories.push(directory);
    }
    return directories;
  }

  fullscreen(id: string) {
    const session = this.session;
    if (session?.id === id && session.mounted && !session.exiting) session.host?.toggle();
  }

  start(project: Project, notify: Session['notify'], preferProject = false, host?: WindowHost, load?: SlotChoice, target?: ReaderTarget) {
    if (target && (load || !project.novel.paragraphs[target.index] || (target.restart && target.index !== 0)))
      throw new Error('无效的阅读位置，请重新选择章节。');
    if (this.session) {
      if (target) throw new Error('请先结束当前阅读，再跳转到指定章节。');
      if (load) throw new Error('请先退出当前阅读，再读取存档。');
      if (sameBook(this.session.project, project) && !this.session.exiting &&
          this.session.source === renpySha256(project.novel.fullText)) {
        if (this.session.running) this.session.notify({
          kind: 'started', sessionId: this.session.id, projectId: project.id
        });
        return { sessionId: this.session.id, ...(this.session.host && {embedded:true}) };
      }
      throw new Error('另一个实时阅读会话仍在退出，请稍候。');
    }
    const source = renpySha256(project.novel.fullText);
    const session: Session = {
      id: randomUUID(), host, project, load, target, preferProject: preferProject || !!load || !!target, source, directory: this.directory(project, source), notify,
      status: { plan: 'empty', task: '', succeeded: 0, failed: 0, textAvailable: false, imagesAvailable: false },
      revision: 0, exiting: false, closed: false, running: false
    };
    this.session = session;
    void this.run(session).catch(error => this.finish(session, error instanceof Error ? error.message : String(error)));
    return { sessionId: session.id, ...(host && {embedded:true}) };
  }

  update(id: string, project: Project | null, status: LiveReaderStatus) {
    const session = this.session;
    if (!session || id !== session.id || session.exiting) throw new Error('当前实时阅读会话已经结束。');
    if (project) {
      if (project.id !== session.project.id || project.instanceId !== session.project.instanceId || (project.novel.fullText !== session.project.novel.fullText &&
          renpySha256(project.novel.fullText) !== session.source)) throw new Error('接收的项目与当前阅读会话不匹配。');
      const readingProgress = session.progress ? session.project.readingProgress : project.readingProgress;
      // IPC clones the novel on every image arrival. Keep the immutable source
      // indexes across revisions, but never reuse a different chapter layout.
      const previous = session.project.novel;
      const novel = previous.fullText === project.novel.fullText &&
        JSON.stringify(previous.chapters) === JSON.stringify(project.novel.chapters) ? previous : project.novel;
      session.project = { ...project, novel, readingProgress };
      session.revision++;
      session.bridge?.notifyAssetsChanged();
      if (session.bridge) this.saveRecovery(session);
    }
    session.status = status;
  }

  async stop(id: string): Promise<void> {
    const session = this.session;
    if (!session || session.id !== id) return;
    if (session.stopping) return session.stopping;
    session.exiting = true;
    session.bridge?.notifyAssetsChanged();
    if (!session.bridge) {
      this.finish(session);
      return;
    }
    // A connected native client exits normally on its next status poll.
    session.stopping = new Promise<void>(resolve => { session.resolveStop = resolve; });
    session.stopTimer = setTimeout(() => this.finish(session), 6500);
    session.stopTimer.unref();
    return session.stopping;
  }

  disconnect() {
    const session = this.session;
    if (session) {
      session.notify = () => {};
      this.finish(session);
    }
  }

  private async readSnapshot(directory: string, newerThan?: string): Promise<Project | null> {
    const incremental = new WorkSnapshots(path.join(directory, 'snapshots'));
    const [entry] = await incremental.list();
    if (entry) {
      // The metadata file is committed before its summary. A stale summary cannot
      // rule out recovery, so check the committed project timestamp itself.
      if (newerThan && /^[a-f0-9]{64}$/.test(entry.key)) {
        const file = path.join(directory, 'snapshots', entry.key, 'project.json');
        const stored = await readJson(file, maxManifestBytes) as { project?: { updatedAt?: string } } | null;
        if (stored?.project?.updatedAt && Date.parse(stored.project.updatedAt) <= Date.parse(newerThan)) return null;
      }
      try {
        const snapshot = await incremental.read(entry.key);
        if (directory === this.directory(snapshot)) return snapshot;
      } catch { /* Fall through to the previous bundle if the incremental snapshot was damaged. */ }
    }
    for (const name of [recoveryName, previousBundleName]) {
      const file = path.join(directory, name);
      const metadata = await fs.lstat(file).catch(() => null);
      if (!metadata?.isFile()) continue;
      try {
        return storageEnabled() ? await dispatchStorage({ kind: 'open', file, bundle: true })
          : this.dependencies.validateProject(await readProjectBundle(file));
      } catch { /* 旧版快照仍可用时继续恢复。 */ }
    }
    const raw = await readJson(path.join(directory, legacyRecoveryName), bufferLimits.MAX_STRING_LENGTH);
    if (!raw) return null;
    try { return this.dependencies.validateProject(raw); } catch { return null; }
  }

  async recover(project: Project): Promise<Project | null> {
    await this.recoveryWrites;
    return this.recoverProject(project);
  }

  private async recoverProject(project: Project, loadedDirectory?: string): Promise<Project | null> {
    const source = renpySha256(project.novel.fullText);
    const directory = this.directory(project, source);
    const legacy = await this.legacyDirectories(project, source);
    let recovered = project;
    let changed = false;
    for (const candidateDirectory of [directory, ...legacy]) {
      if (candidateDirectory === loadedDirectory) continue;
      const candidate = await this.readSnapshot(candidateDirectory, recovered.updatedAt);
      if (candidate && sameBook(candidate, project) &&
          Date.parse(candidate.updatedAt) > Date.parse(recovered.updatedAt)) {
        const { readingProgress: prior, updatedAt: _a, ...savedData } = recovered;
        const { readingProgress: latest, updatedAt: _b, ...candidateData } = candidate;
        const readingProgress = (Date.parse(latest.timestamp ?? '') || 0) > (Date.parse(prior.timestamp ?? '') || 0)
          ? latest : prior;
        const next = { ...candidate, readingProgress };
        changed ||= !samePosition(recovered, next) || !isDeepStrictEqual(savedData, candidateData);
        recovered = next;
      }
    }
    let units: LivePage[] | undefined;
    let position = await checkpoint(directory, checkpointName, source);
    if (!position && legacy.length) {
      // Legacy labels must be mapped by their original source offsets.
      units = await livePageIndex(project);
      position = await previousPosition(legacy, source, project, units);
    }
    if (position && position.timestamp > (Date.parse(recovered.readingProgress.timestamp ?? '') || 0)) {
      units ??= await livePageIndex(project, position.furthestOrdinal);
      const unit = units[position.ordinal];
      if (unit) {
        // Pre-menu checkpoints only have a high-water mark. A replay keeps
        // that mark, but records completion for the current run separately.
        const completed = typeof position.completed === 'boolean' ? position.completed : position.furthestOrdinal === units.length - 1;
        const readingProgress = readingPosition(recovered, unit.paragraphIndex, unit.sourceStart,
          units[position.furthestOrdinal]?.sourceStart, completed,
          new Date(position.timestamp).toISOString(),
          // Legacy checkpoints only record a bookmark, not a confirmed page view.
          position.pages ? unit.sourceEnd : unit.sourceStart, position.pages?.map(i=>units![i]).filter(Boolean));
        if (!completed) delete readingProgress.finished;
        const next = { ...recovered, readingProgress };
        if (changed || !samePosition(project, next) || loadedDirectory) return next;
      }
    }
    return changed ? recovered : null;
  }

  async lastReaderKey(): Promise<string | null> {
    await this.recoveryWrites;
    const info = await readJson(path.join(this.dependencies.dataDirectory, 'runtime-reader', recentName)) as
      { key?: string; projectKey?: string } | null;
    if (!info?.projectKey) return null;
    return info.key ?? 'legacy';
  }

  async recoverLast(): Promise<Project | null> {
    await this.recoveryWrites;
    const root = path.join(this.dependencies.dataDirectory, 'runtime-reader');
    const recent = await readJson(path.join(root, recentName)) as { projectKey?: string; source?: string; scriptVersion?: string } | null;
    if (!recent || !/^[a-f0-9]{64}$/.test(recent.projectKey ?? '') || !/^[a-f0-9]{64}$/.test(recent.source ?? '')) return null;
    const version = recent.scriptVersion ?? 'live-v1';
    if (version !== LIVE_SCRIPT_VERSION && !legacyScriptVersions.includes(version)) return null;
    const directory = path.join(root, recent.projectKey!, `${version}-${recent.source}`);
    if (path.relative(directory, await fs.realpath(directory).catch(() => ''))) return null;
    const project = await this.readSnapshot(directory);
    if (!project || directory !== this.directory(project, renpySha256(project.novel.fullText), version)) return null;
    return await this.recoverProject(project, directory) ?? project;
  }

  private saveRecovery(session: Session) {
    if (session.load && !session.progress) return;
    if (session.recoveryQueued) return;
    session.recoveryQueued = true;
    // 串行发布不同会话的快照。等待写入时只保留该会话最新的项目。
    this.recoveryWrites = this.recoveryWrites.then(async () => {
      session.recoveryQueued = false;
      const snapshot = session.project;
      // Stay on the incremental format after deleting the last visual asset.
      const root = path.join(session.directory, 'snapshots');
      if (!session.incremental && (snapshot.characters.length || snapshot.scenes.length ||
          (await fs.lstat(root).catch(() => null))?.isDirectory())) {
        session.incremental = new WorkSnapshots(root);
      }
      if (session.incremental) await session.incremental.save(snapshot);
      else await writeProjectBundle(path.join(session.directory, recoveryName), snapshot);
      await atomicJson(path.join(this.dependencies.dataDirectory, 'runtime-reader', recentName),
        { key: snapshotKey(snapshot), projectKey: renpySha256(projectInstance(snapshot)), source: session.source, scriptVersion: LIVE_SCRIPT_VERSION });
    }).catch(error => {
      session.notify({ kind: 'recovery-error', sessionId: session.id, projectId: session.project.id,
        error: `实时阅读快照保存失败，请手动保存项目。${error instanceof Error ? error.message : ''}` });
    });
  }

  private finish(session: Session, error?: string) {
    if (session.closed) return;
    session.closed = true;
    session.bridge?.close();
    clearInterval(session.monitor);
    clearTimeout(session.frameTimeout);
    try { session.terminate?.(); } catch { /* an already closed native handle */ }
    clearTimeout(session.stopTimer);
    if (this.session === session) this.session = undefined;
    session.resolveStop?.();
    session.notify({ kind: 'closed', sessionId: session.id, projectId: session.project.id, error });
  }

  private async run(session: Session) {
    const live = createLiveStory(session.project);
    if (!live.units.length) throw new Error('当前小说没有可阅读的原文。');
    const sdk = await this.dependencies.resolveSdk();
    if (session.closed) return;
    const parent = path.dirname(session.directory);
    const legacy = await this.legacyDirectories(session.project, session.source);
    for (const previousDirectory of legacy) {
      const legacyHeartbeat = await checkpoint(previousDirectory, heartbeatName, session.source);
      if (legacyHeartbeat && Date.now() - legacyHeartbeat.timestamp < 8500 && processAlive(legacyHeartbeat.pid)) {
        throw new Error('请先关闭旧版 Ren’Py 阅读窗口，再启动新版阅读器。');
      }
    }
    const logsRoot = path.resolve(this.dependencies.dataDirectory, 'runtime-reader', 'logs');
    await fs.mkdir(parent, { recursive: true });
    await fs.mkdir(logsRoot, { recursive: true });
    if (path.relative(parent, await fs.realpath(parent))) throw new Error('实时阅读项目路径无效。');
    const logs = await fs.mkdtemp(path.join(logsRoot, 'reader-'));
    const ready = (await fs.lstat(path.join(session.directory, 'source_manifest.json')).catch(() => null))?.isFile();
    if (!ready) {
      const stage = await fs.mkdtemp(path.join(parent, 'reader-'));
      await fs.mkdir(path.join(stage, 'game'));
      const template = await generateRenpyTemplate(sdk, stage, logs);
      if (!template.ok) throw new Error(template.detail);
      await configureTemplate(stage, sdk, live.story, LIVE_SCRIPT_VERSION, this.dependencies.fontResources());
      await writeFiles(stage, live.files);
      await writeFiles(stage, new Map([['game/inkscene_live_client.rpy', liveClient]]));
      await installAtmosphere(path.join(stage, 'game'));
      const gui = await generateRenpyGuiImages(sdk, stage, logs);
      if (!gui.ok) throw new Error(gui.detail);
      await fs.rename(stage, session.directory);
    }
    if (path.relative(session.directory, await fs.realpath(session.directory))) throw new Error('实时阅读项目路径无效。');
    if (session.closed) return;
    const previous = session.preferProject ? null : await checkpoint(session.directory, checkpointName, session.source) ??
      await previousPosition(legacy, session.source, session.project, live.units);
    const heartbeat = await checkpoint(session.directory, heartbeatName, session.source);
    const attached = heartbeat && Date.now() - heartbeat.timestamp < 8500 && processAlive(heartbeat.pid);
    if (attached && session.preferProject) throw new Error('请先关闭正在运行的阅读窗口，再按选定进度打开。');
    if (ready && !attached) {
      // Update the runtime adapter without changing source labels or save folders.
      const game = path.join(session.directory, 'game');
      const file = path.join(game, 'inkscene_live_client.rpy');
      if (path.relative(game, await fs.realpath(game))) throw new Error('实时阅读项目脚本目录无效。');
      await installAtmosphere(game);
      await installRenpyFontFallback(game, this.dependencies.fontResources());
      for (const [name, bytes] of portraitFiles()) {
        const target = path.join(game, name);
        const existing = await fs.readFile(target).catch(() => null);
        if (!existing?.equals(bytes)) await atomicWrite(target, bytes);
      }
      const screens = path.join(game, 'screens.rpy');
      const original = await fs.readFile(screens, 'utf8');
      const upgraded = applyPresentationScreen(original);
      if (upgraded !== original) await atomicWrite(screens, upgraded);
      if (await fs.readFile(file, 'utf8').catch(() => null) !== liveClient) await atomicWrite(file, liveClient);
    }
    if (session.closed) return;
    const savedProgress = session.project.readingProgress;
    // A classic-reader segment may begin inside a native page.
    const unitAt = (offset: number) => live.units.findIndex(unit => unit.sourceStart <= offset && offset < unit.sourceEnd);
    const targetIndex = session.target?.index ?? savedProgress.paragraphIdx;
    const offset = session.target ? session.project.novel.paragraphs[targetIndex].start : sourceOffset(session.project);
    const savedUnit = live.units[unitAt(offset)];
    const initialOrdinal = attached && live.units[heartbeat.ordinal] ? heartbeat.ordinal
      : previous && live.units[previous.ordinal] && previous.timestamp >= (Date.parse(savedProgress.timestamp ?? '') || 0)
        ? previous.ordinal
        : (savedUnit ?? live.units.find(unit => unit.paragraphIndex >= targetIndex) ?? live.units[live.units.length - 1]).ordinal;
    const cache = new LiveAssetCache(session.directory, this.dependencies.validateImage, live.units);
    let firstBackgroundReported = false;
    const command = (command: LiveReaderCommand) => session.notify({
      kind: 'command', sessionId: session.id, projectId: session.project.id, command
    });
    let planRevision = -1;
    let planState: LiveReaderStatus['plan'] = 'empty';
    // The hidden SDL window requests the target's assets before it becomes
    // visible. Never publish that cursor to the shelf or recovery bundle yet.
    let pendingPage: LiveProgress | undefined;
    const publishPage = (progress: LiveProgress) => {
      if (session.closed) return;
      const firstSelection = (session.load || session.target) && !session.progress;
      if (firstSelection && session.target?.restart) progress = { ...progress, kind: 'load' };
      session.progress = progress;
      session.project = displayedStoryPage(session.project, progress.paragraphIndex, progress);
      if (firstSelection) this.saveRecovery(session);
      session.notify({ kind: 'progress', sessionId: session.id, projectId: session.project.id, progress });
    };
    const bridge = new LiveBridge({
      projectId: projectInstance(session.project), sourceFingerprint: session.source, mode: 'visual', units: live.units,
      initialOrdinal, initialFurthestOrdinal: Math.max(
        unitAt(savedProgress.furthestSourceStart ?? sourceOffset(session.project)),
        live.units[previous?.furthestOrdinal ?? -1]?.ordinal ?? initialOrdinal,
        attached ? live.units[heartbeat.furthestOrdinal]?.ordinal ?? initialOrdinal : initialOrdinal
      ),
      onProgress: progress => {
        if (session.host && !session.mounted) pendingPage = progress;
        else publishPage(progress);
      },
      onCommand: command,
      onWindow: event => {
        if (!session.host || session.closed || session.exiting) return;
        if (event === 'fullscreen') { this.fullscreen(session.id); return; }
        if (event !== 'mounted') {
          if (session.mounted) session.host.manage?.(event);
          return;
        }
        if (session.mounted) return;
        session.mounted = true;
        clearTimeout(session.frameTimeout);
        session.notify({kind:'mounted',sessionId:session.id,projectId:session.project.id});
        if (pendingPage) {
          publishPage(pendingPage);
          pendingPage = undefined;
        }
      },
      getRevision: () => session.revision,
      getStatus: () => {
        if (session.revision !== planRevision) {
          const plan = getReadingPlan(session.project);
          planState = plan.paused ? 'paused' : hasApprovedReadingPlan(session.project) ? 'approved'
            : plan.status === 'empty' ? 'empty' : 'draft';
          planRevision = session.revision;
        }
        return { ...session.status, plan: planState, ...(session.host && {fullscreen: session.host.fullscreen()}) };
      },
      getAssets: async unit => {
        const { project, revision } = session;
        const assets = await cache.forUnit(project, unit, revision);
        if (session.revision !== revision || session.exiting) {
          return { revision: session.revision, unit: unit.ordinal, speaker: null, background: null, portrait: null };
        }
        if (assets.background && !firstBackgroundReported) {
          firstBackgroundReported = true;
          this.dependencies.onBackgroundAvailable?.(project.id);
        }
        return assets;
      },
      shouldExit: () => session.exiting
    });
    session.bridge = bridge;
    const loadSlot = session.load ? await this.slots.select(session.load, this.saveIdentity(session.project)) : undefined;
    const config = { ...await bridge.listen(), loadSlot, completed: !session.target?.restart && !!savedProgress.finished, scriptVersion: LIVE_SCRIPT_VERSION, sourceSha256: session.source };
    if (session.closed) { bridge.close(); return; }
    await atomicJson(path.join(session.directory, configName), config);
    this.saveRecovery(session);
    const started = () => {
      session.running = true;
      if (!session.closed) session.notify({ kind: 'started', sessionId: session.id, projectId: session.project.id });
    };
    if (attached) {
      if (session.host) {
        session.host = undefined;
        session.notify({kind:'detached',sessionId:session.id,projectId:session.project.id});
      }
      started();
      let lastContact = Date.now();
      session.monitor = setInterval(() => {
        if (bridge.clientConnected) lastContact = Date.now();
        if (!processAlive(heartbeat.pid) || Date.now() - lastContact > 15_000) this.finish(session);
      }, 2000);
      session.monitor.unref();
      return;
    }
    if (session.closed || session.exiting) { this.finish(session); return; }
    const report = await launchRenpyGame(sdk, session.directory, logs, () => {}, {
      onStarted: child => {
        if (session.closed || session.exiting) { child.kill(); return; }
        if (session.host) {
          session.terminate = () => { if (child.exitCode === null) child.kill(); };
          session.frameTimeout = setTimeout(() => {
            if (!session.mounted && !session.exiting) this.finish(session, '画面准备超时。请重试或在设置中选择独立窗口。');
          }, 30_000);
        }
        started();
      },
      embedHost: session.host, skipMainMenu: true, keepRunningAfterParentExit: !session.host
    });
    session.terminate = undefined;
    const missingFrame = session.host && !session.mounted && !session.exiting;
    this.finish(session, missingFrame ? '无法嵌入阅读窗口。可尝试使用独立窗口阅读。' :
      report.ok || session.exiting ? undefined : report.detail);
  }
}
