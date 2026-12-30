import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Character, DialogueLine, Project, VisualAsset } from '@shared/schema';
import { roleSpeaker,roleText } from "@shared/reading-role";
import {
  getReadablePortraitTarget,
  basePortraitAppearanceFacts,
  type ReadablePortraitTarget
} from '@shared/visual-workflow';
import { getAssetDisplayDataUrl, hasUsableCutout } from '@shared/portrait-cutout';
import { hasMultiplePortraitRegions, PORTRAIT_LAYOUT_SAMPLE_SIZE, MULTIPLE_PORTRAITS_MESSAGE } from '@shared/portrait-layout';
import { compilePresentationSegments, presentationEmotionAssetKey } from '@shared/novel-presentation';
import { resolveVisualPresentation } from '@shared/visual-shot-resolver';
import { renpySourceReadingEnds } from '@shared/reading-pages';
import { sourceOffset, readingPercent } from '@shared/reading-progress';
import { portraitActor } from '@shared/portrait-demand';
import { atmosphereImages, weatherOverlays } from '../../atmosphere/media';
import { assetApprovalOrigin, assetOriginLabel, isDemoProject } from '../reading';

function readingSegments(project: Project, paragraph: Project['novel']['paragraphs'][number], line?: DialogueLine) {
  const segments = compilePresentationSegments(project, paragraph, line);
  const cuts = renpySourceReadingEnds(paragraph.text);
  if (!cuts.length) return segments;
  return segments.flatMap(segment => {
    const offsets = [segment.start, ...cuts.filter(at => segment.start < at && at < segment.end), segment.end];
    return offsets.slice(1).map((end, i) => ({ ...segment, start: offsets[i], end }));
  });
}

function hasPortraitMontage(image: HTMLImageElement): boolean {
  const scale = Math.min(1, PORTRAIT_LAYOUT_SAMPLE_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return hasMultiplePortraitRegions(context.getImageData(0, 0, canvas.width, canvas.height).data,
    canvas.width, canvas.height);
}

export function ReaderPage({
  suspended,
  project,
  dialogue,
  onSetIdx,
  fontSize,
  optimizingPortrait,
  portraitOptimizationError,
  onOptimizePortrait,
  onCancelPortraitOptimization,
  statusPanel,
  onFirstTextAvailable,
  onBackgroundLoad,
  developerMode
}: {
  project: Project;
  suspended: boolean;
  dialogue: DialogueLine | null;
  onSetIdx: (n: number, start: number, finished: boolean, end: number) => void;
  fontSize: number;
  developerMode?: boolean;
  optimizingPortrait?: boolean;
  portraitOptimizationError?: string | null;
  onOptimizePortrait?: (target: ReadablePortraitTarget) => void;
  onCancelPortraitOptimization?: () => void;
  statusPanel?: (character: Character | null, backgroundDiagnostic: string | null) => React.ReactNode;
  onFirstTextAvailable?: () => void;
  onBackgroundLoad?: () => void;
}) {
  const [autoPlay, setAutoPlay] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [autoSpeed, setAutoSpeed] = useState(3000);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const portraitLayouts = useRef(new WeakMap<VisualAsset, boolean>());
  const [portraitCheck, setPortraitCheck] = useState<{ asset: VisualAsset; montage: boolean } | null>(null);
  const paragraphs = project.novel.paragraphs;
  const readable = useMemo(() => paragraphs.flatMap((paragraph, index) => paragraph.text.trim() ? [index] : []), [paragraphs]);
  const savedIndex = project.readingProgress.paragraphIdx;
  const idx = readable.find(index => index >= savedIndex) ?? readable.at(-1) ?? savedIndex;
  const total = paragraphs.length;
  const paragraph = readable.length ? paragraphs[idx] : undefined;
  const readableIndex = readable.indexOf(idx);
  const previousParagraph = readable[readableIndex - 1];
  const nextParagraph = readable[readableIndex + 1];
  const segments = useMemo(() => paragraph ? readingSegments(project, paragraph,
    dialogue?.paragraphId === paragraph.id ? dialogue : undefined) : [],
    [project, paragraph, dialogue]);
  const local = sourceOffset(project) - (paragraph?.start ?? 0);
  const segmentIndex = Math.max(0, segments.findIndex(part => part.start <= local && local < part.end));
  const segment = segments[segmentIndex];
  const atEnd = nextParagraph === undefined && segmentIndex + 1 >= segments.length;
  useEffect(() => {
    if (!paragraph) return;
    onFirstTextAvailable?.();
    const start = paragraph.start + (segment?.start ?? 0);
    const end = segment ? paragraph.start + segment.end : paragraph.end;
    if (project.readingProgress.liveSourceStart === undefined || savedIndex !== idx || (atEnd && !project.readingProgress.finished) ||
        !project.readingProgress.readRanges?.some(([a,b]) => a <= start && end <= b))
      onSetIdx(idx, start, atEnd, end);
  }, [paragraph, onFirstTextAvailable, project.readingProgress, savedIndex, idx, segment, atEnd, onSetIdx]);

  const changeParagraph = useCallback((index: number, last = false) => {
    const targetIndex = readable.find(candidate => candidate >= index) ?? readable.at(-1);
    if (targetIndex === undefined) return;
    const target = paragraphs[targetIndex];
    const parts = readingSegments(project, target, project.dialogueLines.find(line => line.paragraphId === target.id));
    const part = last ? parts.at(-1) : parts[0];
    onSetIdx(targetIndex, target.start + (part?.start ?? 0), targetIndex === readable.at(-1) && part === parts.at(-1),
      part ? target.start + part.end : target.end);
  }, [paragraphs, project, readable, onSetIdx]);

  const goPrev = useCallback(() => {
    if (segmentIndex > 0) onSetIdx(idx, paragraph!.start + segments[segmentIndex - 1].start, false, paragraph!.start + segments[segmentIndex - 1].end);
    else if (previousParagraph !== undefined) changeParagraph(previousParagraph, true);
  }, [previousParagraph, idx, onSetIdx, paragraph, segments, segmentIndex, changeParagraph]);

  const goNext = useCallback(() => {
    if (segmentIndex + 1 < segments.length) onSetIdx(idx, paragraph!.start + segments[segmentIndex + 1].start,
      nextParagraph === undefined && segmentIndex + 2 === segments.length, paragraph!.start + segments[segmentIndex + 1].end);
    else if (nextParagraph !== undefined) changeParagraph(nextParagraph);
    else setAutoPlay(false);
  }, [nextParagraph, idx, onSetIdx, paragraph, segments, segmentIndex, changeParagraph]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (suspended || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey || document.querySelector('dialog[open]')) return;
      if (showLog) {
        if (event.key === 'Escape') { event.preventDefault(); setShowLog(false); }
        return;
      }
      const target = event.target;
      if (target instanceof Element && (target.closest('input,textarea,select,[contenteditable="true"]') ||
          (target.closest('button') && (!target.closest('.reader-controls') || event.key === ' ')))) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        goPrev();
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === ' ') {
        event.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [goPrev, goNext, suspended, showLog]);

  useEffect(() => {
    if (!autoPlay || suspended || showLog) return;
    let timer:number;
    const schedule=()=>{
      window.clearTimeout(timer);
      if (!document.hidden) timer=window.setTimeout(goNext,autoSpeed);
    };
    schedule();
    document.addEventListener('visibilitychange',schedule);
    return ()=>{
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',schedule);
    };
  }, [autoPlay, suspended, showLog, idx, autoSpeed, goNext]);

  const progress = readingPercent(project);
  const isNarration = !segment || segment.type === 'narration';
  const isThought = segment?.type === 'inner_monologue';
  const emotion = segment?.emotion;
  const sourceStart = paragraph ? paragraph.start + (segment?.start ?? 0) : 0;
  const character = portraitActor(project, segment, sourceStart);
  const direction = useMemo(() => resolveVisualPresentation(project, idx, sourceStart), [project, idx, sourceStart]);
  const background = direction.background;
  const sceneImage = background.candidates.find(({ asset }) => !failedImages.has(asset.dataUrl))?.asset ?? null;
  const atmosphere = background.atmosphere;
  const weather = sceneImage ? background.weatherOverlay : atmosphere === 'snow' || atmosphere === 'rain' ? atmosphere : null;
  const backgroundDiagnostic = sceneImage || background.intentionalBlank ? null
    : background.candidates.length ? '已确认的场景图无法读取' : background.diagnostic;

  let portraitTarget: ReadablePortraitTarget | null = null;
  if (character && !background.intentionalBlank) {
    try {
      const evidenceRevealed = basePortraitAppearanceFacts(character).every(fact => fact.evidenceParagraphIds.some(id =>
        project.novel.paragraphs[Number(id.slice(2))]?.end <= sourceStart));
      if (evidenceRevealed) portraitTarget = getReadablePortraitTarget(project, character,
        presentationEmotionAssetKey(emotion) ?? '');
    } catch {
      portraitTarget = null;
    }
  }
  const personal = character && !background.intentionalBlank && basePortraitAppearanceFacts(character).every(fact =>
    fact.evidenceParagraphIds.some(id=>(project.novel.paragraphs[Number(id.slice(2))]?.end ?? Infinity)<=sourceStart)) ? character.readingRole?.photo : null;
  const portrait: VisualAsset | null = personal ?? portraitTarget?.asset ?? null;
  const portraitCutout = !!portrait && hasUsableCutout(portrait);
  const portraitMontage = portraitCheck?.asset === portrait ? portraitCheck.montage
    : portrait ? portraitLayouts.current.get(portrait) : undefined;
  const portraitOrigin = assetApprovalOrigin(portrait);
  const sceneOrigin = assetApprovalOrigin(sceneImage);
  const selectedCg = direction.cg.find(item => !failedImages.has(item.asset.dataUrl));
  const cg = selectedCg?.asset ?? null;

  return (
    <div className="page reader-page">
      <div className="reader-stage">
        {statusPanel?.(character ?? null, backgroundDiagnostic)}
        <div className={`reader-bg${!sceneImage && atmosphere === 'neutral' ? ' neutral-placeholder' : ''}`}
          style={{ backgroundImage: `url("${atmosphereImages[atmosphere]}")` }}>
          {sceneImage && <img src={sceneImage.dataUrl} alt="" onLoad={onBackgroundLoad} onError={() =>
            setFailedImages(previous => new Set([...previous, sceneImage.dataUrl]))} />}
          {weather && <div aria-hidden="true" className="reader-weather" style={{ backgroundImage: `url("${weatherOverlays[weather]}")` }} />}
          {sceneImage && (
            <div className={`reader-scene-origin ${sceneOrigin === 'reading-plan' ? 'reading-plan-origin' : ''}`}>
              {assetOriginLabel(sceneImage)}
            </div>
          )}
          <div className="reader-bg-overlay"></div>
        </div>

        <div className="reader-characters">
          {character && portrait && portraitMontage !== true && (
            <div className="reader-char">
              <img src={getAssetDisplayDataUrl(portrait)} alt={character.name}
                style={{ visibility: !portraitCutout || portraitMontage === false ? undefined : 'hidden' }}
                onLoad={portraitCutout && portraitMontage === undefined ? event => {
                  const montage = hasPortraitMontage(event.currentTarget);
                  portraitLayouts.current.set(portrait, montage);
                  setPortraitCheck({ asset: portrait, montage });
                } : undefined} />
            </div>
          )}
        </div>

        {cg && <img className={`reader-cg ${selectedCg?.scene.cgPresentation ?? 'full'}`} src={cg.dataUrl} alt=""
          onError={() => setFailedImages(previous => new Set([...previous, cg.dataUrl]))} />}
        {!sceneImage && background.fallbackLabel
          ? <div className="reader-background-state">{background.fallbackLabel}</div>
          : direction.insertFrame && <div className="reader-scene-origin">
            {{ reported: '证词', flashback: '回忆', dream: '梦境' }[direction.insertFrame]}
          </div>}

        <div className="reader-textbox">
          {isDemoProject(project) && (
            <div className="portrait-source-line">
              演示文本 · 旧版示意插画非 AI 生成；新生成画面按图片来源单独标注
            </div>
          )}
          {!isNarration && (
            <div className="speaker-name">
              {roleSpeaker(character,segment?.speakerName) ?? (isThought ? '内心' : '未知说话人')}
              {emotion && <span className="speaker-emotion">· {emotion}</span>}
              {isThought && <span className="thought-tag">（内心）</span>}
            </div>
          )}
          {isNarration && <div className="speaker-name narration-tag">旁白</div>}
          {!isNarration && character && (
            <div className={`portrait-source-line ${portraitOrigin === 'reading-plan' ? 'reading-plan-origin' : ''}`}>
              {portrait
                ? assetOriginLabel(portrait)
                : '暂无可用立绘（原文仍完整显示）'}
              {!personal && portrait && portraitTarget && onOptimizePortrait && (
                <span className="portrait-cutout-actions">
                  <button
                    className="btn btn-ghost portrait-cutout-btn"
                    disabled={optimizingPortrait}
                    title={hasUsableCutout(portrait)
                      ? '仅在本机重新生成透明显示副本，原图和立绘身份保持不变'
                      : '仅在本机去除纯白背景并保存透明显示副本，不调用图片或文本 API'}
                    onClick={() => onOptimizePortrait(portraitTarget)}
                  >
                    {optimizingPortrait
                      ? '本地抠像中…'
                      : hasUsableCutout(portrait) ? '重新优化立绘背景' : '去除立绘背景'}
                  </button>
                  {optimizingPortrait && onCancelPortraitOptimization && (
                    <button className="btn btn-ghost portrait-cutout-btn" onClick={onCancelPortraitOptimization}>
                      取消抠像
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
          {portraitOptimizationError && (
            <div className="portrait-cutout-status" role="status">{portraitOptimizationError}</div>
          )}
          {portraitMontage && (
            <div className="portrait-cutout-status" role="status">{MULTIPLE_PORTRAITS_MESSAGE}</div>
          )}
          <p className="reader-text" style={{ fontSize: `${fontSize}px` }}>
            {paragraph ? roleText(project,idx,sourceStart,paragraph.start+(segment?.end ?? paragraph.text.length)) : ''}
          </p>
          <p className="para-source muted">段落 {idx + 1} / {total} · {paragraph?.id}</p>
        </div>

        <div className="reader-controls">
          <button className="btn" onClick={goPrev} disabled={previousParagraph === undefined && segmentIndex === 0}>← 上一段</button>
          <button className="btn" onClick={() => setAutoPlay(!autoPlay)}>
            {autoPlay ? '⏸ 暂停' : '▶ 自动'}
          </button>
          <select className="speed-select" value={autoSpeed} onChange={event => setAutoSpeed(Number(event.target.value))}>
            <option value={1500}>1.5秒</option>
            <option value={3000}>3秒</option>
            <option value={5000}>5秒</option>
            <option value={8000}>8秒</option>
          </select>
          <button className="btn" onClick={() => setShowLog(!showLog)}>
            {showLog ? '隐藏原文' : '查看原文'}
          </button>
          <button className="btn" onClick={goNext} disabled={nextParagraph === undefined && segmentIndex + 1 >= segments.length}>下一段 →</button>
        </div>

        <div className="reader-progress">
          <input type="range" min={0} max={total - 1} value={idx} onChange={event => changeParagraph(Number(event.target.value))} />
          <span className="progress-text">{progress}%  ({idx + 1}/{total})</span>
        </div>
      </div>

      {developerMode && <details className="reader-shot-diagnostic">
        <summary>镜头调度诊断</summary>
        <pre>{JSON.stringify({ ...direction.trace, preview: {
          background: sceneImage?.meta?.id ?? `atmosphere:${atmosphere}`,
          cg: cg?.meta?.id ?? null, portrait: portrait?.meta?.id ?? null
        } }, null, 2)}</pre>
      </details>}
      {showLog && (
        <div className="reader-log">
          <div className="log-header">
            <h3>原文 · 全部段落</h3>
            <button className="btn btn-ghost" onClick={() => setShowLog(false)}>关闭</button>
          </div>
          <div className="log-paragraphs">
            {project.novel.paragraphs.map((item, index) => {
              return (
                <div key={item.id} className={`log-para ${index === idx ? 'current' : ''}`} onClick={() => changeParagraph(index)}>
                  <span className="log-idx">[{index + 1}]</span>
                  <span className="log-text">{item.text}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
