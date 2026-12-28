import { setTimeout as sleep } from 'node:timers/promises';
import { ProjectSchema, type Project, type TextProviderConfig } from '../shared/schema';
import type { ReadingPreparationProgress, ReadingPreparationResult } from '../shared/bridge';
import type { BookSourceCheck, PipelineStage, StageReport } from '../shared/layered-protocol';
import { validateProject } from '../shared/project-utils';
import { reconcileNamedCharacters } from '../shared/character-identity';
import { ANALYSIS_RANGE_MAX_PARAGRAPHS, getPreparationContext, getReadingWindow, bookLimits, useProgressiveReading,
  bookSourceFingerprint, getBookPreparationPending, readingStyleProblem, validateReadingWindow } from '../shared/reading-flow';
import { runLayeredAnalysis } from './layered-analysis';
import { bootstrapWorldBible } from '../shared/worldbible';
import { pipelineFingerprint, pipelineStages } from './pipeline-stages';
import { directorCapacity } from '../shared/director-capacity';
import { directorVolumes, understandVolume, validBookPlan } from './book-director';
import { createTextProvider } from './providers';

export interface PrepareReadingOptions {
  signal?: AbortSignal;
  requestId?: string;
  onProgress?: (event: ReadingPreparationProgress) => void;
  fetchFn?: typeof fetch;
  wholeBook?: boolean;
  mode?: 'next' | 'full' | 'scenes' | 'prompts';
  forceReanalysis?: boolean;
  onEvaluationArtifact?: import('./layered-analysis').LayeredOptions['onEvaluationArtifact'];
}

const WINDOW_RETRY_LIMIT = 2;
type WindowProblem = {
  stage: PipelineStage;
  targetId?: string;
  retryAfterMs?: number;
  reason: string;
  kind: 'repair' | 'transient' | 'rate-limit' | 'blocked' | 'fatal';
};

function bookWindowProblem(project: Project, reports: StageReport[]): WindowProblem | undefined {
  // Dialogue annotation can safely fall back to the original narration.
  // Facts and coverage must have checked all source batches, even if individual suggestions were rejected.
  const required: PipelineStage[] = ['facts', 'identity', 'coverage'];
  const requiredReports = reports.filter(report => required.includes(report.stage) || report.stage === 'style');
  const fatal = requiredReports.find(report => [401, 403, 404].includes(report.httpStatus ?? 0));
  if (fatal) return { stage: fatal.stage, reason: fatal.reason ?? '文本模型服务拒绝请求。', kind: 'fatal' };
  const rateLimit = requiredReports.find(report => report.httpStatus === 429);
  if (rateLimit) return { stage: rateLimit.stage, reason: rateLimit.reason ?? '文本模型服务限流。',
    kind: 'rate-limit', retryAfterMs: rateLimit.retryAfterMs };
  const issue = (stage: PipelineStage, fallback: string, report = reports.find(item => item.stage === stage && !!item.failure)): WindowProblem => ({
    stage,
    reason: report?.reason ?? fallback,
    retryAfterMs: report?.retryAfterMs,
    kind: report?.failure === 'refusal' || [400, 422].includes(report?.httpStatus ?? 0) ? 'blocked'
      : report?.failure === 'connection' || report?.failure === 'timeout' || (report?.httpStatus ?? 0) >= 500
        ? 'transient' : 'repair'
  });
  for (const stage of required) {
    const report = reports.find(item => item.stage === stage);
    if (report?.inputCovered !== true) return issue(stage, stage === 'facts'
      ? '原文事实尚未覆盖窗口内全部批次。' : stage === 'identity' ? '人物身份尚未覆盖窗口内全部批次。'
        : '人物与地点核对尚未覆盖窗口内全部段落。', report);
  }
  const visual = readingStyleProblem(project);
  if (visual) {
    if (visual.manual) return { ...visual, kind: 'blocked' };
    const report = reports.find(item => item.stage === visual.stage && (!item.targetId || item.targetId === visual.targetId) &&
      (item.status === 'failed' || item.status === 'degraded'));
    const result = issue(visual.stage, visual.reason, report);
    return { ...result, targetId: visual.targetId, reason: report?.reason ? `${visual.reason} ${report.reason}` : result.reason };
  }
}

export async function prepareReadingSequence(
  project: Project,
  startIdx: number,
  endIdx: number,
  config: TextProviderConfig,
  apiKey: string,
  options: PrepareReadingOptions = {}
): Promise<ReadingPreparationResult> {
  const signal = options.signal ?? new AbortController().signal;
  const requestId = options.requestId ?? `reading-${Date.now().toString(36)}`;
  const progress = options.onProgress;
  const startedAt = Date.now();
  let requests = 0;
  let measuredChars = 0;
  let measuredMs = 0;
  let remainingMs: number | undefined;
  const emit = (
    stage: ReadingPreparationProgress['stage'],
    completed: number,
    total: number,
    message: string,
    retry?: ReadingPreparationProgress['retry']
  ) => {
    if (signal.aborted) return;
    progress?.({ requestId, stage, completed, total, message, startedAt, requests, remainingMs, ...(retry ? { retry } : {}) });
  };

  if (signal.aborted) throw new Error('请求已取消');
  let working = reconcileNamedCharacters(ProjectSchema.parse(project));
  const wholeBook = options.wholeBook === true;
  const previous = working.storyState?.bookPreparation;
  const scenesOnly=options.mode==='scenes';
  const promptsOnly=options.mode==='prompts';
  if(promptsOnly && (working.readingPlan.status!=='draft' || readingStyleProblem(working) ||
      previous?.sourceFingerprint!==bookSourceFingerprint(working)))
    throw new Error('请先完成当前原文和全书风格核对。');
  if ((scenesOnly || promptsOnly) && (!wholeBook || !previous?.sourceChecks || startIdx!==0 || endIdx!==working.novel.paragraphs.length ||
      working.readingPlan.endIdx!==endIdx || getBookPreparationPending(working).length)) {
    throw new Error(promptsOnly?'请先完成全文原文分析，再补齐提示词。':'请先完成全文原文分析，再单独编排场景。');
  }
  const targeted = wholeBook && options.forceReanalysis === true &&
    (startIdx !== 0 || endIdx !== working.novel.paragraphs.length);
  if (targeted) validateReadingWindow(working, startIdx, endIdx, ANALYSIS_RANGE_MAX_PARAGRAPHS);
  const skipWhitespace = (!targeted && !scenesOnly && !promptsOnly) || previous?.skipWhitespace === true;
  const { startIdx: start, endIdx: end } = wholeBook
    ? { startIdx: 0, endIdx: working.novel.paragraphs.length }
    : validateReadingWindow(working, startIdx, endIdx, ANALYSIS_RANGE_MAX_PARAGRAPHS);
  const contextToken = getPreparationContext(working);
  // A legacy "next" request without a selected mode only authorizes the next batch.
  const capacity = wholeBook && !targeted && !promptsOnly && (working.readingMode || options.mode!=='next') ?
    directorCapacity(config) : undefined;
  const progressive=options.mode && !targeted && useProgressiveReading(working,options.forceReanalysis);
  const pace = !wholeBook ? undefined : targeted || scenesOnly || previous
    ? previous?.pace
    : capacity && (!progressive || working.readingMode!=='instant') && config.maxTokens>=8192
      ? 'unified' : progressive ? config.maxTokens>=8192 ? 'large' : 'balanced' : undefined;
  const step = pace && options.mode === 'next' && !options.forceReanalysis;
  if (wholeBook && !working.worldBible && !working.storyState) {
    emit('analysis', 0, 0, '正在本地建立全书人物与地点索引…');
    working = { ...working, worldBible: bootstrapWorldBible(working) };
  }
  const ranges: Array<{ start: number; end: number }> = [];
  for (let from = start; from < end;) {
    const to = wholeBook ? getReadingWindow(working, from, { ...bookLimits(from, pace), skipWhitespace }).endIdx
      : Math.min(end, getReadingWindow(working, from).endIdx);
    ranges.push({ start: from, end: to });
    from = to;
  }
  const volumes=capacity ? directorVolumes(working,ranges,config) : [];
  const attempted=new Set<number>();
  const source = wholeBook ? bookSourceFingerprint(project) : '';
  const sameSource = previous?.sourceFingerprint === source;
  const checks = new Map<number, BookSourceCheck>(sameSource && (promptsOnly || scenesOnly || !options.forceReanalysis || targeted)
    ? previous?.sourceChecks?.map(check => [check.start, check]) : []);
  const visualReviews = wholeBook ? new Map<string, string>(Object.entries(sameSource ? previous?.visualReviews ?? {} : {})) : undefined;
  const alreadyVerified = (range: { start: number; end: number }) => {
    const checked = checks.get(range.start);
    // closeups 是 V0.3 新阶段的检查点：旧项目即使 facts/identity/coverage 已通过，
    // 也要再跑一次导演/特写，否则升级后永远不会产生自动特写。
    // Source coverage and camera planning have independent checkpoints. A failed
    // camera pass has already exhausted its bounded retries and local fallback.
    const camera = working.closeupWindows?.find(w=>w.start===range.start && w.end===range.end);
    return !!visualReviews && checked?.end === range.end && (checked.closeups === true || !!camera) &&
      checked.facts && checked.identity && checked.coverage &&
      !readingStyleProblem(working);
  };
  const currentReports = (range: { start: number; end: number }) =>
    working.storyState?.windows.find(window => window.start === range.start && window.end === range.end)?.reports ?? [];
  let windowStarted = startedAt;
  let priorRequests = 0;
  const recordCheck = (range: { start: number; end: number }, reason?: string) => {
    const reports = currentReports(range);
    const camera = working.closeupWindows?.find(w=>w.start===range.start && w.end===range.end);
    checks.set(range.start, { ...range, elapsedMs: Date.now() - windowStarted, requests: requests - priorRequests,
      facts: reports.some(item => item.stage === 'facts' && item.inputCovered),
      identity: reports.some(item => item.stage === 'identity' && item.inputCovered),
      coverage: reports.some(item => item.stage === 'coverage' && item.inputCovered),
      // Unresolved windows remain visible to targeted closeup repair without re-running verified facts.
      closeups: camera ? camera.state!=='retry'
        : reports.some(item=>item.stage==='director' && item.status==='completed'),
      ...(reason ? { reason: reason.slice(0, 300) } : {}) });
  };
  let fatal: string | undefined;
  let nextRange = 0;
  let preparedEnd = end;
  if (targeted && pace) preparedEnd = Math.max(working.readingPlan.endIdx, endIdx);
  const measure = (range: { start: number; end: number }) => {
    const duration = checks.get(range.start)?.elapsedMs;
    if (!duration) return;
    const through = working.novel.paragraphs[range.end - 1].end;
    measuredChars += through - working.novel.paragraphs[range.start].start;
    measuredMs += duration;
    remainingMs = Math.round(measuredMs * (working.novel.fullText.length - through) / Math.max(1, measuredChars));
  };
  let verifiedCount = 0;
  for (const [index, range] of ranges.entries()) {
    if (signal.aborted) break;
    if (targeted && (range.end <= startIdx || range.start >= endIdx)) {
      if (alreadyVerified(range)) verifiedCount++;
      nextRange = index + 1;
      continue;
    }
    if(promptsOnly) {
      const check=checks.get(range.start);
      if(check?.end!==range.end || !check.facts || !check.identity || !check.coverage)
        throw new Error('原文范围发生变化，请先重新核对。');
    }
    if (!promptsOnly && !scenesOnly && !options.forceReanalysis && alreadyVerified(range)) {
      measure(range);
      emit('analysis', ++verifiedCount, ranges.length, `第 ${index + 1}/${ranges.length} 个窗口已核对，复用现有结果。`);
      nextRange = index + 1;
      continue;
    }
    windowStarted = Date.now();
    priorRequests = requests;
    // Instant mode can start the opening immediately. Its first background
    // continuation reads the book, without replacing already approved artwork.
    const group=volumes.find(v=>v.start<=range.start && v.end>=range.end);
    const opening=group && working.readingMode==='instant' && step && !range.start && ranges.length>1;
    const volume=opening ? range : group;
    let outline=volume && working.bookDirection?.find(p=>p.start===volume.start && p.end===volume.end && validBookPlan(working,p));
    let planReport: StageReport|undefined;
    if(!outline?.checked) outline=undefined;
    if(capacity && volume && !attempted.has(volume.start) &&
      (!outline || scenesOnly || options.forceReanalysis)) {
      attempted.add(volume.start);
      const label=volume.start===0 && volume.end===end ? '全文' : '第 '+(volume.start+1)+'–'+volume.end+' 段';
      const planner=pipelineStages(working,config,apiKey,volume.start,volume.end,signal,options.fetchFn,
        r=>emit('staging',verifiedCount,ranges.length,(r.requests>1?'正在独立复核':'正在通读')+label+'的人物、场景和关键镜头…'),
        true,!!options.forceReanalysis || scenesOnly,options.onEvaluationArtifact);
      const before=working.bookDirection?.find(v=>v.end===volume.start && validBookPlan(working,v));
      const plan=await planner.run('staging',{volume,previous:before?.digest},async network=>{
        const provider=createTextProvider({...config,preferDirectJson:true},apiKey,network);
        const value=await understandVolume(working,volume,provider,signal,before,capacity.output);
        return {value,cache:value.checked,inputCovered:value.checked,accepted:value.rows.length,
          rejected:value.checked ? 0:1,reason:value.checked?'场景与人物已独立复核。':'全文复核不完整，改为分批核对原文。'};
      },{maxAttempts:1,targetId:'book-direction'});
      planReport=planner.reports.at(-1);
      requests+=planReport?.requests??0;
      if(signal.aborted) break;
      if(scenesOnly && plan && !plan.checked) throw new Error('全文复核不完整，已保留原有场景。');
      if(plan) {
        outline=plan;
        working={...working,bookDirection:[...(working.bookDirection??[]).filter(p=>p.end<=plan.start||p.start>=plan.end),plan]
          .sort((a,b)=>a.start-b.start)};
      } else if(scenesOnly || [401,403,404,429].includes(planReport?.httpStatus??0) || planReport?.failure==='refusal') {
        throw new Error(planReport?.reason || '全文编排未完成，原计划已保留。');
      } else {
        outline=undefined;
        emit('analysis',verifiedCount,ranges.length,'全文编排未完成，正在按范围恢复。');
      }
    }
    const runWindow = (retry?: ReadingPreparationProgress['retry'], repair?: WindowProblem) => {
      const counts = new Map<string, number>();
      // The style and fact stages can overlap. Track work still in flight so
      // completion of a sibling stage cannot overwrite the visible wait state.
      const active = new Map<PipelineStage, StageReport>();
      const checked = checks.get(range.start);
      const reuseSource = (promptsOnly || scenesOnly || !options.forceReanalysis || !!repair) && !!visualReviews && checked?.end === range.end && checked.facts && checked.identity && checked.coverage &&
        (!repair || ['style', 'design', 'environment'].includes(repair.stage));
      return runLayeredAnalysis(working, range.start, range.end, config, apiKey, {
        signal, fetchFn: options.fetchFn, visualReviews, repair, reuseSource,
        pace, scenesOnly, promptsOnly, outline: outline?.checked ? outline : undefined, planReport, forceReanalysis: (promptsOnly || scenesOnly || options.forceReanalysis) && !repair,
        onEvaluationArtifact: options.onEvaluationArtifact,
        onStage: report => {
          const key = report.stage + '/' + (report.targetId ?? '');
          requests += Math.max(0, report.requests - (counts.get(key) ?? 0));
          counts.set(key, report.requests);
          if (['pending', 'stale', 'running', 'validating'].includes(report.status)) active.set(report.stage, report);
          else active.delete(report.stage);
          const current = active.get('facts') ?? active.get(report.stage) ?? active.values().next().value ?? report;
          const message = current.reason ?? ({
            pending: '即将开始', stale: '正在重新准备此阶段',
            running: current.requests ? `正在等待模型响应（本阶段第 ${current.requests} 次请求，单次最多 ${config.timeoutMs / 1000} 秒）` : '正在提交模型请求',
            validating: '正在校验原文证据',
            completed: current.cached ? '复用已验证的阶段结果' : '阶段校验通过，正在继续准备',
            degraded: '已保留通过校验的结果，正在继续准备', failed: '阶段失败，正在处理剩余内容', cancelled: '已取消'
          })[current.status];
          const styleFinished = current.stage !== 'style' && report.stage === 'style' && report.status === 'completed';
          const activity = current.targetId==='closeup-prompts' ? '正在编写并独立复核特写提示词…' : current.attempts > 1 && (current.status === 'running' || current.status === 'validating')
            ? current.stage === 'design' ? current.attempts === 2 ? '正在根据审核意见自动修复立绘提示词…' : '正在核对简化立绘草稿…'
            : `正在自动重试本阶段。 ${message}` : message;
          const detail = styleFinished ? `全书风格已校验。 ${activity}` : activity;
          emit(current.stage, wholeBook ? verifiedCount : 0, wholeBook ? ranges.length : 0,
            wholeBook ? `第 ${index + 1}/${ranges.length} 个窗口。 ${detail}` : detail, retry);
        }
      });
    };
    if (fatal) {
      if (!checks.has(range.start)) checks.set(range.start, { ...range, facts: false, identity: false, coverage: false, reason: fatal.slice(0, 300) });
      nextRange = index + 1;
      continue;
    }
    try {
      working = await runWindow();
      if(promptsOnly) {
        verifiedCount++;
        nextRange=index+1;
        continue;
      }
      if (scenesOnly) {
        const stage=currentReports(range).find(r=>r.stage==='staging' && r.targetId!=='book-direction');
        if (!stage?.inputCovered && working.novel.paragraphs.slice(range.start,range.end).some(p=>p.text.trim()))
          throw new Error('第 '+(range.start+1)+'–'+range.end+' 段场景编排失败，原计划已保留。'+(stage?.reason ?? ''));
        // This pass cannot grant or revoke source verification, or rerun other stages.
        verifiedCount++;
        nextRange=index+1;
        continue;
      }
      if (visualReviews) {
        let problem = bookWindowProblem(working, currentReports(range));
        recordCheck(range, problem?.reason);
        let attempts = 0;
        while (problem && problem.kind !== 'fatal' && problem.kind !== 'blocked' && attempts < WINDOW_RETRY_LIMIT) {
          const retry = { attempt: ++attempts, limit: WINDOW_RETRY_LIMIT, startIdx: range.start, endIdx: range.end, reason: problem.reason };
          const delay = problem.kind === 'transient' || problem.kind === 'rate-limit'
            ? Math.max(1000 * attempts, problem.retryAfterMs ?? 0) : 0;
          emit(problem.stage, verifiedCount, ranges.length, delay
            ? `模型服务暂不可用，${Math.ceil(delay / 1000)} 秒后自动重试。` : '正在自动重试未通过的窗口。', retry);
          if (delay) await sleep(delay, undefined, { signal });
          working = await runWindow(retry, problem);
          problem = bookWindowProblem(working, currentReports(range));
          recordCheck(range, problem?.reason);
        }
        if (problem) {
          const reason = attempts ? `自动重试 ${attempts} 次后仍未通过。 ${problem.reason}` : problem.reason;
          recordCheck(range, reason);
          if (problem.kind === 'fatal' || problem.kind === 'rate-limit') fatal = reason;
        } else {
          verifiedCount++;
          measure(range);
        }
      }
      nextRange = index + 1;
      if (step) {
        preparedEnd = range.end;
        break;
      }
    } catch (error) {
      if (!signal.aborted) throw error;
      if (!wholeBook || nextRange === 0 || step) throw new Error('请求已取消');
      break;
    }
  }
  if (signal.aborted && (!wholeBook || nextRange === 0)) throw new Error('请求已取消');
  if (signal.aborted && (scenesOnly || promptsOnly)) throw new Error('已取消，原计划已保留。');
  const unfinished = signal.aborted ? ranges.slice(nextRange).filter(range =>
    (!targeted || (range.end > startIdx && range.start < endIdx)) && (options.forceReanalysis || !alreadyVerified(range))) : [];
  const interrupted = unfinished.length > 0;
  for (const range of unfinished) {
    if (!checks.has(range.start)) checks.set(range.start, { ...range, facts: false, identity: false, coverage: false, reason: '本次准备已停止，此窗口尚待续补。' });
  }
  if (visualReviews && working.storyState) {
    const storyState = working.storyState;
    const book = { totalWindows: ranges.length, sourceFingerprint: source, ...(pace ? { pace } : {}),
      ...(skipWhitespace ? { skipWhitespace: true as const } : {}),
      sourceChecks: ranges.flatMap(range => {
        const check = checks.get(range.start);
        return check ? [check] : [];
      }),
      visualReviews: Object.fromEntries(visualReviews), pending: [] };
    working = { ...working, storyState: { ...storyState, bookPreparation: book } };
    const pending = getBookPreparationPending(working);
    const pendingStarts = new Set(pending.map(window => window.start));
    const verified = ranges.filter(window => !pendingStarts.has(window.start)).map(window => ({
      ...window, fingerprint: pipelineFingerprint([source, window.start, window.end])
    }));
    working = { ...working, storyState: { ...storyState, bookPreparation: { ...book, pending, verified } } };
    const unresolved=working.sceneDirection?.reduce((n,w)=>n+w.rows.filter(r=>r.kind==='unknown').length,0) ?? 0;
    const failedDirections=working.storyState?.windows.filter(w=>w.reports.some(r=>r.stage==='staging' && r.status==='failed')).length ?? 0;
    emit('analysis', ranges.length - pending.length, ranges.length, step && !pending.some(item => item.start < preparedEnd)
      ? '本次阅读范围已准备完成。' : pending.length
      ? `整篇准备尚有 ${pending.length} 个窗口未通过。` : failedDirections || unresolved
        ? '原文核对完成。场景编排失败 '+failedDirections+' 窗，未定场 '+unresolved+' 处，请查看场景关联。'
        : '原文核对完成，图片进度与阅读覆盖请查看场景关联。');
  }
  const validated = validateProject(working);
  if (!wholeBook) emit('analysis', ranges.length, ranges.length, '分析已返回，正在整理阅读计划。');
  return { projectId: working.id, contextToken, project: validated, startIdx: start, endIdx: preparedEnd,
    ...(wholeBook ? { wholeBook: true } : {}), ...(interrupted ? { interrupted: true } : {}) };
}
