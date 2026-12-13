import { buildKronTarget } from './presets';
import type { Evaluator } from './types';

export function evaluateGenomeCpu(
  genes: Float32Array,
  geneOffset: number,
  msize: number,
  nrmul: number,
  kron: Float32Array,
): number {
  const d2 = msize * msize;
  const matFloats = d2 * nrmul;
  const aBase = geneOffset;
  const bBase = geneOffset + matFloats;
  const cBase = geneOffset + 2 * matFloats;

  let err = 0;
  let kp = 0;

  for (let ij = 0; ij < d2; ij++) {
    for (let kl = 0; kl < d2; kl++) {
      for (let mn = 0; mn < d2; mn++) {
        const s1 = kron[kp++];
        let s2 = 0;
        for (let r = 0; r < nrmul; r++) {
          const rOff = r * d2;
          s2 += genes[aBase + rOff + ij] * genes[bBase + rOff + kl] * genes[cBase + rOff + mn];
        }
        const diff = s2 - s1;
        err += diff * diff;
      }
    }
  }

  return 1 / (1 + err);
}

export class CpuEvaluator implements Evaluator {
  readonly kind = 'cpu' as const;
  private cachedMsize = 0;
  private cachedKron: Float32Array = new Float32Array(0);

  async evaluateBatch(
    genes: Float32Array,
    count: number,
    msize: number,
    nrmul: number,
  ): Promise<Float32Array> {
    if (this.cachedMsize !== msize) {
      this.cachedMsize = msize;
      this.cachedKron = buildKronTarget(msize);
    }

    const stride = msize * msize * nrmul * 3;
    const scores = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      scores[i] = evaluateGenomeCpu(genes, i * stride, msize, nrmul, this.cachedKron);
    }
    return scores;
  }

  dispose(): void {
    // Nothing to release on CPU
  }
}
