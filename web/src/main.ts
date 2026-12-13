import { FitnessChart } from './chart';
import { CpuEvaluator } from './cpu-eval';
import { snapCoefficients, SteadyStateGa } from './ga';
import { getKnownSolution, PRESETS } from './presets';
import type { BackendChoice, Evaluator, GaParams, GenerationStats, PresetKey } from './types';
import { isWebGpuAvailable, WebGpuEvaluator } from './webgpu-eval';

const TURNSTILE_SITE_KEY = '0x4AAAAAAGuHRRvpMFSdtmVq';

interface TurnstileApi {
  render: (
    container: HTMLElement | string,
    opts: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const backendBadge = $<HTMLSpanElement>('backend-badge');
const presetSelect = $<HTMLSelectElement>('preset-select');
const backendSelect = $<HTMLSelectElement>('backend-select');
const btnStart = $<HTMLButtonElement>('btn-start');
const btnPause = $<HTMLButtonElement>('btn-pause');
const btnReset = $<HTMLButtonElement>('btn-reset');
const btnVerify = $<HTMLButtonElement>('btn-verify-known');
const btnCopy = $<HTMLButtonElement>('btn-copy-genome');
const chkRound = $<HTMLInputElement>('chk-round');

const inpPop = $<HTMLInputElement>('inp-pop');
const inpPmut = $<HTMLInputElement>('inp-pmut');
const inpPcross = $<HTMLInputElement>('inp-pcross');
const inpPrepl = $<HTMLInputElement>('inp-prepl');

const valPop = $<HTMLElement>('val-pop');
const valPmut = $<HTMLElement>('val-pmut');
const valPcross = $<HTMLElement>('val-pcross');
const valPrepl = $<HTMLElement>('val-prepl');

const statGen = $<HTMLElement>('stat-gen');
const statBest = $<HTMLElement>('stat-best');
const statAvg = $<HTMLElement>('stat-avg');
const statSpeed = $<HTMLElement>('stat-speed');
const genomeSummary = $<HTMLElement>('genome-summary');
const genomeOutput = $<HTMLPreElement>('genome-output');
const turnstileGate = $<HTMLElement>('turnstile-gate');
const turnstileWidget = $<HTMLElement>('turnstile-widget');
const turnstileStatus = $<HTMLElement>('turnstile-status');

const chart = new FitnessChart($<HTMLCanvasElement>('fitness-chart'));

let webGpuAvailable = false;
let evaluator: Evaluator = new CpuEvaluator();
let ga: SteadyStateGa | null = null;
let running = false;
let latestGenes: Float32Array | null = null;
let latestRawScore = 0;
let turnstileVerified = false;

function readParams(): GaParams {
  return {
    popSize: Number(inpPop.value),
    pmut: Number(inpPmut.value),
    pcross: Number(inpPcross.value),
    prepl: Number(inpPrepl.value),
  };
}

function syncParamLabels(): void {
  valPop.textContent = inpPop.value;
  valPmut.textContent = Number(inpPmut.value).toFixed(3);
  valPcross.textContent = Number(inpPcross.value).toFixed(2);
  valPrepl.textContent = Number(inpPrepl.value).toFixed(2);
}

async function resolveEvaluator(choice: BackendChoice): Promise<Evaluator> {
  const wantGpu = choice === 'webgpu' || (choice === 'auto' && webGpuAvailable);
  if (wantGpu) {
    try {
      const gpu = await WebGpuEvaluator.create();
      backendBadge.textContent = 'WebGPU Active';
      backendBadge.className = 'badge badge-gpu';
      return gpu;
    } catch (err) {
      if (choice === 'webgpu') {
        alert(err instanceof Error ? err.message : 'WebGPU unavailable; falling back to CPU.');
      }
    }
  }
  backendBadge.textContent = 'CPU (JS) Active';
  backendBadge.className = 'badge badge-muted';
  return new CpuEvaluator();
}

async function renderBestGenome(): Promise<void> {
  if (!latestGenes) {
    genomeOutput.textContent = '';
    genomeSummary.textContent = 'Run the GA or click "Verify Known" to inspect tensor coefficients.';
    return;
  }

  const preset = PRESETS[presetSelect.value as PresetKey];
  const display = chkRound.checked ? snapCoefficients(latestGenes) : latestGenes;

  if (chkRound.checked) {
    const snappedScores = await evaluator.evaluateBatch(display, 1, preset.msize, preset.nrmul);
    genomeSummary.textContent = `Raw fitness: ${latestRawScore.toFixed(6)} | Snapped fitness: ${snappedScores[0].toFixed(6)} (${preset.geneLength} genes)`;
  } else {
    genomeSummary.textContent = `Fitness: ${latestRawScore.toFixed(6)} | ${preset.geneLength} genes (A, B, C tensors)`;
  }

  const formatted: string[] = [];
  for (let i = 0; i < display.length; i++) {
    formatted.push(chkRound.checked ? String(display[i]) : display[i].toFixed(4));
  }
  genomeOutput.textContent = formatted.join(' ');
}

function updateStats(s: GenerationStats): void {
  statGen.textContent = String(s.generation);
  statBest.textContent = s.bestScore.toFixed(6);
  statAvg.textContent = `${s.avgScore.toFixed(4)} / ${s.worstScore.toFixed(4)}`;
  statSpeed.textContent = `${Math.round(s.evalsPerSec).toLocaleString()} eval/s`;
  latestGenes = s.bestGenes;
  latestRawScore = s.bestScore;
  chart.push({ gen: s.generation, best: s.bestScore, avg: s.avgScore, worst: s.worstScore });
}

function setRunningState(isRunning: boolean): void {
  running = isRunning;
  btnStart.disabled = isRunning || !turnstileVerified;
  btnPause.disabled = !isRunning;
  presetSelect.disabled = isRunning;
  inpPop.disabled = isRunning;
}

function initTurnstile(): void {
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (isLocal) {
    turnstileVerified = true;
    turnstileGate.hidden = true;
    return;
  }

  turnstileGate.hidden = false;
  btnStart.disabled = true;
  btnVerify.disabled = true;

  const tryRender = () => {
    if (!window.turnstile) {
      setTimeout(tryRender, 150);
      return;
    }
    window.turnstile.render(turnstileWidget, {
      sitekey: TURNSTILE_SITE_KEY,
      theme: 'dark',
      callback: async (token: string) => {
        try {
          const res = await fetch('./api/verify-turnstile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
          });
          const data = (await res.json()) as { ok?: boolean };
          if (data.ok) {
            turnstileVerified = true;
            turnstileStatus.textContent = 'Turnstile verified';
            turnstileStatus.className = 'turnstile-status ok';
            btnStart.disabled = running;
            const key = presetSelect.value as PresetKey;
            btnVerify.disabled = getKnownSolution(key) === null;
          } else {
            turnstileStatus.textContent = 'Verification failed — please retry.';
          }
        } catch {
          turnstileStatus.textContent = 'Verification request failed.';
        }
      },
      'expired-callback': () => {
        turnstileVerified = false;
        btnStart.disabled = true;
        btnVerify.disabled = true;
        turnstileStatus.textContent = 'Turnstile expired — please verify again.';
        turnstileStatus.className = 'turnstile-status';
      },
    });
  };
  tryRender();
}

async function runLoop(): Promise<void> {
  if (!ga) {
    const preset = PRESETS[presetSelect.value as PresetKey];
    ga = new SteadyStateGa(preset, readParams());
    const initStats = await ga.initialize(evaluator);
    updateStats(initStats);
    await renderBestGenome();
  }

  let frameCount = 0;
  while (running) {
    const stats = await ga.step(evaluator);
    updateStats(stats);
    frameCount++;
    if (frameCount % 5 === 0 || stats.bestScore >= 0.99995) {
      await renderBestGenome();
    }
    if (stats.bestScore >= 0.99999) {
      setRunningState(false);
      await renderBestGenome();
      break;
    }
    await new Promise((r) => requestAnimationFrame(r));
  }
}

function resetSimulation(): void {
  setRunningState(false);
  ga = null;
  latestGenes = null;
  latestRawScore = 0;
  statGen.textContent = '0';
  statBest.textContent = '0.000000';
  statAvg.textContent = '0.0000 / 0.0000';
  statSpeed.textContent = '0 eval/s';
  chart.clear();
  void renderBestGenome();
}

async function init(): Promise<void> {
  syncParamLabels();
  webGpuAvailable = await isWebGpuAvailable();
  evaluator = await resolveEvaluator(backendSelect.value as BackendChoice);

  const updateVerifyBtn = () => {
    const key = presetSelect.value as PresetKey;
    btnVerify.disabled = !turnstileVerified || getKnownSolution(key) === null;
  };
  initTurnstile();
  updateVerifyBtn();

  for (const el of [inpPmut, inpPcross, inpPrepl]) {
    el.addEventListener('input', () => {
      syncParamLabels();
      ga?.updateParams(readParams());
    });
  }

  inpPop.addEventListener('input', () => {
    syncParamLabels();
    resetSimulation();
  });

  presetSelect.addEventListener('change', () => {
    updateVerifyBtn();
    resetSimulation();
  });

  backendSelect.addEventListener('change', async () => {
    const prev = evaluator;
    evaluator = await resolveEvaluator(backendSelect.value as BackendChoice);
    prev.dispose();
  });

  btnStart.addEventListener('click', () => {
    setRunningState(true);
    void runLoop();
  });

  btnPause.addEventListener('click', () => {
    setRunningState(false);
    void renderBestGenome();
  });

  btnReset.addEventListener('click', resetSimulation);

  btnVerify.addEventListener('click', async () => {
    const key = presetSelect.value as PresetKey;
    const known = getKnownSolution(key);
    if (!known) return;
    const preset = PRESETS[key];
    const t0 = performance.now();
    const scores = await evaluator.evaluateBatch(known, 1, preset.msize, preset.nrmul);
    const dt = Math.max((performance.now() - t0) / 1000, 1e-4);
    latestGenes = known;
    latestRawScore = scores[0];
    statBest.textContent = scores[0].toFixed(6);
    statSpeed.textContent = `${Math.round(1 / dt).toLocaleString()} eval/s`;
    await renderBestGenome();
  });

  chkRound.addEventListener('change', () => {
    void renderBestGenome();
  });

  btnCopy.addEventListener('click', async () => {
    if (!genomeOutput.textContent) return;
    await navigator.clipboard.writeText(genomeOutput.textContent);
    btnCopy.textContent = 'Copied!';
    setTimeout(() => {
      btnCopy.textContent = 'Copy Vector';
    }, 1200);
  });

  window.addEventListener('resize', () => chart.render());
}

void init();
