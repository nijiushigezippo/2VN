import { roleSpeaker,roleText } from '../../shared/reading-role';
import { cameraFor, performanceBeat } from '../../shared/cinematic';
import { castForBeat } from './stage';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getAssetDisplayDataUrl, hasUsableCutout } from '../../shared/portrait-cutout';
import type { LiveStoryUnit } from '../../shared/live-reader-api';
import type { Project, VisualAsset } from '../../shared/schema';
import { basePortraitAppearanceFacts, getReadablePortraitTarget } from '../../shared/visual-workflow';
import { assetRevealDecision } from '../../shared/background-presentation';
import { resolveVisualPresentation } from '../../shared/visual-shot-resolver';
import { compilePresentationSegments, presentationEmotionAssetKey } from '../../shared/novel-presentation';
import type { LiveAssetResource, LiveAssetState } from './live-bridge';
import { decodeRenpyImage } from './story';
import { resolvePageSpeech } from '../../shared/portrait-demand';

type Dimensions = { width: number; height: number };
type ValidateImage = (bytes: Buffer, cutout?: boolean) => Dimensions | null;

interface Selection {
  asset: VisualAsset;
  kind: LiveAssetResource['kind'];
  ownerId: string;
  firstParagraphIndex: number;
}

function select(project: Project, unit: LiveStoryUnit) {
  const paragraphIndex = unit.paragraphIndex;
  const revealed = (id: string) => {
    const index = Number(id.slice(2));
    const paragraph = project.novel.paragraphs[index];
    return paragraph?.id === id && paragraph.end <= unit.sourceStart ? index : undefined;
  };
  const current = project.novel.paragraphs[paragraphIndex];
  if (!current) throw new Error('演出单元引用了不存在的原文段落。');
  const direction = resolveVisualPresentation(project, paragraphIndex, unit.sourceStart,{start:unit.sourceStart,end:unit.sourceEnd});
  const presentation = direction.background;
  const { scope, intentionalBlank } = presentation;
  const backgroundScene = scope.scene;
  const background: Selection[] = presentation.candidates.map(({ scene, asset }) => {
    const reveal = assetRevealDecision(project, scene, asset, unit.sourceStart);
    const offset = reveal.safeToShowAtOffset;
    const firstEvidence = offset === null ? Math.max(...scene.evidenceRefs.map(ref => Number(ref.paragraphId.slice(2))))
      : project.novel.paragraphs.findIndex(paragraph => paragraph.end >= offset);
    return { asset, kind: 'background', ownerId: scene.id,
      firstParagraphIndex: Math.max(scene.paragraphStartIdx, firstEvidence) };
  });

  const segments = compilePresentationSegments(project, current);
  const { segment, speech, mixed, fallback, actor: character } =
    resolvePageSpeech(project, current, segments, unit.sourceStart, unit.sourceEnd);
  const speaker = roleSpeaker(character,speech?.speakerName ?? segment?.speakerName ?? null) ?? null;
  let portrait: Selection | null = null;
  let portraitDiagnostic = !speech ? '当前为旁白或独白，立绘隐藏'
    : !character ? '当前说话人未关联角色立绘' : intentionalBlank ? '当前镜头要求留白' : undefined;
  if (character && !intentionalBlank) {
    // Match the preview: the character's own appearance evidence must be visible.
    // Book-wide style samples describe the art direction, not the character reveal.
    const evidence = basePortraitAppearanceFacts(character).map(fact => fact.evidenceParagraphIds.map(revealed)
      .find(index => index !== undefined));
    if (evidence.every(index => index !== undefined)) {
      const target = getReadablePortraitTarget(project, character,
        presentationEmotionAssetKey(speech?.emotion) ?? '');
      if (character.readingRole?.photo) {
        portrait={asset:character.readingRole.photo,kind:'portrait',ownerId:character.id,firstParagraphIndex:paragraphIndex};
      } else if (target?.asset.meta?.status === 'approved') {
        portrait = {
          asset: target.asset, kind: target.kind === 'base' ? 'portrait' : target.kind,
          ownerId: character.id, firstParagraphIndex: Math.max(0, ...(evidence as number[]))
        };
      } else if (character.basePortrait) {
        portraitDiagnostic = '立绘未通过审核或版本已过期';
      } else {
        portraitDiagnostic = project.readingPlan?.status === 'approved' &&
          project.readingPlan.designVersions[character.id] === character.visualDesign.version
          ? '当前角色的立绘尚未生成' : '当前角色的立绘尚未获授权';
      }
    } else portraitDiagnostic = '外貌信息尚未在原文中揭露';
  }
  const cg: Selection[] = direction.cg.map(({ scene, asset }) => ({
    asset, kind: 'cg', ownerId: scene.id, firstParagraphIndex: scene.paragraphStartIdx
  }));
  const backgroundReview = backgroundScene?.imageReplacementReviewRequired === true;
  const closeup = !cg.length && project.scenes.find(scene => scene.type === 'illustration' && scene.closeup &&
    scene.paragraphStartIdx <= paragraphIndex && paragraphIndex < scene.paragraphEndIdx);
  const cgDiagnostic = !closeup ? undefined
    : project.readingPlan?.deferredSceneIds?.includes(closeup.id) ? '此特写暂缓作画，提示词复核通过后自动生成'
    : closeup.image ? '此特写与当前镜头或审核条件不符'
    : project.readingPlan?.status === 'approved' && project.readingPlan.closeupVersions?.[closeup.id] === closeup.promptVersion
      ? '此特写尚未生成' : '此特写尚未获授权';
  return {
    background, portrait, speaker, cg, direction, presentation, portraitDiagnostic, cgDiagnostic,
    sceneAssetReviewRequired: backgroundReview || direction.cg.some(item => item.scene.imageReplacementReviewRequired),
    segmentKind: segment?.type ?? 'narration' as const,
    segmentFallback: fallback, mixed,
    backgroundScope: direction.displayKey ? {
      key: direction.displayKey,
      startIdx: Math.max(scope.startIdx,direction.sceneSpan?.from ?? 0),
      endIdx: Math.min(scope.endIdx,direction.sceneSpan?.to ?? scope.endIdx),
      retainOnFailure: false
    } : null
  };
}

export class LiveAssetCache {
  private readonly published = new WeakMap<VisualAsset, Promise<LiveAssetResource | null>>();

  constructor(private readonly projectDirectory: string, private readonly validate: ValidateImage,
    private readonly units: readonly LiveStoryUnit[] = []) {}

  // A short source-backed replay also works on jumps, restored saves and late image updates.
  private revision = -1;
  private recent = new Map<number, ReturnType<typeof select>>();
  private selection(project: Project, unit: LiveStoryUnit) {
    const known = this.recent.get(unit.ordinal);
    if (known) return known;
    const result = select(project, unit);
    if (this.recent.size >= 64) this.recent.delete(this.recent.keys().next().value!);
    this.recent.set(unit.ordinal, result);
    return result;
  }

  private async castAt(project: Project, unit: LiveStoryUnit) {
    if (!this.units.length) return undefined;
    let cast: { characterId: string; lastLine: number; portrait: Selection }[] = [];
    let key: string | null = null;
    for (let ordinal = Math.max(0, unit.ordinal - 6); ordinal <= unit.ordinal; ordinal++) {
      const prior = this.units[ordinal];
      if (prior.chapterId !== unit.chapterId) continue;
      const { portrait, direction, presentation, segmentKind, mixed, cg } = this.selection(project, prior);
      const location = !presentation.intentionalBlank && presentation.scope.scene && direction.displayKey && !cg.length
        ? JSON.stringify([direction.displayKey, direction.insertFrame]) : null;
      cast = castForBeat(cast, {
        ordinal, continuous: !!location && location === key,
        narration: mixed || segmentKind === 'dialogue' ? null : project.novel.fullText.slice(prior.sourceStart, prior.sourceEnd)
      }, portrait && !cg.length ? { characterId: portrait.ownerId, lastLine: ordinal, portrait } : undefined);
      key = location;
    }
    return (await Promise.all(cast.map(actor => this.resource(actor.portrait))))
      .filter((actor): actor is LiveAssetResource => !!actor);
  }

  async forUnit(project: Project, unit: LiveStoryUnit, revision: number): Promise<LiveAssetState> {
    if (revision !== this.revision) {
      this.recent.clear();
      this.revision = revision;
    }
    const { background, portrait, speaker, cg, direction, segmentKind, segmentFallback, mixed,
      backgroundScope, sceneAssetReviewRequired, presentation, portraitDiagnostic, cgDiagnostic } = this.units.length ? this.selection(project, unit) : select(project, unit);
    // Reconstruct the two immediately preceding narration lines even on a cold seek.
    let priorNarration = 0;
    for (let i = unit.ordinal - 1; i >= 0 && priorNarration < 2; i--) {
      const prior = this.units[i];
      if (!prior || prior.chapterId !== unit.chapterId) break;
      const previous = this.selection(project, prior);
      if (previous.mixed || previous.segmentKind !== 'narration') {
        if (!priorNarration) priorNarration = -1;
        break;
      }
      priorNarration++;
    }
    const failures: string[] = [];
    const [resource, cgResource, portraitResource, cast] = await Promise.all([
      this.firstResource(background, failures), this.firstResource(cg, failures), this.resource(portrait), this.castAt(project, unit)
    ]);
    if (portrait && !portraitResource) failures.push(portrait.asset.meta?.id ?? portrait.ownerId);
    const chosen = direction.cg.find(({ scene, asset }) => scene.id === cgResource?.ownerId &&
      (asset.meta?.id ?? 'legacy-' + cgResource?.version) === cgResource?.id);
    const cgScene = chosen?.scene;
    const { atmosphere, intentionalBlank, weatherOverlay, diagnostic } = presentation;
    const text=roleText(project,unit.paragraphIndex,unit.sourceStart,unit.sourceEnd);
    return {
      ...(text!==project.novel.fullText.slice(unit.sourceStart,unit.sourceEnd) && {displayText:text}),
      revision, unit: unit.ordinal, speaker, cast, priorNarration, speakerId: portrait?.ownerId ?? null,
      background: resource,
      backgroundPresentation: {
        kind: intentionalBlank ? 'intentional_blank' : resource ? 'scene' : atmosphere === 'neutral' ? 'neutral' : 'atmosphere',
        atmosphere, weatherOverlay: resource ? weatherOverlay : null,
        ...(resource || !presentation.fallbackLabel ? {} : { label: presentation.fallbackLabel }),
        diagnostic: intentionalBlank ? null : resource ? diagnostic : background.length ? '已确认的场景图无法读取' : diagnostic
      },
      portrait: portraitResource,
      portraitDiagnostic: portrait && !portraitResource ? '立绘文件无法读取或抠图校验未通过' : portraitDiagnostic,
      cgDiagnostic: cg.length && !cgResource ? '特写文件无法读取' : cgDiagnostic,
      cg: cgResource, cgCamera: chosen && cameraFor(chosen.scene, chosen.asset), cgKind: cgScene && performanceBeat(cgScene), cgPresentation: cgScene?.cgPresentation, segmentKind, segmentFallback, mixed,
      cgScope: cgScene && { startIdx: cgScene.paragraphStartIdx, endIdx: cgScene.paragraphEndIdx },
      backgroundScope, sceneAssetReviewRequired,
      shotFrame: direction.insertFrame,
      shotDiagnostic: { ...direction.trace, failedAssets: failures,
        command: { background: resource?.id ?? `atmosphere:${atmosphere}`, cg: cgResource?.id ?? null,
          portrait: portraitResource?.id ?? null } }
    };
  }

  private async firstResource(selections: Selection[], failures: string[]) {
    for (const selection of selections) {
      const resource = await this.resource(selection);
      if (resource) return resource;
      failures.push(selection.asset.meta?.id ?? `legacy:${selection.ownerId}`);
    }
    return null;
  }

  private resource(selection: Selection | null): Promise<LiveAssetResource | null> {
    if (!selection) return Promise.resolve(null);
    const { asset } = selection;
    const cached = this.published.get(asset);
    if (cached) return cached.then(resource => resource && {
      ...resource, kind: selection.kind, ownerId: selection.ownerId,
      firstParagraphIndex: selection.firstParagraphIndex
    });
    const publishing = this.publish(selection).catch(() => {
      this.published.delete(asset);
      return null;
    });
    this.published.set(asset, publishing);
    return publishing;
  }

  private async publish(selection: Selection): Promise<LiveAssetResource | null> {
    const { asset, kind, ownerId, firstParagraphIndex } = selection;
    const portrait = kind !== 'background' && kind !== 'cg';
    const dataUrl = portrait ? getAssetDisplayDataUrl(asset) : asset.dataUrl;
    const image = decodeRenpyImage(dataUrl);
    if (!image) return null;
    const dimensions = this.validate(image.bytes, portrait && hasUsableCutout(asset));
    if (!dimensions || dimensions.width < 1 || dimensions.height < 1 ||
        dimensions.width > 8192 || dimensions.height > 8192) return null;
    const directory = path.join(this.projectDirectory, 'game', 'inkscene-live-assets');
    await fs.mkdir(directory, { recursive: true });
    if (path.relative(directory, await fs.realpath(directory)) !== '') return null;
    const fileName = `${image.sha256}.${image.mime.slice('image/'.length)}`;
    const destination = path.join(directory, fileName);
    const existing = await fs.lstat(destination).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing) {
      if (!existing.isFile() || existing.size !== image.byteLength ||
          !(await fs.readFile(destination)).equals(image.bytes)) return null;
    } else {
      const temporary = path.join(directory, `${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, image.bytes, { flag: 'wx' });
        // Linking the completed temporary file never overwrites a live version.
        await fs.link(temporary, destination).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
      } finally {
        await fs.unlink(temporary).catch(() => {});
      }
    }
    return {
      id: asset.meta?.id ?? `legacy-${image.sha256}`, kind, ownerId, firstParagraphIndex, version: image.sha256,
      file: `inkscene-live-assets/${fileName}`, ...dimensions,
      approvalMode: asset.meta?.approvalMode ?? (asset.meta?.approvedByRepair ? 'repair' : 'manual')
    };
  }
}
