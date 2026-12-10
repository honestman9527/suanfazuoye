import {
  ClothParams,
  ConstraintKind,
  PinLayout,
  PresetConfig,
  SimulationStats,
} from './types';

interface GrabConstraint {
  indices: number[];
  weights: number[];
  offsets: Float32Array;
  targetX: number;
  targetY: number;
  targetZ: number;
}

const TOTAL_CLOTH_MASS = 1.5;
const MAX_SAFE_COORD = 24;
const UNSTABLE_SPEED_LIMIT = 140;

export class ClothSolver {
  public cols = 0;
  public rows = 0;
  public particleCount = 0;
  public width = 4.0;
  public height = 3.4;

  public pos!: Float32Array;
  public prevPos!: Float32Array;
  public vel!: Float32Array;
  public force!: Float32Array;
  public invMass!: Float32Array;
  public pinned!: Uint8Array;
  public uv!: Float32Array;
  public strain!: Float32Array;

  // Flat typed arrays for cache-friendly constraint iteration
  public constraintCount = 0;
  public cA!: Int32Array;
  public cB!: Int32Array;
  public cRest!: Float32Array;
  public cKind!: Uint8Array;
  public cBroken!: Uint8Array;
  public cLambda!: Float32Array;

  // Triangle topology mapped to structural/shear constraint indices for clean tearing
  public maxTriangles = 0;
  public triVerts!: Int32Array; // 3 vertex indices per triangle
  public triEdges!: Int32Array; // 3 constraint indices per triangle (h/v + diag)
  public activeIndices!: Uint32Array;
  public activeIndexCount = 0;
  public topologyDirty = true;

  public brokenCount = 0;
  public pinnedCount = 0;
  public maxStrain = 0;
  public kineticEnergy = 0;
  public unstable = false;
  public simTime = 0;
  public lastPhysicsMs = 0;

  // Dynamic collider runtime position
  public colliderPos = { x: 0, y: 1.5, z: 0 };
  public prevColliderPos = { x: 0, y: 1.5, z: 0 };

  private baseMass = 0.001;
  private baseInvMass = 1000;
  private grab: GrabConstraint | null = null;
  private currentPreset!: PresetConfig;

  public initFromPreset(preset: PresetConfig, params: ClothParams): void {
    this.currentPreset = preset;
    this.width = preset.clothWidth;
    this.height = preset.clothHeight;
    this.cols = Math.max(8, Math.min(72, Math.round(params.resolution))) + 1;
    this.rows = Math.max(8, Math.min(72, Math.round(params.resolution))) + 1;
    this.particleCount = this.cols * this.rows;
    this.baseMass = TOTAL_CLOTH_MASS / this.particleCount;
    this.baseInvMass = 1 / this.baseMass;

    this.pos = new Float32Array(this.particleCount * 3);
    this.prevPos = new Float32Array(this.particleCount * 3);
    this.vel = new Float32Array(this.particleCount * 3);
    this.force = new Float32Array(this.particleCount * 3);
    this.invMass = new Float32Array(this.particleCount);
    this.pinned = new Uint8Array(this.particleCount);
    this.uv = new Float32Array(this.particleCount * 2);
    this.strain = new Float32Array(this.particleCount);

    this.simTime = 0;
    this.unstable = false;
    this.brokenCount = 0;
    this.maxStrain = 0;
    this.kineticEnergy = 0;
    this.grab = null;

    const dx = this.width / (this.cols - 1);
    const dy = this.height / (this.rows - 1);

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const idx = r * this.cols + c;
        const u = c / (this.cols - 1);
        const v = r / (this.rows - 1);
        this.uv[idx * 2] = u;
        this.uv[idx * 2 + 1] = 1 - v;

        let x: number;
        let y: number;
        let z: number;

        if (preset.orientation === 'horizontal') {
          x = (c - (this.cols - 1) * 0.5) * dx;
          y = preset.originY;
          z = (r - (this.rows - 1) * 0.5) * dy;
        } else {
          x = (c - (this.cols - 1) * 0.5) * dx;
          y = preset.originY - r * dy;
          // Tiny symmetry-breaking Z ripple so hanging cloth folds naturally
          z = Math.sin(u * Math.PI * 3.0) * 0.012 + Math.cos(v * Math.PI * 2.0) * 0.008;
        }

        const i3 = idx * 3;
        this.pos[i3] = x;
        this.pos[i3 + 1] = y;
        this.pos[i3 + 2] = z;
        this.prevPos[i3] = x;
        this.prevPos[i3 + 1] = y;
        this.prevPos[i3 + 2] = z;
      }
    }

    this.applyPinLayout(preset.pinLayout);
    this.buildConstraintsAndTriangles(dx, dy);

    this.colliderPos.x = params.colliderX;
    this.colliderPos.y = params.colliderY;
    this.colliderPos.z = params.colliderZ;
    this.prevColliderPos.x = params.colliderX;
    this.prevColliderPos.y = params.colliderY;
    this.prevColliderPos.z = params.colliderZ;
  }

  public applyPinLayout(layout: PinLayout): void {
    this.pinned.fill(0);
    const cols = this.cols;
    const rows = this.rows;

    if (layout === 'top-corners') {
      this.pinned[0] = 1;
      this.pinned[cols - 1] = 1;
      // Add subtle shoulder support points for wider cloths
      if (cols > 24) {
        this.pinned[1] = 1;
        this.pinned[cols - 2] = 1;
      }
    } else if (layout === 'top-edge') {
      const pinInterval = Math.max(3, Math.floor((cols - 1) / 5));
      for (let c = 0; c < cols; c++) {
        if (c === 0 || c === cols - 1 || c % pinInterval === 0) {
          this.pinned[c] = 1;
        }
      }
    } else if (layout === 'left-edge') {
      const step = Math.max(2, Math.floor((rows - 1) / 6));
      for (let r = 0; r < rows; r++) {
        if (r === 0 || r === rows - 1 || r % step === 0) {
          this.pinned[r * cols] = 1;
        }
      }
    } else if (layout === 'four-corners') {
      this.pinned[0] = 1;
      this.pinned[cols - 1] = 1;
      this.pinned[(rows - 1) * cols] = 1;
      this.pinned[rows * cols - 1] = 1;
    }

    this.syncInvMass();
  }

  public releaseAllPins(): void {
    this.pinned.fill(0);
    this.syncInvMass();
  }

  public restorePresetPins(): void {
    if (this.currentPreset) {
      this.applyPinLayout(this.currentPreset.pinLayout);
    }
  }

  public togglePin(index: number): void {
    if (index < 0 || index >= this.particleCount) return;
    this.pinned[index] = this.pinned[index] ? 0 : 1;
    if (this.pinned[index]) {
      const i3 = index * 3;
      this.vel[i3] = 0;
      this.vel[i3 + 1] = 0;
      this.vel[i3 + 2] = 0;
      this.prevPos[i3] = this.pos[i3];
      this.prevPos[i3 + 1] = this.pos[i3 + 1];
      this.prevPos[i3 + 2] = this.pos[i3 + 2];
    }
    this.syncInvMass();
  }

  private syncInvMass(): void {
    let count = 0;
    for (let i = 0; i < this.particleCount; i++) {
      if (this.pinned[i]) {
        this.invMass[i] = 0;
        count++;
      } else {
        this.invMass[i] = this.baseInvMass;
      }
    }
    this.pinnedCount = count;
  }

  private buildConstraintsAndTriangles(dx: number, dy: number): void {
    const cols = this.cols;
    const rows = this.rows;
    const diag = Math.hypot(dx, dy);

    const aList: number[] = [];
    const bList: number[] = [];
    const rList: number[] = [];
    const kList: number[] = [];

    const horizEdgeIdx = new Int32Array(rows * (cols - 1));
    const vertEdgeIdx = new Int32Array((rows - 1) * cols);
    const diag1EdgeIdx = new Int32Array((rows - 1) * (cols - 1));

    const addConstraint = (a: number, b: number, rest: number, kind: ConstraintKind): number => {
      const id = aList.length;
      aList.push(a);
      bList.push(b);
      rList.push(rest);
      kList.push(kind);
      return id;
    };

    // 1. Structural horizontal
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const i = r * cols + c;
        horizEdgeIdx[r * (cols - 1) + c] = addConstraint(i, i + 1, dx, ConstraintKind.Structural);
      }
    }

    // 2. Structural vertical
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        vertEdgeIdx[r * cols + c] = addConstraint(i, i + cols, dy, ConstraintKind.Structural);
      }
    }

    // 3. Shear diagonals (both directions for isotropic shear resistance)
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const tl = r * cols + c;
        const tr = tl + 1;
        const bl = tl + cols;
        const br = bl + 1;
        diag1EdgeIdx[r * (cols - 1) + c] = addConstraint(bl, tr, diag, ConstraintKind.Shear);
        addConstraint(tl, br, diag, ConstraintKind.Shear);
      }
    }

    // 4. Bending constraints (2-hop horizontal & vertical)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 2; c++) {
        const i = r * cols + c;
        addConstraint(i, i + 2, dx * 2, ConstraintKind.Bending);
      }
    }
    for (let r = 0; r < rows - 2; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        addConstraint(i, i + cols * 2, dy * 2, ConstraintKind.Bending);
      }
    }

    this.constraintCount = aList.length;
    this.cA = Int32Array.from(aList);
    this.cB = Int32Array.from(bList);
    this.cRest = Float32Array.from(rList);
    this.cKind = Uint8Array.from(kList);
    this.cBroken = new Uint8Array(this.constraintCount);
    this.cLambda = new Float32Array(this.constraintCount);

    // Build triangles referencing their 3 bounding constraint indices
    this.maxTriangles = (rows - 1) * (cols - 1) * 2;
    this.triVerts = new Int32Array(this.maxTriangles * 3);
    this.triEdges = new Int32Array(this.maxTriangles * 3);
    this.activeIndices = new Uint32Array(this.maxTriangles * 3);

    let t = 0;
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const tl = r * cols + c;
        const tr = tl + 1;
        const bl = tl + cols;
        const br = bl + 1;

        const topE = horizEdgeIdx[r * (cols - 1) + c];
        const botE = horizEdgeIdx[(r + 1) * (cols - 1) + c];
        const leftE = vertEdgeIdx[r * cols + c];
        const rightE = vertEdgeIdx[r * cols + (c + 1)];
        const diagE = diag1EdgeIdx[r * (cols - 1) + c];

        // Tri 1: (tl, bl, tr)
        this.triVerts[t * 3] = tl;
        this.triVerts[t * 3 + 1] = bl;
        this.triVerts[t * 3 + 2] = tr;
        this.triEdges[t * 3] = topE;
        this.triEdges[t * 3 + 1] = leftE;
        this.triEdges[t * 3 + 2] = diagE;
        t++;

        // Tri 2: (tr, bl, br)
        this.triVerts[t * 3] = tr;
        this.triVerts[t * 3 + 1] = bl;
        this.triVerts[t * 3 + 2] = br;
        this.triEdges[t * 3] = botE;
        this.triEdges[t * 3 + 1] = rightE;
        this.triEdges[t * 3 + 2] = diagE;
        t++;
      }
    }

    this.rebuildActiveTriangles();
  }

  public rebuildActiveTriangles(): void {
    let write = 0;
    const verts = this.triVerts;
    const edges = this.triEdges;
    const broken = this.cBroken;
    const out = this.activeIndices;

    for (let t = 0; t < this.maxTriangles; t++) {
      const e3 = t * 3;
      if (broken[edges[e3]] || broken[edges[e3 + 1]] || broken[edges[e3 + 2]]) {
        continue;
      }
      out[write++] = verts[e3];
      out[write++] = verts[e3 + 1];
      out[write++] = verts[e3 + 2];
    }

    this.activeIndexCount = write;
    this.topologyDirty = true;
  }

  public findClosestParticle(px: number, py: number, pz: number, maxDist = 0.6): number {
    let bestIdx = -1;
    let bestDistSq = maxDist * maxDist;
    const pos = this.pos;

    for (let i = 0; i < this.particleCount; i++) {
      const i3 = i * 3;
      const dx = pos[i3] - px;
      const dy = pos[i3 + 1] - py;
      const dz = pos[i3 + 2] - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  public beginGrab(hitX: number, hitY: number, hitZ: number, radius: number): boolean {
    const indices: number[] = [];
    const weights: number[] = [];
    const r2 = radius * radius;
    const pos = this.pos;

    for (let i = 0; i < this.particleCount; i++) {
      if (this.pinned[i]) continue;
      const i3 = i * 3;
      const dx = pos[i3] - hitX;
      const dy = pos[i3 + 1] - hitY;
      const dz = pos[i3 + 2] - hitZ;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= r2) {
        const w = Math.exp(-3.0 * (d2 / r2));
        indices.push(i);
        weights.push(w);
      }
    }

    if (indices.length === 0) {
      const nearest = this.findClosestParticle(hitX, hitY, hitZ, Math.max(radius, 0.5));
      if (nearest < 0 || this.pinned[nearest]) return false;
      indices.push(nearest);
      weights.push(1.0);
    }

    const offsets = new Float32Array(indices.length * 3);
    for (let k = 0; k < indices.length; k++) {
      const i3 = indices[k] * 3;
      offsets[k * 3] = pos[i3] - hitX;
      offsets[k * 3 + 1] = pos[i3 + 1] - hitY;
      offsets[k * 3 + 2] = pos[i3 + 2] - hitZ;
    }

    this.grab = {
      indices,
      weights,
      offsets,
      targetX: hitX,
      targetY: hitY,
      targetZ: hitZ,
    };
    return true;
  }

  public moveGrab(targetX: number, targetY: number, targetZ: number): void {
    if (!this.grab) return;
    this.grab.targetX = targetX;
    this.grab.targetY = targetY;
    this.grab.targetZ = targetZ;
  }

  public endGrab(): void {
    this.grab = null;
  }

  public isGrabbing(): boolean {
    return this.grab !== null;
  }

  public cutAt(px: number, py: number, pz: number, radius: number): number {
    const r2 = radius * radius;
    const pos = this.pos;
    let newlyCut = 0;

    for (let c = 0; c < this.constraintCount; c++) {
      if (this.cBroken[c]) continue;
      const a3 = this.cA[c] * 3;
      const b3 = this.cB[c] * 3;
      const mx = 0.5 * (pos[a3] + pos[b3]);
      const my = 0.5 * (pos[a3 + 1] + pos[b3 + 1]);
      const mz = 0.5 * (pos[a3 + 2] + pos[b3 + 2]);
      const dx = mx - px;
      const dy = my - py;
      const dz = mz - pz;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        this.cBroken[c] = 1;
        this.brokenCount++;
        newlyCut++;
      }
    }

    if (newlyCut > 0) {
      this.rebuildActiveTriangles();
    }
    return newlyCut;
  }

  public step(params: ClothParams): void {
    if (params.paused) {
      this.lastPhysicsMs = 0;
      return;
    }

    const tStart = performance.now();
    const dt = Math.max(0.002, Math.min(0.04, params.timeStep));
    const substeps = Math.max(1, Math.min(20, Math.round(params.substeps)));
    const h = dt / substeps;

    this.updateColliderMotion(params, dt);

    let toreAny = false;

    for (let s = 0; s < substeps; s++) {
      this.simTime += h;
      const subT = (s + 1) / substeps;
      const colX = this.prevColliderPos.x + (this.colliderPos.x - this.prevColliderPos.x) * subT;
      const colY = this.prevColliderPos.y + (this.colliderPos.y - this.prevColliderPos.y) * subT;
      const colZ = this.prevColliderPos.z + (this.colliderPos.z - this.prevColliderPos.z) * subT;

      if (params.solver === 'xpbd') {
        this.stepXPBD(params, h, colX, colY, colZ);
      } else if (params.solver === 'verlet') {
        this.stepVerlet(params, h, colX, colY, colZ);
      } else {
        this.stepExplicitEuler(params, h, colX, colY, colZ);
      }

      if (params.autoTear && !this.unstable) {
        if (this.applyTensionAutoTear(params.tearThreshold)) {
          toreAny = true;
        }
      }
    }

    if (toreAny) {
      this.rebuildActiveTriangles();
    }

    this.computeStrainAndEnergy();
    this.lastPhysicsMs = performance.now() - tStart;
  }

  private updateColliderMotion(params: ClothParams, _dt: number): void {
    this.prevColliderPos.x = this.colliderPos.x;
    this.prevColliderPos.y = this.colliderPos.y;
    this.prevColliderPos.z = this.colliderPos.z;

    if (params.colliderAnimate && params.colliderType !== 'none') {
      const t = this.simTime;
      this.colliderPos.x = params.colliderX + Math.sin(t * 1.15) * 0.95;
      this.colliderPos.y = params.colliderY + Math.sin(t * 2.3) * 0.14;
      this.colliderPos.z = params.colliderZ + Math.cos(t * 1.45) * 1.25;
    } else {
      this.colliderPos.x = params.colliderX;
      this.colliderPos.y = params.colliderY;
      this.colliderPos.z = params.colliderZ;
    }
  }

  private computeExternalForces(params: ClothParams): void {
    const force = this.force;
    force.fill(0);

    const g = params.gravity;
    const m = this.baseMass;

    // Gravity
    for (let i = 0; i < this.particleCount; i++) {
      if (this.invMass[i] === 0) continue;
      force[i * 3 + 1] = m * g;
    }

    // Quadratic aerodynamic wind (normal pressure + tangential skin drag + traveling gust turbulence)
    const windStr = params.windStrength;
    if (windStr > 0.001) {
      const rad = (params.windAngle * Math.PI) / 180;
      const baseWx = Math.sin(rad) * windStr;
      const baseWz = Math.cos(rad) * windStr;
      const turb = params.windTurbulence;
      const t = this.simTime;
      const cNormal = 0.022;
      const cTang = 0.0088;

      const pos = this.pos;
      const vel = this.vel;
      const idx = this.activeIndices;
      const count = this.activeIndexCount;

      for (let k = 0; k < count; k += 3) {
        const ia = idx[k];
        const ib = idx[k + 1];
        const ic = idx[k + 2];
        const a3 = ia * 3;
        const b3 = ib * 3;
        const c3 = ic * 3;

        const ax = pos[a3], ay = pos[a3 + 1], az = pos[a3 + 2];
        const bx = pos[b3], by = pos[b3 + 1], bz = pos[b3 + 2];
        const cx = pos[c3], cy = pos[c3 + 1], cz = pos[c3 + 2];

        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;

        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;

        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-7) continue;

        const invNLen = 1 / nLen;
        const unx = nx * invNLen;
        const uny = ny * invNLen;
        const unz = nz * invNLen;
        const areaThird = 0.5 * nLen * 0.3333333;

        const mx = (ax + bx + cx) * 0.3333333;
        const my = (ay + by + cy) * 0.3333333;
        const mz = (az + bz + cz) * 0.3333333;

        // Traveling sinusoidal vortex wave so flags ripple continuously in 3D
        const phase = mx * 1.45 - t * 6.2 + my * 0.65;
        const gust = 1.0 + turb * 0.36 * Math.sin(t * 2.9 + mx * 1.1 - mz * 0.8);
        const flutterY = turb * windStr * 0.14 * Math.sin(phase);
        const flutterZ = turb * windStr * 0.28 * Math.cos(phase * 1.05 + my * 0.8);

        const vRelX = baseWx * gust - (vel[a3] + vel[b3] + vel[c3]) * 0.3333333;
        const vRelY = flutterY - (vel[a3 + 1] + vel[b3 + 1] + vel[c3 + 1]) * 0.3333333;
        const vRelZ = baseWz * gust + flutterZ - (vel[a3 + 2] + vel[b3 + 2] + vel[c3 + 2]) * 0.3333333;

        // Clamp relative wind speed slightly for numerical smoothness under extreme gusts
        const vMag = Math.min(28, Math.hypot(vRelX, vRelY, vRelZ));
        const dotN = vRelX * unx + vRelY * uny + vRelZ * unz;

        const fNorm = cNormal * areaThird * dotN * vMag;
        const fTang = cTang * areaThird * vMag;

        const fx = unx * fNorm + vRelX * fTang;
        const fy = uny * fNorm + vRelY * fTang;
        const fz = unz * fNorm + vRelZ * fTang;

        force[a3] += fx; force[a3 + 1] += fy; force[a3 + 2] += fz;
        force[b3] += fx; force[b3 + 1] += fy; force[b3 + 2] += fz;
        force[c3] += fx; force[c3 + 1] += fy; force[c3 + 2] += fz;
      }
    }
  }

  private applyGrabPositions(blend: number): void {
    if (!this.grab) return;
    const { indices, weights, offsets, targetX, targetY, targetZ } = this.grab;
    const pos = this.pos;

    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      if (this.pinned[idx]) continue;
      const i3 = idx * 3;
      const w = weights[k] * blend;
      const tx = targetX + offsets[k * 3];
      const ty = targetY + offsets[k * 3 + 1];
      const tz = targetZ + offsets[k * 3 + 2];
      pos[i3] += (tx - pos[i3]) * w;
      pos[i3 + 1] += (ty - pos[i3 + 1]) * w;
      pos[i3 + 2] += (tz - pos[i3 + 2]) * w;
    }
  }

  private stepXPBD(params: ClothParams, h: number, colX: number, colY: number, colZ: number): void {
    this.computeExternalForces(params);

    const pos = this.pos;
    const prevPos = this.prevPos;
    const vel = this.vel;
    const force = this.force;
    const invMass = this.invMass;
    const dampFactor = Math.exp(-params.damping * h);

    // 1. Predict positions
    for (let i = 0; i < this.particleCount; i++) {
      const w = invMass[i];
      const i3 = i * 3;
      prevPos[i3] = pos[i3];
      prevPos[i3 + 1] = pos[i3 + 1];
      prevPos[i3 + 2] = pos[i3 + 2];
      if (w === 0) continue;

      vel[i3] = (vel[i3] + force[i3] * w * h) * dampFactor;
      vel[i3 + 1] = (vel[i3 + 1] + force[i3 + 1] * w * h) * dampFactor;
      vel[i3 + 2] = (vel[i3 + 2] + force[i3 + 2] * w * h) * dampFactor;

      pos[i3] += vel[i3] * h;
      pos[i3 + 1] += vel[i3 + 1] * h;
      pos[i3 + 2] += vel[i3 + 2] * h;
    }

    this.applyGrabPositions(0.85);

    // 2. XPBD distance constraints with physical compliance (timestep-independent stiffness)
    const invH2 = 1 / (h * h);
    const sStruct = params.structuralStiffness;
    const sShear = params.shearStiffness;
    const sBend = params.bendingStiffness;

    const alphaStruct = sStruct >= 0.999 ? 0 : Math.pow(1 - sStruct, 2.5) * 0.14;
    const alphaShear = sShear >= 0.999 ? 0 : Math.pow(1 - sShear, 2.5) * 0.24;
    const alphaBend = sBend >= 0.999 ? 0.0002 : Math.pow(1 - sBend, 2.2) * 1.15 + 0.0005;

    const tildeStruct = alphaStruct * invH2;
    const tildeShear = alphaShear * invH2;
    const tildeBend = alphaBend * invH2;

    const useShear = sShear > 0.005;
    const useBend = sBend > 0.005;

    const cA = this.cA;
    const cB = this.cB;
    const cRest = this.cRest;
    const cKind = this.cKind;
    const cBroken = this.cBroken;
    const cLambda = this.cLambda;
    cLambda.fill(0);

    const iters = Math.max(1, Math.min(20, Math.round(params.iterations)));
    for (let iter = 0; iter < iters; iter++) {
      for (let c = 0; c < this.constraintCount; c++) {
        if (cBroken[c]) continue;
        const kind = cKind[c];
        let tildeAlpha = tildeStruct;
        if (kind === ConstraintKind.Shear) {
          if (!useShear) continue;
          tildeAlpha = tildeShear;
        } else if (kind === ConstraintKind.Bending) {
          if (!useBend) continue;
          tildeAlpha = tildeBend;
        }

        const ia = cA[c];
        const ib = cB[c];
        const wa = invMass[ia];
        const wb = invMass[ib];
        const wSum = wa + wb;
        if (wSum === 0) continue;

        const a3 = ia * 3;
        const b3 = ib * 3;
        const dx = pos[a3] - pos[b3];
        const dy = pos[a3 + 1] - pos[b3 + 1];
        const dz = pos[a3 + 2] - pos[b3 + 2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 1e-7) continue;

        const C = dist - cRest[c];
        const dLambda = (-C - tildeAlpha * cLambda[c]) / (wSum + tildeAlpha);
        cLambda[c] += dLambda;

        const scale = dLambda / dist;
        const px = dx * scale;
        const py = dy * scale;
        const pz = dz * scale;

        if (wa > 0) {
          pos[a3] += px * wa;
          pos[a3 + 1] += py * wa;
          pos[a3 + 2] += pz * wa;
        }
        if (wb > 0) {
          pos[b3] -= px * wb;
          pos[b3 + 1] -= py * wb;
          pos[b3 + 2] -= pz * wb;
        }
      }

      this.applyGrabPositions(0.65);
    }

    // 3. Collision projection + friction
    this.resolveCollisionsPosition(params, colX, colY, colZ);

    // 4. Derive velocities from corrected positions
    const invH = 1 / h;
    for (let i = 0; i < this.particleCount; i++) {
      const i3 = i * 3;
      if (invMass[i] === 0) {
        vel[i3] = 0;
        vel[i3 + 1] = 0;
        vel[i3 + 2] = 0;
      } else {
        vel[i3] = (pos[i3] - prevPos[i3]) * invH;
        vel[i3 + 1] = (pos[i3 + 1] - prevPos[i3 + 1]) * invH;
        vel[i3 + 2] = (pos[i3 + 2] - prevPos[i3 + 2]) * invH;
      }
    }
    this.unstable = false;
  }

  private stepVerlet(params: ClothParams, h: number, colX: number, colY: number, colZ: number): void {
    this.computeExternalForces(params);

    const pos = this.pos;
    const prevPos = this.prevPos;
    const vel = this.vel;
    const force = this.force;
    const invMass = this.invMass;
    const h2 = h * h;
    const damp = Math.max(0.85, 1 - params.damping * h);

    // 1. Stormer-Verlet integration: x_{n+1} = x_n + (1 - d)(x_n - x_{n-1}) + a * h^2
    for (let i = 0; i < this.particleCount; i++) {
      const w = invMass[i];
      if (w === 0) continue;
      const i3 = i * 3;
      const cx = pos[i3], cy = pos[i3 + 1], cz = pos[i3 + 2];
      const vx = (cx - prevPos[i3]) * damp;
      const vy = (cy - prevPos[i3 + 1]) * damp;
      const vz = (cz - prevPos[i3 + 2]) * damp;

      prevPos[i3] = cx;
      prevPos[i3 + 1] = cy;
      prevPos[i3 + 2] = cz;

      pos[i3] = cx + vx + force[i3] * w * h2;
      pos[i3 + 1] = cy + vy + force[i3 + 1] * w * h2;
      pos[i3 + 2] = cz + vz + force[i3 + 2] * w * h2;
    }

    this.applyGrabPositions(0.85);

    // 2. Jakobsen positional constraint relaxation (iteration-count dependent stiffness)
    const kStruct = 0.12 + 0.88 * params.structuralStiffness;
    const kShear = params.shearStiffness * 0.85;
    const kBend = params.bendingStiffness * 0.55;
    const useShear = kShear > 0.005;
    const useBend = kBend > 0.005;

    const cA = this.cA;
    const cB = this.cB;
    const cRest = this.cRest;
    const cKind = this.cKind;
    const cBroken = this.cBroken;

    const iters = Math.max(1, Math.min(20, Math.round(params.iterations)));
    for (let iter = 0; iter < iters; iter++) {
      for (let c = 0; c < this.constraintCount; c++) {
        if (cBroken[c]) continue;
        const kind = cKind[c];
        let k = kStruct;
        if (kind === ConstraintKind.Shear) {
          if (!useShear) continue;
          k = kShear;
        } else if (kind === ConstraintKind.Bending) {
          if (!useBend) continue;
          k = kBend;
        }

        const ia = cA[c];
        const ib = cB[c];
        const wa = invMass[ia];
        const wb = invMass[ib];
        const wSum = wa + wb;
        if (wSum === 0) continue;

        const a3 = ia * 3;
        const b3 = ib * 3;
        const dx = pos[b3] - pos[a3];
        const dy = pos[b3 + 1] - pos[a3 + 1];
        const dz = pos[b3 + 2] - pos[a3 + 2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 1e-7) continue;

        const corr = ((dist - cRest[c]) / dist) * (k / wSum);
        if (wa > 0) {
          pos[a3] += dx * corr * wa;
          pos[a3 + 1] += dy * corr * wa;
          pos[a3 + 2] += dz * corr * wa;
        }
        if (wb > 0) {
          pos[b3] -= dx * corr * wb;
          pos[b3 + 1] -= dy * corr * wb;
          pos[b3 + 2] -= dz * corr * wb;
        }
      }

      this.applyGrabPositions(0.65);
    }

    // 3. Collisions
    this.resolveCollisionsPosition(params, colX, colY, colZ);

    // 4. Sync velocity buffer for clean runtime switching & telemetry
    const invH = 1 / h;
    for (let i = 0; i < this.particleCount; i++) {
      const i3 = i * 3;
      if (invMass[i] === 0) {
        vel[i3] = 0;
        vel[i3 + 1] = 0;
        vel[i3 + 2] = 0;
      } else {
        vel[i3] = (pos[i3] - prevPos[i3]) * invH;
        vel[i3 + 1] = (pos[i3 + 1] - prevPos[i3 + 1]) * invH;
        vel[i3 + 2] = (pos[i3 + 2] - prevPos[i3 + 2]) * invH;
      }
    }
    this.unstable = false;
  }

  private stepExplicitEuler(params: ClothParams, h: number, colX: number, colY: number, colZ: number): void {
    this.computeExternalForces(params);

    const pos = this.pos;
    const prevPos = this.prevPos;
    const vel = this.vel;
    const force = this.force;
    const invMass = this.invMass;
    const m = this.baseMass;

    // Resolution-normalized spring stiffness so stability threshold behaves predictably across resolutions
    const massScale = m / 0.0024;
    const kStruct = (12 + params.structuralStiffness * 88) * massScale;
    const kShear = params.shearStiffness * 52 * massScale;
    const kBend = params.bendingStiffness * 28 * massScale;

    // Internal Hookean spring damping (zeta ~ 0.30)
    const dStruct = 0.62 * Math.sqrt(Math.max(1e-6, kStruct * m));
    const dShear = 0.55 * Math.sqrt(Math.max(1e-6, kShear * m));
    const dBend = 0.50 * Math.sqrt(Math.max(1e-6, kBend * m));

    const cA = this.cA;
    const cB = this.cB;
    const cRest = this.cRest;
    const cKind = this.cKind;
    const cBroken = this.cBroken;

    // 1. Accumulate Hooke's law + relative velocity damping forces
    for (let c = 0; c < this.constraintCount; c++) {
      if (cBroken[c]) continue;
      const kind = cKind[c];
      let ks = kStruct;
      let kd = dStruct;
      if (kind === ConstraintKind.Shear) {
        if (kShear <= 1e-4) continue;
        ks = kShear;
        kd = dShear;
      } else if (kind === ConstraintKind.Bending) {
        if (kBend <= 1e-4) continue;
        ks = kBend;
        kd = dBend;
      }

      const ia = cA[c];
      const ib = cB[c];
      const a3 = ia * 3;
      const b3 = ib * 3;

      const dx = pos[b3] - pos[a3];
      const dy = pos[b3 + 1] - pos[a3 + 1];
      const dz = pos[b3 + 2] - pos[a3 + 2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1e-7) continue;

      const invDist = 1 / dist;
      const nx = dx * invDist;
      const ny = dy * invDist;
      const nz = dz * invDist;

      const stretch = dist - cRest[c];
      const rvx = vel[b3] - vel[a3];
      const rvy = vel[b3 + 1] - vel[a3 + 1];
      const rvz = vel[b3 + 2] - vel[a3 + 2];
      const relVelAlong = rvx * nx + rvy * ny + rvz * nz;

      const fMag = ks * stretch + kd * relVelAlong;
      const fx = nx * fMag;
      const fy = ny * fMag;
      const fz = nz * fMag;

      force[a3] += fx; force[a3 + 1] += fy; force[a3 + 2] += fz;
      force[b3] -= fx; force[b3 + 1] -= fy; force[b3 + 2] -= fz;
    }

    // Grab spring force for Explicit Euler
    if (this.grab) {
      const { indices, weights, offsets, targetX, targetY, targetZ } = this.grab;
      const kGrab = 65 * massScale;
      const dGrab = 1.2 * Math.sqrt(kGrab * m);
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        if (this.pinned[idx]) continue;
        const i3 = idx * 3;
        const w = weights[k];
        const tx = targetX + offsets[k * 3];
        const ty = targetY + offsets[k * 3 + 1];
        const tz = targetZ + offsets[k * 3 + 2];
        force[i3] += ((tx - pos[i3]) * kGrab - vel[i3] * dGrab) * w;
        force[i3 + 1] += ((ty - pos[i3 + 1]) * kGrab - vel[i3 + 1] * dGrab) * w;
        force[i3 + 2] += ((tz - pos[i3 + 2]) * kGrab - vel[i3 + 2] * dGrab) * w;
      }
    }

    // 2. True Forward Explicit Euler step:
    //    x_{n+1} = x_n + h * v_n
    //    v_{n+1} = v_n + h * a_n
    const drag = params.damping * m;
    let detectedUnstable = false;

    for (let i = 0; i < this.particleCount; i++) {
      const w = invMass[i];
      const i3 = i * 3;
      prevPos[i3] = pos[i3];
      prevPos[i3 + 1] = pos[i3 + 1];
      prevPos[i3 + 2] = pos[i3 + 2];
      if (w === 0) continue;

      const vx = vel[i3];
      const vy = vel[i3 + 1];
      const vz = vel[i3 + 2];

      const ax = (force[i3] - drag * vx) * w;
      const ay = (force[i3 + 1] - drag * vy) * w;
      const az = (force[i3 + 2] - drag * vz) * w;

      let nx = pos[i3] + vx * h;
      let ny = pos[i3 + 1] + vy * h;
      let nz = pos[i3 + 2] + vz * h;

      let nvx = vx + ax * h;
      let nvy = vy + ay * h;
      let nvz = vz + az * h;

      const speedSq = nvx * nvx + nvy * nvy + nvz * nvz;
      if (
        !Number.isFinite(nx) ||
        !Number.isFinite(ny) ||
        !Number.isFinite(nz) ||
        !Number.isFinite(speedSq) ||
        speedSq > UNSTABLE_SPEED_LIMIT * UNSTABLE_SPEED_LIMIT ||
        Math.abs(nx) > MAX_SAFE_COORD ||
        Math.abs(ny) > MAX_SAFE_COORD ||
        Math.abs(nz) > MAX_SAFE_COORD
      ) {
        detectedUnstable = true;
        // Clamp softly so the user visually sees the explosion without crashing WebGL NaN buffers
        nx = Number.isFinite(nx) ? Math.max(-MAX_SAFE_COORD, Math.min(MAX_SAFE_COORD, nx)) : prevPos[i3];
        ny = Number.isFinite(ny) ? Math.max(0.02, Math.min(MAX_SAFE_COORD, ny)) : prevPos[i3 + 1];
        nz = Number.isFinite(nz) ? Math.max(-MAX_SAFE_COORD, Math.min(MAX_SAFE_COORD, nz)) : prevPos[i3 + 2];
        nvx = Number.isFinite(nvx) ? Math.max(-UNSTABLE_SPEED_LIMIT, Math.min(UNSTABLE_SPEED_LIMIT, nvx)) * 0.5 : 0;
        nvy = Number.isFinite(nvy) ? Math.max(-UNSTABLE_SPEED_LIMIT, Math.min(UNSTABLE_SPEED_LIMIT, nvy)) * 0.5 : 0;
        nvz = Number.isFinite(nvz) ? Math.max(-UNSTABLE_SPEED_LIMIT, Math.min(UNSTABLE_SPEED_LIMIT, nvz)) * 0.5 : 0;
      }

      pos[i3] = nx;
      pos[i3 + 1] = ny;
      pos[i3 + 2] = nz;
      vel[i3] = nvx;
      vel[i3 + 1] = nvy;
      vel[i3 + 2] = nvz;
    }

    this.unstable = detectedUnstable;
    this.resolveCollisionsVelocity(params, colX, colY, colZ);
  }

  private resolveCollisionsPosition(
    params: ClothParams,
    colX: number,
    colY: number,
    colZ: number
  ): void {
    const pos = this.pos;
    const prevPos = this.prevPos;
    const invMass = this.invMass;
    const friction = params.colliderFriction;
    const groundY = 0.02;
    const pad = 0.032;

    const cType = params.colliderType;
    const radius = params.colliderRadius + pad;
    const rSq = radius * radius;
    const halfBox = params.colliderRadius * 0.88 + pad;

    for (let i = 0; i < this.particleCount; i++) {
      if (invMass[i] === 0) continue;
      const i3 = i * 3;
      let px = pos[i3];
      let py = pos[i3 + 1];
      let pz = pos[i3 + 2];

      // 1. Ground plane collision
      if (params.groundEnabled && py < groundY) {
        py = groundY;
        const gf = Math.min(0.95, 0.25 + friction * 0.65);
        prevPos[i3] = px + (prevPos[i3] - px) * (1 - gf);
        prevPos[i3 + 2] = pz + (prevPos[i3 + 2] - pz) * (1 - gf);
      }

      // 2. Sphere collider
      if (cType === 'sphere') {
        const dx = px - colX;
        const dy = py - colY;
        const dz = pz - colZ;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < rSq && d2 > 1e-10) {
          const d = Math.sqrt(d2);
          const nx = dx / d;
          const ny = dy / d;
          const nz = dz / d;
          const push = radius - d;
          px += nx * push;
          py += ny * push;
          pz += nz * push;

          // Tangential Coulomb-style friction by damping tangential displacement
          const dispX = px - prevPos[i3];
          const dispY = py - prevPos[i3 + 1];
          const dispZ = pz - prevPos[i3 + 2];
          const normalDisp = dispX * nx + dispY * ny + dispZ * nz;
          const tanX = dispX - normalDisp * nx;
          const tanY = dispY - normalDisp * ny;
          const tanZ = dispZ - normalDisp * nz;

          const f = Math.min(0.98, friction);
          prevPos[i3] += tanX * f;
          prevPos[i3 + 1] += tanY * f;
          prevPos[i3 + 2] += tanZ * f;
        }
      } else if (cType === 'box') {
        const lx = px - colX;
        const ly = py - colY;
        const lz = pz - colZ;
        if (Math.abs(lx) < halfBox && Math.abs(ly) < halfBox && Math.abs(lz) < halfBox) {
          const ox = halfBox - Math.abs(lx);
          const oy = halfBox - Math.abs(ly);
          const oz = halfBox - Math.abs(lz);

          let nx = 0, ny = 0, nz = 0;
          if (ox <= oy && ox <= oz) {
            nx = lx >= 0 ? 1 : -1;
            px = colX + nx * halfBox;
          } else if (oy <= ox && oy <= oz) {
            ny = ly >= 0 ? 1 : -1;
            py = colY + ny * halfBox;
          } else {
            nz = lz >= 0 ? 1 : -1;
            pz = colZ + nz * halfBox;
          }

          const dispX = px - prevPos[i3];
          const dispY = py - prevPos[i3 + 1];
          const dispZ = pz - prevPos[i3 + 2];
          const normalDisp = dispX * nx + dispY * ny + dispZ * nz;
          const f = Math.min(0.98, friction);
          prevPos[i3] += (dispX - normalDisp * nx) * f;
          prevPos[i3 + 1] += (dispY - normalDisp * ny) * f;
          prevPos[i3 + 2] += (dispZ - normalDisp * nz) * f;
        }
      }

      pos[i3] = px;
      pos[i3 + 1] = py;
      pos[i3 + 2] = pz;
    }
  }

  private resolveCollisionsVelocity(
    params: ClothParams,
    colX: number,
    colY: number,
    colZ: number
  ): void {
    const pos = this.pos;
    const vel = this.vel;
    const invMass = this.invMass;
    const friction = params.colliderFriction;
    const groundY = 0.02;
    const pad = 0.032;
    const cType = params.colliderType;
    const radius = params.colliderRadius + pad;
    const rSq = radius * radius;
    const halfBox = params.colliderRadius * 0.88 + pad;

    for (let i = 0; i < this.particleCount; i++) {
      if (invMass[i] === 0) continue;
      const i3 = i * 3;
      let px = pos[i3], py = pos[i3 + 1], pz = pos[i3 + 2];

      if (params.groundEnabled && py < groundY) {
        py = groundY;
        if (vel[i3 + 1] < 0) vel[i3 + 1] = 0;
        const keep = 1 - Math.min(0.95, 0.25 + friction * 0.65);
        vel[i3] *= keep;
        vel[i3 + 2] *= keep;
      }

      if (cType === 'sphere') {
        const dx = px - colX, dy = py - colY, dz = pz - colZ;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < rSq && d2 > 1e-10) {
          const d = Math.sqrt(d2);
          const nx = dx / d, ny = dy / d, nz = dz / d;
          px = colX + nx * radius;
          py = colY + ny * radius;
          pz = colZ + nz * radius;

          const vn = vel[i3] * nx + vel[i3 + 1] * ny + vel[i3 + 2] * nz;
          if (vn < 0) {
            vel[i3] -= vn * nx;
            vel[i3 + 1] -= vn * ny;
            vel[i3 + 2] -= vn * nz;
          }
          const keep = 1 - Math.min(0.95, friction);
          vel[i3] *= keep;
          vel[i3 + 1] *= keep;
          vel[i3 + 2] *= keep;
        }
      } else if (cType === 'box') {
        const lx = px - colX, ly = py - colY, lz = pz - colZ;
        if (Math.abs(lx) < halfBox && Math.abs(ly) < halfBox && Math.abs(lz) < halfBox) {
          const ox = halfBox - Math.abs(lx);
          const oy = halfBox - Math.abs(ly);
          const oz = halfBox - Math.abs(lz);
          if (ox <= oy && ox <= oz) {
            px = colX + (lx >= 0 ? halfBox : -halfBox);
            vel[i3] = 0;
          } else if (oy <= ox && oy <= oz) {
            py = colY + (ly >= 0 ? halfBox : -halfBox);
            vel[i3 + 1] = 0;
          } else {
            pz = colZ + (lz >= 0 ? halfBox : -halfBox);
            vel[i3 + 2] = 0;
          }
          const keep = 1 - Math.min(0.95, friction);
          vel[i3] *= keep;
          vel[i3 + 1] *= keep;
          vel[i3 + 2] *= keep;
        }
      }

      pos[i3] = px;
      pos[i3 + 1] = py;
      pos[i3 + 2] = pz;
    }
  }

  private applyTensionAutoTear(threshold: number): boolean {
    const pos = this.pos;
    const cA = this.cA;
    const cB = this.cB;
    const cRest = this.cRest;
    const cKind = this.cKind;
    const cBroken = this.cBroken;
    let tore = false;

    for (let c = 0; c < this.constraintCount; c++) {
      if (cBroken[c] || cKind[c] === ConstraintKind.Bending) continue;
      const a3 = cA[c] * 3;
      const b3 = cB[c] * 3;
      const dist = Math.hypot(pos[b3] - pos[a3], pos[b3 + 1] - pos[a3 + 1], pos[b3 + 2] - pos[a3 + 2]);
      const limit = cKind[c] === ConstraintKind.Structural ? threshold : threshold * 1.06;
      if (dist > cRest[c] * limit) {
        cBroken[c] = 1;
        this.brokenCount++;
        tore = true;
      }
    }
    return tore;
  }

  private computeStrainAndEnergy(): void {
    const strain = this.strain;
    strain.fill(0);

    const pos = this.pos;
    const cA = this.cA;
    const cB = this.cB;
    const cRest = this.cRest;
    const cKind = this.cKind;
    const cBroken = this.cBroken;

    let peakStrain = 0;
    for (let c = 0; c < this.constraintCount; c++) {
      if (cBroken[c] || cKind[c] !== ConstraintKind.Structural) continue;
      const ia = cA[c];
      const ib = cB[c];
      const a3 = ia * 3;
      const b3 = ib * 3;
      const dist = Math.hypot(pos[b3] - pos[a3], pos[b3 + 1] - pos[a3 + 1], pos[b3 + 2] - pos[a3 + 2]);
      const eps = Math.max(0, (dist - cRest[c]) / cRest[c]);
      if (eps > strain[ia]) strain[ia] = eps;
      if (eps > strain[ib]) strain[ib] = eps;
      if (eps > peakStrain) peakStrain = eps;
    }
    this.maxStrain = peakStrain;

    const vel = this.vel;
    let ke = 0;
    const halfM = 0.5 * this.baseMass;
    for (let i = 0; i < this.particleCount; i++) {
      if (this.invMass[i] === 0) continue;
      const i3 = i * 3;
      const vx = vel[i3], vy = vel[i3 + 1], vz = vel[i3 + 2];
      ke += halfM * (vx * vx + vy * vy + vz * vz);
    }
    this.kineticEnergy = Number.isFinite(ke) ? ke : 9999;
  }

  public getStats(fps: number): SimulationStats {
    return {
      fps,
      physicsMs: this.lastPhysicsMs,
      particleCount: this.particleCount,
      totalConstraints: this.constraintCount,
      brokenConstraints: this.brokenCount,
      pinnedCount: this.pinnedCount,
      maxStrain: this.maxStrain,
      kineticEnergy: this.kineticEnergy,
      unstable: this.unstable,
      simTime: this.simTime,
    };
  }
}
