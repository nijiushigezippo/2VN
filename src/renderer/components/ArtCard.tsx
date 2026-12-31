import { CgReferenceEditor } from './CgReferenceEditor';
import type { Scene } from '@shared/schema';
import { CameraEditor } from './CameraEditor';
import { requestPreview } from '../thumbnails';
import { ImageCompare } from '../arc/image-compare';
import React, { useEffect, useRef, useState } from 'react';
import type { ImageTarget, Project, VisualAsset } from '@shared/schema';
import { artHistory, artImage, artPrompt, artRecord, type ArtProposal } from '@shared/art-workbench';
import { isCompleteVisualDesign, styleCompletenessProblems } from '@shared/reading-quality';
import { getReadableSceneImage, previewBasePortraitPrompt } from '@shared/visual-workflow';
import { sceneAssetIssue } from '@shared/scene-asset-quality';
import { getAssetDisplayDataUrl, hasUsableCutout, portraitSourceFingerprint, type PortraitCutoutTarget } from '@shared/portrait-cutout';

export interface ArtActions {
  cutout?: { running:boolean; characterId?:string; error:string|null; start(target:PortraitCutoutTarget):void; cancel():void };
  cgEnabled?: boolean;
  updateShot?(scene:Scene,patch:Partial<Pick<Scene,'cgCast'|'cgCastManual'|'cgBackground'>>):boolean;
  editActor?:import('./Series').EditActor;
  busy: boolean;
  removeIdle?(selected: import('@shared/schema').Character[]): boolean;
  frame?(sceneId: string, source: string, camera?: import('@shared/schema').Camera): boolean;
  cancel(): void;
  manage(target: ImageTarget): void;
  importImage(target: ImageTarget): void;
  confirm(target: ImageTarget): void;
  running?: string;
  queued: Set<string>;
  eligible: Set<string>;
  setProtection(enabled:boolean):void;
  editor?: { close: () => void; quick: boolean; concealImage:boolean; reveal:()=>void; protected:boolean };
  failures: Map<string, string>;
  save(target: ImageTarget, prompt: string): boolean;
  generate(target: ImageTarget, prompt: string, photos?:string[]): Promise<ArtProposal | null>;
  adopt(target: ImageTarget, proposal: ArtProposal): boolean;
  restore(target: ImageTarget, image: VisualAsset): boolean;
}

export function ArtDialog({ title, close, children, locked, customHeader }: React.PropsWithChildren<{ title: string; close: () => void; locked?: boolean; customHeader?: boolean }>) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="art-dialog" aria-label={title} onCancel={event => {
    // Escape in a nested editor must leave its parent and draft intact.
    event.preventDefault();
    event.stopPropagation();
    if(!locked && event.target===event.currentTarget)close();
  }}>
    {!customHeader && <header><h3>{title}</h3><button className="btn btn-ghost" disabled={locked} onClick={close}>关闭</button></header>}
    {children}
  </dialog>;
}

// Skip decoding embedded originals outside the visible part of a long project.
export function PreviewImage({ image, portrait, name, size = 360, onLoad }: { onLoad?:React.ReactEventHandler<HTMLImageElement>; image: VisualAsset; portrait: boolean; name: string; size?: number }) {
  const ref = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current!;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root: node.closest('dialog, main.content'), rootMargin: '700px 0px'
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const source = visible ? (portrait ? getAssetDisplayDataUrl(image) : image.dataUrl) : undefined;
  const [preview, setPreview] = useState<{ source: string; url: string }>();
  useEffect(() => {
    if (!source) { setPreview(undefined); return; }
    return requestPreview(source, size, url => setPreview({ source, url }));
  }, [source, size]);
  return <img ref={ref} onLoad={onLoad} decoding="async" alt={name} src={source && preview?.source === source ? preview.url : undefined}/>;
}

export function artStatus(project: Project, row: ReturnType<typeof artRecord>, actions: ArtActions,
  text = row.artDraft ?? artPrompt(row), running = actions.running === row.id, failed = actions.failures.get(row.id)) {
  const portrait = 'visualDesign' in row;
  const image = artImage(row);
  const original = artPrompt(row);
  const outdated = image?.meta && (image.meta.styleVersion !== project.visualStyle.version ||
    (portrait ? image.meta.designVersion !== row.visualDesign.version :
      image.meta.status === 'approved' && getReadableSceneImage(project, row) !== image));
  const skipped = !portrait && project.readingPlan.deferredSceneIds?.includes(row.id);
  const blocked = image && (image.meta?.status === 'rejected' || !portrait && sceneAssetIssue(project, image));
  const status = running ? '生成中' : failed ? '生成失败' : blocked ? '已停用' : text !== original || outdated ? '已修改'
    : actions.queued.has(row.id) ? '排队中' : image ? image.meta && image.meta.status !== 'approved' ? '待审核' : '已生成'
    : portrait && row.visualDesign.portraitRepair === 'verified' ? '已修复'
    : portrait && row.visualDesign.pendingPortraitReview ? '待确认'
    : !portrait && row.closeup && !row.prompt.trim() && row.promptStatus==='unreviewed'
      ? row.closeupBeat?.issue ? '复核未通过' : '待补提示词'
    : skipped ? '待复核' : '未生成';
  return status;
}

export function ArtCard({ project, target, actions, children }: React.PropsWithChildren<{
  project: Project; target: ImageTarget; actions: ArtActions;
}>) {
  const row = artRecord(project, target);
  const [photos,setPhotos]=useState<string[]>([]);
  const masked = actions.editor?.concealImage;
  const reveal = actions.editor?.reveal;
  const showMore = () => !actions.editor?.protected || window.confirm('更多操作会打开完整素材管理，可能显示其他未读内容。继续吗？');
  const image = artImage(row);
  const portrait = 'visualDesign' in row;
  const name = portrait ? row.name : row.location || row.summary;
  const original = artPrompt(row);
  const saved = row.artDraft ?? original;
  // Keep the same input (and unsaved edits) when the user unmasks the preview.
  const draftEditor = !!image || actions.editor?.protected || row.artDraft!==undefined;
  const [text, setText] = useState(saved);
  const previousSaved = useRef(saved);
  useEffect(() => {
    const prior=previousSaved.current;
    previousSaved.current=saved;
    setText(current=>current===prior || current.trim()===saved ? saved : current);
  }, [saved]);
  const [warning, setWarning] = useState('');
  function apply(operation: () => boolean, close: () => void) {
    try {
      if (operation()) { setError(''); setWarning(''); close(); }
    } catch (err) { setWarning(err instanceof Error ? err.message : '未能采用图片。'); }
  }
  const [preview, setPreview] = useState<VisualAsset>();
  const [history, setHistory] = useState(false);
  const [split, setSplit] = useState(true);
  const [proposal, setProposal] = useState<ArtProposal>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const versions = artHistory(row);
  const promptPreview = React.useMemo(() => {
    if (!('visualDesign' in row) || styleCompletenessProblems(project.visualStyle).length) return null;
    const value = draftEditor ? text.trim() : saved;
    const visualDesign = value === original ? row.visualDesign : { ...row.visualDesign, portraitPrompt: value };
    if (!isCompleteVisualDesign(visualDesign)) return null;
    try {
      const draft = visualDesign === row.visualDesign ? project : {
        ...project, characters: project.characters.map(c => c === row ? { ...c, visualDesign } : c)
      };
      return { positive: previewBasePortraitPrompt(draft, row.id).positive };
    } catch (e) {
      return { error: e instanceof Error ? e.message : '请检查角色立绘提示词。' };
    }
  }, [project, row, draftEditor, original, saved, text]);
  const running = actions.running === row.id || working;
  const cutout = portrait && !masked && image && actions.cutout;
  const failed = error || (cutout && cutout.characterId===row.id && cutout.error) || actions.failures.get(row.id);
  const status = artStatus(project, row, actions, text, running, failed);
  const quick = useRef(actions.editor?.quick);
  useEffect(() => {
    // Only a direct gallery click can request generation, never a rerender.
    if (quick.current) {
      quick.current = false;
      void generate();
    }
  }, []);
  const disabled = actions.busy || running;
  async function generate() {
    setWorking(true);
    setError('');
    try {
      const result = await actions.generate(target, draftEditor ? text : saved,
        !masked && actions.cgEnabled && photos.length ? photos : undefined);
      if (result) { setWarning(''); setProposal(result); }
    } catch (e) {
      setError(e instanceof Error ? e.message : '生成失败，请重试。');
    } finally { setPhotos([]); setWorking(false); }
  }
  function save(value: string) {
    if (actions.save(target, value)) { setText(value.trim()); setError(''); }
  }
  function close() {
    if (!working && (text === saved || window.confirm('放弃尚未保存的提示词修改？'))) actions.editor?.close();
  }
  return <ArtDialog title={masked ? '编辑提示词 · 图片已隐藏' : '编辑 · ' + (name || row.id)} close={close}>
    <article className={portrait ? 'reading-character-card art-row' : 'reading-scene-card art-stack'}>
    <div className="art-media">
      {masked ? <button type="button" className="art-preview" onClick={reveal}>
        <span className="art-veil"><span>本次查看此项内容</span></span>
      </button> : <button type="button" className="art-preview" disabled={!image} onClick={() => image && setPreview(image)}
        aria-label={image ? '放大查看' + name : name + '暂无图片'}>
        {image ? <PreviewImage image={image} portrait={portrait} name={name} size={1080}/>
          : <span>{portrait ? '角色立绘' : row.type === 'background' ? '场景背景' : '插画'} · 暂无图片</span>}
      </button>}
      <div className="art-actions">
        <span className="art-state" data-status={status}>{status}</span>
        <button className="btn btn-ghost btn-mini" disabled={!versions.length} onClick={() => {
          if (actions.editor?.protected && !window.confirm('历史版本可能含未读剧情。本次查看这些图片和提示词吗？')) return;
          setWarning(''); setHistory(true);
        }}>
          历史版本 · {versions.length}</button>
      </div>
    </div>
    <div className="art-info">
      {!masked && !portrait && row.type === 'illustration' && row.image && actions.frame &&
        <CameraEditor key={row.image.meta?.id ?? row.id} scene={row} disabled={disabled}
          save={actions.frame}/>}
      {children}
      {!masked && !portrait && row.type==='illustration' && actions.updateShot &&
        <CgReferenceEditor key={row.id} book={project} scene={row} actions={actions} disabled={disabled}
          photos={photos} setPhotos={setPhotos}/>}
      {draftEditor && <label className="reading-edit-item">
        {portrait ? '立绘提示词' : '画面提示词'}
        <textarea rows={4} value={text} disabled={disabled} onChange={event => setText(event.target.value)}/>
      </label>}
      {promptPreview?.positive && <details className="reading-edit-details">
        <summary>基准立绘提示词</summary>
        <p className="reading-source-line">下次生图的正向提示词 · 点击已有图片可查看当时的生成记录。</p>
        <div className="reading-field-value" style={{ whiteSpace: 'pre-wrap' }}>{promptPreview.positive}</div>
      </details>}
      {promptPreview?.error && <p className="reading-source-line">基准立绘提示词待修正。{promptPreview.error}</p>}
      {draftEditor && text !== original && <p className="reading-source-line">
        {text !== saved ? '修改尚未保存' : '草稿已写入项目'}{image && ' · 采用新图前继续使用原图'}</p>}
      {working && <p role="status">生成中… <button className="btn btn-ghost" onClick={actions.cancel}>取消生成</button></p>}
      {failed && <p className="reading-source-line" role="alert">{failed}</p>}
      <div className="art-actions">
        <button className="btn btn-ghost" disabled={working || actions.busy} onClick={() => { if (showMore() && (text === saved || window.confirm("放弃尚未保存的提示词修改？"))) actions.manage(target); }}>更多操作</button>
        {cutout && image && (cutout.running && cutout.characterId===row.id
          ? <button className="btn" onClick={cutout.cancel}>取消抠图</button>
          : <button className="btn btn-ghost" disabled={disabled || cutout.running || working} onClick={()=>cutout.start({
              characterId:row.id, kind:'base', slot:null, sourceFingerprint:portraitSourceFingerprint(image)
            })}>{hasUsableCutout(image) ? '重新抠图' : '立绘抠图'}</button>)}
        <button className="btn btn-ghost" disabled={disabled} onClick={() => actions.importImage(target)}>导入图片</button>
        {image?.meta?.status === 'unreviewed' && <button className="btn" disabled={disabled}
          onClick={() => actions.confirm(target)}>确认图片</button>}
        {draftEditor && original && text !== original && <button className="btn btn-ghost" disabled={disabled} onClick={() => save(original)}>还原提示词</button>}
        {draftEditor && <button className="btn btn-ghost" disabled={disabled || text === saved || !text.trim()}
          onClick={() => save(text)}>保存修改</button>}
        <button className="btn btn-accent" onClick={generate} disabled={disabled || !(draftEditor ? text : saved).trim()}>
          {running ? '生成中…' : image ? '重新生成图片' : '生成图片'}</button>
      </div>
    </div>
    {history && <ArtDialog title={name + ' · 历史版本'} close={() => setHistory(false)}>
      {warning && <p role="alert">{warning}</p>}
      <div className="art-versions">{versions.map((asset, index) =>
        <section key={index}>
          <button className="art-preview" onClick={() => setPreview(asset)}><PreviewImage image={asset} portrait={false} name={'版本 ' + (index + 1)}/></button>
          <p>{asset.meta?.createdAt ? new Date(asset.meta.createdAt).toLocaleString() : '早期版本'}</p>
          <details><summary>生成时的提示词</summary>{asset.meta?.prompt || '未记录'}</details>
          <button className="btn btn-ghost" disabled={disabled} onClick={() => {
            if (!window.confirm('恢复此图及可用的原提示词？当前图片会保留在历史版本中。')) return;
            apply(() => actions.restore(target, asset), () => setHistory(false));
          }}>恢复此版本</button>
        </section>)}</div>
    </ArtDialog>}
    {proposal && <ArtDialog title={masked ? '新图已生成 · 图片已隐藏' : name + ' · 选择采用的图片'} close={() => setProposal(undefined)}>
      {warning && <p role="alert">{warning}</p>}
      {masked ? <button className="btn" onClick={reveal}>查看此项图片并对比</button> : <>
      {image && <div className="split-switch" role="group" aria-label="对比方式">
        <button aria-pressed={split} onClick={() => setSplit(true)}>滑动对比</button>
        <button aria-pressed={!split} onClick={() => setSplit(false)}>并排查看</button>
      </div>}
      {image && split ? <ImageCompare label="拖动对比原图与新图" className="compare-slider" labels={['原图','新图']}
        aspectRatio={portrait ? '4 / 5' : '16 / 9'}
        before={<img src={image.dataUrl} alt="原图"/>} after={<img src={proposal.result.dataUrl} alt="新图"/>}/>
      : <div className="art-compare">
        {image && <section><button className="art-preview" onClick={() => setPreview(image)}>
          <img src={image.dataUrl} alt="原图"/></button><p>原图</p></section>}
        <section><button className="art-preview" onClick={() => setPreview(proposal.result.asset)}>
          <img src={proposal.result.dataUrl} alt="新图"/></button><p>新图</p></section>
      </div>}
      </>}
      <p>关闭窗口将放弃新图。采用后，原图保留在历史版本中。</p>
      <div className="art-actions"><button className="btn btn-ghost" onClick={() => setProposal(undefined)}>{image ? '保留原图' : '放弃新图'}</button>
        <button className="btn btn-accent" disabled={disabled} onClick={() => {
          apply(() => actions.adopt(target, proposal), () => { setText(proposal.prompt.trim()); setProposal(undefined); });
        }}>采用新图</button></div>
    </ArtDialog>}
    {preview && <ArtDialog title={name + ' · 查看原图'} close={() => setPreview(undefined)}>
      <img className="art-full" src={preview.dataUrl} alt={name}/>
      <details><summary>生成时的提示词</summary>{preview.meta?.prompt || '未记录'}</details>
    </ArtDialog>}
  </article>
  </ArtDialog>;
}
