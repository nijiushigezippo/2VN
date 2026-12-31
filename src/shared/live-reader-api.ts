import type { Project } from './schema';
import type { Result } from './bridge';

export interface LiveStoryUnit {
  ordinal: number;
  chapterId: string;
  paragraphId: string;
  paragraphIndex: number;
  segmentIndex: number;
  sourceStart: number;
  sourceEnd: number;
  label: string;
}

export type LiveProgressKind = 'advance' | 'rollback' | 'load' | 'resume';
export type LiveReaderCommand = 'pause' | 'continue' | 'return' | 'refresh' | 'review';

export interface LiveProgress extends LiveStoryUnit {
  displayed?: Array<Pick<LiveStoryUnit, 'sourceStart'|'sourceEnd'>>;
  sequence: number;
  kind: LiveProgressKind;
  furthestOrdinal: number;
  furthestSourceStart?: number;
  finished?: boolean;
}

export interface LiveReaderStatus {
  plan: 'empty' | 'draft' | 'approved' | 'paused';
  task: string;
  succeeded: number;
  failed: number;
  textAvailable: boolean;
  imagesAvailable: boolean;
  glass?: { blur: number; density: number; paused: boolean };
  generating?: boolean;
}

export type LiveReaderEvent =
  | { kind: 'recovery-error'; sessionId: string; projectId: string; error: string }
  | { kind: 'started' | 'closed' | 'mounted' | 'detached'; sessionId: string; projectId: string; error?: string }
  | { kind: 'progress'; sessionId: string; projectId: string; progress: LiveProgress }
  | { kind: 'command'; sessionId: string; projectId: string; command: LiveReaderCommand };

export type StoryBook = Pick<Project, 'id' | 'instanceId' | 'novel' | 'readingProgress' | 'readingMode' | 'spoilerProtection'>;
export type StorySlot = { slot: string; time: number };
export type SlotCatalog = { ticket: string; slots: StorySlot[] };
// A navigation request never replaces a stored bookmark before the first page is shown.
export type ReaderTarget = { index: number; restart?: boolean };
export type SlotChoice = { ticket: string; slot: string };
export type SlotPreview = StorySlot & {
  preview?: string; hidden?: boolean; invalid?: boolean;
  paragraph?: number; percent?: number; chapter?: string;
};
export interface LiveReaderApi {
  storySaves?(project: StoryBook): Promise<Result<SlotCatalog>>;
  storyPreviews?(ticket: string, slots: string[]): Promise<Result<SlotPreview[]>>;
  liveReaderStart(project: Project, preferProject?: boolean, embed?: boolean, load?: SlotChoice, target?: ReaderTarget): Promise<Result<{ sessionId: string; embedded?: boolean }>>;
  liveReaderUpdate(sessionId: string, project: Project | null, status: LiveReaderStatus): Promise<Result<null>>;
  liveFullscreen?(id: string): Promise<Result<null>>;
  liveReaderStop(sessionId: string): Promise<Result<null>>;
  liveReaderRecovery(project?: Project): Promise<Result<Project | null>>;
  onLiveReaderEvent(listener: (event: LiveReaderEvent) => void): () => void;
}

export const LIVE_READER_CHANNELS = {
  saves: 'storySaves',
  previews: 'storyPreviews',
  start: 'liveReaderStart',
  fullscreen: 'liveFullscreen',
  update: 'liveReaderUpdate',
  stop: 'liveReaderStop',
  recovery: 'liveReaderRecovery',
  event: 'liveReaderEvent'
} as const;
