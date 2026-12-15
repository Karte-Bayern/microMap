import microMap = require('./micromap');
import vector = require('./vector');

declare function mlt(map: microMap.MicroMap, options: mlt.Options, decoder?: mlt.Decoder): vector.Renderer;
declare namespace mlt {
  interface Feature {
    id?: vector.Id | null;
    properties?: Record<string, vector.Scalar>;
    geometry: {
      type: 0 | 1 | 2 | 3 | 4 | 5;
      coordinates: Array<Array<microMap.Point | { x: number; y: number }>>;
    };
  }
  interface FeatureTable {
    name: string;
    extent?: number;
    getFeatures(): Feature[];
  }
  type Decoder = (bytes: Uint8Array, metadata: undefined, decodeGeometry: true) => FeatureTable[] | Promise<FeatureTable[]>;
  interface Options extends Omit<vector.Options, 'decodeTile'> { mltDecoder?: Decoder; }
  function normalize(tables: FeatureTable[]): vector.DecodedTile;
}
export = mlt;
