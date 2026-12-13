import type { Evaluator, GaParams, GenerationStats, ProblemConfig } from './types';

function randGaussian(): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function clampGene(val: number): number {
  return val < -1 ? -1 : val > 1 ? 1 : val;
}

/** Snap continuous tensor weights to clean bilinear constants {-1, -0.5, 0, 0.5, 1}. */
export function snapCoefficients(genes: Float32Array): Float32Array {
  const out = new Float32Array(genes.length);
  for (let i = 0; i < genes.length; i++) {
    out[i] = Math.round(genes[i] * 2) / 2;
  }
  return out;
}

export class SteadyStateGa {
  private problem: ProblemConfig;
  private params: GaParams;
  private popGenes: Float32Array;
  private popScores: Float32Array;
  private childGenes: Float32Array;
  private order: Int32Array;
  private generation = 0;
  private bestScore = 0;

  constructor(problem: ProblemConfig, params: GaParams) {
    this.problem = problem;
    this.params = { ...params };
    const total = params.popSize * problem.geneLength;
    this.popGenes = new Float32Array(total);
    this.popScores = new Float32Array(params.popSize);
    this.childGenes = new Float32Array(total);
    this.order = new Int32Array(params.popSize);
    this.initRandomPopulation();
  }

  private initRandomPopulation(): void {
    for (let i = 0; i < this.popGenes.length; i++) {
      this.popGenes[i] = Math.random() * 2 - 1;
    }
    this.generation = 0;
    this.bestScore = 0;
  }

  updateParams(next: Partial<GaParams>): void {
    Object.assign(this.params, next);
  }

  private tournamentSelect(k = 3): number {
    const n = this.params.popSize;
    let bestIdx = (Math.random() * n) | 0;
    let bestVal = this.popScores[bestIdx];
    for (let i = 1; i < k; i++) {
      const idx = (Math.random() * n) | 0;
      if (this.popScores[idx] > bestVal) {
        bestVal = this.popScores[idx];
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  async initialize(evaluator: Evaluator): Promise<GenerationStats> {
    const t0 = performance.now();
    const scores = await evaluator.evaluateBatch(
      this.popGenes,
      this.params.popSize,
      this.problem.msize,
      this.problem.nrmul,
    );
    this.popScores.set(scores);
    const dtSec = Math.max((performance.now() - t0) / 1000, 1e-4);
    return this.collectStats(this.params.popSize / dtSec, evaluator);
  }

  async step(evaluator: Evaluator): Promise<GenerationStats> {
    const t0 = performance.now();
    const n = this.params.popSize;
    const len = this.problem.geneLength;
    const nChildren = Math.max(2, Math.floor(n * this.params.prepl));
    const amp = Math.max(0.005, Math.min(1.0, 1.0 - this.bestScore));

    for (let c = 0; c < nChildren; c++) {
      const mom = this.tournamentSelect(3);
      const dad = this.tournamentSelect(3);
      const momOff = mom * len;
      const dadOff = dad * len;
      const dstOff = c * len;

      if (Math.random() < this.params.pcross) {
        const cut = (Math.random() * len) | 0;
        for (let j = 0; j < len; j++) {
          this.childGenes[dstOff + j] = j < cut ? this.popGenes[momOff + j] : this.popGenes[dadOff + j];
        }
      } else {
        this.childGenes.set(this.popGenes.subarray(momOff, momOff + len), dstOff);
      }

      const expectedMut = this.params.pmut * len;
      if (expectedMut < 1) {
        for (let j = 0; j < len; j++) {
          if (Math.random() < this.params.pmut) {
            this.childGenes[dstOff + j] = clampGene(this.childGenes[dstOff + j] + amp * randGaussian());
          }
        }
      } else {
        const count = Math.floor(expectedMut);
        for (let m = 0; m < count; m++) {
          const j = (Math.random() * len) | 0;
          this.childGenes[dstOff + j] = clampGene(this.childGenes[dstOff + j] + amp * randGaussian());
        }
      }
    }

    const childScores = await evaluator.evaluateBatch(
      this.childGenes,
      nChildren,
      this.problem.msize,
      this.problem.nrmul,
    );

    // Sort population indices ascending so worst individuals are replaced first (elitism preserved)
    for (let i = 0; i < n; i++) this.order[i] = i;
    this.order.sort((a, b) => this.popScores[a] - this.popScores[b]);

    for (let c = 0; c < nChildren; c++) {
      const targetIdx = this.order[c];
      if (childScores[c] >= this.popScores[targetIdx] || Math.random() < 0.05) {
        this.popGenes.set(this.childGenes.subarray(c * len, (c + 1) * len), targetIdx * len);
        this.popScores[targetIdx] = childScores[c];
      }
    }

    this.generation += 1;
    const dtSec = Math.max((performance.now() - t0) / 1000, 1e-4);
    return this.collectStats(nChildren / dtSec, evaluator);
  }

  private collectStats(evalsPerSec: number, evaluator: Evaluator): GenerationStats {
    const n = this.params.popSize;
    const len = this.problem.geneLength;
    let bestIdx = 0;
    let best = -Infinity;
    let worst = Infinity;
    let sum = 0;

    for (let i = 0; i < n; i++) {
      const s = this.popScores[i];
      sum += s;
      if (s > best) {
        best = s;
        bestIdx = i;
      }
      if (s < worst) worst = s;
    }

    this.bestScore = best;
    const bestGenes = new Float32Array(this.popGenes.subarray(bestIdx * len, (bestIdx + 1) * len));

    return {
      generation: this.generation,
      bestScore: best,
      avgScore: sum / n,
      worstScore: worst,
      evalsPerSec,
      backend: evaluator.kind,
      bestGenes,
    };
  }
}
