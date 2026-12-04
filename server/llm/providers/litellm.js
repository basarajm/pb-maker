// 내부망 LiteLLM (OpenAI Chat Completions 호환) 어댑터 (무의존성 Node fetch 기반)
// 사내 반입 후 PB_LLM_PROVIDER=litellm, PB_LLM_BASE_URL=http://<litellm-host>/v1, PB_LLM_API_KEY, PB_LLM_MODEL 설정만으로 전환.

function stripCodeFence(text) {
  const s = String(text || '').trim();
  const m = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (m) return m[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) return s.slice(start, end + 1);
  return s;
}

export function createLiteLlmProvider(cfg = {}) {
  const rawBase = String(cfg.baseUrl || process.env.PB_LLM_BASE_URL || process.env.LITELLM_BASE_URL || '').replace(/\/+$/, '');
  const baseUrl = rawBase ? (rawBase.endsWith('/v1') ? rawBase : `${rawBase}/v1`) : '';
  const apiKey = cfg.apiKey || process.env.PB_LLM_API_KEY || process.env.LITELLM_API_KEY || '';
  const model = cfg.model || process.env.PB_LLM_MODEL || process.env.PB_MODEL || 'gpt-4o-mini';
  const timeoutMs = Number(cfg.timeoutMs || process.env.PB_LLM_TIMEOUT_MS || 45000);
  const useSchemaFormat = (cfg.jsonMode || process.env.PB_LLM_JSON_MODE || 'json_object');
  const customHeaders = cfg.headers || {};

  async function chat({ messages, schema, maxTokens }) {
    if (!baseUrl) throw new Error('LiteLLM baseUrl(PB_LLM_BASE_URL)이 설정되지 않았습니다');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...customHeaders,
      };
      const body = {
        model,
        max_tokens: maxTokens,
        temperature: 0.2,
        messages,
      };
      if (useSchemaFormat === 'json_schema' && schema) {
        body.response_format = { type: 'json_schema', json_schema: { name: 'pb_maker_response', strict: true, schema } };
      } else if (useSchemaFormat === 'json_object') {
        body.response_format = { type: 'json_object' };
      }
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const raw = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = raw?.error?.message || `HTTP ${res.status}`;
        throw new Error(`litellm error: ${msg}`);
      }
      const choice = raw?.choices?.[0];
      if (!choice) throw new Error('litellm empty response');
      if (choice.finish_reason === 'content_filter') throw new Error('refusal');
      return String(choice.message?.content || '');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: 'litellm',
    label: 'LiteLLM (내부망 게이트웨이)',
    model,
    baseUrl,
    enabled: !!baseUrl,
    async askJson({ schema, system, content, maxTokens = 4000 }) {
      const schemaGuide = schema
        ? `\n\n반드시 아래 JSON Schema를 정확히 따르는 단일 JSON 객체만 출력하세요. 마크다운 코드블록이나 부가 설명을 넣지 마세요.\n<json_schema>${JSON.stringify(schema)}</json_schema>`
        : '\n\n반드시 유효한 JSON 객체만 출력하세요.';
      const messages = [
        { role: 'system', content: `${system}${schemaGuide}` },
        { role: 'user', content },
      ];
      const first = await chat({ messages, schema, maxTokens });
      try {
        return JSON.parse(stripCodeFence(first));
      } catch (e) {
        // JSON 형식 오류 시 1회 자동 복구 시도
        const repair = await chat({
          messages: [
            ...messages,
            { role: 'assistant', content: first },
            { role: 'user', content: `이전 출력이 올바른 JSON이 아니었습니다(${e.message}). 스키마에 맞는 순수 JSON 객체만 다시 출력하세요.` },
          ],
          schema,
          maxTokens,
        });
        return JSON.parse(stripCodeFence(repair));
      }
    },
    async ping() {
      const t0 = Date.now();
      const text = await chat({
        messages: [
          { role: 'system', content: 'Reply with JSON only: {"ok":true}' },
          { role: 'user', content: 'ping' },
        ],
        maxTokens: 64,
      });
      const parsed = JSON.parse(stripCodeFence(text));
      return { ok: !!parsed?.ok, latencyMs: Date.now() - t0, model, provider: 'litellm' };
    },
  };
}
