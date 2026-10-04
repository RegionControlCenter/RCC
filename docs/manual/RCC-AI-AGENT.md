# RCC AI 에이전트 (OpenClaw, 사용자별 격리)

> 대상: CC1 (k3s, arm64). 레거시 OAA(`/manage/oaa`, `/api/oaa/*`,
> `opensphere-console-oaa-gateway`, `oaa-governed-adapter`)를 대체합니다.
> OpenClaw 기준 버전: **2026.9.8** (`ghcr.io/openclaw/openclaw@sha256:d9af04f6…e534fb`).

## 1. 요약

| 항목 | 결정 |
|---|---|
| 격리 | **사용자마다 별도 OpenClaw 게이트웨이**(Deployment + Service + ConfigMap + Secret)를 백엔드가 필요할 때 생성하고, 유휴 시 0으로 축소합니다. |
| LLM | 외부 API. 관리자가 `/manage/agent`에서 공급자·Base URL(https 허용 목록)·모델·API 키를 나중에 설정/교체합니다. 키가 없으면 모든 것이 배포되며 `LLM 키 미설정` 상태를 보여 줍니다. |
| 쓰기 | **Kubernetes 변경 제안만** 가능합니다. 제안은 기존 Gitea 변경 통제(2인 승인, 기존 reconciler)로 PR이 됩니다. 직접 k8s 쓰기, 노드 에이전트 작업, exec/셸/브라우저/웹/cron 도구는 없습니다. |
| 저장 | 대화, 메시지, 도구 호출 근거, 제안, 사용량, 감사, 사용자 설정은 Supabase(`console.agent_*`, RLS)에 저장합니다. 보관 기간은 사용자별로 설정하며 관리자 기본값과 최대값을 따릅니다. 매시간 예약 정리가 실행됩니다. |
| 권한 | `console.agent.use`(대화), `console.agent.admin`(설정, AAL2), `console.agent.approve`(제안 승인, AAL2, 2인 규칙) |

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
                                 Console Backend ── governedChange(consumer rcc-agent-k8s) ──▶ Gitea PR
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

### 2.3 도구 (`backend/rcc-ops-mcp`)

| 도구 | 종류 | 제한 |
|---|---|---|
| `cluster_summary` | 읽기 | 노드, 네임스페이스별 Pod 단계 |
| `list_pods` | 읽기 | 허용 네임스페이스 |
| `describe_resource` | 읽기 | Pod/Service/PVC/Deployment/StatefulSet/DaemonSet/ReplicaSet/Job/CronJob/Ingress/HPA/Node. **Secret과 ConfigMap은 제외**하고 env·annotation을 마스킹합니다. |
| `list_events` | 읽기 | 최대 100건 |
| `pod_logs` | 읽기 | `AGENT_LOG_NAMESPACES`만, 최대 200줄, 3600초, 64KiB |
| `propose_change` | 제안 | 백엔드 `/internal/agent/proposals`(HMAC) → `governedChange` → Gitea PR |

모든 결과는 비밀값 패턴(JWT, Bearer, sk-/ghp_/AKIA…, `password=`, 개인 키, 긴 불투명 문자열)을 마스킹한 뒤 `<untrusted-data>`로 감쌉니다. 데이터를 모델에 넘기기 **전에** 근거를 백엔드에 기록하며, 기록에 실패하면 결과를 보류합니다. MCP의 Kubernetes 클라이언트는 GET만 보내고, secrets/exec/attach/portforward/proxy 경로는 거부합니다. RBAC도 get/list만 허용합니다.

제안 검증: kind는 Deployment/StatefulSet/DaemonSet/Service/ConfigMap/PVC/Ingress/HPA/PDB/CronJob/Job만 허용합니다(Secret, RBAC, SA, Namespace, 클러스터 범위 객체는 불가). 작업은 apply/delete/scale/restart/set-image이고, 보호 네임스페이스(`kube-system`, `polyon-rcc-agent` 등 `AGENT_PROPOSAL_DENIED_NAMESPACES`)는 막습니다. 제안의 change creator는 **요청한 사람**이므로, 그 사람은 자기 제안을 승인할 수 없습니다(2인 규칙).

## 3. 배포 (CC1)

`deploy/rcc/deploy-cc1.sh`의 [5/9] 단계에서 다음을 수행합니다.

1. `polyon-rcc-ai-agent-keys` Secret(`mcp-master-key`, `internal-key`, 각 48바이트 난수)이 없으면 `polyon-rcc`에 만들고 `polyon-rcc-agent`로 복사합니다.
2. `deploy/agent/agent.yaml`에서 `__POLYON_RCC_MCP_IMAGE__`와 `__POLYON_RCC_APISERVER_CIDR__`를 치환한 뒤 적용합니다. 네임스페이스, SA, RBAC, MCP, NetworkPolicy가 포함됩니다.
3. `RCC_AGENT_LOG_NAMESPACES`(기본 `polyon-rcc polyon-rcc-change`)마다 `polyon-agent-mcp-logs` RoleBinding을 만듭니다.
4. 마이그레이션 `0035_rcc_ai_agent.sql`을 적용합니다(`-v agent_gitea_repository=polyon/cc1-config`).
5. OpenClaw 이미지는 `k3s ctr images pull`로 미리 받아 둡니다(다이제스트 고정).

백엔드 env(`deploy/rcc/rcc-cc1.yaml`): `AGENT_NAMESPACE`, `AGENT_MCP_URL`, `AGENT_MCP_MASTER_KEY_FILE`, `AGENT_INTERNAL_KEY_FILE`, `AGENT_TRUSTED_PROXY_CIDRS`(기본 `10.42.0.0/16`), `AGENT_LLM_ALLOWED_HOSTS`, `AGENT_PROPOSAL_DENIED_NAMESPACES`, `POD_IP`, `AGENT_FORWARDED_FOR`(기본 `192.0.2.1`). 백엔드가 게이트웨이에 보내는 `X-Forwarded-For`는 trusted-proxy CIDR **밖의** 주소여야 합니다. OpenClaw는 신뢰 프록시를 모두 건너뛴 뒤 남는 클라이언트 주소가 없으면 `403 proxy_attribution_required`로 거부하므로 파드 IP는 쓸 수 없습니다. 키 파일이 없으면 `/api/agent/health`가 503을 반환하고 헤더 대화 버튼이 숨겨집니다.

## 4. LLM 키를 나중에 설정하는 방법

1. `console.agent.admin` 권한이 있는 관리자로 로그인하고 **내 정보 → 보안**에서 TOTP 추가 인증(AAL2)을 완료합니다.
2. **관리 → 플랫폼 제어 → AI 에이전트**(`/manage/agent`) → **LLM · API 키** 탭으로 이동합니다.
3. **공급자와 모델**: 공급자 프리셋(openai, anthropic, google, xai, deepseek, openrouter, mistral, openai-compatible)을 고르고 모델 ID를 입력한 뒤 저장합니다. Base URL은 https여야 하고 호스트가 `AGENT_LLM_ALLOWED_HOSTS`에 있어야 합니다. 다른 호스트를 쓰려면 먼저 rcc-cc1.yaml의 허용 목록을 바꿉니다.
4. **API 키**: 키를 입력하고 저장합니다. 키는 Kubernetes Secret `polyon-rcc-agent/polyon-agent-llm`(`api-key`)에만 기록됩니다. Supabase에는 지문(`sha256:` 앞 16자리)과 변경자만 남습니다. API와 UI 어디에서도 키 원문을 다시 반환하지 않습니다.
5. 교체할 때는 새 키를 같은 방법으로 저장합니다. `llm_revision`이 올라가므로 각 사용자 런타임은 다음 대화에서 새 설정으로 재적용됩니다. 키를 삭제하면 다시 `LLM 키 미설정` 상태가 됩니다.

CLI 대안(비상 시): `kubectl -n polyon-rcc-agent create secret generic polyon-agent-llm --from-literal=api-key=… --dry-run=client -o yaml | kubectl apply -f -`. 이 경우 UI의 지문은 갱신되지 않으므로 UI 경로를 권장합니다.

## 5. 보관과 정리

* 관리자: `/manage/agent` → **보관·정책**에서 기본 보관 기간(기본 30일), 최대 보관 기간(기본 90일), 유휴 축소 시간을 정합니다.
* 사용자: **내 정보 → AI 대화 보관**에서 1일부터 최대값까지 고를 수 있습니다. 비워 두면 기본값을 따릅니다.
* 정리: 백엔드가 매시간 `console.agent_purge_expired()`를 호출합니다. 만료된 세션과 그에 딸린 메시지, 근거, 제안 기록을 지우고 감사 행을 남깁니다. 감사(`agent_audit_event`)는 append-only입니다. 관리자는 "지금 만료 대화 정리"로 즉시 실행할 수도 있습니다.
* 사용자는 자기 대화를 바로 삭제할 수 있습니다.

## 6. 보안 경계와 남은 위험

* trusted-proxy CIDR이 파드 대역 전체(`10.42.0.0/16`)입니다. 대신 NetworkPolicy로 ingress를 백엔드 파드만 받도록 제한하고, `allowUsers`를 1명으로 두어 보완합니다.
* k3s 기본 NetworkPolicy는 FQDN을 필터링하지 않습니다. 게이트웨이는 사설 대역을 제외한 모든 공인 IP의 443에 접근할 수 있습니다. Base URL 허용 목록은 설정 단계에서만 강제됩니다.
* 사용자당 파드 하나(요청 100m/384Mi, 한도 1 CPU/1.5Gi)를 씁니다. 동시 사용자가 많으면 노드 용량을 확인해야 합니다.
* 사용자당 동시 턴은 1개이고 백엔드는 레플리카 1개를 전제합니다. 턴 상태가 메모리에 있기 때문입니다.
* CC1에 변경 통제 테이블(`begin_change`, `consumer_contract`, `change_execution`)이 없으면 제안이 503을 반환합니다. 또한 reconciler가 `polyon.rcc.agent-proposal/v1` desired state를 이해해야 합니다.
* 실환경에서 확인할 것: `openclaw doctor`로 설정 키 검증, trusted-proxy 헤더 경로, MCP Streamable HTTP 연결, `/readyz` 프로브, 이미지 arm64 실행.
