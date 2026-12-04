// 플러그형 LLM 프로바이더 레지스트리.
// 외부 개발: anthropic(Claude), 내부망 반입 후: litellm(OpenAI 호환) 또는 커스텀 어댑터 등록.
import { createAnthropicProvider } from './providers/anthropic.js';
import { createLiteLlmProvider } from './providers/litellm.js';
import { createNoneProvider } from './providers/none.js';

const registry = new Map([
  ['anthropic', createAnthropicProvider],
  ['litellm', createLiteLlmProvider],
  ['openai-compat', createLiteLlmProvider],
  ['none', createNoneProvider],
]);

let customRunner = null;
let runtimeOverride = {};
const stats = { calls: 0, successes: 0, failures: 0, lastError: null, lastLatencyMs: null, lastCallAt: null };

export function registerProvider(name, factory) {
  if (!name || typeof factory !== 'function') throw new Error('유효한 프로바이더 이름과 팩토리가 필요합니다');
  registry.set(String(name).toLowerCase(), factory);
}

export function listProviders() {
  return [...registry.keys()];
}

export function setLlmRunner(fn) {
  customRunner = typeof fn === 'function' ? fn : null;
}

export function configureLlm(override = {}) {
  runtimeOverride = { ...runtimeOverride, ...override };
}

function parseHeaders(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveProviderName() {
  if (process.env.PB_LLM === 'off') return 'none';
  const explicit = String(runtimeOverride.provider || process.env.PB_LLM_PROVIDER || '').trim().toLowerCase();
  if (explicit && registry.has(explicit)) return explicit;
  if (runtimeOverride.baseUrl || process.env.LITELLM_BASE_URL || process.env.PB_LLM_BASE_URL) return 'litellm';
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.PB_LLM === 'on') return 'anthropic';
  return 'none';
}

export function getProvider() {
  const name = resolveProviderName();
  const factory = registry.get(name) || createNoneProvider;
  const headers = parseHeaders(runtimeOverride.headers || process.env.PB_LLM_HEADERS);
  return factory({
    baseUrl: runtimeOverride.baseUrl || undefined,
    model: runtimeOverride.model || undefined,
    timeoutMs: runtimeOverride.timeoutMs || undefined,
    jsonMode: runtimeOverride.jsonMode || undefined,
    headers,
  });
}

export function llmEnabled() {
  if (customRunner) return true;
  return !!getProvider().enabled;
}

export function llmInfo() {
  if (customRunner) {
    return { provider: 'custom-runner', label: '테스트/커스텀 러너', model: 'custom', baseUrl: null, enabled: true, availableProviders: listProviders(), stats: { ...stats } };
  }
  const p = getProvider();
  return {
    provider: p.name,
    label: p.label,
    model: p.model,
    baseUrl: p.baseUrl,
    enabled: !!p.enabled,
    availableProviders: listProviders(),
    stats: { ...stats },
  };
}

export async function askJson({ schema, system, content, maxTokens = 4000, task = 'generic' }) {
  const t0 = Date.now();
  stats.calls += 1;
  stats.lastCallAt = new Date().toISOString();
  try {
    const out = customRunner
      ? await customRunner({ task, schema, system, content, maxTokens })
      : await getProvider().askJson({ task, schema, system, content, maxTokens });
    stats.successes += 1;
    stats.lastLatencyMs = Date.now() - t0;
    return out;
  } catch (e) {
    stats.failures += 1;
    stats.lastLatencyMs = Date.now() - t0;
    stats.lastError = e.message;
    throw e;
  }
}

export async function testLlmConnection() {
  if (customRunner) {
    const t0 = Date.now();
    await customRunner({ task: 'ping', schema: { type: 'object', properties: { ok: { type: 'boolean' } } }, system: 'ping', content: 'ping', maxTokens: 32 });
    return { ok: true, provider: 'custom-runner', model: 'custom', latencyMs: Date.now() - t0 };
  }
  const p = getProvider();
  if (!p.enabled) {
    return { ok: false, provider: p.name, model: p.model, latencyMs: 0, error: 'LLM이 비활성화되어 규칙 엔진 모드로 동작 중입니다' };
  }
  try {
    return await p.ping();
  } catch (e) {
    return { ok: false, provider: p.name, model: p.model, latencyMs: 0, error: e.message };
  }
}
