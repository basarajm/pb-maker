# PB Maker v3 QA 검증 실행 보고서

- **검증 일시**: 2026-12-01 (KST, 1차 전수 점검 → 2차 수정 검증 → 3차 최종 회귀 검증 완료)
- **대상 워크스페이스**: [PB Maker v3](file:///c:/Users/prono/.Project/PB%20Maker%20v2)
- **검증 환경**: Windows · Node.js `v22+` · SQLite (`node:sqlite`, WAL 모드) · Headless Chrome (CDP) · `:4173` 데모 서버 무간섭(임시 DB 및 에페메랄 포트 `:0` 사용)
- **관련 문서**: [qa-checklist.md](file:///c:/Users/prono/.Project/PB%20Maker%20v2/docs/v3/qa-checklist.md) · [round-qa.md](file:///c:/Users/prono/.Project/PB%20Maker%20v2/docs/v3/inspection/round-qa.md) · [round-qa2.md](file:///c:/Users/prono/.Project/PB%20Maker%20v2/docs/v3/inspection/round-qa2.md) · [round-qa3.md](file:///c:/Users/prono/.Project/PB%20Maker%20v2/docs/v3/inspection/round-qa3.md)

---

## 1. 총괄 결과 요약 (3차 최종 검증 기준)

| 구분 | 1차 검증 | 2차 검증 | 3차 검증(최종) | 최종 비율 | 비고 |
|---|---:|---:|---:|---:|---|
| **PASS (`[x]`)** | 124 | 127 | **128** | **100.0%** | 전 항목 정상 통과 확인 |
| **FAIL (`[!]`)** | 4 | 1 | **0** | 0.0% | 초기 발견 결함 4건 전부 수정·검증 완료 |
| **N/A (`[-]`)** | 0 | 0 | **0** | 0.0% | 전 항목 실측 실행 |
| **합계** | 128 | 128 | **128** | 100.0% | 14개 영역 128개 행 전수 실행 완료 (원문 헤더 표기 118건은 산술 오기 정정) |

> [!NOTE]
> **전체 128 / 128 PASS 달성**: 1차 전수 점검에서 발견된 4건의 실제 결함(`QA-08-07`, `QA-10-06`, `QA-12-03`, `QA-14-03`)이 모두 수정되었으며, 최종 4종 자동화 스위트 전수 재실행에서 실패 0건으로 통과했습니다.

---

## 2. 실행된 검증 스위트 및 명령 결과 (3차 최종 검증)

| 스위트 | 실행 명령 | 1차 결과 | 2차 결과 | 3차 결과(최종) | 커버 범위 |
|---|---|---|---|---|---|
| **1. 단위·API·에이전트·플랫폼 테스트** | `npm test` (`engine.test.js`, `api.test.js`, `v2.test.js`, `agent.test.js`, `platform.test.js`) | 64 / 64 PASS | 65 / 65 PASS | **65 / 65 PASS** (9.45s) | 엔진 불변식, API/V2/RBAC/캠페인/토론/백업/데이터셋/동시성 30명 + 회귀 테스트 |
| **2. V3 79점 Chrome 데스크톱·접근성 검사** | `npm run inspect:v3 -- qa3` | 79 / 79 PASS | 79 / 79 PASS | **79 / 79 PASS (100%)** | 데스크톱 1920×1080 전 화면 DOM·폰트·WCAG 대비·ARIA·키보드·V1 호환 ([round-qa3.md](file:///c:/Users/prono/.Project/PB%20Maker%20v2/docs/v3/inspection/round-qa3.md)) |
| **3. 멀티 뷰포트 · 관리자 8탭 검사** | `npm run inspect:responsive` | 6 / 6 PASS | 6 / 6 PASS | **6 / 6 PASS** | 노트북 `1366×768` 문서 탭, 태블릿 보드, 모바일 보드·검토, 관리자 8탭·알림함 모달(콘솔 오류 0건) |
| **4. QA 갭 전수 검증 스크립트** | `node "...\scratch\qa-gap-verify.mjs"` | 64 / 68 PASS | 67 / 68 PASS | **68 / 68 PASS (0 FAIL)** | CLI 기동 가드, SSO 헤더, 브루트포스(IP 30회), RBAC 매트릭스, 413/400 방어, LLM 폴백, 태블릿 비교, UI 개정/Diff/미리보기/자동학습 Undo/알림함 등 68개 갭 케이스 |

> 참고: Windows 샌드박스의 루프백(`127.0.0.1`) `EACCES` 제약으로 인해 HTTP/Chrome 기반 테스트는 비샌드박스 모드에서 실행했으며, 기존 기동 중인 `:4173` 데모 서버(`GET http://127.0.0.1:4173/healthz` -> `200 {"ok":true,"llm":"none","auth":"local"}`)와 `data/demo.db`(읽기 전용 확인, `feedback` 51건)는 건드리지 않았습니다.

---

## 3. 영역별 점검 집계 (14개 영역 · 128건)

| 영역 | 전체 | PASS | FAIL | N/A | 비고 |
|---|---:|---:|---:|---:|---|
| 1. 서버 기동 · 정적 제공 · 보안 헤더 · `/v1/` 호환 | 7 | 7 | 0 | 0 | `QA-01-01`~`QA-01-07` 전원 통과 |
| 2. 인증 어댑터 · 로그인 · 3단계 RBAC · 계정 관리 | 14 | 14 | 0 | 0 | `QA-02-01`~`QA-02-14` 전원 통과 |
| 3. 화면 1: 평가할 안건 보드 · 필터 · 정렬 · 보관함 | 10 | 10 | 0 | 0 | `QA-03-01`~`QA-03-10` 전원 통과 |
| 4. 화면 2: 안건 검토 · 제안서 · 임시저장 · 평가 제출 | 14 | 14 | 0 | 0 | `QA-04-01`~`QA-04-14` 전원 통과 |
| 5. 이력 보존형 평가 수정(개정) · 정책 변경 재평가 | 6 | 6 | 0 | 0 | `QA-05-01`~`QA-05-06` 전원 통과 |
| 6. AI와 제안서 고치기 · 준법 가드레일 · 수정 Diff | 8 | 8 | 0 | 0 | `QA-06-01`~`QA-06-08` 전원 통과 |
| 7. PB 의견 비교 · 토론 스레드 · 익명 모드 · 합의 확정 | 11 | 11 | 0 | 0 | `QA-07-01`~`QA-07-11` 전원 통과 |
| 8. 제안 기준 · 자기개선 에이전트 · 2인 승인 · 변경 이력 · 롤백 | 13 | 13 | 0 | 0 | `QA-08-07` 수정 후 최종 PASS |
| 9. 마스터 DB CRUD · PB 현장 사례 제보 · 평가 캠페인 · 인앱 알림함 | 11 | 11 | 0 | 0 | `QA-09-01`~`QA-09-11` 전원 통과 |
| 10. LLM 프로바이더 모듈화 · 내부망 LiteLLM 전환 · 폴백 | 6 | 6 | 0 | 0 | `QA-10-06` 수정 후 최종 PASS |
| 11. 파일 백업·복구 · 감사로그 · 운영 대시보드 · AI 데이터셋 | 10 | 10 | 0 | 0 | `QA-11-01`~`QA-11-10` 전원 통과 |
| 12. 반응형 레이아웃 · 멀티 뷰포트 · 웹 접근성(WCAG) | 8 | 8 | 0 | 0 | `QA-12-03` 수정 후 최종 PASS |
| 13. 제안 엔진 · 기준집 42안건 · 감지기 18종 도메인 무결성 | 6 | 6 | 0 | 0 | `QA-13-01`~`QA-13-06` 전원 통과 |
| 14. 데모 시드 · 동시성 · 운영 회복탄력성 | 4 | 4 | 0 | 0 | `QA-14-03` 수정 후 최종 PASS |

---

## 4. 결함 발견·수정·검증 감사 이력 (4건 전원 해결)

| ID | 심각도 | 발견 내용(1차) | 수정 내역 및 대상 파일 | 최종 검증 결과 |
|---|---|---|---|---|
| `QA-10-06` | High | `summarizeDiscussion()`이 LLM 오류 시 `catch`에서 자기 자신을 재귀 호출하여 무한 비동기 루프 발생(3초간 14,564회 반복) | [server/llm.js](file:///c:/Users/prono/.Project/PB%20Maker%20v2/server/llm.js)에서 `ruleSummarizeDiscussion()` 추출로 재귀 제거 및 [test/platform.test.js](file:///c:/Users/prono/.Project/PB%20Maker%20v2/test/platform.test.js) 회귀 테스트 추가 | **PASS** (`npm test` 65/65, `qa-gap-verify` 3종 폴백 모두 통과) |
| `QA-08-07` | Medium | `pb_learner.js`가 `id`를 반환하나 `review.js`가 `item.itemId`를 참조해 `.auto-learn-banner`의 `철회(Undo)` 버튼이 미렌더링 | [public/v3/js/review.js](file:///c:/Users/prono/.Project/PB%20Maker%20v2/public/v3/js/review.js)에서 `item.itemId \|\| item.id` 참조로 수정 | **PASS** (`qa-gap-verify` Chrome UI에서 `철회(Undo)` 버튼 노출 및 클릭 제거 확인) |
| `QA-12-03` | Medium | 태블릿(`768×1024`) `#/compare`에서 `.ctbl` `min-width: 820px` 및 `position: static` `.tbl-wrap` 내부 `SPAN.sr-only`로 인해 `scrollWidth=813 > 768` 가로 넘침 발생 | [public/v3/v3.css](file:///c:/Users/prono/.Project/PB%20Maker%20v2/public/v3/v3.css)에 `.card { min-width: 0; max-width: 100%; }` 및 `.tbl-wrap { position: relative; max-width: 100%; }` 적용 | **PASS** (`qa-gap-verify` Chrome `768×1024` 보드·검토·비교 모두 넘침 없음, `inspect:responsive` 6/6) |
| `QA-14-03` | Medium | 2MB 초과 본문 시 `readBody(req)`의 즉시 `req.destroy()` 호출로 클라이언트가 HTTP `413` 대신 `ECONNRESET` 수신 | [server/app.js](file:///c:/Users/prono/.Project/PB%20Maker%20v2/server/app.js)에서 초과 청크 무시 후 정상 HTTP `413` JSON 응답 반환 및 회귀 테스트 추가 | **PASS** (`npm test` 65/65, `qa-gap-verify` >2MB `413`, 깨진 JSON `400`, `/healthz 200`) |

---

## 5. 기타 참고 관찰 사항

- **`QA-02-14` (`sso_header.js`)**: `x-sso-user-name` 헤더는 `decodeURIComponent(rawName)`을 수행하나 `x-sso-user-branch` 헤더는 URL 디코딩 없이 원문을 사용합니다([server/auth/providers/sso_header.js](file:///c:/Users/prono/.Project/PB%20Maker%20v2/server/auth/providers/sso_header.js#L22-L23)). HTTP 헤더 표준상 ASCII 값은 정상 동작하며, 리버스 프록시가 한글 지점명을 URL 인코딩해 전달할 경우 디코딩 처리 추가를 선택적으로 검토할 수 있습니다.
- **`QA-04-13` (`.cite-bar`)**: `review.js:237`은 `cites.length || lessons.length`가 참일 때 `.cite-bar`를 렌더링하므로 인용 규칙이 있는 안건(`A05-1` 등)에서 정상 표시됩니다.
- **`QA-01-04` (`admin.js` placeholder)**: `public/v3/js/admin.js:460`의 `placeholder="예: http://litellm.internal:4000"` 문자열 외 모든 V3 HTML/CSS/JS·폰트에 외부 `http(s)://` 자원 참조가 없음을 확인했습니다.
