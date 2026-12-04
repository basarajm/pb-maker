// 내부망/외부 개발 겸용 Anthropic Messages REST 어댑터 (무의존성 Node fetch 기반)

const DEFAULT_BASE = 'https://api.anthropic.com';
const DEFAULT_MODEL = 'claude-opus-5-5';

function stripCodeFence(text) {
  const s = String(text || '').trim();
  const m = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1].trim() : s;
}

export function createAnthropicProvider(cfg = {}) {
  const baseUrl = String(cfg.baseUrl || process.env.ANTHROPIC_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
  const apiKey = cfg.apiKey || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || '';
  const model = cfg.model || process.env.PB_MODEL || DEFAULT_MODEL;
  const timeoutMs = Number(cfg.timeoutMs || process.env.PB_LLM_TIMEOUT_MS || 45000);
  const customHeaders = cfg.headers || {};

  async function callMessages({ system, userContent, schema, maxTokens }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const useStructured = !!schema && !cfg.disableStructured;
      const headers = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
        ...(useStructured ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
        ...customHeaders,
      };
      const payload = {
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: userContent }],
      };
      if (useStructured) {
        payload.fallbacks = 'default';
        payload.thinking = { type: 'adaptive' };
        payload.output_config = { effort: 'medium', format: { type: 'json_schema', schema } };
      }
      const res = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const raw = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = raw?.error?.message || `HTTP ${res.status}`;
        throw new Error(`anthropic error: ${msg}`);
      }
      if (raw.stop_reason === 'refusal') throw new Error('refusal');
      if (raw.stop_reason === 'max_tokens') throw new Error('max_tokens');
      return (raw.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: 'anthropic',
    label: 'Claude (Anthropic)',
    model,
    baseUrl,
    enabled: !!apiKey || process.env.PB_LLM === 'on',
    async askJson({ schema, system, content, maxTokens = 4000 }) {
      const text = await callMessages({ system, userContent: content, schema, maxTokens });
      return JSON.parse(stripCodeFence(text));
    },
    async ping() {
      const t0 = Date.now();
      const text = await callMessages({
        system: 'Reply with JSON only: {"ok":true}',
        userContent: 'ping',
        schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
        maxTokens: 64,
      });
      const parsed = JSON.parse(stripCodeFence(text));
      return { ok: !!parsed?.ok, latencyMs: Date.now() - t0, model, provider: 'anthropic' };
    },
  };
}
