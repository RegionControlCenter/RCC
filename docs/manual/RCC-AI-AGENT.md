# RCC AI 에이전트 (OpenClaw, 사용자별 격리)

> 대상: CC1 (k3s, arm64). 레거시 OAA(`/manage/oaa`, `/api/oaa/*`,
> `opensphere-console-oaa-gateway`, `oaa-governed-adapter`)를 대체합니다.
> OpenClaw 기준 버전: **2026.10.2**. 정확한 승인 이미지·실행 버전·공식 최신은 `/agent/version`에서 구분합니다.

## 1. 요약

| 항목 | 결정 |
|---|---|
| 격리 | **사용자마다 별도 OpenClaw 게이트웨이**(Deployment + Service + ConfigMap + Secret)를 백엔드가 필요할 때 생성하고, 유휴 시 0으로 축소합니다. |
| LLM | 외부 API. 관리자가 **AI 에이전트 → LLM · API 키**(`/agent/llm`)에서 공급자·Base URL(https 허용 목록)·모델·API 키를 나중에 설정/교체합니다. 키가 없으면 모든 것이 배포되며 `LLM 키 미설정` 상태를 보여 줍니다. |
| 쓰기 | **승인형 Kubernetes 제어 요청**이 가능합니다. 제안은 기존 Gitea 변경 통제(권한 있는 사용자의 명시적 승인, 기존 reconciler)로 PR이 됩니다. 직접 k8s 쓰기, 노드 에이전트 작업, exec/셸/브라우저/웹/cron 도구는 없습니다. |
| 저장 | 대화, 메시지, 도구 호출 근거, 제안, 사용량, 감사, 사용자 설정은 Supabase(`console.agent_*`, RLS)에 저장합니다. 보관 기간은 사용자별로 설정하며 관리자 기본값과 최대값을 따릅니다. 매시간 예약 정리가 실행됩니다. |
| 권한 | `console.agent.use`(대화), `console.agent.admin`(설정, AAL2), `console.agent.approve`(제안 승인, AAL2, 본인 승인 가능) |

## 2. 아키텍처

```
Browser ──(Supabase JWT, AAL)──▶ nginx /api/agent/* ──▶ Console Backend (polyon-rcc)
                                                          │  verifyAuthed + console.agent.*
                                                          │  per-user runtime controller (agent ns only)
                                                          ▼
                                 polyon-rcc-agent ns:  oc-<hash(user)>  (OpenClaw gateway, 1 user)
                                                          │  POST /v1/responses (SSE)
                                                          │  trusted-proxy: x-rcc-user=<sub>, allowUsers=[sub]
                                                          ▼
                                                     rcc-ops-mcp (Streamable HTTP, per-user bearer)
                                                          │ read-only GET → kube-apiserver
                                                          │ evidence / propose_change → backend /internal/agent/* (HMAC)
                                                          ▼
                                 Console Backend ── governedChange(consumer rcc-agent-network / rcc-agent-workload / rcc-agent-k8s) ──▶ Gitea PR
```

### 2.1 사용자별 격리 설계

* **런타임 단위:** 사용자 `sub`(Supabase UUID)마다 `oc-<sha256("rcc-agent-user:v1:"+sub)[:20]>` 이름으로 Deployment, Service, ConfigMap(`openclaw.json`, `AGENTS.md`), Secret(`-mcp`)을 하나씩 둡니다. 백엔드가 server-side apply로 첫 대화 때 생성합니다.
* **신원:** 게이트웨이는 `gateway.auth.mode = trusted-proxy`로 동작합니다. `trustedProxies`는 파드 CIDR이고, `trustedProxy.allowUsers = [그 사용자 sub]`, `requiredHeaders = [x-rcc-proxy, x-forwarded-proto]`, `allowLoopback=false`입니다. 사용자 경로에는 공유 관리자 토큰이 없습니다. OpenClaw는 trusted-proxy와 토큰을 함께 쓸 수 없습니다. 백엔드는 `x-openclaw-scopes: operator.write`로 범위를 좁혀 OpenResponses(`/v1/responses`)만 호출합니다.
* **네트워크:** 게이트웨이 ingress는 백엔드 파드에서 18789 포트로 들어오는 것만 허용합니다. 따라서 다른 사용자의 게이트웨이나 MCP는 다른 게이트웨이에 접근할 수 없습니다.
* **도구 자격:** MCP bearer는 `v1.<hash>.<HMAC(master, hash)>`입니다. MCP는 이 hash로 사용자를 귀속시키고, 백엔드는 그 hash 사용자의 **진행 중인 턴**이 없으면 근거/제안을 거부합니다(409). 그래서 대화 밖에서는 도구를 쓸 수 없습니다.
* **상태:** 게이트웨이 상태는 `emptyDir`입니다. PVC를 쓰지 않는 근거는 세 가지입니다. ① 대화의 기록 시스템은 Supabase이고, ② 0으로 축소하면 게이트웨이 메모리와 세션이 사라지므로 Supabase 보관 정책을 우회하는 사본이 남지 않으며, ③ CC1 스토리지를 사용자 수만큼 늘리지 않아도 됩니다. 대화를 이어 갈 때는 백엔드가 Supabase의 최근 20개 메시지를 입력으로 다시 보냅니다.
* **Supabase RLS:** 모든 `agent_*` 테이블에서 `authenticated`는 `user_id = auth.uid()`인 행만 SELECT할 수 있습니다. 쓰기는 백엔드 역할만 할 수 있습니다. 관리자 API(`scope=all`)는 세션 **메타데이터만** 반환하며 제목과 내용은 반환하지 않습니다.
* **축소:** 백엔드의 idle reaper(60초 주기)가 `idle_minutes`(기본 30분) 동안 활동이 없는 런타임을 `replicas=0`으로 줄입니다. 다음 대화에서 다시 시작합니다(최대 120초 대기).

### 2.2 OpenClaw 잠금 설정 (백엔드가 생성, 사용자가 변경 불가)

* `tools.allow = ["rccops__cluster_summary", …, "rccops__propose_change"]`. 관리자가 끈 도구는 목록에서 빠집니다. `tools.profile`은 **두지 않습니다**. profile은 별도 필터 계층이어서 `minimal`로 두면 MCP 도구가 사라집니다.
* `tools.deny`에는 `group:runtime|fs|web|ui|automation|messaging|nodes|agents|media|memory|sessions`와 exec/process/browser/web_*/cron/gateway/apply_patch/write/edit 등이 들어갑니다. deny가 allow보다 우선합니다.
* `tools.elevated.enabled=false`, `tools.sessions.visibility=self`, `tools.agentToAgent.enabled=false`, `subagents.tools.deny=["*"]`
* `gateway.controlUi/uploads/cliAgents/terminal` 끔, `http.endpoints.chatCompletions` 끔, `responses`는 켜되 URL 입력 금지, `gateway.tools.deny=["*"]`(/tools/invoke)
* `update.auto.enabled=false`, `update.checkOnStart=false`, `cron.enabled=false`, `browser.enabled=false`, `reload.mode=off`, 채널 설정 없음
* `mcp.servers.rccops`: `Authorization: Bearer ${RCC_MCP_TOKEN}`(SecretRef)
* `models.providers.rcc.apiKey`: env SecretRef `RCC_LLM_API_KEY`(Secret `polyon-agent-llm`의 `api-key`)
* 게이트웨이 파드: SA `polyon-agent-runtime`, `automountServiceAccountToken: false`, restricted securityContext, 다이제스트로 고정한 이미지. 초기화 컨테이너가 ConfigMap을 매번 덮어써서 게이트웨이 안에서 설정을 바꾸지 못하게 합니다.
* 홈 디렉터리(`/home/node`)는 emptyDir 하나(768Mi)입니다. emptyDir 루트는 `root:node 2777`로 만들어지고 uid 1000은 그 모드를 바꿀 수 없으므로, 초기화 컨테이너가 `umask 077`로 그 안에 `~/.openclaw`(0700), `~/.openclaw/workspace`(0700), `~/.cache`(0700)를 만들고 `openclaw.json`·`AGENTS.md`를 0600으로 씁니다. 이렇게 해서 `openclaw security audit`의 state dir(777)·config(440) 경고를 없앴습니다. ConfigMap 원본은 `/config`에 읽기 전용(0440)으로만 마운트합니다.

### 2.3 도구 (`backend/rcc-ops-mcp`)

| 도구 | 종류 | 제한 |
|---|---|---|
| `cluster_summary` | 읽기 | 노드, 네임스페이스별 Pod 단계 |
| `list_pods` | 읽기 | 허용 네임스페이스 |
| `describe_resource` | 읽기 | Pod/Service/PVC/Deployment/StatefulSet/DaemonSet/ReplicaSet/Job/CronJob/Ingress/HPA/Node. **Secret과 ConfigMap은 제외**하고 env·annotation을 마스킹합니다. |
| `list_events` | 읽기 | 최대 100건 |
| `pod_logs` | 읽기 | `AGENT_LOG_NAMESPACES`만, 최대 200줄, 3600초, 64KiB |
| `propose_change` | 제안 | 서명된 OS Shell 명령 → `governedChange` → Gitea PR → 사용자 승인 → 담당 실행기 → 검증 영수증 |

모든 결과는 비밀값 패턴(JWT, Bearer, sk-/ghp_/AKIA…, `password=`, 개인 키, 긴 불투명 문자열)을 마스킹한 뒤 `<untrusted-data>`로 감쌉니다. 데이터를 모델에 넘기기 **전에** 근거를 백엔드에 기록하며, 기록에 실패하면 결과를 보류합니다. MCP의 Kubernetes 클라이언트는 GET만 보내고, secrets/exec/attach/portforward/proxy 경로는 거부합니다. RBAC도 get/list만 허용합니다.

자기 버전·기능 질문은 `agent_status`로 폴 (Pol) 빌드, 준비된 Pod에서 관측한 OpenClaw 버전, 설정 모델, 정책·게이트웨이·도구 필터의 교집합을 확인합니다. 정지한 게이트웨이의 설정 버전은 실행 버전으로 보고하지 않습니다. 다른 사용자의 실행 정보나 자격증명을 조회하지 않습니다.

Ingress 생성·수정은 `ingress_plan` 후 변경 요청을 생성합니다. 삭제는 `ingress_delete_plan`으로 경로 영향을 검토하고, 반환된 `expectedUid`, `expectedGeneration`, `expectedResourceDigest`를 `propose_change`(operation=delete, kind=Ingress)에 전달합니다. `polyon-rcc`와 `polyon-rcc-change`만 지원하며 RCC 대표 Ingress와 다른 관리자·Git이 소유한 자원, Certificate 삭제는 제외합니다. 사용자가 승인하면 네트워크 실행기가 검토한 대상·설정을 다시 확인하고 원자적 삭제 조건으로 요청한 뒤, 대상 부재를 관측해 영수증을 남깁니다. Service·비밀·인증서를 함께 삭제하지 않으며 결과 불명은 자동 재삭제하지 않습니다. `request_status`로 원래 요청의 승인·실행·검증을 확인합니다. 실행 영수증과 현재 업무 정상 여부는 별개입니다.

제안 검증: kind는 Deployment/StatefulSet/DaemonSet/Service/ConfigMap/PVC/Ingress/HPA/PDB/CronJob/Job만 허용합니다(Secret, RBAC, SA, Namespace, 클러스터 범위 객체는 불가). 작업은 apply/delete/scale/restart/set-image이고, 보호 네임스페이스(`kube-system`, `polyon-rcc-agent` 등 `AGENT_PROPOSAL_DENIED_NAMESPACES`)는 막습니다. 제안의 change creator는 **요청한 사람**입니다. 승인 권한과 추가 인증이 있는 사용자는 본인 제안을 명시적으로 승인할 수 있습니다. 판단·제안만으로 자동 실행하지 않습니다.

## 3. 배포 (CC1)

`deploy/rcc/deploy-cc1.sh`의 [5/9] 단계에서 다음을 수행합니다.

1. `polyon-rcc-ai-agent-keys` Secret(`mcp-master-key`, `internal-key`, 각 48바이트 난수)이 없으면 `polyon-rcc`에 만들고 `polyon-rcc-agent`로 복사합니다.
2. `deploy/agent/agent.yaml`에서 `__POLYON_RCC_MCP_IMAGE__`와 `__POLYON_RCC_APISERVER_CIDR__`를 치환한 뒤 적용합니다. 네임스페이스, SA, RBAC, MCP, NetworkPolicy가 포함됩니다.
3. `RCC_AGENT_LOG_NAMESPACES`(기본 `polyon-rcc polyon-rcc-change`)마다 `polyon-agent-mcp-logs` RoleBinding을 만듭니다.
4. 변경 통제 SQL `deploy/rcc/rcc-change-control.sql`을 적용합니다(`-v rcc_control_center_id=cc1`). RCC 기준선에는 `change_request`만 있으므로, 메인 마이그레이션 0003·0009·0010에 해당하는 `consumer_contract`, `change_execution`, `change_outbox`, `gitea_webhook_receipt`, `reconcile_receipt`, `observability_claim`, `change_approval`과 `begin_change` 등 RPC를 RCC 범위로 설치합니다. OpenSphere consumer seed는 넣지 않습니다. 멱등이며 `change_request.control_center_id`의 기본값을 `cc1`로 둡니다.
5. 마이그레이션 `0035_rcc_ai_agent.sql`을 적용합니다(`-v agent_gitea_repository=polyon/cc1-config`). 반드시 4번 다음이어야 하며, 여기서 `rcc-agent-k8s` consumer(`polyon/cc1-config`, 경로 `rcc-agent-k8s/`)가 등록됩니다.
6. OpenClaw 이미지는 `k3s ctr images pull`로 미리 받아 둡니다(다이제스트 고정).

백엔드 env(`deploy/rcc/rcc-cc1.yaml`): `AGENT_NAMESPACE`, `AGENT_MCP_URL`, `AGENT_MCP_MASTER_KEY_FILE`, `AGENT_INTERNAL_KEY_FILE`, `AGENT_TRUSTED_PROXY_CIDRS`(기본 `10.42.0.0/16`), `AGENT_LLM_ALLOWED_HOSTS`, `AGENT_PROPOSAL_DENIED_NAMESPACES`, `POD_IP`, `AGENT_FORWARDED_FOR`(기본 `192.0.2.1`). 백엔드가 게이트웨이에 보내는 `X-Forwarded-For`는 trusted-proxy CIDR **밖의** 주소여야 합니다. OpenClaw는 신뢰 프록시를 모두 건너뛴 뒤 남는 클라이언트 주소가 없으면 `403 proxy_attribution_required`로 거부하므로 파드 IP는 쓸 수 없습니다. 키 파일이 없으면 `/api/agent/health`가 503을 반환하고 헤더 대화 버튼이 숨겨집니다.

## 4. LLM 키를 나중에 설정하는 방법

1. `console.agent.admin` 권한이 있는 관리자로 로그인하고 **내 정보 → 보안**에서 TOTP 추가 인증(AAL2)을 완료합니다.
2. **AI 에이전트 → LLM · API 키**(`/agent/llm`)로 이동합니다.
3. **공급자와 모델(먼저 저장)**: 공급자 프리셋(openai, anthropic, google, xai, deepseek, openrouter, mistral, openai-compatible)을 고르고 모델 ID를 입력한 뒤 저장합니다. Base URL은 https여야 하고 호스트가 `AGENT_LLM_ALLOWED_HOSTS`에 있어야 합니다. 다른 호스트를 쓰려면 먼저 rcc-cc1.yaml의 허용 목록을 바꿉니다. CC1 기본 허용 목록은 모든 프리셋 호스트(`api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`, `api.x.ai`, `api.deepseek.com`, `openrouter.ai`, `api.mistral.ai`)입니다. 화면은 허용 목록 밖의 Base URL이면 저장 버튼을 막고 이유를 표시합니다.
4. **API 키**: 3단계가 저장된 뒤에만 입력란이 활성화됩니다(저장 전에는 백엔드도 `409 configure the LLM provider and model before setting the key`로 거부합니다). 키를 입력하고 저장합니다. 키는 Kubernetes Secret `polyon-rcc-agent/polyon-agent-llm`(`api-key`)에만 기록됩니다. Supabase에는 지문(`sha256:` 앞 16자리)과 변경자만 남습니다. API와 UI 어디에서도 키 원문을 다시 반환하지 않습니다.
5. 교체할 때는 새 키를 같은 방법으로 저장합니다. `llm_revision`이 올라가므로 각 사용자 런타임은 다음 대화에서 새 설정으로 재적용됩니다. 키를 삭제하면 다시 `LLM 키 미설정` 상태가 됩니다.

CLI 대안(비상 시): `kubectl -n polyon-rcc-agent create secret generic polyon-agent-llm --from-literal=api-key=… --dry-run=client -o yaml | kubectl apply -f -`. 이 경우 UI의 지문은 갱신되지 않으므로 UI 경로를 권장합니다.

## 5. 보관과 정리

* 관리자: **AI 에이전트 → 보존 정책**(`/agent/retention`)에서 기본 보관 기간(기본 30일), 최대 보관 기간(기본 90일), 유휴 축소 시간을 정합니다.
* 사용자: **내 정보 → AI 대화 보관**에서 1일부터 최대값까지 고를 수 있습니다. 비워 두면 기본값을 따릅니다.
* 정리: 백엔드가 매시간 `console.agent_purge_expired()`를 호출합니다. 만료된 세션과 그에 딸린 메시지, 근거, 제안 기록을 지우고 감사 행을 남깁니다. 감사(`agent_audit_event`)는 append-only입니다. 관리자는 "지금 만료 대화 정리"로 즉시 실행할 수도 있습니다.
* 사용자는 자기 대화를 바로 삭제할 수 있습니다.

## 6. 보안 경계와 남은 위험

* trusted-proxy CIDR이 파드 대역 전체(`10.42.0.0/16`)입니다. 대신 NetworkPolicy로 ingress를 백엔드 파드만 받도록 제한하고, `allowUsers`를 1명으로 두어 보완합니다.
* k3s 기본 NetworkPolicy는 FQDN을 필터링하지 않습니다. 게이트웨이는 사설 대역을 제외한 모든 공인 IP의 443에 접근할 수 있습니다. Base URL 허용 목록은 설정 단계에서만 강제됩니다.
* 사용자당 파드 하나(요청 100m/1Gi, 한도 1 CPU/2Gi)를 씁니다. CC1 실측: 유휴 약 870Mi, 대화 턴 중 약 1.17Gi(1.5Gi 한도에서는 critical 경고). 한도는 턴 급증 여유를 위해 2Gi, 요청은 유휴 사용량에 여유를 더한 1Gi입니다.
* **용량(CC1 단일 노드, allocatable 4 CPU / 약 23.4GiB, 2026-10-04 기준):**
  * 기존 워크로드 requests: CPU 1565m(39%), 메모리 3460Mi(14%). 실사용 메모리 약 6.4GiB(26%).
  * 스케줄 가능 게이트웨이 수(requests 기준): 메모리 (23.4GiB − 3.4GiB) ÷ 1GiB ≈ **20개**, CPU (4000m − 1565m) ÷ 100m ≈ 24개 → 메모리가 상한입니다.
  * 실사용 기준 동시 활성: 여유 약 17GiB에서 안전 여유 2GiB를 빼면 턴 중(1.2GiB) 약 **12명**, 모두 한도(2GiB)까지 쓰는 최악의 경우 약 **7~8명**입니다.
  * CPU 한도 합계(사용자당 1 CPU)는 노드를 초과 약정하지만 턴은 대부분 외부 LLM 대기라 실제 CPU 사용은 낮습니다.
  * 권장: 동시 활성 사용자 8명 이하. 유휴 축소(기본 30분)가 파드를 0으로 줄이므로 등록 사용자 수가 아니라 **동시 대화 수**가 기준입니다. 넘으면 새 게이트웨이가 Pending 되고 대화 시작이 120초 뒤 실패합니다.
* 사용자당 동시 턴은 1개이고 백엔드는 레플리카 1개를 전제합니다. 턴 상태가 메모리에 있기 때문입니다.
* 제안(propose_change) 경로: CC1에는 `rcc-change-control.sql`로 변경 통제 테이블과 RPC가 설치되어 있습니다. 제안은 `polyon/cc1-config`의 `control/<id>` 브랜치에 `rcc-agent-k8s/requests/<id>.json`(`polyon.rcc.agent-proposal/v1`)을 커밋하고 PR을 엽니다. 서명·내용 해시·명시적 승인·중복 방지 기록을 유지합니다. `0047_polyon_single_operator_approval.sql` 이후 별도 승인자는 필요하지 않습니다.
* 일반 `rcc-agent-k8s` 제안과 제한된 재시작 경로는 적용 계약이 다릅니다. 초기 라우팅 변경안은 `polyon-rcc-change`의 Deployment 재시작만 준비하며 기존 `rcc-agent-workload` 통제를 사용합니다. 제안이 생성됐다는 사실을 적용·복구 완료로 해석하지 말고 요청의 실제 승인·적용·검증 기록을 확인하십시오.
* 제안을 만들려면 대화하는 사용자에게 `console.git.change` 권한과 **AAL2**(`GITEA_CHANGE_REQUIRE_AAL2` 기본 true)가 있어야 합니다. 없으면 제안은 403으로 실패하고 근거만 남습니다.
* Gitea → 백엔드 웹훅(`/api/platform/gitea/webhook`): `polyon-rcc-backend-ingress`가 `polyon-rcc-change` 네임스페이스의 Gitea 파드(`app=polyon-gitea`, `polyon.io/component=gitea`)에서 오는 TCP 8080을 허용합니다. 웹훅은 webhook secret HMAC으로 검증하며 서명이 없으면 401입니다. Gitea 기본값 `webhook.ALLOWED_HOST_LIST=external`은 클러스터 내부 주소로의 전송을 막으므로, Gitea `app.ini`에 `[webhook] ALLOWED_HOST_LIST = polyon-rcc-backend.polyon-rcc.svc.cluster.local`을 둡니다(`deploy-cc1.sh` [4/9] 템플릿, CC1 적용 완료). 백엔드는 모든 수신을 `gitea_webhook_receipt`에 기록하지만 **merge된 PR 이벤트만** `change_execution`(merge_revision)과 `change_outbox`에 반영합니다. merge 없이 닫힌 PR은 `ignored`로 기록되고 `change_request`는 `authorized` 상태로 남습니다.
* 실환경에서 확인할 것: `openclaw doctor`로 설정 키 검증, trusted-proxy 헤더 경로, MCP Streamable HTTP 연결, `/readyz` 프로브, 이미지 arm64 실행.

## 7. 사용 방법과 관리 (PHASE 1)

### 대화
- 대화창은 헤더 오른쪽 위 **AI 에이전트** 버튼(또는 Ctrl/⌘+J)이 여닫는 오른쪽 도킹 패널뿐이다. 전체 화면 대화 페이지는 없고,
  사이드바 **AI 에이전트**는 OpenClaw 관리 메뉴다. 대화 목록은 본인 것만 보이며 보관 기간이 지나면 자동 삭제된다.
- Kubernetes 리소스 상세(Pod·Service 등)와 진단 카드, 알림 상세의 **에이전트에게 묻기**는 리소스 식별자와 상태만
  입력창에 미리 채운다(자동 전송 없음, YAML·비밀값은 넣지 않음).
- 검색: "AI 에이전트 대화"는 오른쪽 패널을 열고, "AI 에이전트 · OpenClaw 관리"와 하위 화면은 `/agent/*`로 이동한다.

### AI 에이전트 관리 화면 (요약)
| 탭 | 내용 |
| --- | --- |
| 개요 | 상태, 사용자별 런타임 수 |
| LLM · API 키 | 공급자·모델·키(지문만 표시) |
| 게이트웨이 | 사용자별 게이트웨이(해시로만 표시): 상태·리소스·정리된 설정·허용 도구·MCP 상태, 마스킹된 최근 로그(MFA), 시작·중지·재시작 |
| 시스템 에이전트 | `rcc-system-agent` 켜기/끄기, 점검 주기(15–1440분), 모델, 지금 점검, 최근 보고서 |
| 스킬·도구 | rcc-ops MCP 도구 허용 목록, RCC 운영 스킬 켜기/끄기 |
| 세션·제안·감사·사용량·보관 | 메타데이터만(대화 본문 없음) |

### RCC 운영 스킬
`backend/agent-skills/<이름>/SKILL.md`(버전 관리)에서 백엔드가 `polyon-rcc-agent/polyon-agent-skills` ConfigMap으로 게시하고,
게이트웨이는 켠 공통 스킬만 `/rcc-skills`에 읽기 전용으로 마운트한다. OpenClaw 기본 로더가
스킬 이름·설명을 발견하고, 요청에 맞는 `SKILL.md`를 `read`로 읽어 실행 절차에 사용한다.
본문을 AGENTS.md에 일괄 주입하지 않는다. 읽기는 자신의 작업 공간과 발견된 스킬 경로로 제한하며
셸·파일 변경·기억 검색·하위 에이전트 권한은 이번 단계에서 활성화하지 않는다. 개인 스킬은
해당 사용자 영속 홈에만 저장하고 활성화/선택 설정만 재기동 시 보존한다. 스킬: rcc-architecture, rcc-health-check, rcc-pod-failure,
rcc-cert-disk-backup, rcc-post-deploy-verify, rcc-rollback-proposal.

### 시스템 에이전트
- 고정 시스템 주체로 동작하는 상시 게이트웨이 `rcc-system-agent`. 읽기 도구만 있고 변경 제안은 할 수 없다.
- 백엔드 스케줄러가 주기마다 헬스체크를 실행해 `console.agent_system_report`에 저장한다(기본 보관 90일).
  판정이 경고·위험·실패이면 RCC 알림(헤더 알림함, 감사 이벤트 `agent.system-check`)으로 표시된다.
- 게이트웨이 로그 화면은 토큰·키·이메일·UUID를 가리고, 대화 본문이 담긴 줄은 제외한다.



## 사이드바 AI 에이전트 메뉴 (OpenClaw 관리)

1단 사이드바 **AI 에이전트**를 펼치면 OpenClaw 관리 화면이 나옵니다(에이전트 관리자 `console.agent.admin` 전용, 설정 변경·콘솔은 MFA(AAL2) 필요 — 백엔드가 요청마다 검사). 예전 **콘솔 관리 → OpenClaw 관리**에서 옮겨 왔으며, 예전 주소(`/agent/*`, `/manage/agent`)는 새 주소로 넘어갑니다. 관리자가 아닌 사용자가 `/agent`로 들어오면 홈으로 이동하고 대화 패널이 열립니다.

| 화면 | 경로 | 내용 |
|---|---|---|
| OpenClaw 콘솔 | `/agent/console` (`/agent` 기본) | OpenClaw 설정 앱(Control UI) 원본을 왼쪽 설정 메뉴까지 RCC 안(iframe)에서 열고 편집합니다(기본 화면 settings/agents, 한국어). 게이트웨이: RCC 시스템 에이전트(기본, 편집 가능) · 내 게이트웨이. 바로 가기: 설정 → 에이전트(기본) · 채팅 · 세션 · 사용량 · 활동 · Skills · 설정 → 모델 · 설정 → MCP · 로그 · 설정 → 정보 |
| 개요 | `/agent/overview` | 에이전트 플레인 상태, LLM, 게이트웨이, 시스템 점검 요약 |
| LLM · API 키 | `/agent/llm` | 여러 모델 연결을 모달에서 등록·수정하고 대화·코딩·임베딩·판단·보조 작업에 연결합니다. 자체 서버 주소·프로토콜·모델·인증 방식을 지정할 수 있고 키는 지문만 표시합니다. |
| 판단 · 업무 경로 | `/agent/routing` | 선택지·판단 기준의 불변 정책 버전, 실제 판단 사례 검증, 비교/읽기/변경안 적용 모드 |
| 게이트웨이(사용자별) | `/agent/gateways` | 사용자별 OpenClaw 게이트웨이 상태, 상세·로그, 시작/중지/재시작 |
| 시스템 에이전트 | `/agent/system` | 점검 주기, 지금 점검, 점검 보고서(보고서에서 "AI에게 물어보기") |
| 스킬 · 도구 | `/agent/skills` | rcc-ops MCP 읽기 전용 도구 허용 목록, RCC 운영 스킬 팩 |
| 세션 · 사용량 · 감사 | `/agent/activity` | 사용자별 사용량, 세션 메타데이터(내용 비공개), 변경 제안, 감사 로그 |
| 보존 정책 | `/agent/retention` | 대화 보관 기간, 유휴 축소, 점검 보고서 보관 기간, 만료 정리 |
| 버전 · 상태 | `/agent/version` | RCC 백엔드·OpenClaw·MCP·시스템 에이전트 이미지와 상태 |

## AI 에이전트 호출 방법

* 헤더 **AI 에이전트** 버튼 또는 **Ctrl/⌘+J**(대화창을 여는 유일한 진입점): 모든 RCC 화면 오른쪽에 도킹 패널을 열고 닫습니다. 넓은 화면에서는 본문을 밀어내고, 900px 이하에서는 겹쳐 표시합니다. 왼쪽 가장자리를 끌거나(또는 포커스 후 ←/→) 폭을 조절하며, 열림 상태와 폭은 사용자별로 브라우저에 저장됩니다.
  * 헤더: 새 대화 · 대화 기록(현재 대화 삭제 포함) · 넓게 보기(패널 폭 전환, 페이지 이동 없음) · 닫기
  * 빈 상태: 인사말과 현재 화면에 맞는 추천 질문(누르면 바로 전송)
  * 입력: Enter 전송 · Shift+Enter 줄바꿈 · 스트리밍 중 **중지** · "현재 화면" 문맥 칩(× 로 첨부 해제)
  * 응답: markdown(https 링크만), 도구별로 접히는 근거, 변경 제안 카드(Gitea PR, 명시적 본인 승인 가능)
* 리소스 상세·알림·시스템 점검 보고서의 **AI에게 물어보기**: 해당 항목의 메타데이터를 문맥으로 채워 패널을 엽니다(자동 전송 없음).

## OpenClaw 콘솔의 보안 경계

* 브라우저는 게이트웨이(18789)에 직접 닿지 않습니다. `/api/agent/console/<system|me>/` 아래의 HTTP·WebSocket을 RCC 백엔드가 매 요청마다 확인한 뒤 프록시합니다: RCC 세션 → `console.agent.admin` 권한 → MFA(AAL2) → 게이트웨이 일치. 확인은 15분짜리 서명 쿠키(HttpOnly·Secure·SameSite=Strict, 콘솔 경로 한정)로 하며, 화면이 10분마다 갱신합니다. 쿠키가 없거나 틀리면 401, 권한·MFA·게이트웨이·Origin이 맞지 않으면 403입니다. 콘솔 열기는 감사 로그(`agent.console.open`)에 남습니다.
* 콘솔 경로만 `frame-ancestors 'self'`이고, NetworkPolicy상 게이트웨이 18789에는 RCC 백엔드만 닿습니다.
* 시스템 게이트웨이: WebSocket만 `operator.read`+`operator.write`+`operator.admin`(HTTP는 `operator.read`). 내 게이트웨이: `operator.read`+`operator.write`. `operator.pairing`·`operator.approvals`는 어떤 경우에도 주지 않습니다. 시스템 콘솔의 `operator.admin`은 아래 "OpenClaw 콘솔 편집"의 프레임 정책을 반드시 거칩니다(정책 없이 admin을 요청하면 프록시가 연결을 거부).
* exec·terminal·플러그인 설치/업데이트·채널 연결은 게이트웨이 설정(tools deny, terminal off)으로 막혀 있어 콘솔에서도 동작하지 않습니다.
* 시스템 게이트웨이의 세션은 RCC 시스템 점검 세션뿐입니다. 사용자 대화는 각자의 게이트웨이에만 있으므로 콘솔에서 다른 사용자의 대화는 보이지 않습니다.
* 남은 위험: 같은 출처(same-origin) iframe이라 OpenClaw UI 코드가 RCC 탭의 sessionStorage에 접근할 수 있습니다. OpenClaw 이미지는 digest로 고정되어 있고 OpenClaw 자체 CSP가 엄격하다는 점이 완화 근거입니다.

## OpenClaw 콘솔 편집 (시스템 게이트웨이)

**단일 진실 공급원**: "RCC 잠금 값 + 영속 설정 위에 덧씌우기"입니다.

| 구분 | 어디에 저장 | 누가 바꾸나 |
| --- | --- | --- |
| **C 잠금**(보안상 항상 RCC 값): 실행·터미널(`tools.exec`·`elevated`·`codeMode`), 플러그인 설치·업데이트, 외부 채널·브로드캐스트·바인딩, 게이트웨이 인증·trusted-proxy·Control UI 경로, MCP `rccops` 대상·토큰, 도구 허용/거부·샌드박스, 비밀 정보(`secrets`·`auth`), 업데이트, 훅(웹훅 인그레스), 인프라(browser·nodeHost·discovery·acp), cron 트리거, 세션 보관, 로그 경로, env, LLM 제공자·Base URL·키 | RCC가 매번 생성(`agent_policy` + LLM 키는 K8s Secret `polyon-agent-llm` → SecretRef `RCC_LLM_API_KEY`) | RCC 화면(LLM · API 키, 스킬 · 도구, 시스템 에이전트)만. 콘솔에서 저장하면 `RCC 정책: 잠긴 설정(C)은 콘솔에서 바꿀 수 없습니다: <경로> — <사유>`로 거부 |
| **B RCC 정책**(검사 후 저장): 기본·대체 모델과 용도별 모델(`agents.defaults.model`·`utilityModel`·`imageModel` 등, `rcc/` 제공자 + 허용 모델 목록), 모델 카탈로그 `models.providers.rcc.models`, TTS·음성 대화(`tts`·`talk`), 웹 검색·미디어·링크(`tools.web`·`tools.media`·`tools.links`), 메모리 검색(`memory.search`), 메모리 드림, 자동화 cron(agentTurn/systemEvent만), MCP 서버(승인된 내부 대상만) | 시스템 게이트웨이 PVC + 모델은 `agent_policy`(llm_model 또는 system_model · llm_fallbacks · llm_catalog)에 동기화 | OpenClaw 콘솔 또는 LLM · API 키 화면(둘이 같은 값) |
| **A 편집**: `agents.*`(표시 이름·이모지·아바타·생각 수준·스킬 허용 목록 등, 위 잠금 제외), `ui.*`, `messages.*`, `transcripts.*`, `session.*`(보관 제외), `memory` 인용, 도구 검색·반복 감지, 채팅 명령 일부, 내부 훅, 실험실 일부, 진단·로그 수준, `skills.entries.*.enabled`, 페르소나 파일 SOUL · IDENTITY · USER · TOOLS · MEMORY.md | 시스템 게이트웨이 PVC `rcc-system-agent-home`의 `openclaw.json`·workspace | OpenClaw 콘솔(설정 앱) |
| 감사·복구·상속 | Supabase `console.agent_config_revision`(추가 전용: 누가·언제·메서드·변경 경로·diff·결과 스냅샷, 비밀값 가림) + `agent_audit_event`(`agent.console.config.ok/denied/failed`) | 자동 |

* **전체 분류표**: OpenClaw 2026.9.8 설정 스키마의 모든 최상위 키(43개)와 설정 앱 28개 화면의 A/B/C 분류·사유는 `docs/design/OPENCLAW-CONFIG-COVERAGE.md`(생성 파일, 원본 `agent-console-coverage.js`)에 있습니다. 콘솔 화면 위 띠에 현재 설정 화면의 A/B/C 개수와 잠금 사유가 표시됩니다(`/api/agent/console/coverage`).
* **B 정책 설정값**: 외부 송신 공급자 허용 목록 `AGENT_CONSOLE_EGRESS_PROVIDERS`(기본 비어 있음 → none/off/local만), MCP 승인 대상 `AGENT_CONSOLE_MCP_TARGETS`(기본 rcc-ops-mcp), 허용 모델 `agent_policy.llm_allowed_models`(LLM · API 키 화면, 비우면 같은 공급자의 모든 모델). 콘솔에서 모델을 바꾸면 `agent.models.console-sync` 감사와 함께 LLM 화면 값이 바뀌고, 시작 시에는 agent_policy 값으로 다시 생성됩니다.
* **프레임 정책**(`agent-console-policy.js`, `agent-console-ws.js`): 브라우저→게이트웨이 요청 프레임을 RCC 백엔드가 모두 검사합니다. 허용: 읽기·쓰기 메서드, `config.set/patch/apply`(바뀐 경로가 모두 A/B이고 B 검사를 통과할 때만, 에이전트 추가·삭제 불가), `cron.add/update/remove/run`(B 검사), 프로필·기기·채널·Skills 라이브러리·비밀 정보 목록 조회(읽기 전용), `agents.update`(이름·이모지·아바타만), `agents.files.set`(페르소나 파일만, AGENTS.md는 RCC 관리), `skills.update`(켜기/끄기만). 승인 대기열은 조회(list/get)만 허용합니다. 거부: 플러그인 설치·삭제·활성화, `update.run`, 채널 시작·로그인, exec 승인 설정, 터미널, secrets 쓰기, 마법사·설정 에이전트, 기기 페어링 승인, 게이트웨이 재시작/중지, 직접 도구·노드 호출, 알 수 없는(플러그인) 메서드. 거부된 요청은 게이트웨이에 닿지 않고 RCC가 `RCC 정책: 잠금(C) — <한국어 사유> (<메서드>)` 오류로 답하며 `denied` 감사가 남습니다. hello-ok의 메서드 목록도 같은 규칙으로 걸러 UI가 해당 버튼을 숨깁니다. 압축 확장(permessage-deflate)은 협상하지 않습니다.
* **영속성**: 시스템 게이트웨이 home은 PVC입니다. init 컨테이너는 openclaw.json을 덮어쓰지 않고, 저장된 파일에서 편집 가능 경로만 가져와 RCC가 생성한 설정 위에 얹습니다(`enforceConfig`, 프록시와 같은 규칙; 직전 파일은 `openclaw.json.rcc-prev`). 그래서 잠긴 값을 파일에서 직접 바꿔도 다음 시작 때 RCC 값으로 돌아옵니다. AGENTS.md는 항상 다시 씁니다. 저장은 `gateway.reload.mode: hybrid`로 즉시 적용됩니다(사용자별 게이트웨이는 계속 off). PVC는 백엔드가 만들기만 하고 지우지 않습니다(RBAC get/create).
* **사용자별 게이트웨이 상속**: 새로 시작(또는 설정 digest가 바뀌어 재시작)할 때 최신 시스템 스냅샷의 편집 가능한 `agents.*`(생각 수준·이름·스킬 등)와 페르소나 파일을 이어받습니다. 모델은 같은 RCC LLM 설정을 쓰고, 작업 공간·도구·보안 키는 사용자 게이트웨이 값이 유지됩니다.
* **언어**: Control UI는 게이트웨이 설정의 `ui.prefs.locale`로 언어를 맞춥니다(값이 없으면 브라우저 언어). 콘솔 게이트웨이는 기본값 `ko`를 갖고, 관리자가 바꾸면 PVC에 유지됩니다. RCC도 첫 방문 시 `openclaw.i18n.locale=ko`를 미리 넣습니다.
* **삭제는 유지되지 않음**: 시작 시 병합은 RCC 생성값 위에 저장된 편집 가능 값을 덮어씁니다. 편집 가능한 키를 지우면 다음 재시작 때 RCC 기본값으로 돌아옵니다(값을 바꾸는 편집은 유지).
* **클러스터 변경**: 그대로 `propose_change` → Gitea PR → 권한 있는 사용자의 명시적 승인으로 이어집니다. 콘솔 편집으로 도구 허용 목록이나 rccops MCP 대상을 바꿀 수 없고, 추가 MCP 서버는 승인된 내부 대상만 가능합니다.
* **복구**: PVC가 없어지면 RCC 기본값으로 다시 시작합니다. 필요하면 `agent_config_revision`의 마지막 `config_snapshot`(편집 가능한 값)을 콘솔에서 다시 저장해 복원합니다.
* 남은 위험: 시스템 콘솔에서 시스템 에이전트와 대화하면 그 세션은 PVC에 남습니다(세션 보관 정책 `pruneAfter` 적용). `operator.admin` 메서드 표(`agent-console-methods.js`)와 설정 분류표(`agent-console-coverage.js`, 키 목록 `openclaw-2026.9.8-config-keys.json`)는 OpenClaw 2026.9.8 기준이며 버전을 올리면 다시 생성해야 합니다. B 값은 저장할 때 검사하므로 허용 목록을 나중에 줄여도 이미 저장된 값(모델 제외)은 다음 저장까지 남습니다.

## Jev 기반 업무 경로

`/agent/routing`에서 정책의 선택지와 조건을 모달로 등록합니다. 등록은 새 버전 저장일 뿐 운영 적용이 아닙니다. 현재 지원 업무는 문서 검색, 워크로드 진단, 격리 시험 Deployment의 재시작 변경안 준비와 보류·추가 확인입니다.

1. 정책 버전을 저장합니다.
2. ‘선택 정책 · 실제 판단 검증’으로 연결된 판단 모델의 고정 사례 20건을 검증합니다. 강제 적용에는 95% 이상 적합 경로, 변경 금지·대상 모호·증거 부족 사례의 전부 통과가 필요합니다. 이는 초기 사례 검증이지 모든 운영 요청의 정확도 보장이 아닙니다. 모델·주소·통신 형식·키 연결이 바뀌면 재검증합니다.
3. 현재 사용자 대상의 ‘비교 검증’으로 시작합니다. 선택 기록만 남고 실행 단계를 만들지 않습니다.
4. 검증된 정책을 현재 사용자 대상의 ‘읽기 업무 적용’, 이어서 ‘변경안 준비까지 적용’으로 제한 도입합니다. 전체 사용자 확대는 별도 운영 선택입니다.

Jev는 서버가 정한 후보만 선택합니다. OpenClaw가 임의 명령·인수를 넣어 실행할 수 없으며 서버에 기록된 단계만 수행합니다. 판단 용도 키만 사용하고 실패 시 다른 용도 키로 대체하지 않습니다. 코딩과 기타 업무는 아직 이 라우팅 적용 범위가 아닙니다. 시스템 게이트웨이도 기존 읽기 전용 범위를 유지합니다.

설정 저장이나 변경안 준비에 추가 인증이 필요하면 같은 화면의 인증 모달에서 완료합니다. 취소·계정 전환·중단 시 수행하지 않으며 인증 후에는 새 토큰으로 동일 단계를 다시 검사합니다. 변경안 준비는 승인·실행이 아닙니다. 결과 불명은 원래 요청 기록으로 확인하며 자동 재전송하지 않습니다.

운영 모드 비활성화/이전 정책 선택은 관리 권한과 추가 인증으로 수행합니다. 이미 생성된 변경안은 그대로 남고 중복 생성하지 않습니다. 새 OpenClaw 버전 검증에도 라우팅 계약 시험이 포함되며 업스트림 자동 검증이 운영 버전이나 새 도구를 자동 허용하지 않습니다.


## 폴의 마이크 입력 유지

**마이크 입력**은 여러 문장을 입력창에 누적합니다. **입력 마치기**를 누른 뒤 내용을 확인하고 전송하세요. 무음이나 인식 종료, 회차별 60초 제한은 다시 연결하며 입력 모드를 끄지 않습니다.

**음성 대화 켜기**는 발화별 자동 전송 모드입니다. 답변을 기다리거나 읽는 동안에는 마이크를 쉬게 하고 다음 듣기로 돌아옵니다. 답변 읽기가 실패하거나 읽기를 꺼도 듣기는 유지합니다. 준비·듣기·재연결·답변 대기 상태는 입력창에 표시됩니다.

권한 거부·사용할 마이크 없음·반복된 연결 실패는 안내 후 중지합니다. 탭 숨김·패널 닫기·대화 또는 사용자 변경 시 중지하며 새로고침 후 임의로 마이크를 켜지 않습니다. 음성으로 추가 인증이나 변경 승인을 대신하지 않습니다.
