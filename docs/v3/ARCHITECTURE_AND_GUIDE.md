# PB Maker v3 전체 구조 및 작동 가이드

> **문서 목적**: 사내 현업 PB 정식 운영을 위해 업그레이드된 **PB Maker v3**의 아키텍처, 모듈 구조, 데이터 모델, 핵심 작동 원리, 권한 체계 및 운영/검증 방법을 정리한 기술·운영 기준 문서입니다.  
> **별도 매뉴얼**: 피드백이 실제로 제안을 개선하고 반영되는 화면별 이용 절차는 [FEEDBACK_IMPROVEMENT_MANUAL.md](FEEDBACK_IMPROVEMENT_MANUAL.md)를 참고하세요.  
> **내부망 반입 가이드**: 폐쇄망 배포·LiteLLM·SSO 전환 상세는 [DEPLOY_INTRANET.md](../../DEPLOY_INTRANET.md)를 참고하세요.

---

## 1. 시스템 개요 및 핵심 설계 원칙

PB Maker v3는 현업 PB들에게 실제 고객·시장 시나리오에 대한 AI PB 제안을 제시하고, **평가 → 비교·토론 → 합의·분석 → 리플레이 검증 → 정책 반영 → 학습 데이터 추출**까지 전 과정을 운영하는 **내부망(폐쇄망) 대응 무의존성 웹 플랫폼**입니다.

### 5대 설계 원칙
1. **폐쇄망 무의존성(Zero-dependency)**: Node.js `22.13 ~ 24.x` 내장 API(`node:http`, `node:sqlite`, `node:crypto`, `fetch`)만 사용합니다. `node_modules`와 외부 CDN 호출이 0개이며, 폰트(`Pretendard`, `Bithumb Gothic`, `Gowun Batang`)까지 로컬에 내장되어 있습니다.
2. **비교 가능성 (블라인드 1차 기준안)**: 동일 회사정책 버전(`company_version`)에서는 모든 PB에게 **완전히 동일한 1차 기준안(`baseline`)**이 제시됩니다. 개인 PB 취향은 1차 기준안을 흔들지 않고 *미리보기*와 *제출 후 수정 대화*에만 적용됩니다.
3. **재현 가능성 및 이력 불변성**: 평가마다 정책 버전, 기준안, 최종안, 수정 대화 전문을 스냅샷으로 저장합니다. 제출 후 수정(개정) 시에도 **최초 블라인드 원본**은 불변으로 보존하고 개정 이력(`feedback_revisions`)을 별도로 누적합니다. 정책 변경·롤백 역시 삭제 없이 새 버전으로 쌓입니다.
4. **2중 가이드라인과 결정론적 준법 가드레일**: **회사정책(전사 공통)** > **PB 취향(개인)** 계층을 유지하며, 투자성향 미진단 권유 금지·위험등급 초과 금지·비적격 사모 금지·금지자산(선물·옵션·암호화폐) 배제는 LLM 모드를 켜더라도 **결정론적 규칙 검증기**가 강제합니다.
5. **플러그형 외부 연동(LLM · 인증)**: 외부 개발(Claude / 로컬 로그인)과 내부망 운영(LiteLLM 게이트웨이 / 사내 SSO 헤더)을 코드 변경 없이 어댑터 설정만으로 전환할 수 있습니다.

---

## 2. 전체 시스템 아키텍처

```mermaid
flowchart TB
  subgraph Client["브라우저 클라이언트 (무빌드 Native ESM)"]
    V2UI["V3 업무 도구형 UI (/v3/)<br/>1920 · 1366 노트북 · 768 태블릿 · 390 모바일"]
    V1UI["구 V1 화면 (/v1/ 호환 유지)"]
  end

  subgraph Server["Node.js HTTP 서버 (server/app.js + server/v3.js)"]
    Auth["인증 어댑터 (server/auth/)<br/>local | sso-header + 3단계 RBAC"]
    Engine["제안 엔진 & 감지기<br/>engine.js + cases.js (18종+custom)"]
    Agent["자기개선 에이전트 (server/agent/)<br/>pb_learner · reflector · replay · memory · patch"]
    Ops["운영·거버넌스 모듈 (server/ops/)<br/>master · campaigns · discussions · notifications<br/>dashboard · datasets · settings · audit · backup"]
    LLM["플러그형 LLM 계층 (server/llm/)<br/>anthropic | litellm | none (규칙 폴백)"]
  end

  subgraph Storage["내부망 파일 기반 저장소 (PB_DATA_DIR / PB_BACKUP_DIR)"]
    DB["SQLite WAL 단일 파일<br/>pbmaker.db (19개 테이블)"]
    AuditFile["감사로그 JSONL<br/>audit.jsonl"]
    Backup["자동·수동 스냅샷<br/>VACUUM INTO .db + .json"]
    Exports["AI 학습·정책 산출물<br/>rulebook.json · sft/dpo/golden.jsonl"]
  end

  V2UI -->|REST JSON + Bearer/SSO| Auth
  V1UI -->|호환 API| Auth
  Auth --> Engine
  Auth --> Agent
  Auth --> Ops
  Engine --> LLM
  Agent --> LLM
  Ops --> LLM
  Engine --> DB
  Agent --> DB
  Ops --> DB
  Ops --> AuditFile
  Ops --> Backup
  Ops --> Exports
```

---

## 3. 디렉터리 및 모듈 구조

### 3-1. 백엔드 (`server/`)

| 경로 | 역할 | 핵심 기능 |
|---|---|---|
| `server/index.js` | 서버 진입점 | 포트/호스트 바인딩, 운영 모드 약한 코드 기동 차단, Graceful Shutdown |
| `server/app.js` | 핵심 라우터·HTTP 서버 | 71개 API 라우팅, 보안 헤더(CSP·XFO·nosniff), 2MB 요청 제한(HTTP 413), 정적 파일 제공(`/`, `/v3/`, `/v1/`) |
| `server/v3.js` | V3 업무 API | 보드, 안건 검토, 취향 미리보기, 임시저장, 제출, 개정(`amend`), 수정 대화(`revise` + Diff), 비교, 시황 규칙 |
| `server/db.js` | SQLite 스키마·마이그레이션 | 19개 테이블 자동 생성·컬럼 마이그레이션, `scrypt` 비밀번호 해시, 트랜잭션(`inTx`) |
| `server/cases.js` | 기준집 안건 제안 엔진 | 18개 도메인 감지기 + `custom` 자유형 감지기, 87개 기준값 판정, 충돌 해소(X01~X09), 12종 제안 형태 구성 |
| `server/engine.js` | 종합 점검·가드레일·대화 해석 | 위험등급·사모·금지자산 결정론적 검증, 키워드 기반 대화 수정 해석(`interpretFeedback`), 시장/고객 유형 분류 |
| `server/guidelines.js` | 2중 가이드라인 버전 관리 | 회사정책/PB 취향 버전 적재, 근거 평가 연결, 과거 시점 되돌리기(롤백) 및 항목 번호 비재사용 |
| `server/analysis.js` | 통계 분석·후보 도출 | 합의도 집계(`summarizeScenario`), 기준값/충돌/발동/구성/시점/처리방식/시장판단/개인성향 후보 도출 |
| `server/llm/` | 플러그형 LLM 계층 | `providers/anthropic.js`(Claude), `providers/litellm.js`(OpenAI 호환 + JSON 1회 복구), `providers/none.js`, `index.js`(레지스트리·Ping·통계) |
| `server/auth/` | 플러그형 인증·RBAC | `providers/local.js`(사번/이름+비번+초대모드+브루트포스 제한), `providers/sso_header.js`(사내 SSO 헤더), `index.js`(3단계 RBAC) |
| `server/agent/` | 자기개선 에이전트 | `pb_learner.js`(PB 자동 학습·철회 억제), `reflector.js`(시황규칙·비정형 반성 후보 합성), `replay.js`(섀도우 리플레이·회귀 경고·성과지표), `memory.js`(교정 기억), `patch.js`(구조화 패치 적용·준법 검증) |
| `server/ops/` | 정식 운영 모듈 8종 | `master.js`(전체 마스터 CRUD), `campaigns.js`(평가 캠페인), `discussions.js`(토론·익명·합의), `notifications.js`(인앱 알림), `dashboard.js`(운영 대시보드), `datasets.js`(룰북·SFT·DPO·골든셋), `settings.js`, `audit.js`, `backup.js` |

### 3-2. 프론트엔드 (`public/v3/`)

| 경로 | 역할 |
|---|---|
| `public/v3/index.html` | V3 진입점 (로컬 폰트 preload, `<script type="module" src="app.js">`) |
| `public/v3/app.js` | 해시 라우터(`#/board`, `#/review/:id`, `#/compare`, `#/guidelines`, `#/history`, `#/data/:tab`, `#/archive`) 및 전역 이벤트 디스패처 |
| `public/v3/js/core.js` | HTML 템플릿 엔진(자동 XSS 이스케이프 + 게임 용어 업무어 치환 `T()`), 상태 저장소 `S`, API 클라이언트, 공통 헤더·알림함 모달 |
| `public/v3/js/login.js` | 이름/사번 로그인, 입장·정책·관리자 코드, 사전등록 모드 안내 |
| `public/v3/js/board.js` | 2열 보드(미평가/평가 완료), 검색·대분류·정렬·캠페인 필터, PB 현장 사례 제보 모달, 보관함 매트릭스 |
| `public/v3/js/review.js` | 고객 상황 + AI 제안서(근거 배지·수정 Diff·취향 미리보기·자동학습 Undo 배너) + 접히는 평가서/개정/재평가/수정 대화 패널 |
| `public/v3/js/compare.js` | PB 의견 비교 요약·표, 안건 상세 분포, 익명 모드, 토론 스레드(댓글·답글·공감), AI 쟁점 요약, 최종 합의 확정 |
| `public/v3/js/guidelines.js` | 자기개선 현황, 후보 검토(리플레이 Diff·회귀 사유 강제·2인 승인), 회사정책/PB 취향 편집, 변경 이력·근거 보기·롤백 모달 |
| `public/v3/js/admin.js` | 관리자 8개 운영 탭 (`데이터·시나리오`, `운영 대시보드`, `안건·마스터`, `캠페인`, `계정·권한`, `운영 설정·LLM`, `백업·복구`, `감사로그`) |
| `public/v3/v3.css` | 디자인 토큰, WCAG 접근성 포커스/대비, 4단계 반응형 브레이크포인트 (`1920`, `1520` 노트북 탭, `1200/900` 태블릿, `640` 모바일) |

---

## 4. 데이터 모델 및 파일 저장 구조

SQLite WAL 단일 파일(`pbmaker.db`)에 아래 19개 테이블이 저장되며, 파일 기반 DB 운영 시 `audit.jsonl`과 `backups/` 스냅샷이 함께 관리됩니다.

| 그룹 | 테이블 | 주요 역할 |
|---|---|---|
| **계정·인증** | `pbs`, `tokens` | 사용자(이름·사번 `login_id`·지점·3단계 `role`·활성 여부), 30일 만료 Bearer 토큰 |
| **평가·이력** | `sessions`, `messages`, `drafts`, `feedback`, `feedback_revisions`, `market_rules` | 세션별 기준안/최종안 스냅샷, 수정 대화 전문, 자동 임시저장, 최초 블라인드 원본(`initial_action`/`initial_snapshot`) + 개정 이력, 시황별 상품 체크 규칙 |
| **정책·에이전트** | `guideline_versions`, `candidates`, `case_baselines`, `baselines`, `agent_memories`, `agent_runs`, `suppressed_lessons` | 회사정책·PB 취향 버전 이력, 분석 후보(리플레이 영향도·2인 승인 상태 포함), 기준안 캐시, 교정 기억, 실행 로그, PB 철회 재학습 억제 |
| **협업·운영** | `scenario_assets`, `campaigns`, `case_proposals`, `discussions`, `discussion_likes`, `case_consensus`, `notifications`, `system_settings`, `audit_logs` | 5종 마스터 DB 오버라이드, 평가 캠페인, 현장 사례 제보, 토론/공감/합의안, 인앱 알림, 운영 설정, 감사로그 |

---

## 5. 핵심 작동 방식

### 5-1. 제안서 생성 파이프라인

```mermaid
flowchart LR
  Input["안건 + 시장/고객 + 기준값 87개"] --> Det["감지기 18종 / custom"]
  Det --> Conflict["충돌 해소 (X01~X09)"]
  Conflict --> Rules["승인된 회사정책 규칙 적용<br/>(기준값·활동유형·구성제외·시황규칙·패치)"]
  Rules --> Guard["결정론적 준법 가드레일<br/>(미진단·위험등급·사모·금지자산 차단)"]
  Guard --> LLMCheck{"LLM 활성화?"}
  LLMCheck -->|Yes| Polish["LLM 문장 정제 + 교정 기억 반영<br/>(실패 시 규칙안 자동 폴백)"]
  LLMCheck -->|No| Out["최종 제안서 + 근거 배지(citations)"]
  Polish --> Out
```

- **1차 기준안 캐시 (`case_baselines`)**: `(case_id, company_version)` 단위로 1회만 생성해 저장합니다. 회사정책이 새 버전으로 올라가거나 마스터 데이터가 수정되면 캐시가 무효화되어 다음 안건부터 즉시 새 기준안이 반영됩니다.
- **내 PB 취향 미리보기 (`POST /api/v3/review/preview`)**: 기준안과 세션을 변경하지 않고, 현재 로그인한 PB의 승인/자동반영 개인 규칙 + 개인 교정 기억을 얹은 참고 제안서를 실시간 시뮬레이션합니다.

### 5-2. 3단계 권한(RBAC) 매트릭스

| 기능 영역 | 일반 PB (`pb`) | 정책관리자 (`policy`) | 시스템관리자 (`admin`) |
|---|:---:|:---:|:---:|
| 안건 평가 · 임시저장 · 개정 · 재평가 · 제안서 고치기 | O | O | O |
| PB 현장 사례 제보 · 인앱 알림함 · 본인 취향 편집/롤백 | O | O | O |
| 완료 안건 의견 비교 · 토론 · 답글 · 공감 | 본인 완료 안건만 | 전체 안건 (실명) | 전체 안건 (실명) |
| AI 쟁점 요약 · 최종 합의 확정 · 피드백 분석 · 리플레이 검토 | — | O | O |
| 회사정책 후보 승인/반려(2인 승인 참여) · 회사정책 편집/롤백 | — | O | O |
| 마스터 CRUD(안건/상품/기준값/시나리오) · 제보 게시 · 캠페인 | — | O | O |
| 운영 대시보드 · CSV/JSON 및 AI 학습데이터 4종 내보내기 | — | O | O |
| 계정 사전등록/역할/비활성화/비번 초기화 | — | — | O |
| 운영 설정(2인승인·익명·초대·LLM) · LLM Ping · 백업/복구 · 감사로그 | — | — | O |

### 5-3. LLM 및 인증 어댑터 전환 구조
- **외부 개발 단계**: `ANTHROPIC_API_KEY` 설정 시 `anthropic` 프로바이더(Claude) 자동 활성, 미설정 시 `none`(규칙 엔진) 안전 동작.
- **내부망 반입 후**: `PB_LLM_PROVIDER=litellm`, `PB_LLM_BASE_URL=http://<사내LiteLLM>/v1`, `PB_LLM_API_KEY`, `PB_LLM_MODEL`만 지정하면 코드 수정 없이 사내 게이트웨이로 전환됩니다. JSON 형식 깨짐 시 어댑터가 **1회 자동 복구**를 수행하며, 호출 장애 시 규칙 엔진으로 즉시 폴백합니다.
- **사내 SSO 전환**: `PB_AUTH_PROVIDER=sso-header`와 `PB_SSO_SECRET`을 설정하면 리버스 프록시가 주입한 사번·이름·지점·역할 헤더로 자동 로그인 및 계정이 프로비저닝됩니다.

---

## 6. 실행 · 테스트 · 검증 방법

### 실행 명령
```powershell
cd "c:\Users\prono\.Project\PB Maker v3"

# 1) 데모 데이터(평가 51건)로 바로 체험 (관리자 코드: demo)
npm run demo

# 2) 실제 운영 모드로 실행 (기본 주소 http://127.0.0.1:4173)
npm start
```

### 자동 검증 스위트 (QA 128/128 통과 기준)
```powershell
# 단위 · API · 에이전트 · 플랫폼 통합 테스트 (65건)
npm test

# 헤드리스 Chrome 79개 항목(데스크톱 1920 · WCAG 접근성 · /v1/ 호환) 자동 검사
npm run inspect:v3 -- check

# 멀티 뷰포트(노트북 1366 · 태블릿 768 · 모바일 390) 및 관리자 8개 탭 무오류 검사
npm run inspect:responsive
```

> 전체 QA 체크리스트 및 검증 증빙은 [docs/v3/qa-checklist.md](qa-checklist.md)와 [docs/v3/qa-report.md](qa-report.md)에서 확인할 수 있습니다.
