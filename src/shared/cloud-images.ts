// Cloud endpoints are fixed. Never send a preset key to the configurable
// OpenAI-compatible endpoint, or use that endpoint's model/size defaults.
export const CLOUD_PROTOCOLS = ['dashscope', 'ark', 'zhipu', 'qianfan', 'siliconflow'] as const;
export type CloudProtocol = typeof CLOUD_PROTOCOLS[number];

// Only presets explicitly enabled here may receive project images. The limit
// is InkScene's own cap (three actors and one environment).
type Model = { id: string; name: string; portrait: string; landscape: string; cgReferenceLimit?: number };
type Platform = { name: string; endpoint: string; models: Model[] };
const arkSize = { portrait: '1344x1792', landscape: '2048x1152' };
const qwenSize = { portrait: '1728x2368', landscape: '2688x1536' };
const baiduSize = { portrait: '768x1024', landscape: '1024x576' };

export const CLOUDS: Record<CloudProtocol, Platform> = {
  dashscope: {
    name: '阿里云百炼',
    endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    models: [
      { id: 'qwen-image-2.0', name: '千问 Image 2.0', ...qwenSize },
      { id: 'qwen-image-2.0-pro', name: '千问 Image 2.0 Pro', ...qwenSize },
      { id: 'wan2.6-t2i', name: '通义万相 2.6', portrait: '1152x1536', landscape: '1792x1008' }
    ]
  },
  ark: {
    name: '火山方舟',
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
    models: [
      { id: 'doubao-seedream-5-0-flash-260915', name: '豆包 Seedream 5.0 Flash', ...arkSize, cgReferenceLimit: 4 },
      { id: 'doubao-seedream-5-0-pro-260628', name: '豆包 Seedream 5.0 Pro', ...arkSize },
      { id: 'doubao-seedream-5-5-261028', name: '豆包 Seedream 5.5', ...arkSize }
    ]
  },
  zhipu: {
    name: '智谱开放平台',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/images/generations',
    models: [
      { id: 'glm-image', name: 'GLM-Image', portrait: '1088x1472', landscape: '1728x960' },
      { id: 'cogview-4-250304', name: 'CogView 4', portrait: '864x1152', landscape: '1344x768' }
    ]
  },
  qianfan: {
    name: '百度千帆',
    endpoint: 'https://qianfan.baidubce.com/v2/images/generations',
    models: [
      { id: 'ernie-image', name: 'ERNIE-Image', ...baiduSize },
      { id: 'qwen-image', name: 'Qwen-Image', ...baiduSize }
    ]
  },
  siliconflow: {
    name: '硅基流动',
    endpoint: 'https://api.siliconflow.cn/v1/images/generations',
    models: [
      { id: 'OpenMOSS-Team/MOSS-Image', name: 'MOSS-Image', portrait: '896x1152', landscape: '1344x768' }
    ]
  }
};

export function cgEnabled(config: import('./schema').ImageProviderConfig) {
  if (!config.enabled || config.protocol !== 'ark' || config.arkReferences !== true) return false;
  const { models } = CLOUDS.ark;
  const preset = config.cloudModel ?? models[0].id;
  return !!models.find(model => model.id === preset)?.cgReferenceLimit;
}

export function isCloud(protocol: string): protocol is CloudProtocol {
  return CLOUD_PROTOCOLS.some(p => p === protocol);
}

export function cloudModel(protocol: CloudProtocol, id?: string): Model {
  const { models, name } = CLOUDS[protocol];
  if (!id) return models[0];
  const model = models.find(m => m.id === id);
  if (!model) throw new Error('请重新选择' + name + '的生图模型');
  return model;
}
