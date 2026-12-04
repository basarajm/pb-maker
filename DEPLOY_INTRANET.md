# PB Maker v3 내부망(폐쇄망) 배포 및 연동 가이드

PB Maker v3는 **인터넷이 단절된 사내 내부망 환경**에서 별도의 외부 호스팅이나 외부 DB 서버 없이 즉시 운영할 수 있도록 설계된 **무의존성(Zero-dependency) Node.js** 플랫폼입니다.

---

## 1. 폐쇄망 반입 사전 체크리스트

- **필수 런타임**: Node.js `22.13` 이상 `24.x` 이하 (내장 `node:sqlite`, `fetch`, `node:crypto` 사용)
- **외부 npm 패키지**: **0개** (`npm install` 없이 소스 폴더만 복사해 바로 실행 가능)
- **외부 CDN/폰트 호출**: **없음** (`PretendardVariable.woff2`, `BithumbGothic-logo.woff2`, `Gowun Batang` 모두 로컬 `public/`에 내장)
- **구 화면 호환**: 기본 진입 경로(`/`)는 업무 도구형 UI(`/v3/`)로 연결되며, 기존 화면도 `/v1/`에서 그대로 유지됩니다.

---

## 2. 파일 기반 데이터 저장 및 백업 구성

SQLite 단일 파일(WAL 모드)과 JSON 스냅샷·감사로그 파일이 분리 저장됩니다.

| 환경 변수 | 기본값 | 설명 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `4173` | 내부 웹서버 바인딩 주소 (`NODE_ENV=production`이면 `0.0.0.0`) |
| `PB_DATA_DIR` | `./data` | 데이터 루트 디렉토리 (`pbmaker.db`, `audit.jsonl` 저장) |
| `PB_DB` | `${PB_DATA_DIR}/pbmaker.db` | SQLite DB 파일 경로 (로컬 SSD/디스크 권장) |
| `PB_BACKUP_DIR` | `${PB_DATA_DIR}/backups` | 자동/수동 백업 저장 경로 (사내 NAS/공유 스토리지 마운트 가능) |
| `ADMIN_CODE` | `pbmaker-admin` | 시스템관리자 입장 코드 (내부망 공개 시 8자 이상 필수) |
| `POLICY_CODE` | 없음 | 정책관리자(기획·준법) 입장 코드 (선택) |
| `ACCESS_CODE` | 없음 | 공통 입장 코드 (로컬 인증 + 외부/사내 공개 시 8자 이상 필수) |

> **스토리지 권장 구성**: SQLite 파일(`PB_DB`)은 파일 잠금 안정성을 위해 웹서버 **로컬 디스크**에 두고, `PB_BACKUP_DIR`만 사내 백업 스토리지/NAS 경로로 지정하세요. 회사정책 승인·롤백 시 `VACUUM INTO` 기반의 일관성 있는 `.db` 파일과 사람이 열람 가능한 `.json` 스냅샷이 자동 생성됩니다.

### 기동 예시 (Linux / Windows PowerShell)

```bash
NODE_ENV=production \
HOST=0.0.0.0 \
PORT=4173 \
PB_DATA_DIR=/var/lib/pbmaker \
PB_BACKUP_DIR=/mnt/nas/pbmaker-backups \
ADMIN_CODE="change-me-strong-admin-code" \
POLICY_CODE="change-me-policy-code" \
ACCESS_CODE="change-me-access-code" \
node server/index.js
```

상태 확인(헬스체크): `GET /healthz` → `{"ok":true,"llm":"...","auth":"..."}`

---

## 3. LLM 프로바이더 전환 (외부 개발 Claude → 내부망 LiteLLM)

LLM 호출 계층은 `server/llm/` 프로바이더 어댑터로 완전히 모듈화되어 있습니다.

### 3-1. 외부 개발 단계 (Anthropic Claude)

```bash
PB_LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
PB_MODEL=claude-opus-5-5
```

### 3-2. 내부망 반입 후 전환 (사내 LiteLLM 게이트웨이)

코드 수정 없이 환경변수(또는 시스템관리자 → **데이터 관리 → 운영 설정·LLM**)만 변경합니다.

```bash
PB_LLM_PROVIDER=litellm
PB_LLM_BASE_URL=http://litellm.internal.corp:4000/v1
PB_LLM_API_KEY=sk-internal-litellm-key
PB_LLM_MODEL=internal-qwen-72b
PB_LLM_JSON_MODE=json_object      # 선택: json_object | json_schema | prompt
PB_LLM_TIMEOUT_MS=45000
# 사내 게이트웨이 추가 헤더가 필요할 경우 JSON 문자열로 전달
PB_LLM_HEADERS='{"x-app-id":"pb-maker"}'
# 사내 사설 CA 인증서를 쓰는 HTTPS 게이트웨이일 경우 Node 표준 옵션 사용
NODE_EXTRA_CA_CERTS=/etc/ssl/certs/corp-root-ca.pem
```

- LiteLLM 응답이 JSON 형식에서 벗어나면 어댑터가 **1회 자동 복구 요청**을 수행하고, 장애/타임아웃 시에는 **규칙 엔진으로 안전 폴백**되어 업무가 중단되지 않습니다.
- 설정 후 **데이터 관리 → 운영 설정·LLM → LLM 연결 테스트 (Ping)** 버튼으로 즉시 연결과 응답 지연을 확인할 수 있습니다.

### 3-3. 사내 전용 커스텀 LLM 어댑터 추가

LiteLLM 외 독자 프로토콜이 필요하다면 `server/llm/providers/`에 어댑터 파일 1개를 추가하고 `registerProvider('my-corp', factory)`로 등록하면 됩니다. 구현할 메서드는 `askJson({ schema, system, content, maxTokens })`와 `ping()` 두 가지뿐입니다.

---

## 4. 사내 인증(SSO) 및 3단계 RBAC 연동

인증 계층은 `server/auth/` 어댑터로 분리되어 있습니다.

### 4-1. 3단계 권한(RBAC)

- **일반 PB (`pb`)**: 안건 평가·개정·재평가, 현장 사례 제보, 완료 안건 의견 비교·토론, 개인 취향 관리
- **정책관리자 (`policy`)**: 전체 의견 비교·토론 중재·AI 쟁점 요약·합의 확정, 마스터 CRUD, 평가 캠페인, 제안 기준 분석·승인·롤백, 운영 대시보드, AI 데이터셋 내보내기
- **시스템관리자 (`admin`)**: 정책관리자 권한 전체 + 계정 사전등록/역할/비활성화/비번초기화, 운영 설정(2인 승인·익명 모드·초대 모드·LLM), 파일 백업/복구, 감사로그

### 4-2. 내부망 SSO 헤더 인증 전환 (`sso-header`)

사내 리버스 프록시(Nginx/APISIX/사내 SSO 게이트웨이)가 인증된 사용자 헤더를 주입하는 환경에서는 아래 환경변수로 전환합니다.

```bash
PB_AUTH_PROVIDER=sso-header
PB_SSO_SECRET=shared-proxy-secret-between-gateway-and-pbmaker
PB_SSO_HEADER_ID=x-sso-user-id
PB_SSO_HEADER_NAME=x-sso-user-name
PB_SSO_HEADER_BRANCH=x-sso-user-branch
PB_SSO_HEADER_ROLE=x-sso-user-role
```

---

## 5. AI 학습 · 정책 산출물 활용 가이드

**데이터 관리 → 데이터·시나리오 → AI 학습 · 정책 데이터셋 패키지 내보내기**에서 4종 표준 파일을 내려받을 수 있습니다.

1. `pb-rulebook-vX.Y.json`: 승인된 회사정책 항목, 확정 기준값, 승인된 시황 규칙, 최종 합의안, 공용 교정 메모리를 담은 전사 정책 룰북
2. `pb-sft-dataset.jsonl`: 고객·시장 상황 프롬프트와 PB 수정/승인 최종 제안서를 Chat Messages 포맷으로 정리한 지도 미세조정(SFT) 데이터셋
3. `pb-dpo-pairs.jsonl`: 1차 기준안(`rejected`) 대비 PB 수정안/선호안(`chosen`) 쌍으로 구성한 선호 정렬(DPO/RLHF) 데이터셋
4. `pb-golden-eval.jsonl`: 합의 확정 또는 높은 일치도(70%+)를 달성한 안건으로 구성한 AI PB 회귀 평가용 골든 벤치마크셋
