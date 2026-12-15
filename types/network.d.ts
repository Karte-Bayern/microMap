import microMap = require('./micromap');
import formats = require('./formats');

declare function network(graph: network.Graph, options?: { defaultSpeedKph?: number }): network.Network;
declare namespace network {
  type Id = string | number;
  type Position = microMap.LonLat | { lng: number; lat: number };
  type Endpoint = Id | { id: Id } | Position;
  type Properties = Record<string, unknown>;
  type NodeInput = { id?: Id; properties?: Properties } & ({ coordinates: Position } | { position: Position });
  interface EdgeInput {
    id?: Id;
    from: Id;
    to: Id;
    coordinates?: Position[];
    distance?: number;
    cost?: number | null;
    time?: number | null;
    speedKph?: number | null;
    modes?: string[] | null;
    oneWay?: boolean;
    closed?: boolean;
    properties?: Properties;
  }
  interface Graph { nodes: NodeInput[]; edges: EdgeInput[]; }
  interface Node { id: string; coordinates: microMap.LonLat; properties: Properties; }
  interface Traversal extends Required<Omit<EdgeInput, 'coordinates' | 'closed' | 'oneWay'>> {
    id: string;
    from: string;
    to: string;
  }
  interface Edge extends Traversal { coordinates: microMap.LonLat[]; closed: boolean; oneWay: boolean; }
  interface Settings {
    mode?: string;
    maxCost?: number;
    /** Time is in seconds, distance in metres. Returning Infinity blocks the edge. */
    cost?: 'cost' | 'time' | 'distance' | ((edge: Traversal, from: string, to: string) => number);
  }
  interface Route {
    coordinates: microMap.LonLat[];
    cost: number;
    distance: number;
    nodeIds: string[];
    edgeIds: string[];
    startDistance: number;
  }
  interface Reachable extends formats.FeatureCollection {
    nodeIds: string[];
    origin: microMap.LonLat;
    maxCost: number;
  }
  interface Network {
    closest(position: Position): { node: Node; distance: number };
    route(from: Endpoint, to: Endpoint, settings?: Settings): Route | null;
    reachable(origin: Endpoint, settings: Settings & { maxCost: number }): Reachable;
    setEdgeState(id: Id, patch: Pick<EdgeInput, 'closed' | 'cost' | 'properties'>): this;
    getGraph(): { nodes: Node[]; edges: Edge[] };
    getNodeCount(): number;
    getEdgeCount(): number;
  }
}
export = network;
