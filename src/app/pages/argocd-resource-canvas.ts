import { ChangeDetectionStrategy, Component, afterRenderEffect, computed, ElementRef, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CarbonIcon } from '../os/carbon-icon';
import { MANAGEMENT_CARBON_ICONS } from '../os/management-carbon-icons';
import type { ArgoApplication, ArgoNode } from './argocd-native-model';
import { argoLabel, argoTone } from './argocd-native-model';
import { NODE_HEIGHT, NODE_WIDTH, resourceGraph } from './argocd-resource-graph';
export type ResourceView = 'tree' | 'list' | 'pods';

@Component({selector:'os-argocd-resource-canvas',imports:[FormsModule,CarbonIcon],templateUrl:'./argocd-resource-canvas.html',styleUrl:'./argocd-resource-canvas.scss',changeDetection:ChangeDetectionStrategy.OnPush,host:{'[class.tree-canvas]':"view() === 'tree'",'[class.canvas-expanded]':"view() === 'tree' && expanded()"}})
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
  readonly expanded = signal(false);
  readonly filtersOpen = signal(false);
  readonly pan = signal({x:0,y:0});
  private readonly viewport = viewChild<ElementRef<HTMLDivElement>>('viewport');
  private readonly viewportSize = signal({width:0,height:0});
  private fitted = '';
  private readonly watchViewport = afterRenderEffect(onCleanup => {
    const el = this.viewport()?.nativeElement;
    if (!el) return;
    const measure = () => {
      const next = {width:el.clientWidth,height:el.clientHeight};
      untracked(() => {
        const old = this.viewportSize();
        if (old.width !== next.width || old.height !== next.height) this.viewportSize.set(next);
      });
    };
    this.fitted = '';
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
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
  private cameraApplication = '';
  private readonly positionGraph = afterRenderEffect(() => {
    const viewport = this.viewport(), graph = this.graph(), size = this.viewportSize();
    if (!viewport || !size.width || !size.height) return;
    const name=this.application().name;
    const key = JSON.stringify([name,size,graph.width,graph.height,
      graph.nodes.map(item => [item.node.uid,item.x,item.y,item.height])]);
    if (key !== this.fitted) {
      this.fitted = key;
      untracked(() => {
        // A canvas grows to the full relationship bounds. Opening or resizing
        // never scales nodes down; only explicit zoom controls change scale.
        if (this.cameraApplication !== name) { this.cameraApplication=name;this.zoom.set(1); }
        this.centreRoot();
      });
    }
  });
  private drag: {id:number;x:number;y:number;left:number;top:number} | null = null;
  icon(node: ArgoNode) { return this.icons[node.kind === 'Pod' ? 'kubernetes-pod' : node.kind === 'Service' ? 'network-3' : node.kind === 'ReplicaSet' ? 'replicate' : node.kind === 'Application' ? 'application' : 'deployment-pattern']; }
  sync(node: ArgoNode) { return this.application().resources?.find(r => r.name === node.name && r.kind === node.kind && r.namespace === node.namespace && r.group === node.group)?.sync || ''; }
  info(node: ArgoNode, name: string) { return node.info.find(i => i.name === name)?.value || ''; }
  toggle(uid: string) { const next = new Set(this.collapsed()); if (next.has(uid)) next.delete(uid); else next.add(uid); this.collapsed.set(next); }
  expandAll() { this.collapsed.set(new Set()); }
  collapseAll() { this.collapsed.set(new Set(this.nodes().filter(n => this.nodes().some(c => c.parents.includes(n.uid))).map(n => n.uid))); }
  setZoom(value: number, anchor?: {x:number;y:number}) {
    const el = this.viewport()?.nativeElement;
    if (!el || !Number.isFinite(value)) return;
    const next = Math.min(1.6,Math.max(.0001,value));
    const centre = anchor || {x:el.clientWidth/2,y:el.clientHeight/2};
    const ratio = next / this.zoom(), pan = this.pan();
    this.pan.set({x:centre.x-(centre.x-pan.x)*ratio,y:centre.y-(centre.y-pan.y)*ratio});
    this.zoom.set(next);
  }
  private centreRoot() {
    const el=this.viewport()?.nativeElement;
    if (!el) return;
    const root=this.graph().nodes[0], scale=this.zoom();
    this.pan.set({x:Math.max(8,Math.min(16,(el.clientWidth-NODE_WIDTH*scale)/2))-root.x*scale,y:Math.max(58,(el.clientHeight-58)/2+58)-(root.y+root.height/2)*scale});
  }
  resetView() { this.zoom.set(1);this.centreRoot(); }
  toggleExpanded() { this.expanded.update(value => !value); }
  wheel(event: WheelEvent) {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const rect = this.viewport()!.nativeElement.getBoundingClientRect();
      this.setZoom(this.zoom()*Math.exp(-event.deltaY*.002),{x:event.clientX-rect.left,y:event.clientY-rect.top});
    } else {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport()!.nativeElement.clientHeight : 1;
      const pan = this.pan();
      this.pan.set({x:pan.x-event.deltaX*unit,y:pan.y-event.deltaY*unit});
    }
  }
  keydown(event: KeyboardEvent) {
    if (event.target !== this.viewport()?.nativeElement) return;
    const direction:Record<string,{x:number;y:number}> = {
      ArrowLeft:{x:40,y:0},ArrowRight:{x:-40,y:0},ArrowUp:{x:0,y:40},ArrowDown:{x:0,y:-40},
    };
    if (direction[event.key]) {
      event.preventDefault(); const pan=this.pan(), delta=direction[event.key];
      this.pan.set({x:pan.x+delta.x,y:pan.y+delta.y});
    } else if (['+','=','-','0','Home'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Home') this.resetView();
      else this.setZoom(event.key === '0' ? 1 : this.zoom()*(event.key === '-' ? 1/1.2 : 1.2));
    }
  }
  pointerDown(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest('button,a,input,select')) return;
    const el=this.viewport()!.nativeElement, pan=this.pan();
    this.drag={id:event.pointerId,x:event.clientX,y:event.clientY,left:pan.x,top:pan.y};
    el.setPointerCapture(event.pointerId);
  }
  pointerMove(event: PointerEvent) {
    if (!this.drag || this.drag.id !== event.pointerId) return;
    this.pan.set({x:this.drag.left+event.clientX-this.drag.x,y:this.drag.top+event.clientY-this.drag.y});
  }
  pointerUp(event: PointerEvent) {
    const el=this.viewport()?.nativeElement;
    if (el?.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    this.drag=null;
  }
}
