import * as THREE from 'three';
import type { FabricTheme } from '../physics/types';

export interface FabricTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughness: number;
  metalness: number;
}

const cache = new Map<FabricTheme, FabricTextureSet>();
let sharedBumpMap: THREE.CanvasTexture | null = null;

function getSharedBumpMap(): THREE.CanvasTexture {
  if (sharedBumpMap) return sharedBumpMap;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  const step = 8;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const parity = ((x / step) + (y / step)) % 2 === 0;
      const grad = parity
        ? ctx.createLinearGradient(x, y, x + step, y)
        : ctx.createLinearGradient(x, y, x, y + step);
      grad.addColorStop(0, '#5a5a5a');
      grad.addColorStop(0.5, '#d4d4d4');
      grad.addColorStop(1, '#5a5a5a');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, step - 1, step - 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.needsUpdate = true;
  sharedBumpMap = tex;
  return tex;
}

function drawWeaveOverlay(ctx: CanvasRenderingContext2D, size: number, alphaLight: number, alphaDark: number): void {
  const step = 8;
  for (let y = 0; y < size; y += step) {
    ctx.fillStyle = `rgba(255,255,255,${alphaLight})`;
    ctx.fillRect(0, y, size, 1);
    ctx.fillStyle = `rgba(0,0,0,${alphaDark})`;
    ctx.fillRect(0, y + step / 2, size, 1);
  }
  for (let x = 0; x < size; x += step) {
    ctx.fillStyle = `rgba(255,255,255,${alphaLight * 0.85})`;
    ctx.fillRect(x, 0, 1, size);
    ctx.fillStyle = `rgba(0,0,0,${alphaDark * 0.85})`;
    ctx.fillRect(x + step / 2, 0, 1, size);
  }
}

export function getFabricTextureSet(theme: FabricTheme): FabricTextureSet {
  const cached = cache.get(theme);
  if (cached) return cached;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  let roughness = 0.78;
  let metalness = 0.04;

  if (theme === 'indigo') {
    const bg = ctx.createLinearGradient(0, 0, size, size);
    bg.addColorStop(0, '#284574');
    bg.addColorStop(0.5, '#1f365c');
    bg.addColorStop(1, '#2a4b7d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    // Subtle twill diagonal weave lines
    ctx.strokeStyle = 'rgba(147, 197, 253, 0.09)';
    ctx.lineWidth = 2;
    for (let i = -size; i < size * 2; i += 10) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + size, size);
      ctx.stroke();
    }
    drawWeaveOverlay(ctx, size, 0.045, 0.12);

    // Subtle tailor hem stitching frame
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.28)';
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 6]);
    ctx.strokeRect(18, 18, size - 36, size - 36);
    ctx.setLineDash([]);
    roughness = 0.82;
    metalness = 0.03;
  } else if (theme === 'crimson') {
    const bg = ctx.createLinearGradient(0, 0, 0, size);
    bg.addColorStop(0, '#be2836');
    bg.addColorStop(0.5, '#9f1d2c');
    bg.addColorStop(1, '#b82433');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    // Elegant gold-amber silk stripe accents near borders
    ctx.fillStyle = 'rgba(251, 191, 36, 0.34)';
    ctx.fillRect(0, 34, size, 8);
    ctx.fillRect(0, size - 42, size, 8);
    ctx.fillStyle = 'rgba(254, 243, 199, 0.18)';
    ctx.fillRect(0, 46, size, 2);
    ctx.fillRect(0, size - 48, size, 2);

    drawWeaveOverlay(ctx, size, 0.055, 0.09);
    roughness = 0.48;
    metalness = 0.14;
  } else if (theme === 'linen') {
    ctx.fillStyle = '#ddd4c4';
    ctx.fillRect(0, 0, size, size);

    // Woven tartan/linen subtle grid
    ctx.fillStyle = 'rgba(120, 108, 92, 0.09)';
    for (let i = 0; i < size; i += 64) {
      ctx.fillRect(i, 0, 4, size);
      ctx.fillRect(0, i, size, 4);
    }
    ctx.fillStyle = 'rgba(71, 85, 105, 0.12)';
    for (let i = 32; i < size; i += 128) {
      ctx.fillRect(i, 0, 2, size);
      ctx.fillRect(0, i, size, 2);
    }
    drawWeaveOverlay(ctx, size, 0.08, 0.06);
    roughness = 0.88;
    metalness = 0.01;
  } else {
    // High-clarity calibration checkerboard for deformation & solver comparison
    const cells = 10;
    const cellSize = size / cells;
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        const isDark = (r + c) % 2 === 0;
        ctx.fillStyle = isDark ? '#27364c' : '#e2e8f0';
        ctx.fillRect(c * cellSize, r * cellSize, cellSize, cellSize);
      }
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= cells; i++) {
      const p = i * cellSize;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
    drawWeaveOverlay(ctx, size, 0.03, 0.04);
    roughness = 0.72;
    metalness = 0.05;
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const set: FabricTextureSet = {
    map,
    bumpMap: getSharedBumpMap(),
    roughness,
    metalness,
  };
  cache.set(theme, set);
  return set;
}
