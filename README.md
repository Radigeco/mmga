# MMGA — Matrix Multiplication Genetic Algorithm

**MMGA** searches for fast **noncommutative bilinear matrix multiplication algorithms** using a GPU-accelerated Genetic Algorithm.

Standard $n \times n$ matrix multiplication uses $n^3$ scalar multiplications ($8$ for $2 \times 2$, $27$ for $3 \times 3$). Using Johnson's (1986) bilinear tensor formulation, an algorithm with $r$ multiplications is encoded as three coefficient tensors $A, B, C \in [-1, 1]^{n \times n \times r}$ satisfying:

$$\sum_{p=1}^{r} A_{i,j,p} \, B_{k,l,p} \, C_{m,n,p} = \delta_{n,i}\,\delta_{j,k}\,\delta_{l,m}$$

The GA evolves populations of $(A, B, C)$ genomes to minimize the squared tensor error $\text{err} = \sum (s_2 - s_1)^2$, maximizing fitness $\frac{1}{1 + \text{err}} \in (0, 1]$, where **`1.0`** is an exact algorithm (e.g., Strassen's `2×2×7` or Laderman's `3×3×23`).

---

## WebGPU Browser App (`web/`)

A modern TypeScript + Vite + WebGPU port that runs directly in the browser:

- **WebGPU Compute (`src/webgpu-eval.ts`)**: WGSL `@compute @workgroup_size(64)` shader evaluating the population in parallel on your GPU, with a `Float32Array` CPU fallback (`src/cpu-eval.ts`).
- **Interactive GA (`src/ga.ts`)**: Steady-state tournament selection, crossover, adaptive Gaussian mutation, elitism, and coefficient snapping to `{-1, -0.5, 0, 0.5, 1}`.
- **Presets & Verification (`src/presets.ts`)**: Includes `2x2x7` (Strassen), `3x3x23` (Laderman), `3x3x22` (open search), `2x2x8`, plus one-click **"Verify Known"** to score exact Strassen/Laderman tensors at `1.000000`.
- **Cloudflare Pages Deployment**: Hosted via `web/functions/_middleware.ts` (HTTP Basic Auth) and `web/functions/api/verify-turnstile.ts` (Cloudflare Turnstile, bypassed on `localhost`).

```bash
cd web
npm install
npm test        # Vitest unit tests (Strassen, Laderman, GA)
npm run build   # TypeScript check + Vite production bundle (web/dist)
npm run dev     # Local dev server
```

---

## Original C++ & OpenCL Implementation (`src/`)

Originally written in 2011–2012 using **GAlib**, **Armadillo**, and **OpenCL**:

- **Core GA & Genome**: `mGenome` (real-valued genome + `RealGaussianMutator`), `mGA` (custom `GASteadyStateGA` with diversity checks and adaptive mutation), and `mJohnsonGE` (CPU Armadillo evaluator).
- **OpenCL Kernels (`src/cl_bilinear_alg_*`)**: 7 kernel variants (`naive`, `local`, `local_column`, `pkron`, `reord`, `vectr`, `vectr_fma`) wired through `mGPUContext` with VRAM batching.
- **Experiments & Results (`results/`, `doc/`)**: Parameter sweep plots and `bestresults_2x2x7.txt` (reaching `0.999972` on `2×2×7`), plus `src/extract.m` for plotting statistics in Octave/MATLAB.

### Building the C++ binaries (Linux)

Requires GAlib, Armadillo, and OpenCL development headers/libraries. Override paths via `Makevars` or `make` flags:

```bash
make GAINC=/usr/local/include GALIB=/usr/local/lib ARMAINC=/usr/include OPENCLINC=/usr/include
```

---

## Repository Layout

```text
mmga/
├── web/          # WebGPU + TypeScript + Vite browser port & Cloudflare Pages functions
├── src/          # C++ source, OpenCL kernels, test drivers, and extract.m
├── doc/          # Reference paper (Johnson 1986) & experiment notes
├── results/      # Historical 2x2x7 sweep PDFs and CPU/GPU benchmark logs
├── Makefile      # C++ build rules
├── Makevars      # Overridable include/library paths
└── LICENSE       # MIT License
```

## License

MIT — see [LICENSE](LICENSE).
