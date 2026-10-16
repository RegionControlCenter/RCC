import { ChangeDetectionStrategy, Component, afterRenderEffect, computed, ElementRef, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CarbonIcon } from '../os/carbon-icon';
import { MANAGEMENT_CARBON_ICONS } from '../os/management-carbon-icons';
import type { ArgoApplication, ArgoNode } from './argocd-native-model';
import { argoLabel, argoTone } from './argocd-native-model';
import { NODE_HEIGHT, NODE_WIDTH, resourceGraph } from './argocd-resource-graph';
export type ResourceView = 'tree' | 'list' | 'pods';

@Component({selector:'os-argocd-resource-canvas',imports:[FormsModule,CarbonIcon],templateUrl:'./argocd-resource-canvas.html',styleUrl:'./argocd-resource-canvas.scss',changeDetection:ChangeDetectionStrategy.OnPush,host:{'[class.tree-canvas]':"view() === 'tree'"}})
export class ArgoResourceCanvas {
  readonly application = input.required<ArgoApplication>();
  readonly nodes = input.required<ArgoNode[]>();
  readonly view = input<ResourceView>('tree');
  readonly selected = input('');
  readonly inspect = output<ArgoNode>();
  readonly query = signal(''); readonly kind = signal(''); readonly health = signal('');
  private readonly nodeHeight = signal(NODE_HEIGHT);
  readonly zoom = signal(1); readonly collapsed = signal<ReadonlySet<string>>(new Set());
  readonly kinds = computed(() => [...new Set(this.nodes().map(n => n.kind))].sort());
  readonly graph = computed(() => resourceGraph(this.application(),this.nodes(),{query:this.query(),kind:this.kind(),health:this.health()},this.collapsed(),this.nodeHeight()));
  readonly rows = computed(() => this.nodes().filter(n => (!this.query().trim() || [n.name,n.kind,n.namespace].some(v => v.toLowerCase().includes(this.query().trim().toLowerCase()))) && (!this.kind() || n.kind === this.kind()) && (!this.health() || n.health === this.health()) && (this.view() !== 'pods' || n.kind === 'Pod')).sort((a,b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)));
  readonly icons = MANAGEMENT_CARBON_ICONS;
  readonly label = argoLabel; readonly tone = argoTone;
  readonly canvasWidth = computed(() => Math.ceil(this.graph().width * this.zoom()) + 32);
  readonly canvasHeight = computed(() => Math.ceil(this.graph().height * this.zoom()) + 32);
  private readonly viewport = viewChild<ElementRef<HTMLDivElement>>('viewport');
  private opened = '';
  private readonly openAtFullSize = afterRenderEffect(() => {
    const el=this.viewport(), name=this.application().name;
    if (!el) { this.opened='';return; }
    if (this.opened !== name) { this.opened=name;untracked(() => this.zoom.set(1)); }
  });
  private readonly measureLabels = afterRenderEffect(onCleanup => {
    const viewport = this.viewport()?.nativeElement;
    this.graph(); // Re-observe newly rendered, filtered or expanded labels.
    if (!viewport) return;
    const labels = [...viewport.querySelectorAll<HTMLElement>('.node-text')];
    const measure = () => {
      // offsetHeight is the unscaled, fully wrapped text height. Uniform rows
      // use the tallest card, so every full name and owner edge stays clear.
      const height = Math.max(NODE_HEIGHT,...labels.map(label => label.offsetHeight + 26));
      untracked(() => { if (height !== this.nodeHeight()) this.nodeHeight.set(height); });
    };
    measure();
    const observer = new ResizeObserver(measure);
    labels.forEach(label => observer.observe(label));
    onCleanup(() => observer.disconnect());
  });
  icon(node: ArgoNode) { return this.icons[node.kind === 'Pod' ? 'kubernetes-pod' : node.kind === 'Service' ? 'network-3' : node.kind === 'ReplicaSet' ? 'replicate' : node.kind === 'Application' ? 'application' : 'deployment-pattern']; }
  sync(node: ArgoNode) { return this.application().resources?.find(r => r.name === node.name && r.kind === node.kind && r.namespace === node.namespace && r.group === node.group)?.sync || ''; }
  info(node: ArgoNode, name: string) { return node.info.find(i => i.name === name)?.value || ''; }
  toggle(uid: string) { const next = new Set(this.collapsed()); if (next.has(uid)) next.delete(uid); else next.add(uid); this.collapsed.set(next); }
  expandAll() { this.collapsed.set(new Set()); }
  collapseAll() { this.collapsed.set(new Set(this.nodes().filter(n => this.nodes().some(c => c.parents.includes(n.uid))).map(n => n.uid))); }
  setZoom(value: number) { if (Number.isFinite(value)) this.zoom.set(Math.min(1.6,Math.max(.1,value))); }
  resetView() { this.zoom.set(1); }
  wheel(event: WheelEvent) {
    if (event.ctrlKey || event.metaKey) { event.preventDefault();this.setZoom(this.zoom()*Math.exp(-event.deltaY*.002)); }
    // Normal wheel input scrolls the outer page, never an inner canvas.
  }
  keydown(event: KeyboardEvent) {
    if (event.target !== this.viewport()?.nativeElement || !['+','=','-','0','Home'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home' || event.key === '0') this.resetView();
    else this.setZoom(this.zoom()*(event.key === '-' ? 1/1.2 : 1.2));
  }
}
