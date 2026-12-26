export interface BuildDependency {
  name: string; version: string; path: string; integrity: string; tarball: string;
  license: string; bytes: number; scriptsIgnored: boolean;
  files: Array<{ path: string; bytes: number; sha256: string }>;
}
export type BuildGateId = 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6';
