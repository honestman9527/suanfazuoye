import * as THREE from 'three';
import { ClothSolver } from '../physics/ClothSolver';
import type { FabricTheme, RenderMode, ToolMode } from '../physics/types';
import { getFabricTextureSet } from './fabricTexture';

const MAX_PIN_INSTANCES = 512;

// Scientific Turbo-inspired strain palette: 0 (deep blue) -> 0.12 (cyan-green) -> 0.25 (amber) -> 0.45+ (crimson)
function writeStrainColor(out: Float32Array, offset: number, strain: number): void {
  const t = Math.max(0, Math.min(1, strain / 0.38));
  let r: number;
  let g: number;
  let b: number;

  if (t < 0.25) {
    const k = t / 0.25;
    r = 0.11 + (0.04 - 0.11) * k;
    g = 0.24 + (0.68 - 0.24) * k;
    b = 0.62 + (0.85 - 0.62) * k;
  } else if (t < 0.52) {
    const k = (t - 0.25) / 0.27;
    r = 0.04 + (0.28 - 0.04) * k;
    g = 0.68 + (0.84 - 0.68) * k;
    b = 0.85 + (0.36 - 0.85) * k;
  } else if (t < 0.78) {
    const k = (t - 0.52) / 0.26;
    r = 0.28 + (0.96 - 0.28) * k;
    g = 0.84 + (0.66 - 0.84) * k;
    b = 0.36 + (0.10 - 0.36) * k;
  } else {
    const k = (t - 0.78) / 0.22;
    r = 0.96 + (0.98 - 0.96) * k;
    g = 0.66 + (0.19 - 0.66) * k;
    b = 0.10 + (0.24 - 0.10) * k;
  }

  out[offset] = r;
  out[offset + 1] = g;
  out[offset + 2] = b;
}

export class ClothMesh {
  public readonly group = new THREE.Group();
  public readonly mesh: THREE.Mesh;
  private readonly wireOverlay: THREE.Mesh;
  private readonly pinInstances: THREE.InstancedMesh;
  private readonly brushRing: THREE.Mesh;

  private geometry!: THREE.BufferGeometry;
  private posAttr!: THREE.BufferAttribute;
  private colorAttr!: THREE.BufferAttribute;
  private indexAttr!: THREE.BufferAttribute;
  private colorBuffer!: Float32Array;

  private readonly fabricMat: THREE.MeshStandardMaterial;
  private readonly stressMat: THREE.MeshStandardMaterial;
  private readonly wireBackingMat: THREE.MeshStandardMaterial;
  private readonly wireLineMat: THREE.MeshBasicMaterial;
  private readonly normalMat: THREE.MeshNormalMaterial;

  private currentMode: RenderMode = 'fabric';
  private readonly dummyMatrix = new THREE.Matrix4();
  private readonly brushMat: THREE.MeshBasicMaterial;

  constructor() {
    const initialTex = getFabricTextureSet('indigo');

    this.fabricMat = new THREE.MeshStandardMaterial({
      map: initialTex.map,
      bumpMap: initialTex.bumpMap,
      bumpScale: 0.025,
      roughness: initialTex.roughness,
      metalness: initialTex.metalness,
      side: THREE.DoubleSide,
    });

    this.stressMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.52,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });

    this.wireBackingMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.9,
      metalness: 0.0,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this.wireLineMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.92,
    });

    this.normalMat = new THREE.MeshNormalMaterial({
      side: THREE.DoubleSide,
    });

    this.geometry = new THREE.BufferGeometry();
    this.mesh = new THREE.Mesh(this.geometry, this.fabricMat);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;

    this.wireOverlay = new THREE.Mesh(this.geometry, this.wireLineMat);
    this.wireOverlay.visible = false;

    const pinGeo = new THREE.SphereGeometry(0.052, 14, 10);
    const pinMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x78350f,
      emissiveIntensity: 0.45,
      roughness: 0.25,
      metalness: 0.78,
    });
    this.pinInstances = new THREE.InstancedMesh(pinGeo, pinMat, MAX_PIN_INSTANCES);
    this.pinInstances.count = 0;
    this.pinInstances.castShadow = true;
    this.pinInstances.frustumCulled = false;

    const ringGeo = new THREE.RingGeometry(0.84, 1.0, 32);
    this.brushMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    this.brushRing = new THREE.Mesh(ringGeo, this.brushMat);
    this.brushRing.visible = false;
    this.brushRing.renderOrder = 10;

    this.group.add(this.mesh, this.wireOverlay, this.pinInstances, this.brushRing);
  }

  public rebuildFromSolver(solver: ClothSolver): void {
    if (this.geometry) {
      this.geometry.dispose();
    }

    const geom = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(solver.pos, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);

    this.colorBuffer = new Float32Array(solver.particleCount * 3);
    this.colorAttr = new THREE.BufferAttribute(this.colorBuffer, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);

    const uvAttr = new THREE.BufferAttribute(solver.uv, 2);

    this.indexAttr = new THREE.BufferAttribute(solver.activeIndices, 1);
    this.indexAttr.setUsage(THREE.DynamicDrawUsage);

    geom.setAttribute('position', this.posAttr);
    geom.setAttribute('color', this.colorAttr);
    geom.setAttribute('uv', uvAttr);
    geom.setIndex(this.indexAttr);
    geom.setDrawRange(0, solver.activeIndexCount);
    geom.computeVertexNormals();
    geom.computeBoundingSphere();

    this.geometry = geom;
    this.mesh.geometry = geom;
    this.wireOverlay.geometry = geom;
    solver.topologyDirty = false;

    this.syncFromSolver(solver, true);
  }

  public setRenderMode(mode: RenderMode): void {
    this.currentMode = mode;
    this.wireOverlay.visible = mode === 'wireframe';

    if (mode === 'fabric') {
      this.mesh.material = this.fabricMat;
      this.mesh.castShadow = true;
    } else if (mode === 'stress') {
      this.mesh.material = this.stressMat;
      this.mesh.castShadow = true;
    } else if (mode === 'wireframe') {
      this.mesh.material = this.wireBackingMat;
      this.mesh.castShadow = false;
    } else {
      this.mesh.material = this.normalMat;
      this.mesh.castShadow = true;
    }
  }

  public setFabricTheme(theme: FabricTheme): void {
    const tex = getFabricTextureSet(theme);
    this.fabricMat.map = tex.map;
    this.fabricMat.bumpMap = tex.bumpMap;
    this.fabricMat.roughness = tex.roughness;
    this.fabricMat.metalness = tex.metalness;
    this.fabricMat.needsUpdate = true;
  }

  public syncFromSolver(solver: ClothSolver, showPins: boolean): void {
    this.posAttr.needsUpdate = true;

    if (solver.topologyDirty) {
      this.indexAttr.needsUpdate = true;
      this.geometry.setDrawRange(0, solver.activeIndexCount);
      solver.topologyDirty = false;
    }

    if (this.currentMode === 'stress') {
      const strain = solver.strain;
      const colors = this.colorBuffer;
      for (let i = 0; i < solver.particleCount; i++) {
        writeStrainColor(colors, i * 3, strain[i]);
      }
      this.colorAttr.needsUpdate = true;
    }

    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();

    // Update pin instanced spheres
    if (showPins) {
      let count = 0;
      const pos = solver.pos;
      for (let i = 0; i < solver.particleCount && count < MAX_PIN_INSTANCES; i++) {
        if (!solver.pinned[i]) continue;
        const i3 = i * 3;
        this.dummyMatrix.makeTranslation(pos[i3], pos[i3 + 1], pos[i3 + 2]);
        this.pinInstances.setMatrixAt(count++, this.dummyMatrix);
      }
      this.pinInstances.count = count;
      this.pinInstances.visible = count > 0;
      this.pinInstances.instanceMatrix.needsUpdate = true;
    } else {
      this.pinInstances.visible = false;
    }
  }

  public updateBrushCursor(
    visible: boolean,
    point: THREE.Vector3 | null,
    normal: THREE.Vector3 | null,
    mode: ToolMode,
    radius: number
  ): void {
    if (!visible || !point || mode === 'orbit') {
      this.brushRing.visible = false;
      return;
    }

    this.brushRing.visible = true;
    this.brushRing.position.copy(point);
    if (normal) {
      this.brushRing.position.addScaledVector(normal, 0.025);
      this.brushRing.lookAt(
        point.x + normal.x,
        point.y + normal.y,
        point.z + normal.z
      );
    }

    if (mode === 'cut') {
      this.brushMat.color.setHex(0xf43f5e);
      this.brushRing.scale.setScalar(radius);
    } else if (mode === 'pin') {
      this.brushMat.color.setHex(0xf59e0b);
      this.brushRing.scale.setScalar(0.11);
    } else {
      this.brushMat.color.setHex(0x38bdf8);
      this.brushRing.scale.setScalar(radius);
    }
  }
}
