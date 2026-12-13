export interface HistoryPoint {
  gen: number;
  best: number;
  avg: number;
  worst: number;
}

export class FitnessChart {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private points: HistoryPoint[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.render();
  }

  clear(): void {
    this.points = [];
    this.render();
  }

  push(pt: HistoryPoint): void {
    this.points.push(pt);
    if (this.points.length > 600) {
      // Thin older points by dropping every second sample in the first half
      const kept: HistoryPoint[] = [];
      for (let i = 0; i < this.points.length; i++) {
        if (i > 300 || i % 2 === 0) kept.push(this.points[i]);
      }
      this.points = kept;
    }
    this.render();
  }

  render(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(180, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const padL = 44;
    const padR = 14;
    const padT = 12;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    // Grid & Y labels (0.0 .. 1.0)
    ctx.strokeStyle = '#27272d';
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= 4; i++) {
      const val = i / 4;
      const y = padT + plotH * (1 - val);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(val.toFixed(2), padL - 6, y);
    }

    if (this.points.length === 0) {
      ctx.fillStyle = '#71717a';
      ctx.textAlign = 'center';
      ctx.fillText('Press Start to evolve population', padL + plotW / 2, padT + plotH / 2);
      return;
    }

    const minGen = this.points[0].gen;
    const maxGen = Math.max(minGen + 1, this.points[this.points.length - 1].gen);

    ctx.fillStyle = '#a1a1aa';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`gen ${minGen}`, padL, padT + plotH + 7);
    ctx.textAlign = 'right';
    ctx.fillText(`gen ${this.points[this.points.length - 1].gen}`, padL + plotW, padT + plotH + 7);

    const drawSeries = (getter: (p: HistoryPoint) => number, color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let i = 0; i < this.points.length; i++) {
        const p = this.points[i];
        const x = padL + ((p.gen - minGen) / (maxGen - minGen)) * plotW;
        const y = padT + plotH * (1 - Math.max(0, Math.min(1, getter(p))));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries((p) => p.worst, '#71717a', 1.3);
    drawSeries((p) => p.avg, '#e4e4e7', 1.7);
    drawSeries((p) => p.best, '#ef4444', 2.2);
  }
}
