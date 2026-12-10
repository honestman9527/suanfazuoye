import './styles/main.css';
import { ClothSolver } from './physics/ClothSolver';
import { PRESETS } from './physics/presets';
import { ClothParams, DEFAULT_PARAMS, PresetId, ToolMode } from './physics/types';
import { SceneManager } from './render/SceneManager';
import { ControlPanel } from './ui/ControlPanel';
import { initHelpDialog } from './ui/HelpDialog';
import { HudOverlay } from './ui/HudOverlay';

function bootstrap(): void {
  const viewport = document.getElementById('viewport')!;
  const panelEl = document.getElementById('control-panel')!;
  const panelBody = document.getElementById('panel-body')!;

  const params: ClothParams = { ...DEFAULT_PARAMS };
  let activePresetId: PresetId = 'curtain';
  let activeTool: ToolMode = 'grab';

  const solver = new ClothSolver();
  let controlPanel!: ControlPanel;
  let hud!: HudOverlay;

  const sceneManager = new SceneManager(
    viewport,
    solver,
    () => params,
    () => controlPanel.syncFromParams()
  );

  const loadPreset = (presetId: PresetId, resetCamera = true): void => {
    const preset = PRESETS[presetId];
    activePresetId = presetId;

    Object.assign(params, DEFAULT_PARAMS, preset.params, { paused: false });
    solver.initFromPreset(preset, params);
    sceneManager.clothMesh.rebuildFromSolver(solver);
    sceneManager.clothMesh.setRenderMode(params.renderMode);
    sceneManager.clothMesh.setFabricTheme(params.fabricTheme);

    if (resetCamera) {
      sceneManager.applyPresetView(preset);
    }

    hud.clearInstability();
    hud.updateParamsState(params);
    controlPanel.setActivePreset(presetId);
    controlPanel.syncFromParams();

    // Auto-select scissor tool when switching to the Tear preset for immediate demo flow
    if (presetId === 'tear') {
      setToolMode('cut');
      hud.showToast('已切换至撕裂场景与剪刀模式：左键划过布料即可实时剪断');
    } else if (presetId === 'instability') {
      setToolMode('orbit');
      hud.showToast('显式欧拉失稳演示：观察发散后可点击左侧按钮一键切换 XPBD');
    } else {
      setToolMode('grab');
    }
  };

  const resetCurrentScene = (): void => {
    const preset = PRESETS[activePresetId];
    solver.initFromPreset(preset, params);
    sceneManager.clothMesh.rebuildFromSolver(solver);
    hud.clearInstability();
    hud.showToast('当前场景已重置');
  };

  const setToolMode = (mode: ToolMode): void => {
    activeTool = mode;
    sceneManager.setToolMode(mode);
    hud.updateToolMode(mode);
  };

  hud = new HudOverlay(() => {
    params.solver = 'xpbd';
    params.substeps = 6;
    params.iterations = 5;
    controlPanel.syncFromParams();
    hud.updateParamsState(params);
    resetCurrentScene();
    hud.showToast('已切换至 XPBD 求解器并重置：大步长高刚度依然完全稳定');
  });

  controlPanel = new ControlPanel(panelBody, params, {
    onSelectPreset: (id) => loadPreset(id, true),
    onParamChange: (key, requiresRebuild) => {
      if (key === 'renderMode') {
        sceneManager.clothMesh.setRenderMode(params.renderMode);
      } else if (key === 'fabricTheme') {
        sceneManager.clothMesh.setFabricTheme(params.fabricTheme);
      } else if (key === 'solver') {
        hud.clearInstability();
      }
      if (requiresRebuild) {
        resetCurrentScene();
      }
      hud.updateParamsState(params);
    },
    onReleaseAllPins: () => {
      solver.releaseAllPins();
      hud.showToast('已释放全部固定钉选点');
    },
    onRestorePins: () => {
      solver.restorePresetPins();
      hud.showToast('已恢复当前预设钉选布局');
    },
  });

  // Top bar tool buttons
  document.querySelectorAll<HTMLButtonElement>('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tool = btn.dataset.tool as ToolMode | undefined;
      if (tool) setToolMode(tool);
    });
  });

  // Top bar action buttons
  document.getElementById('btn-pause')!.addEventListener('click', () => {
    params.paused = !params.paused;
    hud.updateParamsState(params);
  });

  document.getElementById('btn-reset')!.addEventListener('click', () => {
    resetCurrentScene();
  });

  document.getElementById('btn-screenshot')!.addEventListener('click', () => {
    const dataUrl = sceneManager.captureScreenshot();
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `clothsim-${activePresetId}-${params.solver}-${Date.now()}.png`;
    link.click();
    hud.showToast('已导出当前视口高清 PNG 截图');
  });

  document.getElementById('btn-export-metrics')!.addEventListener('click', () => {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      preset: activePresetId,
      params: { ...params },
      stats: solver.getStats(smoothedFps),
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `clothsim-metrics-${activePresetId}-${params.solver}.json`;
    link.click();
    URL.revokeObjectURL(url);
    hud.showToast('已导出实验参数与性能统计数据 (JSON)');
  });

  const helpDialog = initHelpDialog(document.getElementById('btn-help') as HTMLButtonElement);

  const togglePanelBtn = document.getElementById('btn-toggle-panel') as HTMLButtonElement;
  const togglePanel = (): void => {
    const collapsed = panelEl.classList.toggle('collapsed');
    document.body.classList.toggle('panel-collapsed', collapsed);
    togglePanelBtn.setAttribute('aria-expanded', String(!collapsed));
  };
  togglePanelBtn.addEventListener('click', togglePanel);

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (helpDialog.open) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Space') {
      e.preventDefault();
      params.paused = !params.paused;
      hud.updateParamsState(params);
    } else if (e.key === 'r' || e.key === 'R') {
      resetCurrentScene();
    } else if (e.key === 'h' || e.key === 'H') {
      togglePanel();
    } else if (e.key === '1') {
      setToolMode('grab');
    } else if (e.key === '2') {
      setToolMode('cut');
    } else if (e.key === '3') {
      setToolMode('pin');
    } else if (e.key === '4') {
      setToolMode('orbit');
    }
  });

  // Load default preset
  loadPreset('curtain', true);
  setToolMode(activeTool);

  // Main animation loop with smoothed FPS telemetry
  let lastFrameTime = performance.now();
  let smoothedFps = 60;
  let uiUpdateAccum = 0;

  const animate = (now: number): void => {
    requestAnimationFrame(animate);

    const frameDt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    const instFps = 1 / frameDt;
    smoothedFps = smoothedFps * 0.88 + instFps * 0.12;

    solver.step(params);
    sceneManager.syncVisuals(params, frameDt);
    sceneManager.render();

    uiUpdateAccum += frameDt;
    if (uiUpdateAccum >= 0.08) {
      uiUpdateAccum = 0;
      hud.updateStats(solver.getStats(smoothedFps));
    }
  };

  requestAnimationFrame(animate);
}

bootstrap();
