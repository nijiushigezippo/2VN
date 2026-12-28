import { cgPlan, cgPrompt } from '../shared/cg-references';
import { cgEnabled, isCloud, cloudModel } from '../shared/cloud-images';
import { originalImage } from './media-store';
import type { AppSettings, ImageTarget, Project, VisualAssetMeta } from '../shared/schema';
import type { ImageGenerateResult, ImageGenerationPhase } from '../shared/bridge';
import { ComfyUIImageProvider, type ImageSubmissionDiagnostic } from './comfyui';
import { createImageProvider, type ImageProvider } from './providers';
import {
  buildImagePrompt,
  createGeneratedAsset,
  getGenerationBlockReason,
  getGenerationContext,
  normalizeImageTarget,
  resolveApprovedBase,
  resolveApprovedReference
} from '../shared/visual-workflow';
import { cutoutMatchesSource, sanitizePortraitCutout, type CutoutGeometry } from '../shared/portrait-cutout';
import type { PortraitMattingProcessor } from './portrait-matting';
import { createHash } from 'node:crypto';
import { backgroundProfileFingerprint, deriveBackgroundIdentity, findReusableSceneBackground } from '../shared/background-reuse';
import { isValidDataImageUrl } from '../shared/url-utils';

export interface GenerateImageAssetOptions {
  requestId: string;
  onPhase?: (phase: ImageGenerationPhase) => void;
  onPromptSubmission?: () => void;
  /** Sanitized diagnostics for the actually submitted prompt/route. No keys or media. */
  onDiagnostic?: (diagnostic: ImageSubmissionDiagnostic) => void;
  fetchFn?: typeof fetch;
  /** 用户显式重画/生成：跳过同环境复用，始终请求全新图片。 */
  fresh?: boolean;
  cgPhotoIds?: string[];
  cgSource?: Project;
  /**
   * Required for character base/pose generation. Scenes and the
   * reference-only front/side/back/face views never invoke matting.
   */
  matting?: PortraitMattingProcessor;
}

function characterNeedsMatting(target: { type: string; kind: string }): boolean {
  return target.type === 'character' && (target.kind === 'base' || target.kind === 'pose');
}

/** Shared only while an approved generation request is actively using the provider. */
type BackgroundFlight = { promise: Promise<string>; signal: AbortSignal; fetchFn?: typeof fetch };
const backgroundFlights = new Map<string, BackgroundFlight>();

async function waitForImage(flight: BackgroundFlight, signal: AbortSignal) {
  let onAbort: () => void = () => {};
  const cancellation = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error('请求已取消'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    if (signal.aborted) throw new Error('请求已取消');
    return await Promise.race([flight.promise, cancellation]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * 主进程唯一的图像生成入口。
 * - base / scene 沿用现有 T2I provider；
 * - 所有角色派生资产一律走独立 comfyuiReference 参考图编辑，绝不回退到 T2I。
 */
export async function generateImageAsset(
  project: Project,
  rawTarget: ImageTarget,
  settings: AppSettings,
  imageApiKey: string,
  options: GenerateImageAssetOptions,
  signal: AbortSignal
): Promise<ImageGenerateResult> {
  const target = normalizeImageTarget(rawTarget);
  // 预取消的请求即使命中复用也不得返回成功结果。
  if (signal.aborted) throw new Error('请求已取消');
  if (target.type === 'character' && target.kind === 'expression') throw new Error('角色表情生成已暂停。');
  if (!settings.imageProvider.enabled) throw new Error('图像生成未启用，请先在设置中开启。');
  const block = getGenerationBlockReason(project, target);
  if (block) throw new Error(block);
  const needsMatting = characterNeedsMatting(target);
  // 付费图片请求之前先确认本地抠像环境，缺少模型时给出可操作的准备提示。
  if (needsMatting) {
    if (!options.matting) throw new Error('本地抠像服务未配置，已停止生成；原有立绘保持不变。');
    await options.matting.ensureAvailable(signal);
  }
  const promptSpec = buildImagePrompt(project, target);
  const contextToken = getGenerationContext(project, target);
  const referenceData: { dataUrl: string; assetId?: string }[] = [];

  let dataUrl: string | null = null;
  let reusedFromSceneId: string | null = null;
  let reusedMetadata: VisualAssetMeta | undefined;
  const scene = target.type === 'scene' ? project.scenes.find(item => item.id === target.id) : undefined;
  const cg = scene?.type === 'illustration' && target.kind==='base' && cgEnabled(settings.imageProvider)
    ? cgPlan(options.cgSource ?? project, scene, options.fresh ? options.cgPhotoIds : []) : null;
  if (options.cgPhotoIds?.length && cg?.refs.filter(r=>r.stamp.kind==='photo').length!==options.cgPhotoIds.length)
    throw new Error('本次照片选择已失效，请重新确认。');
  if (cg) {
    promptSpec.positive = cgPrompt(promptSpec.positive,cg);
    for (const {asset,stamp} of cg.refs) referenceData.push({dataUrl:originalImage(asset.dataUrl),assetId:stamp.assetId});
  }
  const prompt = promptSpec.positive;
  const identity = scene ? deriveBackgroundIdentity(project, scene) : null;
  const profile = scene ? backgroundProfileFingerprint(settings.imageProvider) : undefined;
  let backgroundOutcome: ImageGenerateResult['backgroundOutcome'] = scene ? 'generated' : undefined;
  if (scene && !options.fresh) {
    // 复用分支不经过 provider，因此必须在进入和返回前显式检查取消。
    if (signal.aborted) throw new Error('请求已取消');
    const reused = findReusableSceneBackground(project, target.id, profile);
    if (reused) {
      dataUrl = reused.dataUrl;
      reusedFromSceneId = reused.sceneId;
      reusedMetadata = reused.asset.meta;
      backgroundOutcome = 'reused';
    }
  }

  if (dataUrl === null) {
    let provider: ImageProvider;
    if (target.kind === 'base') {
      provider = createImageProvider(settings.imageProvider, imageApiKey, options.fetchFn);
    } else {
      const referenceKey = target.reference ?? 'base';
      const reference = resolveApprovedReference(project, project.characters.find(character => character.id === target.id)!, referenceKey);
      if (!reference) throw new Error('所选参考图尚未确认或版本已过期，无法执行参考图编辑。');
      referenceData.push({ dataUrl: originalImage(reference.dataUrl), assetId: reference.meta?.id });
      provider = new ComfyUIImageProvider(settings.imageProvider.comfyuiReference, '', options.fetchFn);
    }

    const generate = () => provider.generate(prompt, signal, {
      onPhase: options.onPhase,
      onPromptSubmission: options.onPromptSubmission,
      ...(options.onDiagnostic ? { onDiagnostic: options.onDiagnostic } : {}),
      promptSpec,
      assetId: target.id,
      ...(referenceData.length > 0 ? { references: referenceData } : {})
    });
    if (identity && !options.fresh) {
      const source = createHash('sha256').update(project.novel.fullText).digest('hex');
      // Prompt-template version participates in in-flight dedupe only. Old vetted
      // assets without this field stay valid and reusable.
      const key = JSON.stringify([project.id, source, identity.variantId, profile, promptSpec.version]);
      const existing = backgroundFlights.get(key);
      if (existing && !existing.signal.aborted && existing.fetchFn === options.fetchFn) {
        backgroundOutcome = 'joined';
        dataUrl = await waitForImage(existing, signal);
      } else {
        const flight = { promise: generate(), signal, fetchFn: options.fetchFn };
        backgroundFlights.set(key, flight);
        try {
          dataUrl = await flight.promise;
        } finally {
          if (backgroundFlights.get(key) === flight) backgroundFlights.delete(key);
        }
      }
    } else {
      dataUrl = await generate();
    }
  }
  if (!isValidDataImageUrl(dataUrl)) throw new Error('生成图像数据无效（仅支持 32MB 内的 PNG/JPEG/WebP）。');

  let cutout: ReturnType<typeof sanitizePortraitCutout> = undefined;
  if (needsMatting) {
    // 只对 base/expression/pose 自动抠像；场景与高级参考视图保持原图。
    options.onPhase?.('matting');
    if (signal.aborted) throw new Error('请求已取消');
    const character = project.characters.find(item => item.id === target.id)!;
    const base = resolveApprovedBase(project, character);
    const guideGeometry: CutoutGeometry | undefined = base?.cutout && cutoutMatchesSource(base.cutout, base.dataUrl)
      ? base.cutout.geometry
      : undefined;
    const processed = await options.matting!.process({
      sourceDataUrl: dataUrl,
      ...(guideGeometry ? { guideGeometry } : {})
    }, signal);
    cutout = sanitizePortraitCutout(dataUrl, processed);
    if (!cutout) throw new Error('本地抠像结果与生成的原始图片不匹配，已拒绝采用并保留原有立绘。');
  }

  const asset = createGeneratedAsset(project, target, dataUrl, reusedFromSceneId ? reusedMetadata?.prompt ?? '' : prompt);
  if (asset.meta) {
    asset.meta.promptTemplateVersion = reusedFromSceneId ? reusedMetadata?.promptTemplateVersion : promptSpec.version;
  }
  if (cg && asset.meta) {
    asset.meta.cgReferences = cg.refs.map(r=>r.stamp);
    asset.meta.cgDirection = cg.direction;
  }
  if (cutout) asset.cutout = cutout;
  if (reusedFromSceneId !== null && asset.meta) {
    asset.meta.reusedFromSceneId = reusedFromSceneId;
  }
  if (identity && asset.meta) {
    asset.meta.backgroundVariantKey = identity.variantId;
    asset.meta.generationProfile = profile;
  }
  const character = target.type === 'character'
    ? project.characters.find(item => item.id === target.id)
    : null;
  const config = settings.imageProvider;
  if (asset.meta && isCloud(config.protocol) && target.kind === 'base') {
    asset.meta.generationModel = reusedFromSceneId ? reusedMetadata?.generationModel :
      cloudModel(config.protocol, config.cloudModel).id;
  }
  if (character && asset.meta) {
    const referenceWorkflow = target.kind !== 'base';
    const route = referenceWorkflow ? settings.imageProvider.comfyuiReference : settings.imageProvider.comfyui;
    asset.meta.generationModel = (referenceWorkflow || settings.imageProvider.protocol === 'comfyui'
      ? route.preset : asset.meta.generationModel ?? settings.imageProvider.model).slice(0, 200);
    asset.meta.generationProfile = referenceWorkflow
      ? createHash('sha256').update(JSON.stringify(route)).digest('hex')
      : backgroundProfileFingerprint(settings.imageProvider);
  }
  const promptVersion = target.type === 'scene'
    ? (project.scenes.find(scene => scene.id === target.id)?.promptVersion ?? 0)
    : (character?.visualDesign.version ?? 0);

  if (signal.aborted) throw new Error('请求已取消');
  return {
    dataUrl,
    projectId: project.id,
    targetId: target.id,
    promptVersion,
    ...(target.expression ? { expression: target.expression } : {}),
    ...(backgroundOutcome ? { backgroundOutcome } : {}),
    requestId: options.requestId,
    asset,
    contextToken,
    kind: target.kind,
    ...(target.pose ? { pose: target.pose } : {}),
    styleVersion: project.visualStyle.version,
    context: contextToken,
    ...(reusedFromSceneId !== null ? { reusedFromSceneId } : {})
  };
}
