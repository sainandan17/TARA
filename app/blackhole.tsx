"use client";

import { useEffect, useRef, useState } from "react";

/* ------------------------------------------------------------------ */
/*  Physically based Schwarzschild black hole renderer                 */
/*                                                                     */
/*  Units: Rs = 1, so M = 0.5.                                         */
/*                                                                     */
/*  A geometrically thin, optically thick accretion disk lies in the   */
/*  z = 0 plane from the innermost stable circular orbit (3 Rs) out to  */
/*  ~11.5 Rs. For every pixel a null geodesic is traced backwards from */
/*  a camera 24 Rs away using the exact Schwarzschild orbit equation   */
/*                                                                     */
/*      d2u/dphi2 + u = 3 M u^2,       u = 1 / r                       */
/*                                                                     */
/*  Rays either cross the disk (visible surface), fall through the     */
/*  horizon (the shadow), or escape to infinity. Escaping rays are     */
/*  sampled against a lensed star field, so the background sky is      */
/*  visibly bent around the shadow â€” the same effect that produces the */
/*  photon ring and Einstein arcs.                                     */
/*                                                                     */
/*  The disk emission follows a Novikovâ€“Thorne-like temperature        */
/*  profile, T âˆ r^(-3/4)(1 - sqrt(r_in/r))^(1/4), and is shifted by    */
/*  the full relativistic factor                                       */
/*                                                                     */
/*      g = sqrt(1 - 3M/r) / (1 - Omega L_z / E)                       */
/*                                                                     */
/*  which combines gravitational redshift and Doppler beaming. The     */
/*  bolometric intensity is scaled by g^4 and the observed colour by   */
/*  the Doppler-shifted blackbody temperature gÂ·T. The lens map is     */
/*  static, so it is solved once; each frame only re-samples the       */
/*  differentially rotating turbulence.                                */
/* ------------------------------------------------------------------ */

const RES = 360;
const OUT_SIZE = 720;

const D = 24; // camera distance in Rs
const EL = (13 * Math.PI) / 180; // elevation above the disk plane
const FOV = (46 * Math.PI) / 180;
const R_IN = 3; // ISCO for a Schwarzschild hole
const R_OUT = 9;
const M = 0.5;
const B_CRIT = 3 * Math.sqrt(3) * M;
const SPEED = 4.2; // slow-motion factor for the orbital pattern
const PHI_MAX = 18;
const TAU = Math.PI * 2;

const T_MIN = 700; // kelvin
const T_MAX = 14000;
const T_PEAK = 4700; // peak emitted disk temperature
const EXPOSURE = 0.92;

const CE = Math.cos(EL);
const SE = Math.sin(EL);
const TAN_HALF = Math.tan(FOV / 2);

/* ------------------------------------------------------------------ */
/*  Small helpers                                                       */
/* ------------------------------------------------------------------ */

const clamp = (value: number, min: number, max: number) =>
  value < min ? min : value > max ? max : value;

/* Classic ACES filmic curve â€” keeps the beamed inner edge from clipping
   to flat white while letting faint structure stay visible. */
function aces(x: number) {
  if (x <= 0) return 0;
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const d = 0.59;
  const e = 0.14;
  const v = (x * (a * x + b)) / (x * (c * x + d) + e);
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/* ------------------------------------------------------------------ */
/*  Value noise                                                         */
/* ------------------------------------------------------------------ */

/* A small wrapped noise table replaces sin-based hashing in the per-frame
   loop. The disk samples millions of noise values a second, so this turns
   the hottest part of the render into four array reads per octave. */
const NOISE_SIZE = 256;
const NOISE_MASK = NOISE_SIZE - 1;
const NOISE = new Float32Array(NOISE_SIZE * NOISE_SIZE);
for (let i = 0; i < NOISE.length; i += 1) NOISE[i] = Math.random();

function valueNoise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const x0 = xi & NOISE_MASK;
  const y0 = yi & NOISE_MASK;
  const x1 = (x0 + 1) & NOISE_MASK;
  const y1 = (y0 + 1) & NOISE_MASK;
  const row0 = y0 * NOISE_SIZE;
  const row1 = y1 * NOISE_SIZE;
  const a = NOISE[row0 + x0];
  const b = NOISE[row0 + x1];
  const c = NOISE[row1 + x0];
  const d = NOISE[row1 + x1];
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

/* Cheap fbm; smooth 2D blobs so the disk does not look like a vinyl record. */
function fbm(x: number, y: number) {
  let value = 0;
  let amp = 0.55;
  let px = x;
  let py = y;
  for (let o = 0; o < 3; o += 1) {
    value += amp * valueNoise(px, py);
    px = px * 2.03 + 11.3;
    py = py * 2.03 - 7.7;
    amp *= 0.5;
  }
  return value;
}

/* ------------------------------------------------------------------ */
/*  Blackbody colour                                                    */
/* ------------------------------------------------------------------ */

const LUT_STEPS = 512;

function blackbodyRGB(kelvin: number) {
  const t = clamp(kelvin, 1000, 40000) / 100;
  let r: number;
  let g: number;
  let b: number;

  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }

  r = clamp(r, 0, 255);
  g = clamp(g, 0, 255);
  b = clamp(b, 0, 255);
  const peak = Math.max(r, g, b, 1);
  return [r / peak, g / peak, b / peak];
}

const TEMP_LUT = (() => {
  const lut = new Float32Array(LUT_STEPS * 3);
  for (let i = 0; i < LUT_STEPS; i += 1) {
    const kelvin = T_MIN + (i / (LUT_STEPS - 1)) * (T_MAX - T_MIN);
    const [r, g, b] = blackbodyRGB(kelvin);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  return lut;
})();

/* ------------------------------------------------------------------ */
/*  Disk profiles                                                       */
/* ------------------------------------------------------------------ */

/* Novikovâ€“Thorne-like temperature profile, normalised to a peak of 1.
   The factor (1 - sqrt(r_in/r)) sends the temperature to zero at the
   ISCO, which is why the very inner edge is not the hottest part. */
function temperatureProfile(r: number) {
  const x = R_IN / r;
  const f = Math.pow(x, 0.75) * Math.pow(Math.max(0, 1 - Math.sqrt(x)), 0.25);
  return f;
}

/* Radiated flux from the disk surface, F âˆ r^-3 (1 - sqrt(r_in/r)). */
function fluxProfile(r: number) {
  const x = R_IN / r;
  return Math.pow(x, 2.6) * Math.max(0, 1 - Math.sqrt(x));
}

const TEMP_MAX = (() => {
  let peak = 1e-6;
  for (let r = R_IN * 1.02; r <= R_OUT; r += 0.01) {
    peak = Math.max(peak, temperatureProfile(r));
  }
  return peak;
})();

const FLUX_MAX = (() => {
  let peak = 1e-6;
  for (let r = R_IN * 1.02; r <= R_OUT; r += 0.01) {
    peak = Math.max(peak, fluxProfile(r));
  }
  return peak;
})();

/* Bright plasma knots that orbit with the disk. Because the lens map stores
   the true disk azimuth of every pixel, these are automatically drawn into
   the far-side arc as well, so they read as lensed hot spots rather than
   flat screen-space blobs. Inner knots orbit faster, which makes the
   differential rotation obvious even in a still frame. */
const HOTSPOTS = [
  { r: 3.55, phase: 0.35, size: 0.42, gain: 1.25 },
  { r: 4.35, phase: 2.2, size: 0.52, gain: 1.05 },
  { r: 5.55, phase: 4.6, size: 0.68, gain: 0.82 },
  { r: 7.15, phase: 1.15, size: 0.88, gain: 0.58 },
].map((spot) => ({
  ...spot,
  logR: Math.log(spot.r),
  omega: Math.sqrt(M / (spot.r * spot.r * spot.r)) * SPEED,
  invHalfWidth: spot.r / spot.size,
}));

/* ------------------------------------------------------------------ */
/*  Lens map                                                            */
/* ------------------------------------------------------------------ */

type Lens = {
  kind: Uint8Array; // 0 = sky, 1 = disk, 2 = horizon shadow
  psi: Float32Array; // azimuth of the disk hit
  g: Float32Array; // redshift factor, nu_obs / nu_emit
  g4: Float32Array; // bolometric beaming factor
  emiss: Float32Array; // normalised radial emissivity
  temp: Float32Array; // emitted temperature in kelvin
  omega: Float32Array; // visual angular velocity of the pattern
  lr: Float32Array; // log(r), for the turbulence
  starR: Float32Array;
  starG: Float32Array;
  starB: Float32Array;
  starA: Float32Array;
};

function makeLens(): Lens {
  const n = RES * RES;
  return {
    kind: new Uint8Array(n),
    psi: new Float32Array(n),
    g: new Float32Array(n),
    g4: new Float32Array(n),
    emiss: new Float32Array(n),
    temp: new Float32Array(n),
    omega: new Float32Array(n),
    lr: new Float32Array(n),
    starR: new Float32Array(n),
    starG: new Float32Array(n),
    starB: new Float32Array(n),
    starA: new Float32Array(n),
  };
}

/* ------------------------------------------------------------------ */
/*  Lensed background sky                                              */
/* ------------------------------------------------------------------ */

type StarTexture = { w: number; h: number; data: Uint8ClampedArray };

function bandCenter(lon: number) {
  return (
    0.5 +
    0.085 * Math.sin(lon * 1.6 + 0.4) +
    0.03 * Math.sin(lon * 3.1 - 1.1)
  );
}

function makeStarTexture(): StarTexture {
  const w = 2048;
  const h = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { w: 1, h: 1, data: new Uint8ClampedArray(4) };
  }

  const image = ctx.createImageData(w, h);
  const data = image.data;

  /* A thin, faint galactic band. Kept subtle and neutral-cool so it reads
     as starlight rather than a brown smudge when the lens magnifies it. */
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x += 1) {
      const lon = (x / w) * TAU - Math.PI;
      const dv = v - bandCenter(lon);
      const glow = Math.exp(-(dv * dv) / (2 * 0.04 * 0.04));
      if (glow < 0.012) continue;
      const grain =
        0.55 +
        0.45 * Math.sin(lon * 19 + Math.sin(lon * 6) * 2.2 + v * 46);
      const a = glow * (0.014 + 0.024 * Math.max(0, grain));
      const idx = (y * w + x) * 4;
      data[idx] = 158;
      data[idx + 1] = 182;
      data[idx + 2] = 236;
      data[idx + 3] = a * 255;
    }
  }

  const paintStar = (
    cx: number,
    cy: number,
    radius: number,
    alpha: number,
    cr: number,
    cg: number,
    cb: number,
  ) => {
    const reach = Math.ceil(radius);
    const sigma = radius * radius * 0.55;
    for (let oy = -reach; oy <= reach; oy += 1) {
      const py = (cy + oy + h) % h;
      for (let ox = -reach; ox <= reach; ox += 1) {
        const dist2 = ox * ox + oy * oy;
        if (dist2 > radius * radius) continue;
        const px = (cx + ox + w) % w;
        const a = alpha * Math.exp(-dist2 / sigma);
        const idx = (py * w + px) * 4;
        const prev = data[idx + 3] / 255;
        const next = Math.min(1, prev + a);
        if (next <= prev) continue;
        const mix = a / (next || 1);
        data[idx] = data[idx] * (1 - mix) + cr * mix;
        data[idx + 1] = data[idx + 1] * (1 - mix) + cg * mix;
        data[idx + 2] = data[idx + 2] * (1 - mix) + cb * mix;
        data[idx + 3] = next * 255;
      }
    }
  };

  const starTint = () => {
    const tint = Math.random();
    if (tint < 0.2) return [170, 198, 255] as const;
    if (tint < 0.7) return [244, 246, 255] as const;
    if (tint < 0.9) return [255, 226, 196] as const;
    return [255, 190, 150] as const;
  };

  /* Field stars across the whole sphere. */
  for (let s = 0; s < 4200; s += 1) {
    const magnitude = Math.pow(Math.random(), 2.7);
    const [cr, cg, cb] = starTint();
    paintStar(
      Math.floor(Math.random() * w),
      Math.floor(Math.random() * h),
      0.45 + magnitude * 1.9,
      0.1 + magnitude * 0.85,
      cr,
      cg,
      cb,
    );
  }

  /* Denser, fainter stars inside the band, so lensing bends a visible river. */
  for (let s = 0; s < 2800; s += 1) {
    const lon = Math.random() * TAU - Math.PI;
    const gauss =
      Math.random() + Math.random() + Math.random() - 1.5;
    const v = clamp(bandCenter(lon) + gauss * 0.045, 0.02, 0.98);
    const magnitude = Math.pow(Math.random(), 3.1);
    const [cr, cg, cb] = starTint();
    paintStar(
      Math.floor(((lon / TAU + 0.5) % 1) * w),
      Math.floor(v * (h - 1)),
      0.4 + magnitude * 1.5,
      0.08 + magnitude * 0.6,
      cr,
      cg,
      cb,
    );
  }

  ctx.putImageData(image, 0, 0);
  return { w, h, data };
}

const NO_TEXTURE: StarTexture = {
  w: 1,
  h: 1,
  data: new Uint8ClampedArray(4),
};

function sampleSky(
  texture: StarTexture,
  dx: number,
  dy: number,
  dz: number,
  out: Float32Array,
) {
  if (texture.w < 2 || texture.h < 2) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    return;
  }

  const lon = Math.atan2(dx, dz);
  const lat = Math.asin(clamp(dy, -1, 1));
  const u = (lon / TAU + 0.5) * texture.w;
  const v = (0.5 - lat / Math.PI) * texture.h;
  const x0 = ((Math.floor(u) % texture.w) + texture.w) % texture.w;
  const y0 = clamp(Math.floor(v), 0, texture.h - 1);
  const x1 = (x0 + 1) % texture.w;
  const y1 = clamp(y0 + 1, 0, texture.h - 1);
  const fx = u - Math.floor(u);
  const fy = v - Math.floor(v);
  const data = texture.data;
  const w = texture.w;

  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  out[3] =
    (data[i00 + 3] * w00 +
      data[i10 + 3] * w10 +
      data[i01 + 3] * w01 +
      data[i11 + 3] * w11) /
    255;

  if (out[3] < 0.004) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    return;
  }

  out[0] =
    (data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11) /
    255;
  out[1] =
    (data[i00 + 1] * w00 +
      data[i10 + 1] * w10 +
      data[i01 + 1] * w01 +
      data[i11 + 1] * w11) /
    255;
  out[2] =
    (data[i00 + 2] * w00 +
      data[i10 + 2] * w10 +
      data[i01 + 2] * w01 +
      data[i11 + 2] * w11) /
    255;
}

const skySample = new Float32Array(4);

function bakeSky(
  lens: Lens,
  texture: StarTexture,
  index: number,
  dx: number,
  dy: number,
  dz: number,
) {
  sampleSky(texture, dx, dy, dz, skySample);
  lens.starR[index] = skySample[0];
  lens.starG[index] = skySample[1];
  lens.starB[index] = skySample[2];
  lens.starA[index] = skySample[3];
}

/* ------------------------------------------------------------------ */
/*  Geodesic integration                                                */
/* ------------------------------------------------------------------ */

function traceRow(lens: Lens, texture: StarTexture, y: number) {
  const py = 1 - (2 * y) / (RES - 1);

  for (let x = 0; x < RES; x += 1) {
    const i = y * RES + x;
    lens.kind[i] = 0;
    lens.starA[i] = 0;

    const px = (2 * x) / (RES - 1) - 1;

    /* Camera basis: e1 points from the hole to the camera, f = -e1 is
       the line of sight, +x is right and up is tilted into the disk. */
    let dx = -CE - SE * py * TAN_HALF;
    let dy = px * TAN_HALF;
    let dz = -SE + CE * py * TAN_HALF;
    const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
    dx *= inv;
    dy *= inv;
    dz *= inv;

    const dot = dx * CE + dz * SE;
    const perp2 = 1 - dot * dot;

    if (perp2 < 1e-12) {
      if (dot < 0) {
        lens.kind[i] = 2;
      } else {
        bakeSky(lens, texture, i, dx, dy, dz);
      }
      continue;
    }

    const perp = Math.sqrt(perp2);
    const b = D * perp;

    /* Orthonormal basis of the photon's orbital plane. */
    const tx = (dx - dot * CE) / perp;
    const ty = dy / perp;
    const tz = (dz - dot * SE) / perp;

    let u = 1 / D;
    let w = -dot / b; // du/dphi at the camera
    let phi = 0;

    /* The disk plane is crossed where cos(phi) SE + sin(phi) tz = 0. */
    let cross = Math.atan2(tz, SE) + Math.PI / 2;
    if (cross <= 0) cross += Math.PI;

    let guard = 0;
    let captured = false;
    let resolved = false;

    /* Fine steps near the photon ring, coarser elsewhere. */
    const nearRing = Math.abs(b - B_CRIT) < 0.4;
    const dphi = nearRing ? 0.0022 : b > 7 || b < 1.4 ? 0.014 : 0.006;

    while (phi < PHI_MAX && guard++ < 9000) {
      const target = Math.min(phi + dphi, cross);
      const h = target - phi;

      /* Classical RK4 on u'' = 1.5 u^2 - u. */
      const k1u = w;
      const k1w = 1.5 * u * u - u;
      const u2 = u + 0.5 * h * k1u;
      const w2 = w + 0.5 * h * k1w;
      const k2u = w2;
      const k2w = 1.5 * u2 * u2 - u2;
      const u3 = u + 0.5 * h * k2u;
      const w3 = w + 0.5 * h * k2w;
      const k3u = w3;
      const k3w = 1.5 * u3 * u3 - u3;
      const u4 = u + h * k3u;
      const w4 = w + h * k3w;
      const k4u = w4;
      const k4w = 1.5 * u4 * u4 - u4;

      u += (h / 6) * (k1u + 2 * k2u + 2 * k3u + k4u);
      w += (h / 6) * (k1w + 2 * k2w + 2 * k3w + k4w);
      phi = target;

      if (u >= 1) {
        captured = true;
        break;
      }

      if (u < 1 / R_OUT && w < 0) {
        resolved = true;
        break;
      }

      if (phi >= cross - 1e-12) {
        const r = 1 / u;

        if (r >= R_IN && r <= R_OUT && Number.isFinite(r)) {
          const cs = Math.cos(phi);
          const sn = Math.sin(phi);
          const pxw = r * (cs * CE + sn * tx);
          const pyw = r * (sn * ty);

          const omega = Math.sqrt(M / (r * r * r));
          const lz = -b * CE * ty;

          let denom = 1 - omega * lz;
          if (denom < 0.06) denom = 0.06;

          let g = Math.sqrt(Math.max(0, 1 - 1.5 / r)) / denom;
          g = clamp(g, 0.45, 1.95);

          lens.kind[i] = 1;
          lens.psi[i] = Math.atan2(pyw, pxw);
          lens.g[i] = g;
          lens.g4[i] = g * g * g * g;
          const edge = clamp((R_OUT - r) / 1.5, 0, 1);
          const edgeFade = edge * edge * (3 - 2 * edge);
          lens.emiss[i] = (fluxProfile(r) / FLUX_MAX) * edgeFade;
          lens.temp[i] = T_PEAK * (temperatureProfile(r) / TEMP_MAX);
          lens.omega[i] = omega * SPEED;
          lens.lr[i] = Math.log(r);
          resolved = true;
          break;
        }

        cross += Math.PI;
      }

      if (phi > Math.PI && u < 2e-4 && w < 0) {
        resolved = true;
        break;
      }
    }

    if (resolved && lens.kind[i] === 0) {
      /* Asymptotic escape direction: tangent to the orbit at large phi. */
      const cs = Math.cos(phi);
      const sn = Math.sin(phi);
      let ex = -sn * CE + cs * tx;
      const ey = cs * ty;
      let ez = -sn * SE + cs * tz;
      const elen = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
      ex /= elen;
      const eyn = ey / elen;
      ez /= elen;
      bakeSky(lens, texture, i, ex, eyn, ez);
    } else if (captured) {
      lens.kind[i] = 2;
    } else if (lens.kind[i] === 0) {
      /* Unresolved (numerical edge case): treat as sky. */
      const cs = Math.cos(phi);
      const sn = Math.sin(phi);
      let ex = -sn * CE + cs * tx;
      const ey = cs * ty;
      let ez = -sn * SE + cs * tz;
      const elen = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
      ex /= elen;
      const eyn = ey / elen;
      ez /= elen;
      bakeSky(lens, texture, i, ex, eyn, ez);
    }
  }
}

/* The star field and shadow are static, so they are baked once into a base
   buffer. Each frame then repaints only the disk pixels, which keeps the CPU
   loop small enough for a steady frame rate. */
type DiskFrame = {
  outIndex: Int32Array;
  psi: Float32Array;
  omega: Float32Array;
  lr: Float32Array;
  emiss: Float32Array;
  temp: Float32Array;
  g: Float32Array;
  g4: Float32Array;
  base: Uint8ClampedArray;
};

function buildDiskFrame(lens: Lens): DiskFrame {
  let count = 0;
  for (let i = 0; i < lens.kind.length; i += 1) {
    if (lens.kind[i] === 1) count += 1;
  }
  const outIndex = new Int32Array(count);
  const psi = new Float32Array(count);
  const omega = new Float32Array(count);
  const lr = new Float32Array(count);
  const emiss = new Float32Array(count);
  const temp = new Float32Array(count);
  const g = new Float32Array(count);
  const g4 = new Float32Array(count);
  const base = new Uint8ClampedArray(RES * RES * 4);
  let k = 0;

  for (let i = 0; i < lens.kind.length; i += 1) {
    const o = i * 4;
    const kind = lens.kind[i];
    if (kind === 1) {
      outIndex[k] = o;
      psi[k] = lens.psi[i];
      omega[k] = lens.omega[i];
      lr[k] = lens.lr[i];
      emiss[k] = lens.emiss[i];
      temp[k] = lens.temp[i];
      g[k] = lens.g[i];
      g4[k] = lens.g4[i];
      k += 1;
    } else if (kind === 2) {
      base[o + 3] = 255;
    } else {
      const a = lens.starA[i];
      if (a < 0.004) {
        base[o + 3] = 0;
      } else {
        const lift = 0.9;
        base[o] = lens.starR[i] * 255 * lift;
        base[o + 1] = lens.starG[i] * 255 * lift;
        base[o + 2] = lens.starB[i] * 255 * lift;
        base[o + 3] = a * 255;
      }
    }
  }

  return { outIndex, psi, omega, lr, emiss, temp, g, g4, base };
}

/* Fast, wrapped sine for the per-pixel plasma terms. */
const SIN_SIZE = 2048;
const SIN_MASK = SIN_SIZE - 1;
const SIN_LUT = new Float32Array(SIN_SIZE + 1);
for (let i = 0; i <= SIN_SIZE; i += 1) {
  SIN_LUT[i] = Math.sin((i / SIN_SIZE) * TAU);
}
function fastSin(x: number) {
  const u = x * (SIN_SIZE / TAU);
  const i = Math.floor(u);
  const f = u - i;
  const a = SIN_LUT[i & SIN_MASK];
  const b = SIN_LUT[(i + 1) & SIN_MASK];
  return a + (b - a) * f;
}
function fastCos(x: number) {
  return fastSin(x + Math.PI / 2);
}

/* ------------------------------------------------------------------ */
/*  Frame composition                                                   */
/* ------------------------------------------------------------------ */

function renderFrame(disk: DiskFrame, img: ImageData, time: number) {
  const out = img.data;
  out.set(disk.base);
  const t = time * 0.001;
  const count = disk.outIndex.length;

  for (let j = 0; j < count; j += 1) {
    const o = disk.outIndex[j];

    /* Differentially rotating turbulence: a sheared 2D noise field gives
       clumps and filaments instead of concentric sine bands. */
    const psi = disk.psi[j];
    let ph = (psi - disk.omega[j] * t) % TAU;
    if (ph < 0) ph += TAU;
    const lr = disk.lr[j];

    const shear = ph + lr * 1.6;
    const sc = fastCos(shear);
    const ss = fastSin(shear);
    const clump = fbm(sc * 1.15 + 4.0, ss * 1.15 + lr * 1.3);
    const detail = valueNoise(sc * 3.4 - 2.0, ss * 3.4 + lr * 2.4 + 5.3);
    const fine = 0.92 + 0.08 * fastSin(ph * 7 + lr * 9 + 1.7);

    /* Fine sheared filaments and a sparse advected sparkle give the gas a
       plasma-like texture rather than a smooth painted gradient. */
    const filament = 0.5 + 0.5 * fastSin(ph * 11 + lr * 5.5 + 0.9);
    const sparkle = valueNoise(sc * 16 + 3.7, ss * 16 + lr * 13 - 2.1);
    const spark = sparkle > 0.9 ? (sparkle - 0.9) * 4.2 : 0;

    let spot = 0;
    for (let k = 0; k < HOTSPOTS.length; k += 1) {
      const h = HOTSPOTS[k];
      let d = psi - (h.phase + h.omega * t);
      d -= TAU * Math.round(d / TAU);
      const dr = lr - h.logR;
      const dd = d * h.invHalfWidth;
      const rd = dr * h.invHalfWidth;
      if (dd > -3 && dd < 3 && rd > -3 && rd < 3) {
        const q = dd * dd + rd * rd;
        const falloff = 1 / (1 + q * 2.6);
        spot += h.gain * falloff * falloff;
      }
    }

    let noise =
      (0.26 + 0.95 * clump + 0.42 * (detail - 0.45)) *
      fine *
      (0.86 + 0.44 * filament * filament);
    noise += spark * 0.35;
    if (noise < 0.08) noise = 0.08;

    const doppler = disk.g[j];
    const g4 = disk.g4[j];
    const brightness =
      disk.emiss[j] * (noise + spot * 2.1) * g4 * EXPOSURE;
    const observed = clamp(
      disk.temp[j] * doppler * (1 + spot * 0.18),
      T_MIN,
      T_MAX,
    );
    const ci =
      (((observed - T_MIN) / (T_MAX - T_MIN)) * (LUT_STEPS - 1)) | 0;

    const cr = TEMP_LUT[ci * 3];
    const cg = TEMP_LUT[ci * 3 + 1];
    const cb = TEMP_LUT[ci * 3 + 2];

    /* A small Doppler grade pushes the approaching side blue-white and the
       receding side orange, keeping the gradient readable even where the
       blackbody itself is nearly white. */
    const beaming = clamp((g4 - 1) / 3.5, 0, 1);
    const blueShift = Math.max(
      clamp((doppler - 0.92) / 0.4, 0, 1),
      beaming,
    );
    const redShift = clamp((0.98 - doppler) / 0.4, 0, 1);
    const rr = clamp(cr * (1 - 0.3 * blueShift) + 0.06 * redShift, 0, 1);
    const gg = clamp(cg * (1 - 0.1 * blueShift) + 0.02 * redShift, 0, 1);
    const bb = clamp(cb * (1 + 0.12 * blueShift) - 0.08 * redShift, 0, 1);

    /* Tone-map luminance, not each channel: this keeps the blue-white
       beamed edge and the orange outer disk saturated instead of washing
       both to white as the highlight clips. */
    const tone = aces(brightness);
    out[o] = rr * tone * 255;
    out[o + 1] = gg * tone * 255;
    out[o + 2] = bb * tone * 255;
    out[o + 3] = 255;
  }
}

/* ------------------------------------------------------------------ */
/*  Component                                                           */
/* ------------------------------------------------------------------ */

export default function BlackHoleCanvas() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = OUT_SIZE;
    canvas.height = OUT_SIZE;

    const off = document.createElement("canvas");
    off.width = RES;
    off.height = RES;
    const offCtx = off.getContext("2d");
    if (!offCtx) return;
    const img = offCtx.createImageData(RES, RES);

    /* Low-resolution buffer used for a cheap bloom pass. */
    const glowSize = Math.round(RES / 3);
    const glow = document.createElement("canvas");
    glow.width = glowSize;
    glow.height = glowSize;
    const glowCtx = glow.getContext("2d");

    const lens = makeLens();
    let disk: DiskFrame | null = null;
    let texture: StarTexture = NO_TEXTURE;

    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    /* Even with reduced motion the disk keeps flowing, just far slower.
       Freezing it entirely was the reason the animation looked broken. */
    const motionScale = reduce ? 0.15 : 1;

    let buildRaf = 0;
    let drawRaf = 0;
    let row = 0;
    let start = 0;
    let stopped = false;
    let visible = true;
    let tabVisible = !document.hidden;

    const pauseObserver =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              visible = entries.some((entry) => entry.isIntersecting);
            },
            { rootMargin: "240px" },
          )
        : null;
    pauseObserver?.observe(host);
    const onVisibility = () => {
      tabVisible = !document.hidden;
    };
    document.addEventListener("visibilitychange", onVisibility);

    const draw = (now: number) => {
      if (stopped) return;
      if (!start) start = now;

      if (!visible || !tabVisible || !disk) {
        drawRaf = requestAnimationFrame(draw);
        return;
      }

      renderFrame(disk, img, (now - start) * motionScale);
      offCtx.putImageData(img, 0, 0);

      ctx.clearRect(0, 0, OUT_SIZE, OUT_SIZE);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, 0, 0, OUT_SIZE, OUT_SIZE);

      if (glowCtx) {
        glowCtx.clearRect(0, 0, glowSize, glowSize);
        glowCtx.filter = "blur(3px)";
        glowCtx.drawImage(off, 0, 0, glowSize, glowSize);
        glowCtx.filter = "none";
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = 0.44;
        ctx.drawImage(glow, 0, 0, OUT_SIZE, OUT_SIZE);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
      }

      drawRaf = requestAnimationFrame(draw);
    };

    const build = () => {
      if (stopped) return;
      if (row === 0) texture = makeStarTexture();

      const t0 = performance.now();
      while (row < RES && performance.now() - t0 < 30) {
        traceRow(lens, texture, row);
        row += 1;
      }

      if (row < RES) {
        buildRaf = requestAnimationFrame(build);
      } else {
        disk = buildDiskFrame(lens);
        setReady(true);
        drawRaf = requestAnimationFrame(draw);
      }
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer?.disconnect();
            observer = null;
            buildRaf = requestAnimationFrame(build);
          }
        },
        { rootMargin: "400px" },
      );
      observer.observe(host);
    } else {
      buildRaf = requestAnimationFrame(build);
    }

    return () => {
      stopped = true;
      observer?.disconnect();
      pauseObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(buildRaf);
      cancelAnimationFrame(drawRaf);
    };
  }, []);

  return (
    <div className="bh-canvas-wrap" ref={hostRef}>
      <canvas
        ref={canvasRef}
        className={ready ? "bh-canvas is-ready" : "bh-canvas"}
      />
      {!ready && (
        <span className="bh-rendering" aria-hidden="true">
          <span className="bh-rendering-dot" />
          Ray-tracing lightâ€¦
        </span>
      )}
    </div>
  );
}
