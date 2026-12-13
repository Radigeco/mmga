export type PresetKey = '2x2x7' | '3x3x23' | '3x3x22' | '2x2x8';
export type BackendChoice = 'auto' | 'webgpu' | 'cpu';
export type ActiveBackend = 'webgpu' | 'cpu';

export interface ProblemConfig {
  key: PresetKey;
  label: string;
  msize: number;
  nrmul: number;
  geneLength: number;
}

export interface GaParams {
  popSize: number;
  pmut: number;
  pcross: number;
  prepl: number;
}

export interface GenerationStats {
  generation: number;
  bestScore: number;
  avgScore: number;
  worstScore: number;
  evalsPerSec: number;
  backend: ActiveBackend;
  bestGenes: Float32Array;
}

export interface Evaluator {
  readonly kind: ActiveBackend;
  evaluateBatch(genes: Float32Array, count: number, msize: number, nrmul: number): Promise<Float32Array>;
  dispose(): void;
}
