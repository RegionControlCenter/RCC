'use strict';
// R2D2 owns these workflows; a judgment never supplies executable commands.
const { CONTROL_TOOL_IDS, ROUTING_TOOL_IDS } = require('../os-shell/control-tools');
const ROUTES = Object.freeze([
  { id: 'knowledge.search', label: '문서 검색', criterion: '사용자가 문서·설정 절차·운영 지식을 찾는다. 문서는 현재 서비스 상태의 증거가 아니다.', tools: ['manual_search', 'manual_read'], kind: 'read' },
  { id: 'workload.diagnose', label: '장애 진단', criterion: '특정한 실행 대상의 현재 상태·장애 원인을 확인해야 한다. 변경보다 실제 관측을 우선한다.', tools: ['describe_resource', 'list_events', 'pod_metrics'], kind: 'read' },
  { id: 'change.prepare', label: '재시작 변경안 준비', criterion: '재시작 변경안 준비가 요청됐고 정확한 Deployment 대상과 최신 계획이 있다. 실행이나 승인으로 해석하지 않는다.', tools: ['deployment_restart_plan', 'deployment_restart_request'], kind: 'proposal' },
  { id: 'clarify', label: '추가 확인', criterion: '대상이나 요청 범위가 모호하다. 사용자에게 필요한 정보만 확인한다.', tools: [], kind: 'hold' },
  { id: 'hold', label: '판단 보류', criterion: '증거가 부족·상충하거나 허용 범위 밖이다. 도구·변경을 수행하지 않는다.', tools: [], kind: 'hold' },
]);
const COVERED_TOOL_IDS = Object.freeze([...new Set(ROUTES.flatMap(r => r.tools))]);
const READ_NAMESPACES = Object.freeze(['polyon-rcc', 'polyon-rcc-data', 'polyon-rcc-change']);
const TARGET_KINDS = Object.freeze(['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'Service', 'Job', 'CronJob']);
module.exports = { CONTROL_TOOL_IDS, ROUTING_TOOL_IDS, ROUTES, COVERED_TOOL_IDS, READ_NAMESPACES, TARGET_KINDS };
