import fs from 'node:fs';
import yaml from 'js-yaml';

// Uses the existing, verified Grafana datasource. No credential is embedded.
const datasource = { type: 'prometheus', uid: 'prometheus' };
const definitions = [
  ['Application health · 1 = healthy', 'argocd_app_info{project="rcc-platform",health_status="Healthy"}', '{{name}}', 'stat'],
  ['Desired/live agreement · 1 = synced', 'argocd_app_info{project="rcc-platform",sync_status="Synced"}', '{{name}}', 'stat'],
  ['Metrics availability', 'up{namespace="argocd",service=~"argocd-metrics|argocd-server-metrics|argocd-repo-server"}', '{{service}}', 'stat'],
  ['Argo CD memory', 'sum by (pod) (container_memory_working_set_bytes{namespace="argocd",container!="",container!="POD"})', '{{pod}}', 'timeseries', 'bytes'],
  ['Argo CD CPU cores', 'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="argocd",container!="",container!="POD"}[5m]))', '{{pod}}', 'timeseries', 'cores'],
  ['Pending/firing Argo CD alerts', 'ALERTS{alertname=~"RccArgo.*",alertstate=~"pending|firing"}', '{{alertname}} · {{alertstate}}', 'timeseries'],
];
const dashboard = {
  uid: 'rcc-argocd-cc1', title: 'RCC · CC1 Argo CD delivery', schemaVersion: 39,
  version: 1, tags: ['rcc', 'argocd', 'cc1'], editable: false,
  timezone: 'Asia/Seoul', refresh: '30s', time: { from: 'now-24h', to: 'now' },
  panels: definitions.map(([title, expr, legendFormat, type, unit], index) => ({
    id: index + 1, title, type, datasource,
    gridPos: { x: index % 3 * 8, y: Math.floor(index / 3) * 9, w: 8, h: 9 },
    targets: [{ refId: 'A', expr, legendFormat, datasource, instant: type === 'stat', range: type !== 'stat' }],
    fieldConfig: { defaults: { unit: unit || 'short', min: 0 }, overrides: [] },
    options: type === 'stat' ? { reduceOptions: { calcs: ['lastNotNull'], values: false }, colorMode: 'value', graphMode: 'none' } : {},
    description: 'Health, synchronization and application verification are separate. No data is not a successful check.',
  })),
};
const configMap = {
  apiVersion: 'v1', kind: 'ConfigMap', metadata: {
    name: 'rcc-argocd-dashboard', namespace: 'argocd',
    labels: { grafana_dashboard: '1', 'rcc.polyon.io/delivery-owner': 'bootstrap' },
  }, data: { 'rcc-argocd-cc1.json': JSON.stringify(dashboard, null, 2) },
};
if (!process.argv[2]) throw new Error('Usage: build-dashboard.mjs <output.yaml>');
fs.writeFileSync(process.argv[2], yaml.dump(configMap, { lineWidth: -1 }));
console.log(JSON.stringify({ dashboardUid: dashboard.uid, panels: dashboard.panels.length, datasourceUid: datasource.uid }));
