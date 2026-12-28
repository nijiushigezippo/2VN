/** Keep only usage counters. Request bodies and credentials never enter a diagnostic. */
export function measureTextRequests(fetcher: typeof fetch = fetch, onRequest?: () => void) {
  const usage = { requests: 0, inputTokens: 0, outputTokens: 0, estimated: false };
  const estimate = (text: string) => Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
  const measured: typeof fetch = async (input, init) => {
    usage.requests++;
    onRequest?.();
    let estimatedInput = 0;
    try {
      if (typeof init?.body === 'string') {
        const body = JSON.parse(init.body);
        estimatedInput = estimate(JSON.stringify([body.system ?? '', body.messages ?? []]));
      }
    } catch { /* no readable request content */ }
    let response: Response;
    try {
      response = await fetcher(input, init);
    } catch (error) {
      usage.inputTokens += estimatedInput;
      usage.estimated = true;
      throw error;
    }
    const body = await response.clone().json().catch(() => null) as {
      usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number;
        cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
      content?: unknown; choices?: unknown;
    } | null;
    const inCount = body?.usage?.input_tokens ?? body?.usage?.prompt_tokens;
    const outCount = body?.usage?.output_tokens ?? body?.usage?.completion_tokens;
    const valid = (value: number | undefined): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    const inputKnown = valid(inCount);
    const outputKnown = valid(outCount);
    usage.inputTokens += inputKnown ? inCount + (body?.usage?.cache_read_input_tokens ?? 0) +
      (body?.usage?.cache_creation_input_tokens ?? 0) : estimatedInput;
    usage.outputTokens += outputKnown ? outCount : estimate(JSON.stringify(body?.content ?? body?.choices ?? ''));
    usage.estimated ||= !inputKnown || !outputKnown;
    return response;
  };
  return { fetch: measured, usage };
}
