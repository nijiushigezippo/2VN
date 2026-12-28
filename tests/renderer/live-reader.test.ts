import { describe, expect, it } from 'vitest';
import type { LiveProgress, LiveReaderEvent } from '@shared/live-reader-api';
import { AppSettingsSchema } from '@shared/schema';
import { createDemoProject } from '@shared/demo-project';
import { createProject } from '@shared/project-utils';
import { withPeopleIndex } from '../worldbible/cases';
import { setWorldLinkStatus } from '@shared/worldbible';
import {
  buildLiveReaderStatus,
  createLiveSignatureCache,
  chooseRecoveryCandidate,
  decideLiveEvent,
  liveCommandPlanAction,
  livePlanStatus,
  liveProgressParagraphIndex,
  liveProjectSignature,
  liveReaderAvailable,
  projectHasImages,
  readerEngineOf,
  resolveReaderEntry
} from '../../src/renderer/live-reader';
import { readReadingPlan } from '../../src/renderer/reading';

const project = createProject('第一段。\n\n第二段。\n\n第三段。', '实时阅读测试');

it('invalidates live signatures on WorldBible retraction, confirmation and disabling', () => {
  const signature = createLiveSignatureCache();
  const initial = withPeopleIndex();
  const link = initial.worldBible!.links.find(row => row.status === 'confirmed')!;
  const withdrawn = setWorldLinkStatus(initial, link.id, 'rejected');
  const confirmed = setWorldLinkStatus(withdrawn, link.id, 'confirmed');
  const disabled = { ...confirmed, worldBible: { ...confirmed.worldBible!, enabled: false } };
  const versions = [initial, withdrawn, confirmed, disabled].map(signature);
  expect(new Set(versions).size).toBe(4);
  expect(signature({ ...disabled, readingProgress: { paragraphIdx: 1, timestamp: null } })).toBe(versions[3]);
});

function progress(overrides: Partial<LiveProgress> = {}): LiveProgress {
  const paragraph = project.novel.paragraphs[0];
  return {
    ordinal: 0,
    chapterId: 'ch-0',
    paragraphId: paragraph.id,
    paragraphIndex: 0,
    segmentIndex: 0,
    sourceStart: paragraph.start,
    sourceEnd: paragraph.end,
    label: 'p-0',
    sequence: 1,
    kind: 'advance',
    furthestOrdinal: 0,
    ...overrides
  };
}

describe('默认阅读引擎与功能路由', () => {
  it('旧设置对象缺省为 live', () => {
    expect(readerEngineOf(null)).toBe('live');
    expect(readerEngineOf(AppSettingsSchema.parse({ schemaVersion: 1 }))).toBe('live');
  });

  it('可显式切换到经典阅读器；实时接口缺失时自动降级', () => {
    expect(readerEngineOf(AppSettingsSchema.parse({ schemaVersion: 1, readingEngine: 'classic' }))).toBe('classic');
    expect(resolveReaderEntry('classic', true)).toBe('classic');
    expect(resolveReaderEntry('live', true)).toBe('live');
    expect(resolveReaderEntry('live', false)).toBe('classic');
    expect(liveReaderAvailable()).toBe(false);
  });
});

describe('自动准备授权边界（M4）', () => {
  it('状态映射区分 draft / approved / paused', () => {
    expect(livePlanStatus(readReadingPlan(project))).toBe('empty');
    expect(livePlanStatus({ ...readReadingPlan(project), status: 'draft' })).toBe('draft');
    expect(livePlanStatus({ ...readReadingPlan(project), paused: true })).toBe('paused');
  });
});

describe('会话事件过滤与位置权威', () => {
  const active = { sessionId: 'session-a', projectId: project.id };

  it('接受当前项目/会话事件，忽略其他会话与项目', () => {
    expect(decideLiveEvent({
      event: { kind: 'progress', sessionId: active.sessionId, projectId: active.projectId, progress: progress() },
      active,
      pendingProjectId: null,
      currentProjectId: project.id
    })).toBe('accept');

    expect(decideLiveEvent({
      event: { kind: 'progress', sessionId: 'session-old', projectId: project.id, progress: progress() },
      active,
      pendingProjectId: null,
      currentProjectId: project.id
    })).toBe('ignore');

    expect(decideLiveEvent({
      event: { kind: 'progress', sessionId: active.sessionId, projectId: 'other-project', progress: progress() },
      active,
      pendingProjectId: null,
      currentProjectId: project.id
    })).toBe('ignore');

    // 项目已切换：旧会话晚到的事件不能写入新项目。
    expect(decideLiveEvent({
      event: { kind: 'closed', sessionId: active.sessionId, projectId: active.projectId },
      active,
      pendingProjectId: null,
      currentProjectId: 'other-project'
    })).toBe('ignore');
  });

  it('started 早于 start IPC 返回时接管待启动项目；重复 started 被忽略', () => {
    const started: LiveReaderEvent = {
      kind: 'started',
      sessionId: active.sessionId,
      projectId: project.id
    };
    expect(decideLiveEvent({
      event: started,
      active: null,
      pendingProjectId: project.id,
      currentProjectId: project.id
    })).toBe('adopt-started');
    expect(decideLiveEvent({
      event: started,
      active,
      pendingProjectId: project.id,
      currentProjectId: project.id
    })).toBe('ignore');
    expect(decideLiveEvent({
      event: started,
      active: null,
      pendingProjectId: project.id,
      currentProjectId: 'other-project'
    })).toBe('ignore');
  });

  it('原生位置是权威来源，包括回滚且段落 ID 冲突时以稳定 ID 为准', () => {
    expect(liveProgressParagraphIndex(project, progress())).toBe(0);
    expect(liveProgressParagraphIndex(project, progress({ kind: 'rollback', paragraphIndex: 0 }))).toBe(0);
    expect(liveProgressParagraphIndex(project, progress({
      paragraphIndex: 2,
      paragraphId: project.novel.paragraphs[1].id
    }))).toBe(1);
    expect(liveProgressParagraphIndex(project, progress({
      paragraphIndex: 99,
      paragraphId: project.novel.paragraphs[2].id
    }))).toBe(2);
    expect(liveProgressParagraphIndex(project, progress({
      paragraphIndex: 99,
      paragraphId: 'p-999'
    }))).toBeNull();
  });
});

describe('项目更新去重', () => {
  it('只有阅读推进/时间戳变化时签名不变（不会发送整份项目）', () => {
    const before = liveProjectSignature(project);
    const after = liveProjectSignature({
      ...project,
      updatedAt: '2099-01-01T00:00:00.000Z',
      readingProgress: { paragraphIdx: 2, timestamp: '2099-01-01T00:00:00.000Z' }
    });
    expect(after).toBe(before);
  });

  it('视觉设置、章节/计划范围与素材变化会改变签名', () => {
    const before = liveProjectSignature(project);
    expect(liveProjectSignature({
      ...project,
      visualStyle: { ...project.visualStyle, genre: '悬疑' }
    })).not.toBe(before);
    expect(liveProjectSignature({
      ...project,
      readingPlan: { ...project.readingPlan, endIdx: 1, status: 'draft' }
    })).not.toBe(before);
    expect(liveProjectSignature({
      ...project,
      novel: {
        ...project.novel,
        chapters: [{ ...project.novel.chapters[0], title: '新章节标题' }]
      }
    })).not.toBe(before);
    expect(liveProjectSignature(createDemoProject())).not.toBe(before);
  });

  it('includes shot-only updates so the current Ren’Py frame can be recomputed', () => {
    const paragraph = project.novel.paragraphs[0];
    const reference = { paragraphId: paragraph.id, quote: paragraph.text };
    const updated = { ...project, visualShots: [{ id: 'shot-fixture', kind: 'atmosphere' as const,
      narrativeLayer: 'current' as const, exitAction: 'restore_scene' as const, start: reference, end: reference,
      evidence: [], sourceStartOffset: paragraph.start, sourceEndOffset: paragraph.end }] };
    expect(liveProjectSignature(updated)).not.toBe(liveProjectSignature(project));
  });
});

describe('状态与恢复', () => {
  it('状态包含计划、任务、原文与素材可用性', () => {
    const status = buildLiveReaderStatus({
      project: createDemoProject(),
      plan: { ...readReadingPlan(createDemoProject()), status: 'approved' },
      preparing: true,
      generating: false,
      succeeded: 3,
      failed: 0
    });
    expect(status.plan).toBe('approved');
    expect(status.task).toContain('准备');
    expect(status.textAvailable).toBe(true);
    expect(status.imagesAvailable).toBe(true);

    const generating = buildLiveReaderStatus({
      project,
      plan: readReadingPlan(project),
      preparing: false,
      generating: true,
      succeeded: 2,
      failed: 0
    });
    expect(generating.task).toContain('生成');
    expect(generating.imagesAvailable).toBe(false);
    expect(projectHasImages(project)).toBe(false);
  });

  it('恢复候选仅在同项目且用户明确接受时返回，绝不自动覆盖', () => {
    const candidate = { ...project, readingProgress: { paragraphIdx: 2, timestamp: '2099-01-01T00:00:00.000Z' } };
    expect(chooseRecoveryCandidate(project, null, true)).toBeNull();
    expect(chooseRecoveryCandidate(project, candidate, false)).toBeNull();
    expect(chooseRecoveryCandidate(project, { ...candidate, id: 'other' }, true)).toBeNull();
    const accepted = chooseRecoveryCandidate(project, candidate, true);
    expect(accepted).not.toBeNull();
    expect(accepted?.readingProgress.paragraphIdx).toBe(2);
  });

  it('命令映射：暂停/继续改变计划，返回/刷新不改计划', () => {
    expect(liveCommandPlanAction('pause')).toBe('pause');
    expect(liveCommandPlanAction('continue')).toBe('continue');
    expect(liveCommandPlanAction('return')).toBeNull();
    expect(liveCommandPlanAction('refresh')).toBeNull();
  });
});
