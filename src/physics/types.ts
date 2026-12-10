export type SolverType = 'xpbd' | 'verlet' | 'euler';
export type ToolMode = 'grab' | 'cut' | 'pin' | 'orbit';
export type RenderMode = 'fabric' | 'stress' | 'wireframe' | 'normal';
export type FabricTheme = 'indigo' | 'crimson' | 'linen' | 'checker';
export type ColliderType = 'none' | 'sphere' | 'box';
export type PresetId = 'curtain' | 'flag' | 'drape' | 'tear' | 'instability';
export type PinLayout = 'top-corners' | 'top-edge' | 'left-edge' | 'none' | 'four-corners';

export const enum ConstraintKind {
  Structural = 0,
  Shear = 1,
  Bending = 2,
}

export interface ClothParams {
  solver: SolverType;
  resolution: number;
  timeStep: number;
  substeps: number;
  iterations: number;
  gravity: number;
  damping: number;
  windStrength: number;
  windAngle: number;
  windTurbulence: number;
  structuralStiffness: number;
  shearStiffness: number;
  bendingStiffness: number;
  autoTear: boolean;
  tearThreshold: number;
  cutRadius: number;
  grabRadius: number;
  groundEnabled: boolean;
  colliderType: ColliderType;
  colliderRadius: number;
  colliderFriction: number;
  colliderAnimate: boolean;
  colliderX: number;
  colliderY: number;
  colliderZ: number;
  renderMode: RenderMode;
  fabricTheme: FabricTheme;
  showPins: boolean;
  showWindArrows: boolean;
  paused: boolean;
}

export interface PresetConfig {
  id: PresetId;
  name: string;
  shortDesc: string;
  badge: string;
  orientation: 'vertical' | 'horizontal';
  pinLayout: PinLayout;
  clothWidth: number;
  clothHeight: number;
  originY: number;
  cameraPos: [number, number, number];
  cameraTarget: [number, number, number];
  params: Partial<ClothParams>;
}

export interface SimulationStats {
  fps: number;
  physicsMs: number;
  particleCount: number;
  totalConstraints: number;
  brokenConstraints: number;
  pinnedCount: number;
  maxStrain: number;
  kineticEnergy: number;
  unstable: boolean;
  simTime: number;
}

export const DEFAULT_PARAMS: ClothParams = {
  solver: 'xpbd',
  resolution: 34,
  timeStep: 0.016,
  substeps: 6,
  iterations: 5,
  gravity: -9.81,
  damping: 0.4,
  windStrength: 2.2,
  windAngle: 25,
  windTurbulence: 0.7,
  structuralStiffness: 0.95,
  shearStiffness: 0.78,
  bendingStiffness: 0.35,
  autoTear: false,
  tearThreshold: 1.75,
  cutRadius: 0.24,
  grabRadius: 0.45,
  groundEnabled: true,
  colliderType: 'sphere',
  colliderRadius: 0.85,
  colliderFriction: 0.45,
  colliderAnimate: false,
  colliderX: 0,
  colliderY: 1.55,
  colliderZ: 0.55,
  renderMode: 'fabric',
  fabricTheme: 'indigo',
  showPins: true,
  showWindArrows: true,
  paused: false,
};
