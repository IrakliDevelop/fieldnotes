export type FlowDirection = 'TB' | 'BT' | 'LR' | 'RL';

export type FlowShape =
  | 'rect'
  | 'round'
  | 'stadium'
  | 'subroutine'
  | 'cylinder'
  | 'circle'
  | 'double-circle'
  | 'diamond'
  | 'hexagon'
  | 'lean-right'
  | 'lean-left'
  | 'trapezoid'
  | 'trapezoid-alt'
  | 'flag';

export interface FlowNode {
  id: string;
  label: string;
  shape: FlowShape;
  link?: string;
}

export interface FlowEdgeEnd {
  kind: 'node' | 'group';
  id: string;
}

export interface FlowEdge {
  from: FlowEdgeEnd;
  to: FlowEdgeEnd;
  label?: string;
  stroke: 'solid' | 'dashed';
  width: 'normal' | 'thick';
  line: number;
}

/** An innermost subgraph, drawn as a frame. */
export interface FlowGroup {
  id: string;
  title: string;
  nodeIds: string[];
}

/** The title of a subgraph around other subgraphs, drawn above all the nodes inside it. */
export interface FlowTitle {
  text: string;
  nodeIds: string[];
}

/** Text that was left out of the drawing. */
export interface MermaidNotice {
  line: number;
  what: string;
}

/** Text that is drawn differently from Mermaid. */
export interface MermaidApproximation extends MermaidNotice {
  drawnAs: string;
}

export interface Flowchart {
  direction: FlowDirection;
  nodes: FlowNode[];
  edges: FlowEdge[];
  groups: FlowGroup[];
  titles: FlowTitle[];
  ignored: MermaidNotice[];
  approximated: MermaidApproximation[];
}
