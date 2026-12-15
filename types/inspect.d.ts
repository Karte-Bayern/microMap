/** Validate unknown GeoJSON input before passing it to the renderer. */
declare function inspect(data: unknown, options?: inspect.Options): inspect.Report;
declare namespace inspect {
  interface Options { maxFeatures?: number; maxCoordinates?: number; maxIssues?: number; }
  interface Issue {
    severity: 'error' | 'warning';
    code: 'input' | 'feature' | 'feature-limit' | 'geometry' | 'geometry-depth' | 'geometry-type'
      | 'coordinate' | 'coordinates' | 'coordinate-limit' | 'mercator-range' | 'line-length'
      | 'polygon' | 'ring-length' | 'ring-open' | 'self-intersection';
    featureIndex: number;
    featureId: unknown;
    path: string;
    message: string;
  }
  interface Report { valid: boolean; featureCount: number; coordinateCount: number; issues: Issue[]; }
}
export = inspect;
