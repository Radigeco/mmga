import { describe, expect, it } from 'vitest';
import { CpuEvaluator } from '../src/cpu-eval';
import { snapCoefficients, SteadyStateGa } from '../src/ga';
import { getKnownSolution, PRESETS } from '../src/presets';

describe('MMGA tensor evaluator & GA', () => {
  it('scores exact Strassen 2x2x7 at 1.0', async () => {
    const ev = new CpuEvaluator();
    const strassen = getKnownSolution('2x2x7')!;
    const scores = await ev.evaluateBatch(strassen, 1, 2, 7);
    expect(scores[0]).toBeCloseTo(1.0, 6);
  });

  it('scores exact Laderman 3x3x23 at 1.0', async () => {
    const ev = new CpuEvaluator();
    const laderman = getKnownSolution('3x3x23')!;
    const scores = await ev.evaluateBatch(laderman, 1, 3, 23);
    expect(scores[0]).toBeCloseTo(1.0, 6);
  });

  it('scores zero genome strictly below 1.0', async () => {
    const ev = new CpuEvaluator();
    const zeros = new Float32Array(PRESETS['2x2x7'].geneLength);
    const scores = await ev.evaluateBatch(zeros, 1, 2, 7);
    expect(scores[0]).toBeGreaterThan(0);
    expect(scores[0]).toBeLessThan(0.5);
  });

  it('snaps coefficients to half-integers and runs SteadyStateGa', async () => {
    const snapped = snapCoefficients(new Float32Array([0.92, -0.48, 0.1, -0.99]));
    expect(Array.from(snapped)).toEqual([1, -0.5, 0, -1]);

    const ev = new CpuEvaluator();
    const ga = new SteadyStateGa(PRESETS['2x2x7'], {
      popSize: 32,
      pmut: 0.02,
      pcross: 0.85,
      prepl: 0.5,
    });
    const s0 = await ga.initialize(ev);
    let prevBest = s0.bestScore;
    for (let i = 0; i < 5; i++) {
      const s = await ga.step(ev);
      expect(s.bestScore).toBeGreaterThanOrEqual(prevBest);
      prevBest = s.bestScore;
    }
  });
});
