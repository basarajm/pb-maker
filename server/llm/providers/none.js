// 규칙 엔진 전용 오프라인 프로바이더 (LLM 미연동/장애 시 안전 폴백)

export function createNoneProvider() {
  return {
    name: 'none',
    label: '규칙 엔진 (오프라인)',
    model: null,
    baseUrl: null,
    enabled: false,
    async askJson() {
      throw new Error('LLM이 비활성화되어 규칙 엔진 모드로 동작 중입니다');
    },
    async ping() {
      return { ok: true, latencyMs: 0, model: null, provider: 'none', note: '규칙 엔진 전용 모드' };
    },
  };
}
