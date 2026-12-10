import type { ClothParams, SimulationStats, SolverType, ToolMode } from '../physics/types';

const TOOL_HINTS: Record<ToolMode, string> = {
  grab: '左键拖拽布料/碰撞体 · 空白处旋转视角 · 右键平移 · 滚轮缩放',
  cut: '按住左键划过布料实时剪断网格 · 空白处旋转视角 · 滚轮缩放',
  pin: '左键点击布料切换固定钉选点 · 空白处旋转视角 · 滚轮缩放',
  orbit: '漫游观察模式：左键旋转 · 右键平移 · 滚轮缩放',
};

const SOLVER_LABELS: Record<SolverType, string> = {
  xpbd: 'XPBD',
  verlet: 'Verlet',
  euler: 'Explicit Euler',
};

const SPARK_SAMPLES = 72;

export class HudOverlay {
  private readonly solverPill = document.getElementById('solver-pill')!;
  private readonly simTimeEl = document.getElementById('sim-time-readout')!;
  private readonly fpsEl = document.getElementById('m-fps')!;
  private readonly msEl = document.getElementById('m-ms')!;
  private readonly topologyEl = document.getElementById('m-topology')!;
  private readonly brokenEl = document.getElementById('m-broken')!;
  private readonly strainEl = document.getElementById('m-strain')!;
  private readonly energyEl = document.getElementById('m-energy')!;
  private readonly sparkCanvas = document.getElementById('perf-sparkline') as HTMLCanvasElement;
  private readonly sparkCtx: CanvasRenderingContext2D;
  private readonly sparkPeakEl = document.getElementById('sparkline-peak')!;
  private readonly instabilityBanner = document.getElementById('instability-banner')!;
  private readonly stressLegend = document.getElementById('stress-legend')!;
  private readonly modeHintEl = document.getElementById('mode-hint')!;
  private readonly pauseBtn = document.getElementById('btn-pause') as HTMLButtonElement;
  private readonly pauseLabel = document.getElementById('pause-label')!;
  private readonly toastEl = document.getElementById('toast')!;

  private readonly msHistory = new Float32Array(SPARK_SAMPLES);
  private historyCursor = 0;
  private toastTimer = 0;
  private unstableSticky = false;

  constructor(onSwitchToXpbd: () => void) {
    this.sparkCtx = this.sparkCanvas.getContext('2d')!;
    const switchBtn = document.getElementById('btn-switch-xpbd') as HTMLButtonElement;
    switchBtn.addEventListener('click', () => {
      this.unstableSticky = false;
      this.instabilityBanner.hidden = true;
      onSwitchToXpbd();
    });
  }

  public clearInstability(): void {
    this.unstableSticky = false;
    this.instabilityBanner.hidden = true;
  }

  public updateToolMode(mode: ToolMode): void {
    this.modeHintEl.textContent = TOOL_HINTS[mode];
    const buttons = document.querySelectorAll<HTMLButtonElement>('.tool-btn');
    for (const btn of buttons) {
      btn.classList.toggle('active', btn.dataset.tool === mode);
    }
  }

  public updateParamsState(params: ClothParams): void {
    this.solverPill.textContent = SOLVER_LABELS[params.solver];
    this.solverPill.setAttribute('data-solver', params.solver);
    this.stressLegend.hidden = params.renderMode !== 'stress';
    this.pauseBtn.classList.toggle('is-paused', params.paused);
    this.pauseLabel.textContent = params.paused ? '▶ 继续' : '⏸ 暂停';
  }

  public updateStats(stats: SimulationStats): void {
    this.simTimeEl.textContent = `t = ${stats.simTime.toFixed(2)} s`;

    const fpsRounded = Math.round(stats.fps);
    this.fpsEl.textContent = `${fpsRounded}`;
    this.fpsEl.className =
      'metric-value mono ' + (fpsRounded >= 48 ? 'good' : fpsRounded >= 28 ? 'warn' : 'danger');

    this.msEl.textContent = `${stats.physicsMs.toFixed(2)} ms`;
    this.topologyEl.textContent = `${stats.particleCount} / ${stats.totalConstraints}`;

    this.brokenEl.textContent = `${stats.brokenConstraints}`;
    this.brokenEl.className =
      'metric-value mono' + (stats.brokenConstraints > 0 ? ' danger' : '');

    const strainPct = Math.min(999, stats.maxStrain * 100);
    this.strainEl.textContent = `${strainPct.toFixed(1)}%`;
    this.strainEl.className =
      'metric-value mono' + (strainPct > 30 ? ' danger' : strainPct > 15 ? ' warn' : '');

    this.energyEl.textContent =
      stats.kineticEnergy > 999 ? '>999 J' : `${stats.kineticEnergy.toFixed(2)} J`;

    if (stats.unstable) {
      this.unstableSticky = true;
    }
    this.instabilityBanner.hidden = !this.unstableSticky;

    this.msHistory[this.historyCursor] = stats.physicsMs;
    this.historyCursor = (this.historyCursor + 1) % SPARK_SAMPLES;
    this.drawSparkline();
  }

  public showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
    }, 2400);
  }

  private drawSparkline(): void {
    const ctx = this.sparkCtx;
    const w = this.sparkCanvas.width;
    const h = this.sparkCanvas.height;

    ctx.clearRect(0, 0, w, h);

    let peak = 2.0;
    for (let i = 0; i < SPARK_SAMPLES; i++) {
      if (this.msHistory[i] > peak) peak = this.msHistory[i];
    }
    const ceiling = Math.max(4, peak * 1.18);
    this.sparkPeakEl.textContent = `峰值 ${peak.toFixed(1)} ms`;

    // 16.6ms 60Hz budget reference line if within visible ceiling
    if (16.6 <= ceiling) {
      const y16 = h - (16.6 / ceiling) * (h - 6) - 3;
      ctx.strokeStyle = 'rgba(251, 113, 133, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y16);
      ctx.lineTo(w, y16);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Area fill + curve
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.36)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');

    ctx.beginPath();
    for (let i = 0; i < SPARK_SAMPLES; i++) {
      const idx = (this.historyCursor + i) % SPARK_SAMPLES;
      const v = this.msHistory[idx];
      const x = (i / (SPARK_SAMPLES - 1)) * w;
      const y = h - (Math.min(v, ceiling) / ceiling) * (h - 6) - 3;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }
}
