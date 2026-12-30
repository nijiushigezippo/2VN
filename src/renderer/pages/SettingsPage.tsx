import { CLOUDS, isCloud, type CloudProtocol, CLOUD_PROTOCOLS, cloudModel } from '@shared/cloud-images';
import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Braces, Images, MonitorPlay, Palette, Save, SlidersHorizontal, TextQuote } from 'lucide-react';
import { ShelfAppearanceControls, type Appearance } from '../components/ShelfControls';
import { AppSettingsSchema } from '@shared/schema';
import { ProjectDiagnostics } from '../components/ProjectDiagnostics';
import type { Project, AppSettings, ComfyUIConfig } from '@shared/schema';
import type { ImportedComfyWorkflow } from '@shared/bridge';
import { TEXT_ANALYSIS_MAX_OUTPUT_TOKENS, TEXT_ANALYSIS_TIMEOUT_MS } from '@shared/constants';
import {
  COMFY_DEFAULT_BASE_URL,
  COMFY_MAX_SEED,
  MOSS_ORIGINAL_OUTPUT_NODE_ID,
  MOSS_UPSCALED_OUTPUT_NODE_ID
} from '@shared/comfy-constants';
import { MOSS_BINDINGS, describeComfyConfig, validateComfyConfig } from '@shared/comfy-workflow';

function configErrors(label: string, errors: string[]): string[] {
  return errors.map(error => `[${label}] ${error}`);
}

const RENPY_INSTALL_URL = 'https://www.renpy.org/latest.html';

type RenpyDetection = {
  status: 'idle' | 'checking' | 'ok' | 'error';
  directory: string;
  resolvedDirectory?: string;
  version: string;
  error: string;
};

const sections = [
  ['文本模型',TextQuote],['图片生成',Palette],['参考图',Images],['阅读偏好',BookOpen],
  ['Ren’Py',MonitorPlay],['通用',SlidersHorizontal],['开发者工具',Braces]
] as const;

export type SettingsTarget = {section:'text'|'image'};
function SettingsNavigation({target}:{target?:SettingsTarget}){
  const bar=useRef<HTMLDivElement>(null);
  const requested=useRef<number>();
  const [active,setActive]=useState(0);
  const panels=()=>Array.from(bar.current?.parentElement?.querySelectorAll<HTMLElement>('.settings-sections > .settings-section') ?? []);
  function jump(i:number) {
    const section=panels()[i];
    if(!section)return;
    requested.current=i;
    setActive(i);
    if(section instanceof HTMLDetailsElement)section.open=true;
    requestAnimationFrame(()=>{
      if(section.isConnected) section.scrollIntoView({block:'start',
        behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    });
  }
  useEffect(()=>{
    if(target) jump(target.section==='image' ? 1 : 0);
  },[target]);
  useEffect(()=>{
    const main=bar.current?.closest('main');
    if(!main)return;
    const items=panels();
    const sync=()=>{
      if(!bar.current?.isConnected)return;
      const edge=bar.current.getBoundingClientRect().bottom+36;
      // Opening a details panel can grow it while the smooth scroll is in progress.
      const target=requested.current;
      if(target!=null){
        const rect=items[target].getBoundingClientRect();
        if(rect.bottom>edge && rect.top<main.getBoundingClientRect().bottom-80){
          setActive(target);
          return;
        }
      }
      const next=items.findIndex(el=>el.getBoundingClientRect().bottom>=edge);
      setActive(next<0?items.length-1:next);
    };
    sync();
    const reset=()=>{requested.current=undefined};
    main.addEventListener('scroll',sync,{passive:true});
    main.addEventListener('scrollend',reset);
    const resize=new ResizeObserver(sync);
    resize.observe(main);
    return ()=>{
      main.removeEventListener('scroll',sync);
      main.removeEventListener('scrollend',reset);
      resize.disconnect();
    };
  },[]);
  return <div ref={bar} className="settings-jumps" role="group" aria-label="设置分区">
    {sections.map(([name,Icon],i)=>
      <button key={name} aria-current={active===i?'location':undefined} onClick={()=>jump(i)}><Icon size={15}/>{name}</button>)}
  </div>;
}

// undefined keeps the saved value, null removes it, a non-empty string replaces it.
export type KeyDraft = {text?: string | null; image?: string | null};

export function SettingsPage({
  keyDraft, setKeyDraft, target, editingOnly,
  appearance,
  project, sceneRevisits, onOpenQuality, shotDiagnostics, onShotDiagnostics, planApproved, onPause, onAutoContinue,
  settings,
  keyStatus,
  onSave,
  onTest,
  onImportWorkflow,
  onChange,
  busy
}: {
  appearance:Appearance;
  keyDraft:KeyDraft;
  target?:SettingsTarget;
  editingOnly:boolean;
  setKeyDraft:React.Dispatch<React.SetStateAction<KeyDraft>>;
  project: Project | null;
  sceneRevisits: number;
  onOpenQuality: () => void;
  shotDiagnostics: boolean;
  onShotDiagnostics: (enabled: boolean) => void;
  planApproved: boolean;
  onPause: (paused: boolean) => void;
  onAutoContinue: (enabled: boolean) => void;
  settings: AppSettings | null;
  keyStatus: { text: boolean; image: boolean; imagePlatforms?: string[] };
  onSave: (s: AppSettings, keys?: { text?: string; image?: string; clearText?: boolean; clearImage?: boolean }) => Promise<boolean>;
  onTest: (kind: 'text' | 'image' | 'reference' | CloudProtocol) => void;
  onImportWorkflow: () => Promise<ImportedComfyWorkflow | null>;
  onChange: (s: AppSettings | null) => void;
  busy: boolean;
}) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const referencePanel = useRef<HTMLDetailsElement>(null);
  const imagePanel = useRef<HTMLDetailsElement>(null);
  const textKey = keyDraft.text ?? '';
  const imageKey = keyDraft.image ?? '';
  const clearText = keyDraft.text === null;
  const clearImage = keyDraft.image === null;
  function editKey(kind: keyof KeyDraft, value: string | null) {
    setKeyDraft(prev=>({...prev,[kind]:value === '' ? undefined : value}));
  }
  const [showAdvancedComfy, setShowAdvancedComfy] = useState(false);
  const [showAdvancedReference, setShowAdvancedReference] = useState(false);
  const [workflowNotice, setWorkflowNotice] = useState<string | null>(null);
  const [workflowErrors, setWorkflowErrors] = useState<string[]>([]);
  const [referenceNotice, setReferenceNotice] = useState<string | null>(null);
  const [referenceErrors, setReferenceErrors] = useState<string[]>([]);
  const [renpyDetection, setRenpyDetection] = useState<RenpyDetection>({
    status: 'idle',
    directory: '',
    version: '',
    error: ''
  });
  const [renpyPicker, setRenpyPicker] = useState<'sdk' | 'export' | null>(null);
  const [renpyNotice, setRenpyNotice] = useState<string | null>(null);
  const [renpyError, setRenpyError] = useState<string | null>(null);
  const [renpyCopyNotice, setRenpyCopyNotice] = useState<string | null>(null);
  const [savedRenpyDirectories, setSavedRenpyDirectories] = useState<{
    sdkDirectory: string;
    exportDirectory: string;
  } | null>(settings
    ? {
        sdkDirectory: settings.renpy.sdkDirectory,
        exportDirectory: settings.renpy.exportDirectory
      }
    : null);
  const savedRenpyInitializedRef = useRef(settings !== null);
  const usesBundledSdk = settings?.renpy.sdkDirectory.trim() === '';

  useEffect(() => {
    if (!usesBundledSdk || !window.inkscene?.renpyDetectSdk) return;
    let active = true;
    setRenpyDetection({ status: 'checking', directory: '', version: '', error: '' });
    void window.inkscene.renpyDetectSdk('').then(result => {
      if (!active) return;
      setRenpyDetection(result.ok
        ? { status: 'ok', directory: '', resolvedDirectory: result.data.directory, version: result.data.version, error: '' }
        : { status: 'error', directory: '', version: '', error: result.error });
    }).catch(error => {
      if (active) setRenpyDetection({ status: 'error', directory: '', version: '', error: String(error) });
    });
    return () => { active = false; };
  }, [usesBundledSdk]);

  useEffect(() => {
    if (!settings || savedRenpyInitializedRef.current) return;
    savedRenpyInitializedRef.current = true;
    setSavedRenpyDirectories({
      sdkDirectory: settings.renpy.sdkDirectory,
      exportDirectory: settings.renpy.exportDirectory
    });
  }, [settings]);

  if (!settings) {
    return <div className="page"><p>加载设置中...</p></div>;
  }

  const { protocol, cloudModel: preset } = settings.imageProvider;
  const cloud = isCloud(protocol) ? protocol : null;
  const model = cloud && cloudModel(cloud, preset);
  const hasKey = keyStatus.imagePlatforms?.includes(protocol) ?? keyStatus.image;
  const comfy = settings.imageProvider.comfyui;
  const reference = settings.imageProvider.comfyuiReference;
  const renpy = settings.renpy;
  const desktopApiAvailable = typeof window !== 'undefined' && !!window.inkscene;
  const currentSdkDirectory = renpy.sdkDirectory.trim();
  const detectionStale = (renpyDetection.status === 'ok' || renpyDetection.status === 'error') &&
    renpyDetection.directory !== currentSdkDirectory;
  const sdkDetection = renpyDetection;
  const sdkDirectorySaved = savedRenpyDirectories
    ? savedRenpyDirectories.sdkDirectory === renpy.sdkDirectory
    : true;
  const exportDirectorySaved = savedRenpyDirectories
    ? savedRenpyDirectories.exportDirectory === renpy.exportDirectory
    : true;
  const update = (patch: Partial<AppSettings>) => onChange({ ...settings, ...patch });
  const updateRenpy = (patch: Partial<typeof settings.renpy>) =>
    update({ renpy: { ...settings.renpy, ...patch } });
  const pickRenpyDirectory = async (purpose: 'sdk' | 'export') => {
    if (busy || renpyPicker) return;
    setRenpyNotice(null);
    setRenpyError(null);
    if (!desktopApiAvailable || typeof window.inkscene.renpyPickDirectory !== 'function') {
      setRenpyError('浏览器预览模式不支持选择本地目录，请使用桌面应用。');
      return;
    }
    setRenpyPicker(purpose);
    try {
      const result = await window.inkscene.renpyPickDirectory(purpose);
      if (!result.ok) {
        setRenpyError(result.error);
        return;
      }
      if (!result.data) return;
      if (purpose === 'sdk') {
        updateRenpy({ sdkDirectory: result.data });
        setRenpyNotice('已选择 SDK 目录。请点击“检测 SDK”确认版本；检测结果会随目录变化标记为过期。');
      } else {
        updateRenpy({ exportDirectory: result.data });
        setRenpyNotice('已选择默认导出目录。点击底部“保存设置”后才会持久化。');
      }
    } catch (error) {
      setRenpyError((error as Error)?.message || '无法选择目录');
    } finally {
      setRenpyPicker(null);
    }
  };
  const detectRenpySdk = async () => {
    const directory = currentSdkDirectory;
    setRenpyNotice(null);
    setRenpyError(null);
    if (!desktopApiAvailable || typeof window.inkscene.renpyDetectSdk !== 'function') {
      setRenpyDetection({
        status: 'error',
        directory,
        version: '',
        error: '浏览器预览模式不支持检测本地 SDK，请使用桌面应用。'
      });
      return;
    }
    setRenpyDetection({ status: 'checking', directory, version: '', error: '' });
    try {
      const result = await window.inkscene.renpyDetectSdk(directory);
      if (!result.ok) {
        setRenpyDetection({ status: 'error', directory, version: '', error: result.error });
        return;
      }
      setRenpyDetection({
        status: 'ok',
        directory,
        resolvedDirectory: result.data.directory,
        version: result.data.version,
        error: ''
      });
    } catch (error) {
      setRenpyDetection({
        status: 'error',
        directory,
        version: '',
        error: (error as Error)?.message || '检测 SDK 失败'
      });
    }
  };
  const copyRenpyInstallUrl = async () => {
    setRenpyCopyNotice(null);
    try {
      await navigator.clipboard.writeText(RENPY_INSTALL_URL);
      setRenpyCopyNotice('下载地址已复制。');
    } catch {
      setRenpyCopyNotice('无法自动复制，请选中上方地址手动复制。');
    }
  };
  const updateText = (patch: Partial<typeof settings.textProvider>) =>
    update({ textProvider: { ...settings.textProvider, ...patch } });
  const updateImage = (patch: Partial<typeof settings.imageProvider>) =>
    update({ imageProvider: { ...settings.imageProvider, ...patch } });
  const updateComfy = (patch: Partial<ComfyUIConfig>) => {
    setWorkflowNotice(null);
    setWorkflowErrors([]);
    updateImage({ comfyui: { ...comfy, ...patch } });
  };
  const updateReference = (patch: Partial<ComfyUIConfig>) => {
    setReferenceNotice(null);
    setReferenceErrors([]);
    updateImage({ comfyuiReference: { ...reference, ...patch } });
  };

  const summary = describeComfyConfig(comfy);
  const referenceSummary = describeComfyConfig(reference);
  const primarySeed = comfy.seedBindings[0] ?? { nodeId: '', input: '' };
  const secondarySeed = comfy.seedBindings[1] ?? { nodeId: '', input: '' };
  const referenceSeed = reference.seedBindings[0] ?? { nodeId: '', input: '' };
  const setSeedBinding = (index: number, patch: { nodeId?: string; input?: string }) => {
    const next = comfy.seedBindings.map(item => ({ ...item }));
    while (next.length < 2) next.push({ nodeId: '', input: '' });
    next[index] = { ...next[index], ...patch };
    updateComfy({ seedBindings: next });
  };
  const setReferenceSeed = (index: number, patch: { nodeId?: string; input?: string }) => {
    const next = reference.seedBindings.map(item => ({ ...item }));
    while (next.length <= index) next.push({ nodeId: '', input: '' });
    next[index] = { ...next[index], ...patch };
    updateReference({ seedBindings: next });
  };
  const setImageBinding = (index: number, patch: { nodeId?: string; input?: string }) => {
    const next = reference.imageBindings.map(item => ({ ...item }));
    if (!next[index]) next[index] = { nodeId: '', input: '' };
    next[index] = { ...next[index], ...patch };
    updateReference({ imageBindings: next });
  };
  const addImageBinding = () => {
    updateReference({ imageBindings: [...reference.imageBindings, { nodeId: '', input: '' }] });
  };
  const removeImageBinding = (index: number) => {
    updateReference({ imageBindings: reference.imageBindings.filter((_, itemIndex) => itemIndex !== index) });
  };
  const resetToMoss = () => {
    updateComfy({
      workflowSource: 'builtin',
      workflow: null,
      preset: 'moss-t2i',
      ...MOSS_BINDINGS,
      seedBindings: MOSS_BINDINGS.seedBindings.map(item => ({ ...item }))
    });
    setWorkflowNotice('已切换为内置 MOSS 文生图模板。内置模板无需粘贴 JSON。');
  };
  const resetReferenceDefaults = () => {
    try {
      const defaults = AppSettingsSchema.parse({ schemaVersion: 1 }).imageProvider.comfyuiReference;
      updateReference({ ...defaults, workflowSource: 'builtin', workflow: null });
      setReferenceNotice('已恢复内置 MOSS 图像编辑参考图预设。内置预设无需粘贴 JSON。');
    } catch (error) {
      setReferenceErrors([(error as Error).message]);
    }
  };
  const clearImageDraft = () => {
    editKey('image','');
    setWorkflowNotice(null);
    setWorkflowErrors([]);
  };
  const useLocalComfy = () => {
    clearImageDraft();
    onChange({
      ...settings,
      imageProvider: {
        ...settings.imageProvider,
        enabled: true,
        protocol: 'comfyui',
        comfyui: { ...comfy, baseUrl: COMFY_DEFAULT_BASE_URL }
      }
    });
    setWorkflowNotice('已选择本地 ComfyUI（127.0.0.1:8188）。本地生成不需要云端模型名或 API Key。');
    setWorkflowErrors([]);
  };
  const validateComfy = () => {
    const result = validateComfyConfig(comfy);
    setWorkflowErrors(result.errors);
    setWorkflowNotice(result.ok ? '模板与节点映射校验通过（此操作不会启动生成）。' : null);
    return result.ok;
  };
  const validateReference = () => {
    const result = validateComfyConfig(reference);
    setReferenceErrors(result.errors);
    setReferenceNotice(result.ok ? '参考图模板、图像绑定与节点映射校验通过（不会启动生成或上传图片）。' : null);
    return result.ok;
  };
  const handleImportWorkflow = async (target: 't2i' | 'reference') => {
    if (target === 't2i') {
      setWorkflowNotice(null);
      setWorkflowErrors([]);
    } else {
      setReferenceNotice(null);
      setReferenceErrors([]);
    }
    const imported = await onImportWorkflow();
    if (!imported) return;
    const currentOutputId = target === 't2i' ? comfy.outputNodeId : reference.outputNodeId;
    const currentNegativeId = target === 't2i' ? comfy.negativeNodeId : reference.negativeNodeId;
    const currentSeedBindings = target === 't2i' ? comfy.seedBindings : reference.seedBindings;
    const currentOutputExists = !!imported.workflow[currentOutputId];
    const firstSaveImage = Object.keys(imported.workflow)
      .find(nodeId => imported.workflow[nodeId]?.class_type === 'SaveImage');
    const matchingSeeds = currentSeedBindings.filter(item => !!imported.workflow[item.nodeId]);
    const keepsNegative = !!currentNegativeId && !!imported.workflow[currentNegativeId];
    const patch: Partial<ComfyUIConfig> = {
      workflowSource: 'imported',
      workflow: imported.workflow,
      outputNodeId: currentOutputExists ? currentOutputId : (firstSaveImage ?? currentOutputId),
      seedBindings: matchingSeeds,
      negativeNodeId: keepsNegative ? currentNegativeId : '',
      negativeInput: keepsNegative ? (target === 't2i' ? comfy.negativeInput : reference.negativeInput) : ''
    };
    if (target === 't2i') {
      updateComfy(patch);
      setShowAdvancedComfy(true);
      setWorkflowNotice(`已导入 ${imported.fileName}（${imported.nodeCount} 个节点）。请核对正向/输出节点映射并点击“验证模板”；导入不会自动猜测全部映射。`);
    } else {
      updateReference(patch);
      setShowAdvancedReference(true);
      setReferenceNotice(`已导入 ${imported.fileName}（${imported.nodeCount} 个节点）。请核对正向、输出与图像绑定映射后点击“验证参考图模板”；导入不会自动猜测全部映射。`);
    }
  };

  const handleSave = async () => {
    setSavedNotice('');
    const errors: string[] = [];
    if (settings.imageProvider.protocol === 'comfyui') {
      const validation = validateComfyConfig(comfy);
      if (!validation.ok) {
        setWorkflowErrors(validation.errors);
        setWorkflowNotice(null);
        errors.push(...configErrors('文生图', validation.errors));
      } else {
        setWorkflowErrors([]);
      }
    }
    const referenceValidation = validateComfyConfig(reference);
    if (!referenceValidation.ok) {
      setReferenceErrors(referenceValidation.errors);
      setReferenceNotice(null);
      errors.push(...configErrors('参考图编辑', referenceValidation.errors));
    } else {
      setReferenceErrors([]);
    }
    if (errors.length > 0) {
      const panel = !referenceValidation.ok ? referencePanel.current : imagePanel.current;
      if (panel) { panel.open = true; panel.scrollIntoView({ block: 'center' }); }
      setSavedNotice('请检查工作流配置');
      setWorkflowNotice(null);
      return false;
    }
    const saved = await onSave(settings, {
      text: textKey || undefined,
      image: imageKey || undefined,
      clearText,
      clearImage
    });
    if (saved) {
      setSavedNotice(cloud && settings.imageProvider.enabled && (clearImage || (!hasKey && !imageKey.trim()))
        ? '设置已保存，请填写当前平台的 API Key 后再生成图片' : '设置已保存');
      setSavedRenpyDirectories({
        sdkDirectory: settings.renpy.sdkDirectory,
        exportDirectory: settings.renpy.exportDirectory
      });
      setRenpyError(null);
      setRenpyNotice('设置已保存。Ren\'Py 引擎目录配置已持久化。');
      if (settings.imageProvider.protocol === 'comfyui') setWorkflowNotice('设置已保存。');
      setReferenceNotice('设置已保存。参考图编辑配置随设置一起保存。');
    }
    return saved;
  };

  return (
    <div className="page settings-page" onChange={() => setSavedNotice('')}>
      <div className="page-header">
        <div className="glass-kicker" aria-hidden="true">Preferences</div>
        <h1>设置</h1>
        <p className="page-desc">配置 AI 服务提供商与应用偏好。默认不保存密钥，可选加密持久化。</p>
      </div>

      <SettingsNavigation target={target}/>
      <div className="settings-sections">
        <div className="settings-section">
          <h2>文本模型</h2>
          <div className="form-grid">
            <div className="form-item full">
              <label>协议</label>
              <select value={settings.textProvider.protocol}
                onChange={event => updateText({ protocol: event.target.value as any })}>
                <option value="openai-chat">OpenAI Chat Completions</option>
                <option value="anthropic-messages">Anthropic Messages API</option>
              </select>
            </div>
            <div className="form-item">
              <label>API 端点 URL</label>
              <input type="url" value={settings.textProvider.baseUrl}
                onChange={event => updateText({ baseUrl: event.target.value })} />
            </div>
            <div className="form-item">
              <label>模型名称</label>
              <input type="text" value={settings.textProvider.model}
                placeholder="填写服务提供的模型 ID，本地服务也可自定义"
                onChange={event => updateText({ model: event.target.value })} />
            </div>
            <details className="compact-options" >
              <summary>思考模式、回复长度与协议参数</summary>
              <div className="form-grid">
            <div className="form-item full">
              <label htmlFor="thinking-mode">分析时的深度思考</label>
              <select id="thinking-mode" value={settings.textProvider.thinkingMode ?? 'auto'}
                onChange={event => updateText({ thinkingMode: event.target.value as 'auto' | 'disabled' | 'enabled' })}>
                <option value="auto">自动（推荐）</option>
                <option value="disabled">关闭思考，优先速度</option>
                <option value="enabled">开启思考</option>
              </select>
              <p className="form-hint">自动模式对 DeepSeek 官方接口和方舟 Coding 的 DeepSeek V4.1 Flash 261017 标准版、经济版分层分析关闭思考。其他服务沿用默认行为。手动指定需要服务支持 thinking 参数。</p>
            </div>
            <div className="form-item">
              <label>上下文容量（Token，可选）</label>
              <input type="number" min={8192} max={4000000} placeholder="自动识别"
                value={settings.textProvider.contextTokens ?? ''}
                onChange={event=>updateText({contextTokens:parseInt(event.target.value) || undefined})} />
              <p className="form-hint">DeepSeek V4 和带 [1M] 标记的模型自动启用全文编排。其他模型可填写服务实际容量，至少 32,768 Token。超长作品自动分卷。</p>
              <label>最大输出 Token（回复长度）</label>
              <input type="number" value={settings.textProvider.maxTokens}
                onChange={event => updateText({ maxTokens: parseInt(event.target.value) || 4096 })} />
              <p className="form-hint">此项设置模型回复长度。全文编排单次最多 32,768 Token，分批制作最多使用 {TEXT_ANALYSIS_MAX_OUTPUT_TOKENS.toLocaleString()} Token，地点补提使用更小的预算。</p>
            </div>
            <div className="form-item">
              <label>分析等待上限（秒）</label>
              <input type="number" min={1} value={settings.textProvider.timeoutMs / 1000}
                onChange={event => updateText({ timeoutMs: Math.max(1000, (parseFloat(event.target.value) || TEXT_ANALYSIS_TIMEOUT_MS / 1000) * 1000) })} />
              <p className="form-hint">默认 300 秒（5 分钟）；连接测试最多等待 15 秒。风格/设计提案沿用该超时与取消逻辑。</p>
            </div>
            <div className="form-item">
              <label>JSON 模式</label>
              <select value={settings.textProvider.jsonMode}
                onChange={event => updateText({ jsonMode: event.target.value as any })}>
                <option value="json_object">启用 (json_object)</option>
                <option value="none">不启用</option>
              </select>
            </div>
            <div className="form-item">
              <label>使用 max_completion_tokens</label>
              <input type="checkbox" checked={settings.textProvider.useMaxCompletionTokens}
                onChange={event => updateText({ useMaxCompletionTokens: event.target.checked })} />
            </div>
            {settings.textProvider.protocol === 'anthropic-messages' && (
              <div className="form-item">
                <label>Anthropic-Version 头</label>
                <input type="text" value={settings.textProvider.anthropicVersion}
                  onChange={event => updateText({ anthropicVersion: event.target.value })} />
              </div>
            )}
              </div>
            <button className="btn btn-ghost" onClick={() => updateText({ maxTokens: TEXT_ANALYSIS_MAX_OUTPUT_TOKENS, timeoutMs: TEXT_ANALYSIS_TIMEOUT_MS })} disabled={busy}>使用分析建议值</button>
            </details>
            <div className="form-item full">
              <label>
                API 密钥
                {keyStatus.text && <span className="key-status ok">· 已保存</span>}
                {!keyStatus.text && <span className="key-status">· 未保存</span>}
              </label>
              <input type="password" value={textKey}
                placeholder="填入新密钥以更新，留空则不修改"
                disabled={busy} autoComplete="off" onChange={event => editKey('text', event.target.value)} />
              <label className="checkbox-inline">
                <input type="checkbox" disabled={busy} checked={clearText} onChange={event => editKey('text',event.target.checked ? null : '')} />
                清除已保存的文本模型密钥
              </label>
            </div>
          </div>
          <div className="settings-actions">
            <button className="btn" onClick={async () => { if (await handleSave()) await onTest('text'); }} disabled={busy}>保存并测试连接</button>
          </div>
        </div>

        <div className="settings-section">
          <h2>图片生成</h2>
          <div className="form-grid">
            <div className="form-item">
              <label htmlFor="image-enabled">启用图像生成</label>
              <input id="image-enabled" type="checkbox" checked={settings.imageProvider.enabled}
                onChange={event => updateImage({ enabled: event.target.checked })} />
            </div>
            <div className="form-item">
              <label htmlFor="image-platform">生图平台</label>
              <select id="image-platform" value={protocol}
                onChange={event => {
                  const next = event.target.value as typeof protocol;
                  clearImageDraft();
                  updateImage({ protocol: next, cloudModel: isCloud(next) ? cloudModel(next).id : undefined });
                }}>
                <optgroup label="国内云端生图">
                  {CLOUD_PROTOCOLS.map(id=><option value={id} key={id}>{CLOUDS[id].name}</option>)}
                </optgroup>
                <option value="openai-images">OpenAI Images（云端或兼容服务）</option>
                <option value="comfyui">本地 ComfyUI（文生图）</option>
              </select>
              <p className="form-hint">用于角色立绘、场景背景、特写与插画。参考图编辑仍使用独立工作流。</p>
            </div>
            {cloud && model ? <>
              <div className="form-item">
                <label htmlFor="cloud-model">生图模型</label>
                <select id="cloud-model" value={model.id} onChange={event=>updateImage({ cloudModel: event.target.value })}>
                  {CLOUDS[cloud].models.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <p className="form-hint">立绘 {model.portrait} · 背景与插画 {model.landscape}</p>
              </div>
              <div className="form-item">
                {cloud === 'ark' && !!model.cgReferenceLimit && <>
                  <label className="checkbox-inline">
                    <input type="checkbox" checked={!!settings.imageProvider.arkReferences}
                      onChange={event=>updateImage({arkReferences:event.target.checked})}/>
                    特写与插画使用角色立绘和背景参考
                  </label>
                  <p className="form-hint">开启后，自动生成和一键修复也会向火山方舟发送最多 3 张已确认立绘和 1 张背景，可能为无对白的出镜主角额外生成立绘并产生费用。个人照片需每次单独授权，手动导入图不自动上传。</p>
                </>}
                <label htmlFor="cloud-key">{CLOUDS[cloud].name} API Key
                  <span className={'key-status' + (hasKey ? ' ok' : '')}>{hasKey ? ' · 已配置' : ' · 未配置'}</span>
                </label>
                <input key={cloud} id="cloud-key" autoComplete="off" type="password" value={imageKey}
                  placeholder={hasKey ? '留空保留当前平台密钥' : '粘贴 API Key，无需填写 Bearer'}
                  disabled={busy} onChange={event=>editKey('image', event.target.value)} />
                {hasKey && <label className="checkbox-inline">
                  <input type="checkbox" disabled={busy} checked={clearImage} onChange={e=>editKey('image',e.target.checked ? null : '')}/>
                  清除本平台密钥
                </label>}
                {cloud === 'dashscope' && <p className="form-hint">请使用百炼华北 2（北京）地域密钥。</p>}
              </div>
              <div className="form-item full">
                {!settings.imageProvider.enabled && <p className="form-hint">图片生成已关闭。勾选上方「启用图像生成」并保存后即可使用。</p>}
                <p className="form-hint">已确认的自动作画任务会向{CLOUDS[cloud].name}发送画面提示词，按平台规则计费。立绘抠像在本机完成。建议先生成一张确认效果。</p>
                <details className="compact-options">
                  <summary>接口与超时</summary>
                  <p className="form-hint">{CLOUDS[cloud].endpoint} · {model.id}</p>
                  <label htmlFor="cloud-timeout">单张超时</label>
                  <select id="cloud-timeout" value={settings.imageProvider.cloudTimeoutMs ?? 180000}
                    onChange={e=>updateImage({cloudTimeoutMs:Number(e.target.value)})}>
                    {[60,180,300,600].map(n=><option key={n} value={n*1000}>{n/60} 分钟</option>)}
                  </select>
                </details>
              </div>
            </> : <div className="form-item full">
              <button className="btn btn-ghost" onClick={useLocalComfy} disabled={busy}>
                使用本地 ComfyUI（127.0.0.1:8188）
              </button>
              <p className="form-hint">本地 ComfyUI 使用独立地址，不需要 OpenAI 模型名或 API Key。</p>
            </div>}

            {settings.imageProvider.protocol === 'openai-images' && (
              <>
                <div className="form-item">
                  <label>OpenAI Images 端点 URL</label>
                  <input type="url" value={settings.imageProvider.baseUrl}
                    onChange={event => updateImage({ baseUrl: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>模型名称</label>
                  <input type="text" value={settings.imageProvider.model}
                    placeholder="如 dall-e-3"
                    onChange={event => updateImage({ model: event.target.value })} />
                </div>
            <details className="compact-options" >
              <summary>图片尺寸、超时与响应格式</summary>
              <div className="form-grid">
                <div className="form-item">
                  <label>尺寸</label>
                  <input type="text" value={settings.imageProvider.size}
                    onChange={event => updateImage({ size: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>超时 (ms)</label>
                  <input type="number" value={settings.imageProvider.timeoutMs}
                    onChange={event => updateImage({ timeoutMs: parseInt(event.target.value) || 60000 })} />
                </div>
                <div className="form-item">
                  <label>省略 response_format</label>
                  <input type="checkbox" checked={settings.imageProvider.omitResponseFormat}
                    onChange={event => updateImage({ omitResponseFormat: event.target.checked })} />
                </div>
                <div className="form-item">
                  <label>使用 URL 响应</label>
                  <input type="checkbox" checked={settings.imageProvider.useUrlResponse}
                    onChange={event => updateImage({ useUrlResponse: event.target.checked })} />
                </div>
              </div>
            </details>
                <div className="form-item full">
                  <label>
                    OpenAI Images API 密钥
                    {hasKey && <span className="key-status ok">· 已保存</span>}
                    {!hasKey && <span className="key-status">· 未保存</span>}
                  </label>
                  <input type="password" value={imageKey}
                    placeholder="填入新密钥以更新，留空则不修改；本地服务可留空"
                    disabled={busy} autoComplete="off" onChange={event => editKey('image', event.target.value)} />
                  <label className="checkbox-inline">
                    <input type="checkbox" disabled={busy} checked={clearImage} onChange={event => editKey('image',event.target.checked ? null : '')} />
                    清除已保存的 OpenAI Images 密钥（ComfyUI 从不使用该密钥）
                  </label>
                </div>
              </>
            )}

            {settings.imageProvider.protocol === 'comfyui' && (
              <>
                <div className="form-item">
                  <label>ComfyUI 地址</label>
                  <input type="url" value={comfy.baseUrl}
                    placeholder={COMFY_DEFAULT_BASE_URL}
                    onChange={event => updateComfy({ baseUrl: event.target.value })} />
                  <p className="form-hint">请先启动本机 ComfyUI。</p>
                </div>
            <details className="compact-options" ref={imagePanel}>
              <summary>ComfyUI 工作流、种子与节点映射</summary>
              <div className="form-grid">
                <div className="form-item">
                  <label>生成总超时 (ms)</label>
                  <input type="number" value={comfy.timeoutMs}
                    onChange={event => updateComfy({ timeoutMs: parseInt(event.target.value) || 900000 })} />
                  <p className="form-hint">默认 15 分钟，覆盖提交、排队、生成与下载。</p>
                </div>
                <div className="form-item">
                  <label>连接测试超时 (ms)</label>
                  <input type="number" value={comfy.testTimeoutMs}
                    onChange={event => updateComfy({ testTimeoutMs: parseInt(event.target.value) || 8000 })} />
                  <p className="form-hint">检测服务和工作流是否可用，不会生成图片。</p>
                </div>
                <div className="form-item">
                  <label>输出图像</label>
                  {comfy.workflowSource === 'builtin' ? (
                    <select value={comfy.outputNodeId} onChange={event => updateComfy({ outputNodeId: event.target.value })}>
                      <option value={MOSS_UPSCALED_OUTPUT_NODE_ID}>SeedVR2 精修放大图（默认，较慢）</option>
                      <option value={MOSS_ORIGINAL_OUTPUT_NODE_ID}>MOSS 原图（较快）</option>
                    </select>
                  ) : (
                    <input type="text" value={comfy.outputNodeId}
                      placeholder="SaveImage 节点 ID"
                      onChange={event => updateComfy({ outputNodeId: event.target.value })} />
                  )}
                  <p className="form-hint">精修图分辨率更高，生成更慢。单张图片最多 32MB。</p>
                </div>
                <div className="form-item">
                  <label>种子</label>
                  <div className="inline-controls">
                    <select value={comfy.seedMode} onChange={event => updateComfy({ seedMode: event.target.value as 'random' | 'fixed' })}>
                      <option value="random">每次随机</option>
                      <option value="fixed">固定种子</option>
                    </select>
                    {comfy.seedMode === 'fixed' && (
                      <input type="number" min={0} max={COMFY_MAX_SEED} value={comfy.fixedSeed}
                        onChange={event => updateComfy({ fixedSeed: Math.max(0, parseInt(event.target.value) || 0) })} />
                    )}
                  </div>
                  <p className="form-hint">每次随机会产生不同画面；固定种子方便复现，范围 0–4294967295。</p>
                </div>
                <div className="form-item full">
                  <div className="settings-actions" style={{ marginTop: 0 }}>
                    <button className="btn btn-ghost" onClick={resetToMoss} disabled={busy}>使用内置 MOSS 文生图模板</button>
                    <button className="btn btn-ghost" onClick={() => handleImportWorkflow('t2i')} disabled={busy}>导入 API 格式 JSON</button>
                    <button className="btn btn-ghost" onClick={validateComfy} disabled={busy}>验证模板与映射</button>
                  </div>
                  <p className="form-hint">内置模板无需导入。自定义工作流请在 ComfyUI 中选择“导出（API）”。</p>
                </div>
                <div className="form-item full">
                  <div className="workflow-summary">
                    <div><strong>模板：</strong>{summary.source}（{summary.nodeCount} 个节点）</div>
                    {showAdvancedComfy && <>
                      <div><strong>正向提示词：</strong>{summary.positive}</div>
                      <div><strong>负向提示词：</strong>{summary.negative}</div>
                      <div><strong>种子：</strong>{comfy.seedMode === 'random' ? '每次随机 · ' : `固定 ${comfy.fixedSeed} · `}{summary.seeds}</div>
                      <div><strong>输出：</strong>{summary.output}</div>
                    </>}
                  </div>
                  <label className="checkbox-inline">
                    <input type="checkbox" checked={showAdvancedComfy}
                      onChange={event => setShowAdvancedComfy(event.target.checked)} />
                    显示高级节点映射
                  </label>
                  {showAdvancedComfy && (
                    <div className="advanced-mapping">
                      <div className="form-grid">
                        <div className="form-item">
                          <label>正向节点 ID</label>
                          <input type="text" value={comfy.positiveNodeId}
                            onChange={event => updateComfy({ positiveNodeId: event.target.value })} />
                        </div>
                        <div className="form-item">
                          <label>正向输入字段</label>
                          <input type="text" value={comfy.positiveInput}
                            onChange={event => updateComfy({ positiveInput: event.target.value })} />
                        </div>
                        <div className="form-item">
                          <label>输出节点 ID</label>
                          <input type="text" value={comfy.outputNodeId}
                            onChange={event => updateComfy({ outputNodeId: event.target.value })} />
                        </div>
                        <div className="form-item">
                          <label>负向节点 ID（可选）</label>
                          <input type="text" value={comfy.negativeNodeId}
                            onChange={event => updateComfy({ negativeNodeId: event.target.value })} />
                        </div>
                        <div className="form-item">
                          <label>负向输入字段</label>
                          <input type="text" value={comfy.negativeInput}
                            onChange={event => updateComfy({ negativeInput: event.target.value })} />
                        </div>
                        <div className="form-item">
                          <label>主种子节点 / 字段</label>
                          <div className="inline-controls">
                            <input type="text" value={primarySeed.nodeId} placeholder="如 31"
                              onChange={event => setSeedBinding(0, { nodeId: event.target.value })} />
                            <input type="text" value={primarySeed.input} placeholder="如 seed"
                              onChange={event => setSeedBinding(0, { input: event.target.value })} />
                          </div>
                        </div>
                        <div className="form-item">
                          <label>第二种子节点 / 字段（可选）</label>
                          <div className="inline-controls">
                            <input type="text" value={secondarySeed.nodeId} placeholder="如 46，可留空"
                              onChange={event => setSeedBinding(1, { nodeId: event.target.value })} />
                            <input type="text" value={secondarySeed.input} placeholder="如 seed，可留空"
                              onChange={event => setSeedBinding(1, { input: event.target.value })} />
                          </div>
                        </div>
                      </div>
                      <p className="form-hint">负向提示词字段留空节点 ID 即可不覆盖；文本字段必须是标量，不能是连线。</p>
                    </div>
                  )}
                  {workflowErrors.length > 0 && (
                    <div className="workflow-errors">
                      {workflowErrors.map((message, index) => <div key={index}>· {message}</div>)}
                    </div>
                  )}
                  {workflowNotice && <p className="workflow-notice">{workflowNotice}</p>}
                </div>
              </div>
            </details>
              </>
            )}
          </div>
          <div className="settings-actions">
            {cloud ? <>
              <button className="btn" disabled={busy} onClick={handleSave}>保存生图设置</button>
              <button className="btn btn-ghost" disabled={busy} onClick={()=>onTest(cloud)}>检查网络（不生图）</button>
            </> : <>
            <button className="btn" onClick={async () => { if (await handleSave()) await onTest('image'); }} disabled={busy}>保存并测试图像连接</button>
            <button className="btn btn-ghost" onClick={() => onTest('image')} disabled={busy}>测试已保存的图像连接</button>
            </>}
          </div>
        </div>

        <details ref={referencePanel} className="settings-section reference-section">
          <summary>参考图与角色一致性<span>生成多角度立绘或姿态时配置</span></summary>
          <p className="muted reference-intro">
            正面 / 侧面 / 背面 / 面部和姿态使用参考图编辑。生成前将已确认的参考图上传到 ComfyUI
            <code>/upload/image</code>，再写入本工作流的 LoadImage 节点。此配置与上方文生图完全独立；缺少参考图、模型或映射时会直接报错，不会悄悄改走文生图或云端。
          </p>
          <div className="reference-preset-banner">
            <div>
              <span className="preset-label">内置预设</span>
              <strong>{reference.preset === 'moss-edit' ? 'MOSS 原生图像编辑（参考图）' : reference.preset === 'moss-t2i' ? 'MOSS 文生图' : reference.preset}</strong>
              <span className="muted">当前配置 {reference.workflowSource === 'builtin' ? '使用内置模板' : '使用导入模板'}</span>
            </div>
            <button className="btn btn-ghost" onClick={resetReferenceDefaults} disabled={busy}>恢复内置 MOSS 编辑预设</button>
          </div>

          <div className="form-grid">
            <div className="form-item">
              <label>ComfyUI 地址</label>
              <input type="url" value={reference.baseUrl}
                placeholder={COMFY_DEFAULT_BASE_URL}
                onChange={event => updateReference({ baseUrl: event.target.value })} />
              <p className="form-hint">默认与文生图相同，可单独指向另一个 ComfyUI 实例。</p>
            </div>
            <div className="form-item">
              <label>编辑总超时 (ms)</label>
              <input type="number" value={reference.timeoutMs}
                onChange={event => updateReference({ timeoutMs: parseInt(event.target.value) || 900000 })} />
              <p className="form-hint">包含图片上传、排队、生成与下载的总时长。</p>
            </div>
            <div className="form-item">
              <label>连接测试超时 (ms)</label>
              <input type="number" value={reference.testTimeoutMs}
                onChange={event => updateReference({ testTimeoutMs: parseInt(event.target.value) || 8000 })} />
              <p className="form-hint">只检查服务、节点类和模型选项，不会上传参考图或排队生成。</p>
            </div>
            <div className="form-item">
              <label>输出节点</label>
              <input type="text" value={reference.outputNodeId}
                onChange={event => updateReference({ outputNodeId: event.target.value })} />
              <p className="form-hint">默认节点 {MOSS_ORIGINAL_OUTPUT_NODE_ID}（SaveImage）。参考图编辑不会附加 SeedVR2 放大分支。</p>
            </div>
            <div className="form-item">
              <label>种子</label>
              <div className="inline-controls">
                <select value={reference.seedMode} onChange={event => updateReference({ seedMode: event.target.value as 'random' | 'fixed' })}>
                  <option value="random">每次随机</option>
                  <option value="fixed">固定种子</option>
                </select>
                {reference.seedMode === 'fixed' && (
                  <input type="number" min={0} max={COMFY_MAX_SEED} value={reference.fixedSeed}
                    onChange={event => updateReference({ fixedSeed: Math.max(0, parseInt(event.target.value) || 0) })} />
                )}
              </div>
            </div>
            <div className="form-item">
              <label>模板操作</label>
              <div className="inline-controls">
                <button className="btn btn-ghost" onClick={() => handleImportWorkflow('reference')} disabled={busy}>导入 API JSON</button>
                <button className="btn btn-ghost" onClick={validateReference} disabled={busy}>验证参考图模板</button>
              </div>
              <p className="form-hint">内置原生 MOSS 编辑预设无需任何 JSON。自定义 API 工作流才需导入。</p>
            </div>
            <div className="form-item full">
              <div className="workflow-summary">
                <div><strong>预设：</strong>{reference.preset}（{reference.workflowSource === 'builtin' ? '内置' : '导入'}，{referenceSummary.nodeCount} 个节点）</div>
                <div><strong>正向提示词：</strong>{referenceSummary.positive}</div>
                <div><strong>负向提示词：</strong>{referenceSummary.negative}</div>
                <div><strong>种子：</strong>{referenceSummary.seeds}</div>
                <div><strong>输出：</strong>{referenceSummary.output}</div>
                <div><strong>图像绑定：</strong>{reference.imageBindings.length > 0 ? reference.imageBindings.map(binding => `${binding.nodeId}.${binding.input}`).join('、') : '未配置'}</div>
              </div>
              <p className="form-hint">
                默认绑定节点 {reference.imageBindings[0]?.nodeId ?? '8'}.{reference.imageBindings[0]?.input ?? 'image'}。当前支持一张参考图输入；角色页会从已确认素材中选择来源。
              </p>
            </div>
          </div>

          <div className="settings-actions">
            <button className="btn" onClick={() => onTest('reference')} disabled={busy}>测试已保存的参考图连接</button>
            <button className="btn btn-ghost" onClick={async () => { if (await handleSave()) await onTest('reference'); }} disabled={busy}>保存并测试参考图连接</button>
          </div>

          <label className="checkbox-inline">
            <input type="checkbox" checked={showAdvancedReference}
              onChange={event => setShowAdvancedReference(event.target.checked)} />
            显示高级：节点 ID、图像绑定与自定义 JSON 映射
          </label>
          {showAdvancedReference && (
            <div className="advanced-mapping">
              <div className="form-grid">
                <div className="form-item">
                  <label>正向节点 ID</label>
                  <input type="text" value={reference.positiveNodeId}
                    onChange={event => updateReference({ positiveNodeId: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>正向输入字段</label>
                  <input type="text" value={reference.positiveInput}
                    onChange={event => updateReference({ positiveInput: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>负向节点 ID（可选）</label>
                  <input type="text" value={reference.negativeNodeId}
                    onChange={event => updateReference({ negativeNodeId: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>负向输入字段</label>
                  <input type="text" value={reference.negativeInput}
                    onChange={event => updateReference({ negativeInput: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>输出节点 ID</label>
                  <input type="text" value={reference.outputNodeId}
                    onChange={event => updateReference({ outputNodeId: event.target.value })} />
                </div>
                <div className="form-item">
                  <label>主种子节点 / 字段</label>
                  <div className="inline-controls">
                    <input type="text" value={referenceSeed.nodeId} placeholder="如 37"
                      onChange={event => setReferenceSeed(0, { nodeId: event.target.value })} />
                    <input type="text" value={referenceSeed.input} placeholder="如 seed"
                      onChange={event => setReferenceSeed(0, { input: event.target.value })} />
                  </div>
                </div>
              </div>

              <div className="image-binding-editor">
                <h4>参考图绑定（当前版本支持一个 LoadImage 输入）</h4>
                {reference.imageBindings.length === 0 && (
                  <p className="muted">尚未配置图像绑定。参考图生成需要至少一个 LoadImage 标量字段。</p>
                )}
                {reference.imageBindings.map((binding, index) => (
                  <div className="binding-row" key={index}>
                    <span className="binding-index">#{index + 1}</span>
                    <input type="text" value={binding.nodeId} placeholder="图像节点 ID，如 8"
                      onChange={event => setImageBinding(index, { nodeId: event.target.value })} />
                    <input type="text" value={binding.input} placeholder="字段，如 image"
                      onChange={event => setImageBinding(index, { input: event.target.value })} />
                    <button className="btn btn-ghost" onClick={() => removeImageBinding(index)} disabled={reference.imageBindings.length <= 1}>移除</button>
                  </div>
                ))}
                <button className="btn btn-ghost" onClick={addImageBinding} disabled={busy || reference.imageBindings.length >= 1}>添加图像绑定</button>
                <p className="form-hint">绑定必须是可从所选输出节点到达的标量 LoadImage 字段，且不能与文本或种子字段重叠。导入普通画布 JSON 会被拒绝。</p>
              </div>

              {referenceErrors.length > 0 && (
                <div className="workflow-errors">
                  {referenceErrors.map((message, index) => <div key={index}>· {message}</div>)}
                </div>
              )}
              {referenceNotice && <p className="workflow-notice">{referenceNotice}</p>}
            </div>
          )}
          {!showAdvancedReference && referenceErrors.length > 0 && (
            <div className="workflow-errors">
              {referenceErrors.map((message, index) => <div key={index}>· {message}</div>)}
            </div>
          )}
          {!showAdvancedReference && referenceNotice && <p className="workflow-notice">{referenceNotice}</p>}
        </details>

        <div className="settings-section" data-testid="reader-engine-settings">
          <h2>阅读偏好</h2>
          {project && planApproved && <div className="book-preferences">
            <strong>当前项目 · {project.name}</strong>
            {project.readingMode !== 'production' && <label><input type="checkbox" checked={project.readingPlan.autoContinue} disabled={busy}
              onChange={event => onAutoContinue(event.target.checked)}/> {project.readingMode === 'continuous' ? '后台持续分析全文' : '自动准备后文'}</label>}
            <label><input type="checkbox" checked={!project.readingPlan.paused} disabled={busy}
              onChange={event => onPause(!event.target.checked)}/> 允许自动作画与续读</label>
            <p className="form-hint" role="status">{project.readingPlan.paused ? '自动生成已暂停。' :
              editingOnly ? '当前仅编辑，自动生成已暂停。可在作品编辑页继续自动生成。' +
                (project.readingMode !== 'production' ? '进入阅读后也会恢复。' : '') :
              '已允许自动生成，将按阅读计划执行。'}</p>
            <p className="form-hint">操作立即应用于当前项目。后台请求可能产生模型费用，请用顶部「保存」保留项目偏好。</p>
          </div>}
          <h3>默认阅读引擎</h3>
          <p className="muted" style={{ marginBottom: 14 }}>
            决定「开始阅读」「确认并开始阅读」和「只阅读原文」默认打开的引擎。
            Windows 默认在 2VN 内阅读。可在下方切换为独立窗口。
          </p>
          <div className="form-grid">
            <div className="form-item full">
              <label className="checkbox-inline">
                <input
                  type="radio"
                  name="readingEngine"
                  data-testid="reader-engine-live"
                  checked={settings.readingEngine === 'live'}
                  onChange={() => update({ readingEngine: 'live' })}
                />
                Ren'Py 实时阅读器（默认）
              </label>
              <p className="form-hint">
                由 2VN 启动 Ren'Py，完整原文立即可读。后台生成的场景与基准立绘会在阅读过程中逐步生效。
                关闭 2VN 也会结束内嵌阅读。
              </p>
              {settings.readingEngine === 'live' && <label className="checkbox-inline">
                <input type="checkbox" checked={!!settings.separateReader} onChange={e=>update({separateReader:e.target.checked})}/>
                使用独立窗口（兼容模式，保存后下次阅读生效）
              </label>}
            </div>
            <div className="form-item full">
              <label className="checkbox-inline">
                <input
                  type="radio"
                  name="readingEngine"
                  data-testid="reader-engine-classic"
                  checked={settings.readingEngine === 'classic'}
                  onChange={() => update({ readingEngine: 'classic' })}
                />
                2VN 经典阅读器（备用）
              </label>
              <p className="form-hint">
                在 2VN 主窗口内阅读，也用于快速预览。
                点击底部「保存设置」后持久化。
              </p>
            </div>
          </div>
        </div>

        <details className="settings-section" data-testid="renpy-settings-section">
          <summary>Ren'Py 引擎与导出目录<span>{usesBundledSdk ? '使用内置 SDK' : '使用本机 SDK'}</span></summary>
          <p className="muted" style={{ marginBottom: 14 }}>
            默认使用内置 Ren’Py SDK。需要其他版本时，可选择本机 SDK 并保存设置。
          </p>
          <div className="form-grid">
            <div className="form-item full">
              <label>
                Ren'Py SDK 目录
                {sdkDirectorySaved
                  ? <span className="key-status ok">· 已保存</span>
                  : <span className="key-status">· 待保存</span>}
              </label>
              <div className="inline-controls">
                <input
                  type="text"
                  maxLength={4096}
                  value={renpy.sdkDirectory}
                  data-testid="renpy-sdk-directory"
                  placeholder="留空使用内置 SDK"
                  aria-label="Ren'Py SDK 目录"
                  onChange={event => {
                    setRenpyNotice(null);
                    setRenpyError(null);
                    updateRenpy({ sdkDirectory: event.target.value });
                  }}
                />
                <button
                  className="btn btn-ghost"
                  data-testid="renpy-pick-sdk"
                  onClick={() => void pickRenpyDirectory('sdk')}
                  disabled={busy || renpyPicker !== null}
                >
                  {renpyPicker === 'sdk' ? '选择中…' : '选择 SDK 目录'}
                </button>
                {!!currentSdkDirectory && (
                  <button type="button" className="btn btn-ghost" disabled={busy || renpyPicker !== null}
                    onClick={() => updateRenpy({ sdkDirectory: '' })}>
                    使用内置 SDK
                  </button>
                )}
                <button
                  className="btn"
                  data-testid="renpy-detect-sdk"
                  onClick={() => void detectRenpySdk()}
                  disabled={busy || renpyPicker !== null || sdkDetection.status === 'checking'}
                >
                  {sdkDetection.status === 'checking' ? '检测中…' : '检测 SDK'}
                </button>
              </div>
              <p className="form-hint">
                如需检查指定版本，可修改目录后点击“检测 SDK”。
              </p>
              {sdkDetection.status === 'checking' && (
                <p className="form-hint">正在确认当前目录的 Ren'Py SDK…</p>
              )}
              {sdkDetection.status === 'ok' && !detectionStale && (
                <p className="workflow-notice" data-testid="renpy-sdk-detected">
                  {usesBundledSdk ? '内置 SDK' : '本机 SDK'} · Ren’Py {sdkDetection.version} · {sdkDetection.resolvedDirectory}
                </p>
              )}
              {detectionStale && (
                <div className="reading-notice" data-testid="renpy-sdk-stale">
                  检测结果对应旧目录 {renpyDetection.directory || '（空）'}。当前 SDK 目录已变更，请重新检测；未重新检测前不会判定为可用。
                </div>
              )}
              {sdkDetection.status === 'error' && !detectionStale && (
                <div className="workflow-errors" data-testid="renpy-sdk-error">
                  {sdkDetection.error}
                </div>
              )}
            </div>

            <div className="form-item full">
              <label>安装 Ren'Py SDK</label>
              <div className="inline-controls">
                <input
                  type="text"
                  readOnly
                  value={RENPY_INSTALL_URL}
                  aria-label="Ren'Py 官方下载地址"
                  onFocus={event => event.currentTarget.select()}
                />
                <button
                  className="btn btn-ghost"
                  data-testid="renpy-copy-install-url"
                  onClick={() => void copyRenpyInstallUrl()}
                >
                  复制下载地址
                </button>
              </div>
              <p className="form-hint">
                请复制上方地址到浏览器，从 Ren'Py 官方下载 Windows SDK。应用内不会打开外部网页；安装完成后回到此处选择 SDK 目录并检测。
              </p>
              {renpyCopyNotice && <p className="workflow-notice">{renpyCopyNotice}</p>}
            </div>

            <div className="form-item full">
              <label>
                默认导出目录
                {exportDirectorySaved
                  ? <span className="key-status ok">· 已保存</span>
                  : <span className="key-status">· 待保存</span>}
              </label>
              <div className="inline-controls">
                <input
                  type="text"
                  maxLength={4096}
                  value={renpy.exportDirectory}
                  data-testid="renpy-export-directory"
                  placeholder="留空时由主进程在首次导出前提示选择"
                  aria-label="默认导出目录"
                  onChange={event => {
                    setRenpyNotice(null);
                    setRenpyError(null);
                    updateRenpy({ exportDirectory: event.target.value });
                  }}
                />
                <button
                  className="btn btn-ghost"
                  data-testid="renpy-pick-export"
                  onClick={() => void pickRenpyDirectory('export')}
                  disabled={busy || renpyPicker !== null}
                >
                  {renpyPicker === 'export' ? '选择中…' : '选择导出目录'}
                </button>
              </div>
              <p className="form-hint">
                主进程只使用已保存的 SDK 与默认导出目录。目录可修改或留空；主进程在任务开始前会再次校验，不会写入任意路径。
              </p>
              {!sdkDirectorySaved || !exportDirectorySaved ? (
                <p className="form-hint">当前目录修改尚未保存；点击底部“保存设置”后生效。</p>
              ) : (
                <p className="form-hint">当前目录与已保存设置一致。</p>
              )}
            </div>
          </div>
          {renpyError && (
            <div className="workflow-errors" data-testid="renpy-settings-error">{renpyError}</div>
          )}
          {renpyNotice && <p className="workflow-notice" data-testid="renpy-settings-notice">{renpyNotice}</p>}
        </details>

        <div className="settings-section">
          <h2>通用</h2>
          <div className="workspace-look">
            <h3>书库与工作台外观</h3>
            <p className="form-hint">外观调整会立即生效并保存在本机。工作台背景保持静止。</p>
            <div className="cinema-settings"><ShelfAppearanceControls {...appearance}/></div>
          </div>
          <div className="form-grid">
            <div className="form-item">
              <label>持久化密钥 (加密存储)</label>
              <input type="checkbox" checked={settings.saveApiKeys}
                onChange={event => update({ saveApiKeys: event.target.checked })} />
              <p className="form-hint">关闭时密钥仅保留在当前会话，退出后清除。</p>
            </div>
            <div className="form-item">
              <label htmlFor="classic-font-size">经典阅读器字号 ({settings.fontSize}px)</label>
              <p className="form-hint">Ren’Py 实时阅读器请在阅读窗口内调整「文字大小」。</p>
              <input id="classic-font-size" type="range" min={12} max={32} value={settings.fontSize}
                onChange={event => update({ fontSize: parseInt(event.target.value) })} />
            </div>
          </div>
        </div>
        <details className="settings-section developer-tools" onToggle={e => setToolsOpen(e.currentTarget.open)}>
          <summary>开发者工具<span>质量评测、调用记录与画面诊断</span></summary>
          <div className="tool-buttons">
            <button className="btn" disabled={busy || !window.inkscene} onClick={onOpenQuality}>生成质量评测</button>
            <label><input type="checkbox" checked={shotDiagnostics} onChange={e => onShotDiagnostics(e.target.checked)}/>
              在经典阅读器显示镜头调度诊断（本次启动）</label>
          </div>
          {toolsOpen && project ? <ProjectDiagnostics project={project} sceneRevisits={sceneRevisits} />
            : <p className="muted">打开项目后可查看模型与图片请求记录。</p>}
        </details>
      </div>

      <div className="settings-footer">
        <p className="muted" role="status">{savedNotice || (clearText || clearImage ? '保存后将清除所选密钥。' : textKey || imageKey ? '密钥待更新，请保存设置。' : '模型配置和阅读引擎在保存后生效。')}</p>
        <button className="btn btn-accent btn-lg" onClick={handleSave} disabled={busy}><Save size={16}/>保存设置</button>
      </div>
    </div>
  );
}
