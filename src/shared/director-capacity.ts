import type { TextProviderConfig } from './schema';

// A reply budget is not an input window. Only infer capacities for recognised
// models, and let a deployment-specific limit override their advertised size.
export function directorCapacity(config: TextProviderConfig) {
  const model=config.model.trim();
  const context=config.contextTokens ?? (/\[1m\]$/i.test(model) ||
    /^deepseek-v4(?:[.-]|$)/i.test(model) ? 1024*1024 : 0);
  if (context<32768 || config.maxTokens<4096) return;
  return {context, output:Math.min(32768,config.maxTokens,Math.floor(context/4))};
}
