import { DialogueLine, Scene, NovelSource } from './schema';
import { idToIndex } from './novel-parser';
import { dialogueSegmentProblem } from './analysis-fragments';

export type SceneRangeCategory =
  | 'start_outside_novel'
  | 'end_outside_novel'
  | 'zero_length'
  | 'reversed'
  | 'start_outside_chunk'
  | 'end_outside_chunk'
  | 'outside_chunk'
  | 'global_offset_hint';

export interface SceneRangeContext {
  /** 本次分析的全局左闭右开区间；省略时只按全书范围校验。 */
  chunkStartIdx?: number;
  chunkEndIdx?: number;
}

export interface SceneRangeProblem {
  sceneIndex: number;
  sceneId: string;
  paragraphStartIdx: number;
  paragraphEndIdx: number;
  categories: SceneRangeCategory[];
  message: string;
}

export interface CoverageIssue {
  type: 'duplicate' | 'missing' | 'out_of_order' | 'invalid_ref' | 'gap' | 'invalid_range';
  paragraphId?: string;
  message: string;
  /** 仅场景范围问题使用：供定向修复反馈展示精确字段路径与边界。 */
  sceneIndex?: number;
  sceneId?: string;
  categories?: SceneRangeCategory[];
  range?: {
    start: number;
    end: number;
    novelLength: number;
    chunkStartIdx?: number;
    chunkEndIdx?: number;
  };
}

export function validateDialogueCoverage(
  dialogueLines: DialogueLine[],
  novel: NovelSource,
  chunkStartIdx: number,
  chunkEndIdx: number
): CoverageIssue[] {
  const issues: CoverageIssue[] = [];
  const seen = new Set<string>();
  let lastIdx = -1;

  for (const line of dialogueLines) {
    const idx = idToIndex(line.paragraphId);
    if (idx < 0 || idx >= novel.paragraphs.length) {
      issues.push({
        type: 'invalid_ref',
        paragraphId: line.paragraphId,
        message: `段落 ID 无效: ${line.paragraphId}`
      });
      continue;
    }
    if (idx < chunkStartIdx || idx >= chunkEndIdx) {
      issues.push({
        type: 'invalid_ref',
        paragraphId: line.paragraphId,
        message: `段落超出分析范围: ${line.paragraphId}`
      });
      continue;
    }
    if (seen.has(line.paragraphId)) {
      issues.push({
        type: 'duplicate',
        paragraphId: line.paragraphId,
        message: `重复段落引用: ${line.paragraphId}`
      });
      continue;
    }
    if (idx <= lastIdx && lastIdx >= 0) {
      issues.push({
        type: 'out_of_order',
        paragraphId: line.paragraphId,
        message: `段落顺序错误: ${line.paragraphId} 在 ${lastIdx} 之后`
      });
    }
    const segmentProblem = dialogueSegmentProblem(line, novel.paragraphs[idx].text);
    if (segmentProblem) issues.push({ type: 'invalid_range', paragraphId: line.paragraphId,
      message: `${line.paragraphId} 的段内对白无效：${segmentProblem}` });
    seen.add(line.paragraphId);
    lastIdx = idx;
  }

  for (let i = chunkStartIdx; i < chunkEndIdx; i++) {
    const pid = `p-${i}`;
    if (!seen.has(pid)) {
      issues.push({
        type: 'missing',
        paragraphId: pid,
        message: `缺失分析: ${pid}`
      });
    }
  }

  return issues;
}

function rangeBoundsText(total: number, context: SceneRangeContext): string {
  const chunkStart = context.chunkStartIdx;
  const chunkEnd = context.chunkEndIdx;
  if (typeof chunkStart !== 'number' || typeof chunkEnd !== 'number' || chunkStart >= chunkEnd) {
    return `要求的全局零基左闭右开区间是 0 <= paragraphStartIdx < paragraphEndIdx <= ${total}；全书段落总数 ${total}，end 可以等于 ${total}`;
  }
  return `要求的全局零基左闭右开区间是 requestedChunkStart=${chunkStart} <= paragraphStartIdx < paragraphEndIdx <= requestedChunkEnd=${chunkEnd}（即 [${chunkStart},${chunkEnd})，输入段落为全局 p-${chunkStart}..p-${chunkEnd - 1}）；end 可以等于 ${chunkEnd}${chunkEnd === total ? '（也是全书段落总数）' : ''}；全书段落总数 ${total}`;
}

/**
 * 精确诊断场景段落范围。范围是全局零基左闭右开区间 [start,end)：
 * 单段 p-7 为 7-8，覆盖 p-7..p-9 为 7-10。这里只报告问题，绝不裁剪、交换、
 * 自动 +1 或从相邻场景推导结束位置；修正必须由模型按反馈重新生成。
 */
export function findSceneRangeProblems(
  scenes: Scene[],
  novel: NovelSource,
  context: SceneRangeContext = {}
): SceneRangeProblem[] {
  const total = novel.paragraphs.length;
  const chunkStart = context.chunkStartIdx;
  const chunkEnd = context.chunkEndIdx;
  const hasChunk = typeof chunkStart === 'number'
    && typeof chunkEnd === 'number'
    && Number.isInteger(chunkStart)
    && Number.isInteger(chunkEnd)
    && chunkStart < chunkEnd;
  const problems: SceneRangeProblem[] = [];

  scenes.forEach((scene, sceneIndex) => {
    const start = scene.paragraphStartIdx;
    const end = scene.paragraphEndIdx;
    const categories: SceneRangeCategory[] = [];
    const reasons: string[] = [];

    if (start < 0) {
      categories.push('start_outside_novel');
      reasons.push(`paragraphStartIdx=${start} 不能为负数`);
    } else if (start >= total) {
      categories.push('start_outside_novel');
      reasons.push(`paragraphStartIdx=${start} 已达到或超出全书段落总数 ${total}，起始段必须小于 ${total}`);
    }

    if (end > total) {
      categories.push('end_outside_novel');
      reasons.push(`paragraphEndIdx=${end} 超出全书段落总数 ${total}，end 最大只能等于 ${total}`);
    }

    if (end <= start) {
      categories.push(end === start ? 'zero_length' : 'reversed');
      reasons.push(end === start
        ? `paragraphEndIdx 等于 paragraphStartIdx，形成零长度区间 [${start},${end})`
        : `paragraphEndIdx 小于 paragraphStartIdx，形成反向区间 [${start},${end})`);
      if (start >= 0 && start < total) {
        reasons.push(`单段 p-${start} 应写 paragraphStartIdx=${start}、paragraphEndIdx=${start + 1}（左闭右开 [${start},${start + 1})）`);
      }
    }

    if (hasChunk) {
      const cStart = chunkStart as number;
      const cEnd = chunkEnd as number;
      let outsideChunk = false;
      if (start < cStart) {
        categories.push('start_outside_chunk');
        reasons.push(`paragraphStartIdx=${start} 小于本次分析区间起点 ${cStart}`);
        outsideChunk = true;
      } else if (start >= cEnd) {
        categories.push('start_outside_chunk');
        reasons.push(`paragraphStartIdx=${start} 不在本次分析区间内（要求 start < ${cEnd}）`);
        outsideChunk = true;
      }
      if (end > cEnd) {
        categories.push('end_outside_chunk');
        reasons.push(`paragraphEndIdx=${end} 超出本次分析区间终点 ${cEnd}`);
        outsideChunk = true;
      } else if (end <= cStart) {
        categories.push('end_outside_chunk');
        reasons.push(`paragraphEndIdx=${end} 未到达本次分析区间起点 ${cStart}`);
        outsideChunk = true;
      }
      if (outsideChunk) categories.push('outside_chunk');
      if (cStart > 0 && start < cStart) {
        categories.push('global_offset_hint');
        reasons.push(`本次批次从全局 p-${cStart} 开始；0 只是系统结构示例，不能作为本批次起点，也不是从 1 开始的显示序号。请直接使用输入行 [p-N] 中的全局 N`);
      }
    }

    if (!reasons.length) return;

    problems.push({
      sceneIndex,
      sceneId: scene.id,
      paragraphStartIdx: start,
      paragraphEndIdx: end,
      categories,
      message: `场景 ${scene.id}（字段 scenes[${sceneIndex}].paragraphStartIdx / scenes[${sceneIndex}].paragraphEndIdx）的段落范围无效：paragraphStartIdx=${start}，paragraphEndIdx=${end}；${reasons.join('；')}。${rangeBoundsText(total, context)}`
    });
  });

  return problems;
}

export function validateSceneRefs(
  scenes: Scene[],
  novel: NovelSource,
  characterIds: string[],
  context: SceneRangeContext = {}
): CoverageIssue[] {
  const issues: CoverageIssue[] = [];
  const charSet = new Set(characterIds);
  const rangeProblems = new Map<number, SceneRangeProblem>();
  for (const problem of findSceneRangeProblems(scenes, novel, context)) {
    rangeProblems.set(problem.sceneIndex, problem);
  }

  scenes.forEach((scene, sceneIndex) => {
    const rangeProblem = rangeProblems.get(sceneIndex);
    if (rangeProblem) {
      issues.push({
        type: 'invalid_range',
        sceneIndex,
        sceneId: scene.id,
        categories: rangeProblem.categories,
        range: {
          start: rangeProblem.paragraphStartIdx,
          end: rangeProblem.paragraphEndIdx,
          novelLength: novel.paragraphs.length,
          ...(context.chunkStartIdx !== undefined ? { chunkStartIdx: context.chunkStartIdx } : {}),
          ...(context.chunkEndIdx !== undefined ? { chunkEndIdx: context.chunkEndIdx } : {})
        },
        message: rangeProblem.message
      });
    }
    for (const cid of scene.presentCharacters) {
      if (!charSet.has(cid)) {
        issues.push({
          type: 'invalid_ref',
          message: `场景 ${scene.id} 引用未知角色 ${cid}`
        });
      }
    }
    for (const ref of scene.evidenceRefs) {
      const idx = idToIndex(ref.paragraphId);
      if (idx < 0 || idx >= novel.paragraphs.length) {
        issues.push({
          type: 'invalid_ref',
          paragraphId: ref.paragraphId,
          message: `场景 ${scene.id} 引用无效证据 ${ref.paragraphId}`
        });
      }
    }
  });

  return issues;
}

export function checkSceneCoverage(scenes: Scene[], totalParagraphs: number): {
  coveredCount: number;
  gaps: { start: number; end: number }[];
} {
  if (scenes.length === 0) {
    return { coveredCount: 0, gaps: [{ start: 0, end: totalParagraphs }] };
  }

  const sorted = [...scenes].sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx);
  let covered = 0;
  const gaps: { start: number; end: number }[] = [];

  if (sorted[0].paragraphStartIdx > 0) {
    gaps.push({ start: 0, end: sorted[0].paragraphStartIdx });
  }

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    covered += s.paragraphEndIdx - s.paragraphStartIdx;
    if (i < sorted.length - 1) {
      const next = sorted[i + 1];
      if (s.paragraphEndIdx < next.paragraphStartIdx) {
        gaps.push({ start: s.paragraphEndIdx, end: next.paragraphStartIdx });
      }
    }
  }

  if (sorted[sorted.length - 1].paragraphEndIdx < totalParagraphs) {
    gaps.push({ start: sorted[sorted.length - 1].paragraphEndIdx, end: totalParagraphs });
  }

  return { coveredCount: covered, gaps };
}
