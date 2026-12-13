import { buildKronTarget } from './presets';
import type { Evaluator } from './types';

const WGSL_SHADER = /* wgsl */ `
struct Params {
  count: u32,
  msize: u32,
  nrmul: u32,
  d2: u32,
  mat_floats: u32,
  stride: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> genes: array<f32>;
@group(0) @binding(2) var<storage, read> kron: array<f32>;
@group(0) @binding(3) var<storage, read_write> scores: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.count) {
    return;
  }

  let d2 = params.d2;
  let d4 = d2 * d2;
  let sigma = params.nrmul;
  let a_base = idx * params.stride;
  let b_base = a_base + params.mat_floats;
  let c_base = b_base + params.mat_floats;

  var err: f32 = 0.0;

  for (var ij: u32 = 0u; ij < d2; ij++) {
    for (var kl: u32 = 0u; kl < d2; kl++) {
      for (var mn: u32 = 0u; mn < d2; mn++) {
        let s1 = kron[ij * d4 + kl * d2 + mn];
        var s2: f32 = 0.0;
        for (var r: u32 = 0u; r < sigma; r++) {
          let r_off = r * d2;
          s2 = fma(
            genes[a_base + r_off + ij],
            genes[b_base + r_off + kl] * genes[c_base + r_off + mn],
            s2
          );
        }
        let diff = s2 - s1;
        err = fma(diff, diff, err);
      }
    }
  }

  scores[idx] = 1.0 / (1.0 + err);
}
`;

export async function isWebGpuAvailable(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

export class WebGpuEvaluator implements Evaluator {
  readonly kind = 'webgpu' as const;
  private device: GPUDevice;
  private pipeline: GPUComputePipeline;
  private paramsBuffer: GPUBuffer;
  private genesBuffer: GPUBuffer | null = null;
  private genesCapacity = 0;
  private kronBuffer: GPUBuffer | null = null;
  private kronMsize = 0;
  private scoresBuffer: GPUBuffer | null = null;
  private readbackBuffer: GPUBuffer | null = null;
  private scoresCapacity = 0;
  private bindGroup: GPUBindGroup | null = null;

  private constructor(device: GPUDevice, pipeline: GPUComputePipeline) {
    this.device = device;
    this.pipeline = pipeline;
    this.paramsBuffer = device.createBuffer({
      size: 6 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(): Promise<WebGpuEvaluator> {
    if (!('gpu' in navigator)) {
      throw new Error('WebGPU is not supported in this browser.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('No WebGPU adapter found.');
    }
    const device = await adapter.requestDevice();
    const module = device.createShaderModule({ code: WGSL_SHADER });
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    return new WebGpuEvaluator(device, pipeline);
  }

  private ensureBuffers(count: number, stride: number, msize: number): void {
    let dirty = false;

    if (this.kronMsize !== msize || !this.kronBuffer) {
      this.kronBuffer?.destroy();
      const kron = buildKronTarget(msize);
      this.kronBuffer = this.device.createBuffer({
        size: kron.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(this.kronBuffer, 0, kron.buffer);
      this.kronMsize = msize;
      dirty = true;
    }

    const neededGenes = count * stride;
    if (neededGenes > this.genesCapacity || !this.genesBuffer) {
      this.genesBuffer?.destroy();
      this.genesCapacity = Math.max(neededGenes, 1024);
      this.genesBuffer = this.device.createBuffer({
        size: this.genesCapacity * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      dirty = true;
    }

    if (count > this.scoresCapacity || !this.scoresBuffer || !this.readbackBuffer) {
      this.scoresBuffer?.destroy();
      this.readbackBuffer?.destroy();
      this.scoresCapacity = Math.max(count, 256);
      this.scoresBuffer = this.device.createBuffer({
        size: this.scoresCapacity * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      this.readbackBuffer = this.device.createBuffer({
        size: this.scoresCapacity * 4,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      dirty = true;
    }

    if (dirty || !this.bindGroup) {
      this.bindGroup = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.paramsBuffer } },
          { binding: 1, resource: { buffer: this.genesBuffer! } },
          { binding: 2, resource: { buffer: this.kronBuffer! } },
          { binding: 3, resource: { buffer: this.scoresBuffer! } },
        ],
      });
    }
  }

  async evaluateBatch(
    genes: Float32Array,
    count: number,
    msize: number,
    nrmul: number,
  ): Promise<Float32Array> {
    if (count === 0) return new Float32Array(0);
    const d2 = msize * msize;
    const matFloats = d2 * nrmul;
    const stride = matFloats * 3;

    this.ensureBuffers(count, stride, msize);

    const paramsData = new Uint32Array([count, msize, nrmul, d2, matFloats, stride]);
    this.device.queue.writeBuffer(this.paramsBuffer, 0, paramsData);
    this.device.queue.writeBuffer(this.genesBuffer!, 0, genes.buffer, genes.byteOffset, count * stride * 4);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup!);
    pass.dispatchWorkgroups(Math.ceil(count / 64));
    pass.end();

    encoder.copyBufferToBuffer(this.scoresBuffer!, 0, this.readbackBuffer!, 0, count * 4);
    this.device.queue.submit([encoder.finish()]);

    await this.readbackBuffer!.mapAsync(GPUMapMode.READ, 0, count * 4);
    const mapped = new Float32Array(this.readbackBuffer!.getMappedRange(0, count * 4));
    const result = new Float32Array(mapped);
    this.readbackBuffer!.unmap();
    return result;
  }

  dispose(): void {
    this.paramsBuffer.destroy();
    this.genesBuffer?.destroy();
    this.kronBuffer?.destroy();
    this.scoresBuffer?.destroy();
    this.readbackBuffer?.destroy();
    this.device.destroy();
  }
}
