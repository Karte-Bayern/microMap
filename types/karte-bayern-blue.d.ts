import vector = require('./vector');

declare function karteBayernBlueStyle(options?: karteBayernBlueStyle.Options): karteBayernBlueStyle.Profile;
declare namespace karteBayernBlueStyle {
  type Theme = 'warm' | 'light' | 'dark' | 'night' | 'contrast';
  const themes: Theme[];
  interface Options {
    theme?: Theme;
    showOutdoorPaths?: boolean;
    showDensePoints?: boolean;
    buildings?: boolean;
    extrudeBuildings?: boolean;
    buildingHeight?: number;
  }
  interface Profile extends vector.CompactStyle {
    name: string;
    tileSchema: 'karte-bayern-v1';
    background: string;
  }
  function validateTileJSON(tileJSON: unknown): { valid: boolean; errors: string[]; warnings: string[] };
}
export = karteBayernBlueStyle;
