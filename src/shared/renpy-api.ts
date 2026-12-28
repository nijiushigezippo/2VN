import type { Result } from './bridge';
import type { Project } from './schema';

/** Ren'Py 导出、原生预览或 Windows 发行构建。 */
export type RenpyAction = 'export' | 'preview' | 'build';

/**
 * 画面模式需要已审核且可用的素材；纯文本模式始终可生成脚本。
 * 主进程不会在素材缺失时自动降级，只有用户在界面中明确选择或勾选后才使用纯文本。
 */
export type RenpyMode = 'visual' | 'text';

export interface RenpyIssue {
  code: string;
  resourceId: string;
  paragraphId: string;
  message: string;
}

export interface RenpyInspection {
  paragraphCount: number;
  chapterCount: number;
  assetCount: number;
  issueCount: number;
  issues: RenpyIssue[];
}

export type RenpyPhase =
  | 'idle'
  | 'checking'
  | 'exporting'
  | 'linting'
  | 'running'
  | 'building'
  | 'done'
  | 'exited'
  | 'error';

export interface RenpyJobStatus {
  phase: RenpyPhase;
  action?: RenpyAction | 'lint';
  projectId?: string;
  message: string;
  outputDir?: string;
  logPath?: string;
  warnings?: string[];
  detail?: string;
  sdkVersion?: string;
}

export interface RenpySdkInfo {
  directory: string;
  version: string;
}

/** Streamlined, typed bridge surface for the Ren'Py workspace. */
export interface RenpyApi {
  /** 原生目录选择器；SDK 目录或默认导出目录。只返回用户明确选择的路径。 */
  renpyPickDirectory(purpose: 'sdk' | 'export'): Promise<Result<string | null>>;
  /** 检测填写的目录。留空时检测随应用发布的 SDK。 */
  renpyDetectSdk(directory: string): Promise<Result<RenpySdkInfo>>;
  /** 只读检查：汇总段落、章节、素材与无法导出的问题，不启动 SDK 或任务。 */
  renpyInspect(project: Project): Promise<Result<RenpyInspection>>;
  /**
   * 仅在用户点击导出/预览/构建后调用。SDK 与默认导出目录由主进程保存的设置读取；
   * 若尚未设置，主进程可弹出目录选择器，但项目必须由当前快照传入。
   */
  renpyStart(project: Project, action: RenpyAction, mode: RenpyMode): Promise<Result<RenpyJobStatus>>;
  /** 查询当前任务状态；不会启动任务。 */
  renpyStatus(): Promise<Result<RenpyJobStatus>>;
  /** 只重新 Lint 上一次由 2VN 生成且受主进程记录的输出，不接受任意路径。 */
  renpyRelint(): Promise<Result<RenpyJobStatus>>;
  renpyReveal(kind: 'output' | 'log'): Promise<Result<null>>;
}

/**
 * 固定 IPC 通道。通道名与桥接方法一一对应，渲染进程不得传入任意通道名。
 * 主进程处理器与本模块共用这些常量，避免拼写漂移。
 */
export const RENPY_CHANNELS = {
  pickDirectory: 'renpyPickDirectory',
  detectSdk: 'renpyDetectSdk',
  inspect: 'renpyInspect',
  start: 'renpyStart',
  status: 'renpyStatus',
  relint: 'renpyRelint',
  reveal: 'renpyReveal'
} as const;

export type RenpyChannel = (typeof RENPY_CHANNELS)[keyof typeof RENPY_CHANNELS];
