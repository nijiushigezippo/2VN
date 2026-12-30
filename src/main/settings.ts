import { isPortable } from './portable-profile';
import { CLOUD_PROTOCOLS, cloudModel, isCloud, type CloudProtocol } from '../shared/cloud-images';
import { app, safeStorage } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppSettings, AppSettingsSchema } from '../shared/schema';
import { COMFY_WORKFLOW_MAX_BYTES } from '../shared/comfy-constants';
import { prepareWorkflowForStorage, resolveWorkflow, validateComfyConfig, type ComfyWorkflow } from '../shared/comfy-workflow';
import { normalizeBaseUrl, sanitizeErrorMessage } from '../shared/url-utils';
let textKey='';
let imageKey='';
let platformKeys: Partial<Record<CloudProtocol, string>> = {};
function keyStatus(settings: AppSettings) {
  const protocol = settings.imageProvider.protocol;
  const imagePlatforms: string[] = CLOUD_PROTOCOLS.filter(id => !!platformKeys[id]);
  if (imageKey) imagePlatforms.push('openai-images');
  return { text: !!textKey, image: imagePlatforms.includes(protocol), imagePlatforms };
}
let initialized=false;
let credentialWarning: string | undefined;
const location=(name:string)=>path.join(app.getPath('userData'),name);
async function readJson(name:string):Promise<any|null> {
  try{return JSON.parse(await fs.readFile(location(name),'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new Error('本地设置文件损坏，请重新保存设置');}
}
async function atomicJson(name:string,data:unknown) {
  const target=location(name);
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.writeFile(target+'.tmp',JSON.stringify(data,null,2),'utf8');
  await fs.rename(target+'.tmp',target);
}
async function initialize(settings:AppSettings) {
  if(initialized)return;
  if(settings.saveApiKeys) {
    const saved=await readJson('credentials.json');
    if(saved&&safeStorage.isEncryptionAvailable()) {
      try{
        if(typeof saved.text==='string')textKey=safeStorage.decryptString(Buffer.from(saved.text,'base64'));
        if(typeof saved.image==='string')imageKey=safeStorage.decryptString(Buffer.from(saved.image,'base64'));
        for (const id of CLOUD_PROTOCOLS) {
          const credential = saved.cloud?.[id];
          if (typeof credential === 'string') platformKeys[id] = safeStorage.decryptString(Buffer.from(credential, 'base64'));
        }
      } catch {
        if (!isPortable()) throw new Error('无法解密已保存的 API Key，请在设置中重新填写');
        // Windows credentials may be bound to the original machine. Keep offline reading available.
        textKey = imageKey = '';
        platformKeys = {};
        credentialWarning = '当前系统无法解密便携版保存的 API Key。可以继续阅读，使用模型前请在设置中重新填写密钥。';
      }
    }
  }
  initialized=true;
}
export async function loadSettings():Promise<{settings:AppSettings;credentialWarning?:string;keyStatus:ReturnType<typeof keyStatus>}> {
  const raw=await readJson('settings.json');
  const settings=AppSettingsSchema.parse(raw||{schemaVersion:1});
  const { protocol, cloudModel: id } = settings.imageProvider;
  if (isCloud(protocol)) cloudModel(protocol, id);
  await initialize(settings);
  return {settings,keyStatus:keyStatus(settings),...(credentialWarning && {credentialWarning})};
}
function validateAndStoreComfy(config: AppSettings['imageProvider']['comfyui'],label:string):void {
  config.baseUrl=normalizeBaseUrl(config.baseUrl,'');
  const validation=validateComfyConfig(config);
  if(!validation.ok)throw new Error(`${label}工作流配置无效：${validation.errors.join('；')}`);
  if(config.workflowSource==='imported'){
    const stored=prepareWorkflowForStorage(resolveWorkflow(config),config) as ComfyWorkflow;
    const serialized=JSON.stringify(stored);
    if(Buffer.byteLength(serialized)>COMFY_WORKFLOW_MAX_BYTES)throw new Error(`${label}工作流 JSON 超过 5MB 限制`);
    config.workflow=stored as Record<string,unknown>;
  }
}
export async function saveSettings(settings:AppSettings,keys?:{text?:string;image?:string;clearText?:boolean;clearImage?:boolean}) {
  if ((keys?.clearText && keys.text !== undefined) || (keys?.clearImage && keys.image !== undefined)) {
    throw new Error('不能同时更新和清除同一项密钥，请重新选择。');
  }
  const validated=AppSettingsSchema.parse(settings);
  validated.textProvider.baseUrl=normalizeBaseUrl(validated.textProvider.baseUrl);
  validated.imageProvider.baseUrl=normalizeBaseUrl(validated.imageProvider.baseUrl);
  // 两套 ComfyUI 配置彼此独立，必须分别通过校验，避免保存后运行时才失败。
  validateAndStoreComfy(validated.imageProvider.comfyui,'文生图 ComfyUI');
  validateAndStoreComfy(validated.imageProvider.comfyuiReference,'参考图编辑 ComfyUI');
  if((keys?.text&&keys.text.length>8192)||(keys?.image&&keys.image.length>8192))throw new Error('API Key 长度异常');
  if(!initialized){try{await loadSettings();}catch{initialized=true;}}
  if(validated.saveApiKeys&&!safeStorage.isEncryptionAvailable())throw new Error('系统加密不可用，请关闭加密保存，使用会话保存');
  const nextText=keys?.clearText?'':keys?.text!==undefined?keys.text:textKey;
  const { protocol, cloudModel: id } = validated.imageProvider;
  let nextImage = imageKey;
  const cloud = { ...platformKeys };
  if (isCloud(protocol)) {
    cloudModel(protocol, id);
    if (keys?.clearImage) delete cloud[protocol];
    else if (keys?.image !== undefined) {
      const key = keys.image.trim();
      if (!key || /[^\x21-\x7e]/.test(key)) throw new Error('请检查图像 API Key 格式');
      cloud[protocol] = key;
    }
  } else if (protocol === 'openai-images') {
    nextImage = keys?.clearImage ? '' : keys?.image ?? imageKey;
  }
  if(validated.saveApiKeys)await atomicJson('credentials.json',{schemaVersion:1,
    cloud: Object.fromEntries(Object.entries(cloud).map(([id, key]) =>
      [id, safeStorage.encryptString(key).toString('base64')])),
    text:nextText?safeStorage.encryptString(nextText).toString('base64'):null,image:nextImage?safeStorage.encryptString(nextImage).toString('base64'):null});
  else await fs.unlink(location('credentials.json')).catch(error=>{if(error.code!=='ENOENT')throw error;});
  await atomicJson('settings.json',validated);
  textKey=nextText;imageKey=nextImage;platformKeys=cloud;
  credentialWarning = undefined;
  return {settings:validated,keyStatus:keyStatus(validated)};
}
export function setSessionTextKey(key:string){textKey=key;}
export function setSessionImageKey(key:string){imageKey=key;}
export function getSessionTextKey(){return textKey;}
export function getSessionImageKey(){return imageKey;}
export async function getTextApiKey(){if(!initialized)await loadSettings();return textKey;}
export async function getImageApiKey(){if(!initialized)await loadSettings();return imageKey;}
export async function resolveTextKey(_settings:AppSettings){return getTextApiKey();}
export async function resolveImageKey(settings:AppSettings) {
  if (!initialized) await loadSettings();
  const protocol = settings.imageProvider.protocol;
  if (isCloud(protocol)) return platformKeys[protocol] ?? '';
  return protocol === 'openai-images' ? imageKey : '';
}
export function redactSecrets(message:string){return sanitizeErrorMessage(message,[textKey,imageKey,...Object.values(platformKeys)]);}
