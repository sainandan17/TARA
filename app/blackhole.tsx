"use client";

import { useEffect, useRef, useState } from "react";

/* ------------------------------------------------------------------ */
/*  Schwarzschild black hole renderer                                  */
/*                                                                     */
/*  Units: Rs = 1, so M = 0.5. A thin, optically thick accretion disk  */
/*  lies in the z = 0 plane from the ISCO (3 Rs) out to 8.5 Rs. For    */
/*  every pixel a null geodesic is traced backwards from a camera 20   */
/*  Rs away with the exact orbit equation                              */
/*                                                                     */
/*      d2u/dphi2 + u = 3 M u2,        u = 1 / r                       */
/*                                                                     */
/*  The first crossing of the disk plane inside the disk is the        */
/*  visible surface, because the disk is optically thick. The lens     */
/*  map is static, so it is integrated once; each frame only samples   */
/*  the differentially rotating pattern and applies Doppler beaming    */
/*  and gravitational redshift.                                        */
/* ------------------------------------------------------------------ */

const RES = 340;
const D = 20;
const EL = (13 * Math.PI) / 180; // camera elevation above the disk plane
const FOV = (50 * Math.PI) / 180;
const R_IN = 3; // ISCO for a Schwarzschild hole, in Rs
const R_OUT = 8.5;
const M = 0.5;
const B_CRIT = 3 * Math.sqrt(3) * M;
const SPEED = 5.5; // slow-motion factor for the orbital pattern
const PHI_MAX = 14;
const EXPOSURE = 2.8;
const TAU = Math.PI * 2;

const CE = Math.cos(EL);
const SE = Math.sin(EL);
const TAN_HALF = Math.tan(FOV / 2);

type Lens = {
  hit: Uint8Array;
  psi: Float32Array; // azimuth of the hit point on the disk
  g: Float32Array; // total redshift factor, nu_obs / nu_emit
  g4: Float32Array; // bolometric beaming factor
  rad: Float32Array; // radial emissivity
  temp: Float32Array; // emitted temperature, normalised
  omega: Float32Array; // visual angular velocity at the hit radius
  lr: Float32Array; // log(r), for the spiral pattern
};

function makeLens(): Lens {
  const n = RES * RES;
  return {
    hit: new Uint8Array(n),
    psi: new Float32Array(n),
    g: new Float32Array(n),
    g4: new Float32Array(n),
    rad: new Float32Array(n),
    temp: new Float32Array(n),
    omega: new Float32Array(n),
    lr: new Float32Array(n),
  };
}

/* A compact blackbody-ish ramp. x is T / T_isco * g, in units where the
   unshifted ISCO temperature is 1. */
const STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.0, 14, 2, 0],
  [0.22, 135, 32, 2],
  [0.42, 225, 88, 14],
  [0.6, 255, 140, 38],
  [0.78, 255, 185, 88],
  [0.98, 255, 222, 150],
  [1.18, 255, 240, 205],
  [1.42, 250, 248, 240],
  [1.72, 220, 232, 255],
  [2.08, 185, 208, 255],
  [2.6, 150, 182, 255],
];

function buildLUT(): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * 2.6;
    let s = 0;
    while (s < STOPS.length - 2 && x > STOPS[s + 1][0]) s++;
    const a = STOPS[s];
    const b = STOPS[s + 1];
    const f = Math.min(1, Math.max(0, (x - a[0]) / (b[0] - a[0])));
    lut[i * 3] = a[1] + (b[1] - a[1]) * f;
    lut[i * 3 + 1] = a[2] + (b[2] - a[2]) * f;
    lut[i * 3 + 2] = a[3] + (b[3] - a[3]) * f;
  }
  return lut;
}

const LUT = buildLUT();

/* Integrate one row of backwards null geodesics. */
function traceRow(lens: Lens, y: number) {
  const py = 1 - (2 * y) / (RES - 1);

  for (let x = 0; x < RES; x++) {
    const i = y * RES + x;
    lens.hit[i] = 0;

    const px = (2 * x) / (RES - 1) - 1;

    /* Camera basis: e1 points from the hole to the camera, f = -e1 is
       the line of sight, right = +y and up is tilted into the plane. */
    let dx = -CE - SE * py * TAN_HALF;
    let dy = px * TAN_HALF;
    let dz = -SE + CE * py * TAN_HALF;
    const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
    dx *= inv;
    dy *= inv;
    dz *= inv;

    const dot = dx * CE + dz * SE; // rd . e1, negative for inward rays
    const perp2 = 1 - dot * dot;
    if (perp2 < 1e-12) continue;
    const perp = Math.sqrt(perp2);
    const b = D * perp; // impact parameter, in Rs

    /* Orthonormal basis of the photon's orbital plane. */
    const tx = (dx - dot * CE) / perp;
    const ty = dy / perp;
    const tz = (dz - dot * SE) / perp;

    let u = 1 / D;
    let w = -dot / b; // du/dphi at the camera, positive inward

    let phi = 0;
    /* The disk plane is crossed where cos(phi) SE + sin(phi) tz = 0. */
    let cross = Math.atan2(tz, SE) + Math.PI / 2;
    if (cross <= 0) cross += Math.PI;

    let guard = 0;
    let captured = false;

    /* Fine steps only where the photon ring is formed; coarse steps
       everywhere else keeps the one-off solve quick. */
    const dphi =
      Math.abs(b - B_CRIT) < 0.35
        ? 0.0025
        : b > 6 || b < 1.5
          ? 0.012
          : 0.006;

    while (phi < PHI_MAX && guard++ < 6000) {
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
        break; // crossed the horizon
      }

      /* Once the ray is outside the disk and moving outward it can
         never meet the disk again. */
      if (u < 1 / R_OUT && w < 0) break;

      if (phi >= cross - 1e-12) {
        const r = 1 / u;

        if (r >= R_IN && r <= R_OUT && Number.isFinite(r)) {
          const cs = Math.cos(phi);
          const sn = Math.sin(phi);
          const pxw = r * (cs * CE + sn * tx);
          const pyw = r * (sn * ty);
          const psi = Math.atan2(pyw, pxw);

          const omega = Math.sqrt(M / (r * r * r));
          /* Physical photon angular momentum about the disk axis. */
          const lz = -b * CE * ty;
          let denom = 1 - omega * lz;
          if (denom < 0.06) denom = 0.06;

          let g = Math.sqrt(Math.max(0, 1 - 1.5 / r)) / denom;
          if (g < 0.04) g = 0.04;
          if (g > 4) g = 4;

          lens.hit[i] = 1;
          lens.psi[i] = psi;
          lens.g[i] = g;
          lens.g4[i] = g * g * g * g;
          lens.rad[i] = Math.pow(R_IN / r, 3.4);
          lens.temp[i] = 1.25 * Math.pow(R_IN / r, 0.75);
          lens.omega[i] = omega * SPEED;
          lens.lr[i] = Math.log(r);
          break;
        }

        cross += Math.PI;
      }

      if (phi > Math.PI && u < 2e-4 && w < 0) break; // escaped
    }

    /* Rays that fall through the horizon are the opaque shadow. They
       must hide the background stars, so they are tagged separately. */
    if (lens.hit[i] === 0 && captured) lens.hit[i] = 2;
  }
}

/* A small separable blur removes the stair-steps on the shadow edge. */
const BLUR = new Uint8ClampedArray(RES * RES * 4);
const KERNEL = [1, 4, 6, 4, 1];

function soften(img: ImageData) {
  const src = img.data;
  const n = RES;

  for (let y = 0; y < n; y++) {
    const row = y * n * 4;
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4;
      for (let k = 0; k < 4; k++) {
        let acc = 0;
        for (let j = -2; j <= 2; j++) {
          const xx = Math.min(n - 1, Math.max(0, x + j));
          acc += src[row + xx * 4 + k] * KERNEL[j + 2];
        }
        BLUR[o + k] = acc / 16;
      }
    }
  }

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4;
      for (let k = 0; k < 4; k++) {
        let acc = 0;
        for (let j = -2; j <= 2; j++) {
          const yy = Math.min(n - 1, Math.max(0, y + j));
          acc += BLUR[(yy * n + x) * 4 + k] * KERNEL[j + 2];
        }
        src[o + k] = acc / 16;
      }
    }
  }
}

/* Re-sample the rotating disk into an ImageData buffer. */
function renderFrame(lens: Lens, img: ImageData, time: number) {
  const out = img.data;
  const t = time * 0.001;

  for (let i = 0; i < lens.hit.length; i++) {
    const o = i * 4;
    if (lens.hit[i] === 2) {
      /* Event-horizon shadow: opaque black, hiding the star field. */
      out[o] = 0;
      out[o + 1] = 0;
      out[o + 2] = 0;
      out[o + 3] = 255;
      continue;
    }
    if (lens.hit[i] === 0) {
      out[o] = 0;
      out[o + 1] = 0;
      out[o + 2] = 0;
      out[o + 3] = 0;
      continue;
    }

    /* Phase of the material that has drifted to this azimuth. */
    let ph = (lens.psi[i] - lens.omega[i] * t) % TAU;
    if (ph < 0) ph += TAU;

    const lr = lens.lr[i];
    let n =
      0.58 +
      0.19 * Math.sin(ph * 3 + lr * 7.2) +
      0.13 * Math.sin(ph * 7 - lr * 11.5 + 1.7) +
      0.09 * Math.sin(ph * 13 + lr * 19.0 + 3.1) +
      0.06 * Math.sin(ph * 23 - lr * 29.0 + 0.7);
    if (n < 0) n = 0;

    const tp = Math.min(2.6, Math.max(0, lens.temp[i] * lens.g[i]));
    const ci = (tp * (255 / 2.6)) | 0;

    const intensity = lens.rad[i] * n * lens.g4[i] * EXPOSURE;
    /* A display transform that darkens the faint lensed halo while
       keeping the beamed inner edge from clipping. */
    const x = Math.sqrt(intensity);
    const x2 = x * x;
    const tone = x2 / (0.55 + x2);

    out[o] = LUT[ci * 3] * tone;
    out[o + 1] = LUT[ci * 3 + 1] * tone;
    out[o + 2] = LUT[ci * 3 + 2] * tone;
    out[o + 3] = 255;
  }

  soften(img);
}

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

    const size = 720;
    canvas.width = size;
    canvas.height = size;

    const off = document.createElement("canvas");
    off.width = RES;
    off.height = RES;
    const offCtx = off.getContext("2d");
    if (!offCtx) return;
    const img = offCtx.createImageData(RES, RES);

    const lens = makeLens();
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
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(off, 0, 0, size, size);
      if (!reduce) drawRaf = requestAnimationFrame(draw);
    };

    const build = () => {
      if (stopped) return;
      const t0 = performance.now();
      while (row < RES && performance.now() - t0 < 28) {
        traceRow(lens, row);
        row++;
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
    </div>
  );
}
