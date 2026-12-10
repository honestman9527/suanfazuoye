import { PRESET_LIST } from '../physics/presets';
import type {
  ClothParams,
  ColliderType,
  FabricTheme,
  PresetId,
  RenderMode,
  SolverType,
} from '../physics/types';

export interface ControlPanelCallbacks {
  onSelectPreset: (id: PresetId) => void;
  onParamChange: (key: keyof ClothParams, requiresRebuild?: boolean) => void;
  onReleaseAllPins: () => void;
  onRestorePins: () => void;
}

const SOLVER_NOTES: Record<SolverType, string> = {
  xpbd: 'XPBD：基于物理柔度 α/h² 与拉格朗日乘子求解，刚度与步长解耦，大步长依然无条件稳定。',
  verlet: 'Verlet 松弛：位置级约束迭代投影，稳定性好；调低迭代次数可直观看到布料变软下垂。',
  euler: '显式欧拉：直接积分胡克定律弹力；高刚度或低子步数时会触发经典数值发散（爆炸）。',
};

interface SliderBinding {
  key: keyof ClothParams;
  input: HTMLInputElement;
  valueEl: HTMLElement;
  format: (v: number) => string;
  row: HTMLElement;
}

interface ToggleBinding {
  key: keyof ClothParams;
  input: HTMLInputElement;
}

export class ControlPanel {
  private readonly bodyEl: HTMLElement;
  private readonly params: ClothParams;
  private readonly cb: ControlPanelCallbacks;

  private presetButtons = new Map<PresetId, HTMLButtonElement>();
  private solverButtons = new Map<SolverType, HTMLButtonElement>();
  private colliderButtons = new Map<ColliderType, HTMLButtonElement>();
  private renderButtons = new Map<RenderMode, HTMLButtonElement>();
  private themeButtons = new Map<FabricTheme, HTMLButtonElement>();
  private solverNoteEl!: HTMLElement;
  private themeGroupWrap!: HTMLElement;
  private tearThresholdRow!: HTMLElement;
  private iterationsRow!: HTMLElement;

  private sliders: SliderBinding[] = [];
  private toggles: ToggleBinding[] = [];
  private activePresetId: PresetId = 'curtain';

  constructor(bodyEl: HTMLElement, params: ClothParams, callbacks: ControlPanelCallbacks) {
    this.bodyEl = bodyEl;
    this.params = params;
    this.cb = callbacks;
    this.render();
    this.syncFromParams();
  }

  public setActivePreset(id: PresetId): void {
    this.activePresetId = id;
    for (const [pid, btn] of this.presetButtons) {
      btn.classList.toggle('active', pid === id);
    }
  }

  public syncFromParams(): void {
    for (const [id, btn] of this.presetButtons) {
      btn.classList.toggle('active', id === this.activePresetId);
    }
    for (const [solver, btn] of this.solverButtons) {
      btn.classList.toggle('active', solver === this.params.solver);
    }
    this.solverNoteEl.textContent = SOLVER_NOTES[this.params.solver];

    for (const [col, btn] of this.colliderButtons) {
      btn.classList.toggle('active', col === this.params.colliderType);
    }
    for (const [mode, btn] of this.renderButtons) {
      btn.classList.toggle('active', mode === this.params.renderMode);
    }
    for (const [theme, btn] of this.themeButtons) {
      btn.classList.toggle('active', theme === this.params.fabricTheme);
    }

    this.themeGroupWrap.hidden = this.params.renderMode !== 'fabric';
    this.tearThresholdRow.classList.toggle('is-disabled', !this.params.autoTear);
    this.iterationsRow.classList.toggle('is-disabled', this.params.solver === 'euler');

    for (const s of this.sliders) {
      const val = Number(this.params[s.key]);
      s.input.value = String(val);
      s.valueEl.textContent = s.format(val);
    }
    for (const t of this.toggles) {
      t.input.checked = Boolean(this.params[t.key]);
    }
  }

  private render(): void {
    this.bodyEl.innerHTML = '';

    // 1. Presets section
    const presetSec = this.createSection('演示预设场景（推荐答辩顺序）', true);
    const presetList = document.createElement('div');
    presetList.className = 'preset-list';
    for (const preset of PRESET_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.innerHTML = `
        <div class="preset-top">
          <span class="preset-name">${preset.name}</span>
          <span class="preset-badge">${preset.badge}</span>
        </div>
        <div class="preset-desc">${preset.shortDesc}</div>
      `;
      btn.addEventListener('click', () => {
        this.activePresetId = preset.id;
        this.cb.onSelectPreset(preset.id);
      });
      this.presetButtons.set(preset.id, btn);
      presetList.appendChild(btn);
    }
    presetSec.appendChild(presetList);

    // 2. Solver & Numerical Integration section
    const solverSec = this.createSection('数值求解器与积分参数', true);
    const solverSeg = this.createSegmented<SolverType>(
      [
        { value: 'xpbd', label: 'XPBD' },
        { value: 'verlet', label: 'Verlet' },
        { value: 'euler', label: '显式欧拉' },
      ],
      this.solverButtons,
      (v) => {
        this.params.solver = v;
        this.syncFromParams();
        this.cb.onParamChange('solver');
      }
    );
    solverSec.appendChild(solverSeg);

    this.solverNoteEl = document.createElement('div');
    this.solverNoteEl.className = 'solver-note';
    solverSec.appendChild(this.solverNoteEl);

    solverSec.appendChild(
      this.createSlider('resolution', '网格分辨率 N×N', 14, 54, 2, (v) => `${v}×${v}`, true)
    );
    solverSec.appendChild(
      this.createSlider(
        'timeStep',
        '时间步长 Δt',
        0.006,
        0.032,
        0.001,
        (v) => `${(v * 1000).toFixed(1)} ms`
      )
    );
    solverSec.appendChild(
      this.createSlider('substeps', '每帧子步数 Substeps', 1, 16, 1, (v) => `${Math.round(v)} 步`)
    );
    this.iterationsRow = this.createSlider(
      'iterations',
      '约束求解迭代次数',
      1,
      16,
      1,
      (v) => `${Math.round(v)} 次`
    );
    solverSec.appendChild(this.iterationsRow);

    // 3. Material Stiffness & Tearing
    const matSec = this.createSection('材料本构刚度与撕裂', true);
    matSec.appendChild(
      this.createSlider('structuralStiffness', '结构刚度（抗拉伸）', 0.05, 1.0, 0.01, (v) => v.toFixed(2))
    );
    matSec.appendChild(
      this.createSlider('shearStiffness', '剪切刚度（抗斜拉）', 0.0, 1.0, 0.01, (v) => v.toFixed(2))
    );
    matSec.appendChild(
      this.createSlider('bendingStiffness', '弯曲刚度（挺括度）', 0.0, 1.0, 0.01, (v) => v.toFixed(2))
    );
    matSec.appendChild(
      this.createSlider('damping', '空气阻尼系数', 0.0, 3.0, 0.05, (v) => v.toFixed(2))
    );
    matSec.appendChild(this.createToggle('autoTear', '启用过载张力自动撕裂'));
    this.tearThresholdRow = this.createSlider(
      'tearThreshold',
      '自动撕裂拉伸倍率',
      1.25,
      2.6,
      0.05,
      (v) => `${v.toFixed(2)}×`
    );
    matSec.appendChild(this.tearThresholdRow);
    matSec.appendChild(
      this.createSlider('cutRadius', '剪刀切割半径', 0.12, 0.48, 0.02, (v) => `${v.toFixed(2)} m`)
    );

    // 4. External Forces & Pins
    const forceSec = this.createSection('外力场（重力 / 气动风场）', true);
    forceSec.appendChild(
      this.createSlider('gravity', '重力加速度 g', -22, 4, 0.1, (v) => `${v.toFixed(1)} m/s²`)
    );
    forceSec.appendChild(
      this.createSlider('windStrength', '风速强度', 0, 24, 0.2, (v) => `${v.toFixed(1)} m/s`)
    );
    forceSec.appendChild(
      this.createSlider('windAngle', '风向方位角', 0, 360, 5, (v) => `${Math.round(v)}°`)
    );
    forceSec.appendChild(
      this.createSlider('windTurbulence', '湍流阵风扰动', 0, 2.0, 0.05, (v) => v.toFixed(2))
    );

    const pinRow = document.createElement('div');
    pinRow.className = 'quick-btn-row';
    const releaseBtn = document.createElement('button');
    releaseBtn.type = 'button';
    releaseBtn.className = 'subtle-btn';
    releaseBtn.textContent = '释放全部钉选';
    releaseBtn.addEventListener('click', () => this.cb.onReleaseAllPins());

    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'subtle-btn';
    restoreBtn.textContent = '恢复预设钉选';
    restoreBtn.addEventListener('click', () => this.cb.onRestorePins());

    pinRow.append(releaseBtn, restoreBtn);
    forceSec.appendChild(pinRow);

    // 5. Colliders & Friction
    const colSec = this.createSection('碰撞体与表面摩擦', false);
    colSec.appendChild(
      this.createSegmented<ColliderType>(
        [
          { value: 'none', label: '无碰撞体' },
          { value: 'sphere', label: '球体' },
          { value: 'box', label: '立方体' },
        ],
        this.colliderButtons,
        (v) => {
          this.params.colliderType = v;
          this.syncFromParams();
          this.cb.onParamChange('colliderType');
        }
      )
    );
    colSec.appendChild(
      this.createSlider('colliderRadius', '碰撞体尺寸', 0.4, 1.5, 0.02, (v) => `${v.toFixed(2)} m`)
    );
    colSec.appendChild(
      this.createSlider('colliderFriction', '接触摩擦系数 μ', 0.0, 1.0, 0.02, (v) => v.toFixed(2))
    );
    colSec.appendChild(this.createToggle('colliderAnimate', '碰撞体自动摆动撞击'));
    colSec.appendChild(this.createToggle('groundEnabled', '启用地面碰撞与阴影'));

    // 6. Visualization & Render Mode
    const visSec = this.createSection('渲染模式与科学可视化', true);
    visSec.appendChild(
      this.createSegmented<RenderMode>(
        [
          { value: 'fabric', label: '织物' },
          { value: 'stress', label: '应力热图' },
          { value: 'wireframe', label: '线框' },
          { value: 'normal', label: '法线' },
        ],
        this.renderButtons,
        (v) => {
          this.params.renderMode = v;
          this.syncFromParams();
          this.cb.onParamChange('renderMode');
        }
      )
    );

    this.themeGroupWrap = document.createElement('div');
    this.themeGroupWrap.className = 'control-row';
    const themeLabel = document.createElement('div');
    themeLabel.className = 'control-head';
    themeLabel.innerHTML = '<label>程序化织物材质</label>';
    this.themeGroupWrap.appendChild(themeLabel);
    this.themeGroupWrap.appendChild(
      this.createSegmented<FabricTheme>(
        [
          { value: 'indigo', label: '靛蓝丹宁' },
          { value: 'crimson', label: '朱红丝绸' },
          { value: 'linen', label: '象牙亚麻' },
          { value: 'checker', label: '标定棋盘' },
        ],
        this.themeButtons,
        (v) => {
          this.params.fabricTheme = v;
          this.syncFromParams();
          this.cb.onParamChange('fabricTheme');
        }
      )
    );
    visSec.appendChild(this.themeGroupWrap);
    visSec.appendChild(this.createToggle('showPins', '显示固定钉选标记'));
    visSec.appendChild(this.createToggle('showWindArrows', '显示 3D 风场矢量与气流'));
  }

  private createSection(title: string, defaultOpen: boolean): HTMLElement {
    const details = document.createElement('details');
    details.className = 'panel-section';
    details.open = defaultOpen;

    const summary = document.createElement('summary');
    summary.textContent = title;
    details.appendChild(summary);

    const content = document.createElement('div');
    content.className = 'section-content';
    details.appendChild(content);

    this.bodyEl.appendChild(details);
    return content;
  }

  private createSegmented<T extends string>(
    options: Array<{ value: T; label: string }>,
    map: Map<T, HTMLButtonElement>,
    onSelect: (v: T) => void
  ): HTMLElement {
    const group = document.createElement('div');
    group.className = 'seg-group';
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => onSelect(opt.value));
      map.set(opt.value, btn);
      group.appendChild(btn);
    }
    return group;
  }

  private createSlider(
    key: keyof ClothParams,
    labelText: string,
    min: number,
    max: number,
    step: number,
    format: (v: number) => string,
    requiresRebuild = false
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'control-row';

    const id = `ctrl-${String(key)}`;
    const head = document.createElement('div');
    head.className = 'control-head';

    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = labelText;

    const valueEl = document.createElement('span');
    valueEl.className = 'control-val';

    head.append(label, valueEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.id = id;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);

    input.addEventListener('input', () => {
      const num = parseFloat(input.value);
      (this.params[key] as number) = num;
      valueEl.textContent = format(num);
      this.cb.onParamChange(key, false);
    });

    if (requiresRebuild) {
      input.addEventListener('change', () => {
        this.cb.onParamChange(key, true);
      });
    }

    row.append(head, input);
    this.sliders.push({ key, input, valueEl, format, row });
    return row;
  }

  private createToggle(key: keyof ClothParams, labelText: string): HTMLElement {
    const label = document.createElement('label');
    label.className = 'toggle-row';

    const span = document.createElement('span');
    span.textContent = labelText;

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => {
      (this.params[key] as boolean) = input.checked;
      this.syncFromParams();
      this.cb.onParamChange(key);
    });

    label.append(span, input);
    this.toggles.push({ key, input });
    return label;
  }
}
