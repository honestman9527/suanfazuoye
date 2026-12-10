import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ClothSolver } from '../physics/ClothSolver';
import type { ClothParams, PresetConfig, ToolMode } from '../physics/types';
import { ClothMesh } from './ClothMesh';

const WIND_STREAK_COUNT = 56;

export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: OrbitControls;
  public readonly clothMesh: ClothMesh;

  private readonly container: HTMLElement;
  private readonly sphereColliderMesh: THREE.Mesh;
  private readonly boxColliderMesh: THREE.Mesh;
  private readonly groundMesh: THREE.Mesh;
  private readonly gridHelper: THREE.GridHelper;
  private readonly flagpoleMesh: THREE.Group;
  private readonly windGroup = new THREE.Group();
  private readonly windArrows: THREE.ArrowHelper[] = [];
  private readonly windParticles: THREE.Points;
  private readonly windPositions: Float32Array;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane();
  private readonly hitTarget = new THREE.Vector3();
  private readonly hitNormal = new THREE.Vector3();

  private activeMode: ToolMode = 'grab';
  private isCutting = false;
  private isDraggingCollider = false;
  private colliderDragOffset = new THREE.Vector3();

  private readonly solver: ClothSolver;
  private readonly getParams: () => ClothParams;
  private readonly onParamsMutated: () => void;

  constructor(
    container: HTMLElement,
    solver: ClothSolver,
    getParams: () => ClothParams,
    onParamsMutated: () => void
  ) {
    this.container = container;
    this.solver = solver;
    this.getParams = getParams;
    this.onParamsMutated = onParamsMutated;

    // Renderer with preserveDrawingBuffer for clean PNG screenshot export
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    // Studio scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1019);
    this.scene.fog = new THREE.FogExp2(0x0b1019, 0.036);

    // Camera & OrbitControls
    this.camera = new THREE.PerspectiveCamera(
      45,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      100
    );
    this.camera.position.set(3.2, 3.1, 6.2);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 18.0;
    this.controls.target.set(0, 2.2, 0);
    this.controls.update();

    // Three-point studio lighting
    const hemi = new THREE.HemisphereLight(0xbcd8ff, 0x1e293b, 0.72);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.05);
    keyLight.position.set(5.5, 9.5, 6.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 1.0;
    keyLight.shadow.camera.far = 26;
    const d = 6.5;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.95);
    rimLight.position.set(-6.0, 5.0, -5.5);
    this.scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xfde68a, 0.35);
    fillLight.position.set(-4.0, 2.2, 5.0);
    this.scene.add(fillLight);

    // Ground plane & subtle studio grid
    const groundGeo = new THREE.PlaneGeometry(40, 40);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.92,
      metalness: 0.05,
    });
    this.groundMesh = new THREE.Mesh(groundGeo, groundMat);
    this.groundMesh.rotation.x = -Math.PI / 2;
    this.groundMesh.position.y = 0;
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);

    this.gridHelper = new THREE.GridHelper(24, 24, 0x334155, 0x1e293b);
    this.gridHelper.position.y = 0.004;
    this.scene.add(this.gridHelper);

    // Optional flagpole with brass finial for the Flag preset
    const poleGroup = new THREE.Group();
    const poleGeo = new THREE.CylinderGeometry(0.052, 0.064, 4.65, 20);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.28,
      metalness: 0.85,
    });
    const poleShaft = new THREE.Mesh(poleGeo, poleMat);
    poleShaft.position.y = 2.325;
    poleShaft.castShadow = true;

    const finial = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 20, 14),
      new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.22, metalness: 0.88 })
    );
    finial.position.y = 4.7;
    finial.castShadow = true;

    poleGroup.add(poleShaft, finial);
    this.flagpoleMesh = poleGroup;
    this.flagpoleMesh.position.set(-2.16, 0, 0);
    this.flagpoleMesh.visible = false;
    this.scene.add(this.flagpoleMesh);

    // Colliders (ceramic/brushed dark titanium look with accent equator)
    const colliderMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.34,
      metalness: 0.55,
    });
    this.sphereColliderMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 24), colliderMat);
    this.sphereColliderMesh.castShadow = true;
    this.sphereColliderMesh.receiveShadow = true;
    this.scene.add(this.sphereColliderMesh);

    this.boxColliderMesh = new THREE.Mesh(new THREE.BoxGeometry(1.76, 1.76, 1.76), colliderMat);
    this.boxColliderMesh.castShadow = true;
    this.boxColliderMesh.receiveShadow = true;
    this.scene.add(this.boxColliderMesh);

    // Wind field arrows & floating streak particles (placed cleanly above/below cloth so they are never occluded)
    const arrowOffsets = [
      new THREE.Vector3(-1.3, 4.75, 0.35),
      new THREE.Vector3(1.1, 4.75, 0.35),
      new THREE.Vector3(-1.3, 0.72, 0.85),
      new THREE.Vector3(1.1, 0.72, 0.85),
    ];
    for (const origin of arrowOffsets) {
      const arrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, 1),
        origin,
        0.9,
        0x38bdf8,
        0.24,
        0.13
      );
      this.windArrows.push(arrow);
      this.windGroup.add(arrow);
    }

    this.windPositions = new Float32Array(WIND_STREAK_COUNT * 3);
    for (let i = 0; i < WIND_STREAK_COUNT; i++) {
      this.windPositions[i * 3] = (Math.random() - 0.5) * 9;
      this.windPositions[i * 3 + 1] = 0.5 + Math.random() * 4.2;
      this.windPositions[i * 3 + 2] = (Math.random() - 0.5) * 9;
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute('position', new THREE.BufferAttribute(this.windPositions, 3));
    const windMat = new THREE.PointsMaterial({
      color: 0x7dd3fc,
      size: 0.065,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.windParticles = new THREE.Points(windGeo, windMat);
    this.windGroup.add(this.windParticles);
    this.scene.add(this.windGroup);

    // Cloth mesh
    this.clothMesh = new ClothMesh();
    this.scene.add(this.clothMesh.group);

    this.bindEvents();
  }

  public setToolMode(mode: ToolMode): void {
    this.activeMode = mode;
    this.isCutting = false;
    this.isDraggingCollider = false;
    this.solver.endGrab();
    this.controls.enabled = true;
    this.clothMesh.updateBrushCursor(false, null, null, mode, 0.25);

    const dom = this.renderer.domElement;
    if (mode === 'cut') {
      dom.style.cursor = 'crosshair';
    } else if (mode === 'pin') {
      dom.style.cursor = 'cell';
    } else if (mode === 'orbit') {
      dom.style.cursor = 'grab';
    } else {
      dom.style.cursor = 'default';
    }
  }

  public applyPresetView(preset: PresetConfig): void {
    this.camera.position.set(...preset.cameraPos);
    this.controls.target.set(...preset.cameraTarget);
    this.controls.update();

    this.flagpoleMesh.visible = preset.id === 'flag';
    if (preset.id === 'flag') {
      this.flagpoleMesh.position.set(-preset.clothWidth * 0.5 - 0.06, 0, 0);
    }
  }

  public syncVisuals(params: ClothParams, frameDt: number): void {
    this.clothMesh.syncFromSolver(this.solver, params.showPins);

    this.groundMesh.visible = params.groundEnabled;
    this.gridHelper.visible = params.groundEnabled;

    // Colliders
    const showSphere = params.colliderType === 'sphere';
    const showBox = params.colliderType === 'box';
    this.sphereColliderMesh.visible = showSphere;
    this.boxColliderMesh.visible = showBox;

    if (showSphere) {
      this.sphereColliderMesh.position.set(
        this.solver.colliderPos.x,
        this.solver.colliderPos.y,
        this.solver.colliderPos.z
      );
      this.sphereColliderMesh.scale.setScalar(params.colliderRadius);
    } else if (showBox) {
      this.boxColliderMesh.position.set(
        this.solver.colliderPos.x,
        this.solver.colliderPos.y,
        this.solver.colliderPos.z
      );
      this.boxColliderMesh.scale.setScalar(params.colliderRadius);
    }

    // Wind visualizer
    const showWind = params.showWindArrows && params.windStrength > 0.15;
    this.windGroup.visible = showWind;
    if (showWind) {
      const rad = (params.windAngle * Math.PI) / 180;
      const dir = new THREE.Vector3(Math.sin(rad), 0, Math.cos(rad)).normalize();
      const arrowLen = Math.min(1.65, 0.42 + params.windStrength * 0.075);
      for (const arrow of this.windArrows) {
        arrow.setDirection(dir);
        arrow.setLength(arrowLen, Math.min(0.32, arrowLen * 0.3), 0.14);
      }

      if (!params.paused) {
        const speed = (1.2 + params.windStrength * 0.35) * frameDt;
        const pos = this.windPositions;
        for (let i = 0; i < WIND_STREAK_COUNT; i++) {
          const i3 = i * 3;
          pos[i3] += dir.x * speed;
          pos[i3 + 2] += dir.z * speed;
          if (pos[i3] > 4.5) pos[i3] -= 9;
          if (pos[i3] < -4.5) pos[i3] += 9;
          if (pos[i3 + 2] > 4.5) pos[i3 + 2] -= 9;
          if (pos[i3 + 2] < -4.5) pos[i3 + 2] += 9;
        }
        (this.windParticles.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate =
          true;
      }
    }
  }

  public render(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  public captureScreenshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  public handleResize(): void {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private updatePointerNdc(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private raycastCloth(): THREE.Intersection | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.clothMesh.mesh, false);
    return hits.length > 0 ? hits[0] : null;
  }

  private raycastCollider(): THREE.Intersection | null {
    const params = this.getParams();
    if (params.colliderType === 'none') return null;
    const target = params.colliderType === 'sphere' ? this.sphereColliderMesh : this.boxColliderMesh;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(target, false);
    return hits.length > 0 ? hits[0] : null;
  }

  private bindEvents(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.altKey || this.activeMode === 'orbit') return;
      this.updatePointerNdc(e);
      const params = this.getParams();

      const clothHit = this.raycastCloth();

      if (this.activeMode === 'grab') {
        if (clothHit) {
          const p = clothHit.point;
          if (this.solver.beginGrab(p.x, p.y, p.z, params.grabRadius)) {
            const camDir = new THREE.Vector3();
            this.camera.getWorldDirection(camDir);
            this.dragPlane.setFromNormalAndCoplanarPoint(camDir.negate(), p);
            this.controls.enabled = false;
            dom.setPointerCapture(e.pointerId);
            dom.style.cursor = 'grabbing';
          }
          return;
        }

        // Allow grabbing the collider directly when clicking on it
        const colHit = this.raycastCollider();
        if (colHit) {
          const center = new THREE.Vector3(
            this.solver.colliderPos.x,
            this.solver.colliderPos.y,
            this.solver.colliderPos.z
          );
          const camDir = new THREE.Vector3();
          this.camera.getWorldDirection(camDir);
          this.dragPlane.setFromNormalAndCoplanarPoint(camDir.negate(), colHit.point);
          this.colliderDragOffset.copy(center).sub(colHit.point);
          this.isDraggingCollider = true;
          this.controls.enabled = false;
          dom.setPointerCapture(e.pointerId);
          dom.style.cursor = 'grabbing';
        }
      } else if (this.activeMode === 'cut') {
        if (clothHit) {
          this.isCutting = true;
          this.controls.enabled = false;
          dom.setPointerCapture(e.pointerId);
          this.solver.cutAt(clothHit.point.x, clothHit.point.y, clothHit.point.z, params.cutRadius);
        }
      } else if (this.activeMode === 'pin') {
        if (clothHit) {
          const nearest = this.solver.findClosestParticle(
            clothHit.point.x,
            clothHit.point.y,
            clothHit.point.z,
            0.45
          );
          if (nearest >= 0) {
            this.solver.togglePin(nearest);
          }
        }
      }
    });

    dom.addEventListener('pointermove', (e) => {
      this.updatePointerNdc(e);
      const params = this.getParams();

      if (this.solver.isGrabbing()) {
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        if (this.raycaster.ray.intersectPlane(this.dragPlane, this.hitTarget)) {
          const clampedY = params.groundEnabled ? Math.max(0.08, this.hitTarget.y) : this.hitTarget.y;
          this.solver.moveGrab(this.hitTarget.x, clampedY, this.hitTarget.z);
        }
        return;
      }

      if (this.isDraggingCollider) {
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        if (this.raycaster.ray.intersectPlane(this.dragPlane, this.hitTarget)) {
          const next = this.hitTarget.add(this.colliderDragOffset);
          params.colliderAnimate = false;
          params.colliderX = Math.max(-3.5, Math.min(3.5, next.x));
          params.colliderY = Math.max(params.colliderRadius * 0.5, Math.min(4.2, next.y));
          params.colliderZ = Math.max(-3.5, Math.min(3.5, next.z));
          this.onParamsMutated();
        }
        return;
      }

      if (this.isCutting) {
        const clothHit = this.raycastCloth();
        if (clothHit) {
          this.solver.cutAt(clothHit.point.x, clothHit.point.y, clothHit.point.z, params.cutRadius);
          if (clothHit.face) {
            this.hitNormal.copy(clothHit.face.normal).normalize();
            this.clothMesh.updateBrushCursor(true, clothHit.point, this.hitNormal, 'cut', params.cutRadius);
          }
        }
        return;
      }

      // Hover brush preview
      if (this.activeMode !== 'orbit') {
        const clothHit = this.raycastCloth();
        if (clothHit && clothHit.face) {
          this.hitNormal.copy(clothHit.face.normal).normalize();
          const radius = this.activeMode === 'cut' ? params.cutRadius : params.grabRadius;
          this.clothMesh.updateBrushCursor(true, clothHit.point, this.hitNormal, this.activeMode, radius);
        } else {
          this.clothMesh.updateBrushCursor(false, null, null, this.activeMode, 0.25);
        }
      }
    });

    const releasePointer = (e: PointerEvent) => {
      if (this.solver.isGrabbing()) {
        this.solver.endGrab();
        this.controls.enabled = true;
        dom.style.cursor = 'default';
      }
      if (this.isDraggingCollider) {
        this.isDraggingCollider = false;
        this.controls.enabled = true;
        dom.style.cursor = 'default';
      }
      if (this.isCutting) {
        this.isCutting = false;
        this.controls.enabled = true;
      }
      if (dom.hasPointerCapture(e.pointerId)) {
        dom.releasePointerCapture(e.pointerId);
      }
    };

    dom.addEventListener('pointerup', releasePointer);
    dom.addEventListener('pointercancel', releasePointer);

    window.addEventListener('resize', () => this.handleResize());
  }
}
