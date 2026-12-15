import microMap = require('./micromap');
import vector = require('./vector');

declare function mmt(map: microMap.MicroMap, options: Omit<vector.Options, 'decodeTile'>): vector.Renderer;
declare namespace mmt {
  const version: 1;
  interface Limits {
    maxBytes?: number;
    maxLayers?: number;
    maxFeatures?: number;
    maxColumns?: number;
    maxStrings?: number;
    maxVertices?: number;
  }
  function decode(input: ArrayBuffer | Uint8Array, options?: Limits): vector.DecodedTile;
}
export = mmt;
