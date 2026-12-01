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

const RES = 420;
const OUT_SIZE = 840;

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

const T_MIN = 800; // kelvin
const T_MAX = 14000;
const T_PEAK = 4300; // peak emitted disk temperature
const EXPOSURE = 1.0;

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

function hash2(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function valueNoise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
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

/* A light separable blur removes stair-steps on the shadow edge. */
const BLUR = new Uint8ClampedArray(RES * RES * 4);
const KERNEL = [1, 2, 1];

function soften(img: ImageData) {
  const src = img.data;
  const n = RES;

  for (let y = 0; y < n; y += 1) {
    const row = y * n * 4;
    for (let x = 0; x < n; x += 1) {
      const o = (y * n + x) * 4;
      for (let k = 0; k < 4; k += 1) {
        let acc = 0;
        for (let j = -1; j <= 1; j += 1) {
          const xx = Math.min(n - 1, Math.max(0, x + j));
          acc += src[row + xx * 4 + k] * KERNEL[j + 1];
        }
        BLUR[o + k] = acc / 4;
      }
    }
  }

  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const o = (y * n + x) * 4;
      for (let k = 0; k < 4; k += 1) {
        let acc = 0;
        for (let j = -1; j <= 1; j += 1) {
          const yy = Math.min(n - 1, Math.max(0, y + j));
          acc += BLUR[(yy * n + x) * 4 + k] * KERNEL[j + 1];
        }
        src[o + k] = acc / 4;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Frame composition                                                   */
/* ------------------------------------------------------------------ */

function renderFrame(lens: Lens, img: ImageData, time: number) {
  const out = img.data;
  const t = time * 0.001;

  for (let i = 0; i < lens.kind.length; i += 1) {
    const o = i * 4;
    const kind = lens.kind[i];

    if (kind === 2) {
      out[o] = 0;
      out[o + 1] = 0;
      out[o + 2] = 0;
      out[o + 3] = 255;
      continue;
    }

    if (kind === 0) {
      const a = lens.starA[i];
      if (a < 0.004) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      } else {
        const lift = 0.9;
        out[o] = lens.starR[i] * 255 * lift;
        out[o + 1] = lens.starG[i] * 255 * lift;
        out[o + 2] = lens.starB[i] * 255 * lift;
        out[o + 3] = a * 255;
      }
      continue;
    }

    /* Differentially rotating turbulence: a sheared 2D noise field gives
       clumps and filaments instead of concentric sine bands. */
    let ph = (lens.psi[i] - lens.omega[i] * t) % TAU;
    if (ph < 0) ph += TAU;
    const lr = lens.lr[i];

    const shear = ph + lr * 1.6;
    const sc = Math.cos(shear);
    const ss = Math.sin(shear);
    const clump = fbm(sc * 1.15 + 4.0, ss * 1.15 + lr * 1.3);
    const detail = fbm(sc * 3.4 - 2.0, ss * 3.4 + lr * 2.4 + 5.3);
    const fine = 0.92 + 0.08 * Math.sin(ph * 7 + lr * 9 + 1.7);
    let noise = (0.26 + 0.95 * clump + 0.32 * (detail - 0.45)) * fine;
    if (noise < 0.08) noise = 0.08;

    const brightness = lens.emiss[i] * noise * lens.g4[i] * EXPOSURE;
    const observed = clamp(lens.temp[i] * lens.g[i], T_MIN, T_MAX);
    const ci =
      (((observed - T_MIN) / (T_MAX - T_MIN)) * (LUT_STEPS - 1)) | 0;

    const cr = TEMP_LUT[ci * 3];
    const cg = TEMP_LUT[ci * 3 + 1];
    const cb = TEMP_LUT[ci * 3 + 2];

    out[o] = aces(cr * brightness) * 255;
    out[o + 1] = aces(cg * brightness) * 255;
    out[o + 2] = aces(cb * brightness) * 255;
    out[o + 3] = 255;
  }

  soften(img);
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
    let texture: StarTexture = NO_TEXTURE;

    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    let buildRaf = 0;
    let drawRaf = 0;
    let row = 0;
    let start = 0;
    let stopped = false;

    const draw = (now: number) => {
      if (stopped) return;
      if (!start) start = now;
      renderFrame(lens, img, reduce ? 0 : now - start);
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
        ctx.globalAlpha = 0.42;
        ctx.drawImage(glow, 0, 0, OUT_SIZE, OUT_SIZE);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
      }

      if (!reduce) drawRaf = requestAnimationFrame(draw);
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



