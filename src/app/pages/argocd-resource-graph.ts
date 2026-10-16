import type { ArgoApplication, ArgoNode } from './argocd-native-model.ts';

export interface GraphItem { node: ArgoNode; x: number; y: number; root: boolean; context: boolean; children: number; height: number }
export interface GraphEdge { from: string; to: string; path: string; managed: boolean }
export interface ResourceGraph { nodes: GraphItem[]; edges: GraphEdge[]; width: number; height: number; matches: number }
export interface GraphFilter { query: string; kind: string; health: string }
export const NODE_WIDTH = 252, NODE_HEIGHT = 82;
const order = (n: ArgoNode) => ['Service','Deployment','StatefulSet','DaemonSet','ReplicaSet','Pod'].indexOf(n.kind);
const compare = (a: ArgoNode, b: ArgoNode) => order(a) - order(b) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);

// Only observed parent relationships become owner edges. The application root
// uses a separate managed edge: Argo tracking is not a Kubernetes ownerReference.
export function resourceGraph(app: ArgoApplication, input: ArgoNode[], filter: GraphFilter, collapsed: ReadonlySet<string>, measuredHeight = NODE_HEIGHT): ResourceGraph {
  const nodeHeight = Math.max(NODE_HEIGHT,Number.isFinite(measuredHeight) ? measuredHeight : NODE_HEIGHT), rowStep = nodeHeight + 30;
  const all = new Map(input.map(n => [n.uid, n]));
  const query = filter.query.trim().toLocaleLowerCase();
  const matches = new Set(input.filter(n => (!query || [n.name,n.kind,n.namespace].some(v => v.toLocaleLowerCase().includes(query))) && (!filter.kind || n.kind === filter.kind) && (!filter.health || n.health === filter.health)).map(n => n.uid));
  const included = new Set(matches), queue = [...matches];
  while (queue.length) for (const uid of all.get(queue.shift()!)?.parents || []) if (all.has(uid) && !included.has(uid)) { included.add(uid); queue.push(uid); }
  const nodes = [...included].map(uid => all.get(uid)!).sort(compare);
  const children = (uid: string) => nodes.filter(n => n.parents.includes(uid));
  const placed = new Map<string, GraphItem>();
  let row = 0;
  const visit = (node: ArgoNode, depth: number): GraphItem => {
    const item: GraphItem = {node,x:24 + depth * 332,y:0,root:false,context:!matches.has(node.uid),children:children(node.uid).length,height:nodeHeight};
    placed.set(node.uid,item);
    const branches: GraphItem[] = [];
    if (!collapsed.has(node.uid)) for (const child of children(node.uid)) if (!placed.has(child.uid)) branches.push(visit(child,depth + 1));
    item.y = branches.length ? (branches[0].y + branches.at(-1)!.y) / 2 : 24 + row++ * rowStep;
    return item;
  };
  // Depth-first layout remains bounded for missing parents, shared children and
  // cycles. A collapsed subtree is not reintroduced as a disconnected root.
  const top = nodes.filter(n => !n.parents.some(uid => included.has(uid)));
  for (const node of top) if (!placed.has(node.uid)) visit(node,1);
  const reachable = new Set<string>();
  const mark = (uid: string) => { if (reachable.has(uid)) return; reachable.add(uid); for (const child of children(uid)) mark(child.uid); };
  for (const node of top) mark(node.uid);
  for (const node of nodes) if (!placed.has(node.uid) && !reachable.has(node.uid)) { visit(node,1); mark(node.uid); }
  const root: GraphItem = {node:{uid:'application:' + app.name,group:'argoproj.io',kind:'Application',name:app.name,namespace:'argocd',health:app.health || 'Unknown',parents:[],createdAt:null,message:'',info:[]},x:24,y:row ? 24 + (row - 1) * rowStep / 2 : 24,root:true,context:false,children:top.length,height:nodeHeight};
  const items = [root,...placed.values()];
  const edges: GraphEdge[] = [];
  const edge = (a: GraphItem, b: GraphItem, managed = false) => {
    const x = a.x + NODE_WIDTH, y = a.y + a.height / 2, end = b.y + b.height / 2, middle = x + 40;
    edges.push({from:a.node.uid,to:b.node.uid,managed,path:`M ${x} ${y} H ${middle} V ${end} H ${b.x}`});
  };
  for (const item of placed.values()) {
    const parents = item.node.parents.map(uid => placed.get(uid)).filter((p): p is GraphItem => !!p && p !== item && !collapsed.has(p.node.uid));
    if (parents.length) for (const parent of parents) edge(parent,item);
    else edge(root,item,true);
  }
  return {nodes:items,edges,width:Math.max(...items.map(n => n.x)) + NODE_WIDTH + 24,height:Math.max(...items.map(n => n.y + n.height)) + 24,matches:matches.size};
}
