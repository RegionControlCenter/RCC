import { ChangeDetectionStrategy, Component, afterRenderEffect, computed, ElementRef, input, output, signal, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CarbonIcon } from '../os/carbon-icon';
import { MANAGEMENT_CARBON_ICONS } from '../os/management-carbon-icons';
import type { ArgoApplication, ArgoNode } from './argocd-native-model';
import { argoLabel, argoTone } from './argocd-native-model';
import { resourceGraph } from './argocd-resource-graph';
export type ResourceView = 'tree' | 'list' | 'pods';

@Component({selector:'os-argocd-resource-canvas',imports:[FormsModule,CarbonIcon],templateUrl:'./argocd-resource-canvas.html',styleUrl:'./argocd-resource-canvas.scss',changeDetection:ChangeDetectionStrategy.OnPush})
export class ArgoResourceCanvas {
  readonly application = input.required<ArgoApplication>();
  readonly nodes = input.required<ArgoNode[]>();
  readonly view = input<ResourceView>('tree');
  readonly selected = input('');
  readonly inspect = output<ArgoNode>();
  readonly query = signal(''); readonly kind = signal(''); readonly health = signal('');
  readonly zoom = signal(1); readonly collapsed = signal<ReadonlySet<string>>(new Set());
  readonly kinds = computed(() => [...new Set(this.nodes().map(n => n.kind))].sort());
  readonly graph = computed(() => resourceGraph(this.application(),this.nodes(),{query:this.query(),kind:this.kind(),health:this.health()},this.collapsed()));
  readonly rows = computed(() => this.nodes().filter(n => (!this.query().trim() || [n.name,n.kind,n.namespace].some(v => v.toLowerCase().includes(this.query().trim().toLowerCase()))) && (!this.kind() || n.kind === this.kind()) && (!this.health() || n.health === this.health()) && (this.view() !== 'pods' || n.kind === 'Pod')).sort((a,b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)));
  readonly icons = MANAGEMENT_CARBON_ICONS;
  readonly label = argoLabel; readonly tone = argoTone;
  @ViewChild('viewport') private viewport?: ElementRef<HTMLDivElement>;
  private fitted = '';
  private readonly initialFit = afterRenderEffect(() => {
    const name=this.application().name;
    if(this.view() === 'tree' && this.nodes().length && this.viewport && this.fitted !== name) {
      this.fitted=name;
      const el=this.viewport.nativeElement;
      this.setZoom(Math.min(1,(el.clientWidth - 32)/this.graph().width));
      // Preserve legible node labels; centre the application branch instead of
      // shrinking a long ReplicaSet history into unreadable text on first open.
      requestAnimationFrame(()=>{if(el.isConnected)el.scrollTop=Math.max(0,64+(this.graph().nodes[0].y+41)*this.zoom()-el.clientHeight/2);});
    }
  });
  private drag: {id:number;x:number;y:number;left:number;top:number} | null = null;
  icon(node: ArgoNode) { return this.icons[node.kind === 'Pod' ? 'kubernetes-pod' : node.kind === 'Service' ? 'network-3' : node.kind === 'ReplicaSet' ? 'replicate' : node.kind === 'Application' ? 'application' : 'deployment-pattern']; }
  sync(node: ArgoNode) { return this.application().resources?.find(r => r.name === node.name && r.kind === node.kind && r.namespace === node.namespace && r.group === node.group)?.sync || ''; }
  info(node: ArgoNode, name: string) { return node.info.find(i => i.name === name)?.value || ''; }
  toggle(uid: string) { const next = new Set(this.collapsed()); if (next.has(uid)) next.delete(uid); else next.add(uid); this.collapsed.set(next); }
  expandAll() { this.collapsed.set(new Set()); }
  collapseAll() { this.collapsed.set(new Set(this.nodes().filter(n => this.nodes().some(c => c.parents.includes(n.uid))).map(n => n.uid))); }
  setZoom(value: number) { this.zoom.set(Math.min(1.6,Math.max(.05,Math.round(value * 100) / 100))); }
  fit() { const el=this.viewport?.nativeElement;if(!el)return;this.setZoom(Math.min((el.clientWidth - 32)/this.graph().width,(el.clientHeight - 32)/this.graph().height,1));el.scrollTo(0,0); }
  wheel(event: WheelEvent) { if (event.ctrlKey || event.metaKey) { event.preventDefault(); this.setZoom(this.zoom() + (event.deltaY < 0 ? .1 : -.1)); } }
  pointerDown(event: PointerEvent) { if (event.button !== 0 || (event.target as Element).closest('button,a,input,select')) return; const el=this.viewport!.nativeElement;this.drag={id:event.pointerId,x:event.clientX,y:event.clientY,left:el.scrollLeft,top:el.scrollTop};el.setPointerCapture(event.pointerId); }
  pointerMove(event: PointerEvent) { if(!this.drag || this.drag.id!==event.pointerId)return;const el=this.viewport!.nativeElement;el.scrollLeft=this.drag.left+this.drag.x-event.clientX;el.scrollTop=this.drag.top+this.drag.y-event.clientY; }
  pointerUp() { this.drag=null; }
}
