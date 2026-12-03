"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  isFullscreenFor,
  listenForFullscreenChange,
  toggleFullscreen,
} from "./fullscreen";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

type OrreryPlanet = {
  name: string;
  slug: string;
  texture: string;
  accent: string;
  distanceAu: number;
  periodDays: number;
  startAngle: number;
  axialTilt: string;
  spin: number;
  periodLabel: string;
  eccentricity?: number;
  inclination?: number;
  ring?: "saturn" | "uranus";
};

type Orrery3DProps = {
  planets: OrreryPlanet[];
  selectedSlug: string;
  onPick: (slug: string) => void;
};

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
const EARTH_YEAR_DAYS = 365.256;
const SPEEDS = [2, 4, 8, 16];

const SUN_RADIUS = 7.2;
const ORBIT_INNER = 15.5;
const ORBIT_OUTER = 61;

/* Display radii. Real proportions are compressed so Mercury stays visible
   while Jupiter still reads as the giant of the family. */
const BODY_RADIUS: Record<string, number> = {
  mercury: 1.4,
  venus: 2.1,
  earth: 2.25,
  mars: 1.65,
  jupiter: 5.1,
  saturn: 4.4,
  uranus: 3,
  neptune: 2.9,
};

/* Earth's orbit, used by the live readout. Perihelion 3 Jan 2026, 17:16 UTC. */
const EARTH_PERIHELION_MS = Date.UTC(2026, 0, 3, 17, 16, 0);
const EARTH_ECCENTRICITY = 0.0167086;
const EARTH_SEMI_MAJOR_KM = 149.598e6;

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const clockFormatter = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

const numberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

function earthReadout(now: number) {
  const period = EARTH_YEAR_DAYS * DAY_MS;
  const raw = (now - EARTH_PERIHELION_MS) / period;
  const phase = ((raw % 1) + 1) % 1;
  const meanAnomaly = phase * Math.PI * 2;
  const eccentric = EARTH_ECCENTRICITY;
  const anomaly =
    meanAnomaly +
    eccentric * Math.sin(meanAnomaly) +
    0.5 * eccentric * eccentric * Math.sin(2 * meanAnomaly);
  const radiusAu = 1 - eccentric * Math.cos(anomaly);
  return {
    phase,
    distanceKm: EARTH_SEMI_MAJOR_KM * radiusAu,
  };
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function Orrery3D({
  planets,
  selectedSlug,
  onPick,
}: Orrery3DProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);
  const liveDateRef = useRef<HTMLSpanElement>(null);
  const liveBarRef = useRef<HTMLSpanElement>(null);
  const liveMarkerRef = useRef<HTMLSpanElement>(null);
  const livePhaseRef = useRef<HTMLElement>(null);
  const liveDistanceRef = useRef<HTMLElement>(null);
  const liveTravelRef = useRef<HTMLElement>(null);

  type Mode = "live" | "play" | "paused";

  const [speed, setSpeed] = useState(2);
  const [mode, setMode] = useState<Mode>("play");
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const speedRef = useRef(2);
  const modeRef = useRef<Mode>("play");
  const previousModeRef = useRef<"live" | "play">("play");
  const hoverRef = useRef(false);
  const onPickRef = useRef(onPick);
  const selectedRef = useRef(selectedSlug);
  const applySelectionRef = useRef<(slug: string) => void>(() => {});
  const resetRef = useRef<() => void>(() => {});

  useEffect(() => {
    onPickRef.current = onPick;
    selectedRef.current = selectedSlug;
    applySelectionRef.current(selectedSlug);
  }, [onPick, selectedSlug]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    const sync = () => setFullscreen(isFullscreenFor(shellRef.current));
    return listenForFullscreenChange(sync);
  }, []);

  const handleFullscreen = useCallback(async () => {
    const shell = shellRef.current;
    if (!shell) return;
    await toggleFullscreen(shell);
  }, []);

  /* Live Earth readout — always true to the wall clock, independent of the
     simulation speed, so the page always shows Earth's real position. */
  useEffect(() => {
    const opened = Date.now();
    const paint = () => {
      const now = Date.now();
      const { phase, distanceKm } = earthReadout(now);
      if (liveDateRef.current) {
        liveDateRef.current.textContent = `${dateFormatter.format(now)} · ${clockFormatter.format(now)} UTC`;
      }
      if (liveBarRef.current) {
        liveBarRef.current.style.transform = `scaleX(${phase.toFixed(6)})`;
      }
      if (liveMarkerRef.current) {
        liveMarkerRef.current.style.left = `${(phase * 100).toFixed(4)}%`;
      }
      if (livePhaseRef.current) {
        livePhaseRef.current.textContent = `${(phase * 100).toFixed(1)}%`;
      }
      if (liveDistanceRef.current) {
        liveDistanceRef.current.textContent = `${(distanceKm / 1e6).toFixed(1)} million km`;
      }
      if (liveTravelRef.current) {
        const travelled = ((now - opened) / 1000) * 29.78;
        liveTravelRef.current.textContent = `${numberFormatter.format(travelled)} km`;
      }
    };

    paint();
    const timer = window.setInterval(paint, 400);
    return () => window.clearInterval(timer);
  }, []);

  /* Three.js scene. Loaded on demand so the rest of the page stays light. */
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let disposed = false;
    let cleanup = () => {};

    (async () => {
      const THREE = await import("three");
      if (disposed || !mountRef.current) return;

      let renderer: import("three").WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: true,
          powerPreference: "high-performance",
        });
      } catch {
        setFailed(true);
        return;
      }

      /* 1.5x is still crisp with MSAA but keeps the fullscreen canvas
         comfortably inside a 16 ms frame on integrated GPUs. */
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.16;
      renderer.setClearColor(0x000000, 0);
      renderer.domElement.className = "orrery-canvas";
      renderer.domElement.setAttribute("aria-hidden", "true");
      mount.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);

      const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
      const loader = new THREE.TextureLoader();
      const unitSphere = new THREE.SphereGeometry(1, 80, 56);
      const disposables: Array<{ dispose: () => void }> = [unitSphere];

      /* Build a tangent-space normal map from the surface colour map. The
         colour maps already carry craters, ridges and cloud bands, so a
         Sobel filter over their luminance gives each world real relief
         without shipping a second texture per planet. */
      const makeNormalMap = (
        source: import("three").Texture,
        strength: number,
      ) => {
        const image = source.image as CanvasImageSource | undefined;
        if (!image) return null;
        const width = 512;
        const height = 256;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        try {
          context.drawImage(image, 0, 0, width, height);
        } catch {
          return null;
        }
        const pixels = context.getImageData(0, 0, width, height);
        const data = pixels.data;
        const heightMap = new Float32Array(width * height);
        for (let i = 0; i < heightMap.length; i += 1) {
          const p = i * 4;
          heightMap[i] =
            (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) /
            255;
        }
        const out = context.createImageData(width, height);
        const outData = out.data;
        for (let y = 0; y < height; y += 1) {
          const row = y * width;
          const rowUp = ((y - 1 + height) % height) * width;
          const rowDown = ((y + 1) % height) * width;
          for (let x = 0; x < width; x += 1) {
            const left = (x - 1 + width) % width;
            const right = (x + 1) % width;
            const dx =
              (heightMap[row + right] - heightMap[row + left]) * strength;
            const dy =
              (heightMap[rowDown + x] - heightMap[rowUp + x]) * strength;
            const nx = -dx;
            const ny = -dy;
            const nz = 1;
            const length = Math.hypot(nx, ny, nz) || 1;
            const p = (row + x) * 4;
            outData[p] = ((nx / length) * 0.5 + 0.5) * 255;
            outData[p + 1] = ((ny / length) * 0.5 + 0.5) * 255;
            outData[p + 2] = ((nz / length) * 0.5 + 0.5) * 255;
            outData[p + 3] = 255;
          }
        }
        context.putImageData(out, 0, 0);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.NoColorSpace;
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.anisotropy = maxAnisotropy;
        return texture;
      };

      /* Earth's oceans should catch the light while the continents stay
         matte. The blue channel of the day map is a good enough mask to
         paint a roughness map at load time. */
      const makeEarthRoughnessMap = (source: import("three").Texture) => {
        const image = source.image as CanvasImageSource | undefined;
        if (!image) return null;
        const width = 512;
        const height = 256;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        try {
          context.drawImage(image, 0, 0, width, height);
        } catch {
          return null;
        }
        const pixels = context.getImageData(0, 0, width, height);
        const data = pixels.data;
        const out = context.createImageData(width, height);
        const outData = out.data;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i] / 255;
          const g = data[i + 1] / 255;
          const b = data[i + 2] / 255;
          const ocean = Math.max(0, b - Math.max(r, g) * 0.82);
          const rough = Math.max(0.34, Math.min(0.96, 0.96 - ocean * 1.45));
          const value = Math.round(rough * 255);
          outData[i] = value;
          outData[i + 1] = value;
          outData[i + 2] = value;
          outData[i + 3] = 255;
        }
        context.putImageData(out, 0, 0);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.NoColorSpace;
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.anisotropy = maxAnisotropy;
        return texture;
      };

      /* A small, hand-painted environment gives the PBR surfaces a warm
         sun-side reflection and a cool space-side rim. PMREM turns it into
         a roughness-aware map so oceans and gas bands catch the light. */
      const environment = (() => {
        const canvas = document.createElement("canvas");
        canvas.width = 1024;
        canvas.height = 512;
        const context = canvas.getContext("2d");
        if (!context) return null;
        const sky = context.createLinearGradient(0, 0, 0, 512);
        sky.addColorStop(0, "#0a1120");
        sky.addColorStop(0.38, "#03060c");
        sky.addColorStop(0.62, "#010204");
        sky.addColorStop(1, "#000000");
        context.fillStyle = sky;
        context.fillRect(0, 0, 1024, 512);

        const sun = context.createRadialGradient(276, 246, 0, 276, 246, 214);
        sun.addColorStop(0, "rgba(255, 248, 228, 1)");
        sun.addColorStop(0.08, "rgba(255, 220, 160, 0.9)");
        sun.addColorStop(0.28, "rgba(255, 150, 70, 0.24)");
        sun.addColorStop(1, "rgba(255, 120, 40, 0)");
        context.fillStyle = sun;
        context.fillRect(0, 0, 1024, 512);

        const cool = context.createRadialGradient(826, 170, 0, 826, 170, 270);
        cool.addColorStop(0, "rgba(96, 136, 255, 0.26)");
        cool.addColorStop(1, "rgba(20, 40, 120, 0)");
        context.fillStyle = cool;
        context.fillRect(0, 0, 1024, 512);

        for (let i = 0; i < 260; i += 1) {
          const x = Math.random() * 1024;
          const y = Math.random() * 512;
          const r = Math.random() * 1.2 + 0.2;
          context.fillStyle = `rgba(220, 232, 255, ${0.2 + Math.random() * 0.6})`;
          context.beginPath();
          context.arc(x, y, r, 0, Math.PI * 2);
          context.fill();
        }

        const texture = new THREE.CanvasTexture(canvas);
        texture.mapping = THREE.EquirectangularReflectionMapping;
        texture.colorSpace = THREE.SRGBColorSpace;
        return texture;
      })();

      if (environment) {
        const pmrem = new THREE.PMREMGenerator(renderer);
        pmrem.compileEquirectangularShader();
        const target = pmrem.fromEquirectangular(environment);
        scene.environment = target.texture;
        scene.environmentIntensity = 0.58;
        environment.dispose();
        pmrem.dispose();
        disposables.push(target);
      }

      /* A soft round sprite shared by every point cloud, so stars, dust and
         asteroids read as glowing specks rather than hard squares. */
      const pointTexture = (() => {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        const context = canvas.getContext("2d");
        if (context) {
          const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
          gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
          gradient.addColorStop(0.35, "rgba(255, 255, 255, 0.85)");
          gradient.addColorStop(0.7, "rgba(255, 255, 255, 0.24)");
          gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
          context.fillStyle = gradient;
          context.fillRect(0, 0, 64, 64);
        }
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        return texture;
      })();
      disposables.push(pointTexture);

      /* ---------------- star field ---------------- */
      const starTint = () => {
        const pick = Math.random();
        if (pick < 0.18) return [0.62, 0.76, 1] as const;
        if (pick < 0.72) return [0.95, 0.97, 1] as const;
        if (pick < 0.9) return [1, 0.9, 0.78] as const;
        return [1, 0.78, 0.64] as const;
      };

      const makeStars = (
        count: number,
        size: number,
        opacity: number,
        tinted = false,
      ) => {
        const positions = new Float32Array(count * 3);
        const colors = tinted ? new Float32Array(count * 3) : null;
        for (let i = 0; i < count; i += 1) {
          const radius = 150 + Math.random() * 220;
          const theta = Math.random() * Math.PI * 2;
          const phi = Math.acos(2 * Math.random() - 1);
          positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
          positions[i * 3 + 1] = radius * Math.cos(phi);
          positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
          if (colors) {
            const [r, g, b] = starTint();
            colors[i * 3] = r;
            colors[i * 3 + 1] = g;
            colors[i * 3 + 2] = b;
          }
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          "position",
          new THREE.BufferAttribute(positions, 3),
        );
        if (colors) {
          geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        }
        const material = new THREE.PointsMaterial({
          color: tinted ? 0xffffff : 0xd8e2f4,
          map: pointTexture,
          size,
          sizeAttenuation: true,
          transparent: true,
          opacity,
          depthWrite: false,
          vertexColors: Boolean(colors),
          blending: THREE.AdditiveBlending,
        });
        disposables.push(geometry, material);
        scene.add(new THREE.Points(geometry, material));
      };
      makeStars(1400, 0.46, 0.62, true);
      makeStars(180, 1.15, 0.9);

      /* ---------------- faint galactic band ---------------- */
      const galaxyTexture = loader.load("/textures/2k_stars_milky_way.jpg");
      galaxyTexture.colorSpace = THREE.SRGBColorSpace;
      galaxyTexture.anisotropy = maxAnisotropy;
      disposables.push(galaxyTexture);
      const galaxyGeometry = new THREE.SphereGeometry(520, 48, 32);
      const galaxyMaterial = new THREE.MeshBasicMaterial({
        map: galaxyTexture,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.42,
        color: 0x999999,
        depthWrite: false,
      });
      disposables.push(galaxyGeometry, galaxyMaterial);
      scene.add(new THREE.Mesh(galaxyGeometry, galaxyMaterial));

      /* ---------------- light ----------------
         A warm key from the Sun, a cool hemisphere fill and a faint blue
         rim keep the night sides readable without flattening the spheres. */
      scene.add(new THREE.AmbientLight(0x7f96b8, 0.14));
      scene.add(new THREE.HemisphereLight(0x86b6ff, 0x020307, 0.34));
      const sunlight = new THREE.PointLight(0xfff2dc, 5.1, 0, 0);
      scene.add(sunlight);
      const rimLight = new THREE.DirectionalLight(0x6f9fe8, 0.62);
      rimLight.position.set(-48, 62, -36);
      scene.add(rimLight);
      const fillLight = new THREE.DirectionalLight(0x8fb6ff, 0.1);
      fillLight.position.set(42, 30, 54);
      scene.add(fillLight);
      const bounceLight = new THREE.DirectionalLight(0xffb070, 0.12);
      bounceLight.position.set(20, -40, 30);
      scene.add(bounceLight);

      /* ---------------- sun ---------------- */
      const sunTexture = loader.load("/textures/2k_sun.jpg");
      sunTexture.colorSpace = THREE.SRGBColorSpace;
      sunTexture.anisotropy = maxAnisotropy;
      disposables.push(sunTexture);

      const sun = new THREE.Mesh(
        new THREE.SphereGeometry(SUN_RADIUS, 96, 72),
        new THREE.MeshBasicMaterial({
          map: sunTexture,
          color: 0xb08a60,
          toneMapped: true,
        }),
      );
      sun.rotation.z = 0.12;
      scene.add(sun);
      disposables.push(sun.geometry, sun.material as import("three").Material);

      /* corona — animated streamers on a camera-facing plane */
      const coronaMaterial = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          varying vec2 vUv;

          float hash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }

          float noise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
              mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }

          float fbm(vec2 p) {
            float v = 0.0;
            float a = 0.5;
            for (int i = 0; i < 4; i++) {
              v += a * noise(p);
              p *= 2.03;
              a *= 0.5;
            }
            return v;
          }

          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float r = length(p);
            if (r > 1.0) discard;

            float angle = atan(p.y, p.x);
            vec2 q = vec2(cos(angle), sin(angle)) * r * 3.4;
            float grain = fbm(q * 2.6 + vec2(uTime * 0.03, -uTime * 0.02));
            float streaks = 0.35 + 0.65 * sin(angle * 9.0 + grain * 10.0 + uTime * 0.12);
            float lace = 0.5 + 0.5 * fbm(vec2(angle * 4.0, r * 5.0 - uTime * 0.04));
            float falloff = pow(1.0 - r, 2.35);
            float start = smoothstep(0.23, 0.34, r);
            float alpha = falloff * start * (0.34 + 0.58 * streaks * grain * lace);
            vec3 warm = mix(vec3(1.0, 0.4, 0.08), vec3(1.0, 0.88, 0.6), falloff);
            gl_FragColor = vec4(warm, alpha * 1.15);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const corona = new THREE.Mesh(
        new THREE.PlaneGeometry(SUN_RADIUS * 4.6, SUN_RADIUS * 4.6),
        coronaMaterial,
      );
      corona.renderOrder = 2;
      scene.add(corona);
      disposables.push(corona.geometry, coronaMaterial);

      /* soft bloom sprites behind the corona */
      const glowTexture = (() => {
        const canvas = document.createElement("canvas");
        canvas.width = 256;
        canvas.height = 256;
        const context = canvas.getContext("2d");
        if (context) {
          const gradient = context.createRadialGradient(128, 128, 0, 128, 128, 128);
          gradient.addColorStop(0, "rgba(255, 236, 196, 0.95)");
          gradient.addColorStop(0.18, "rgba(255, 190, 110, 0.55)");
          gradient.addColorStop(0.45, "rgba(255, 138, 54, 0.18)");
          gradient.addColorStop(1, "rgba(255, 110, 30, 0)");
          context.fillStyle = gradient;
          context.fillRect(0, 0, 256, 256);
        }
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        return texture;
      })();
      disposables.push(glowTexture);

      const makeGlow = (scale: number, opacity: number) => {
        const material = new THREE.SpriteMaterial({
          map: glowTexture,
          transparent: true,
          opacity,
          depthWrite: false,
          depthTest: false,
          blending: THREE.AdditiveBlending,
        });
        const sprite = new THREE.Sprite(material);
        sprite.scale.setScalar(scale);
        sprite.renderOrder = 0;
        scene.add(sprite);
        disposables.push(material);
      };
      makeGlow(SUN_RADIUS * 8.5, 0.15);
      makeGlow(SUN_RADIUS * 6.4, 0.38);
      makeGlow(SUN_RADIUS * 3.4, 0.6);

      /* A neutral soft halo reused by every planet. */
      const haloTexture = (() => {
        const canvas = document.createElement("canvas");
        canvas.width = 128;
        canvas.height = 128;
        const context = canvas.getContext("2d");
        if (context) {
          const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
          gradient.addColorStop(0, "rgba(255, 255, 255, 0.7)");
          gradient.addColorStop(0.28, "rgba(255, 255, 255, 0.26)");
          gradient.addColorStop(0.62, "rgba(255, 255, 255, 0.07)");
          gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
          context.fillStyle = gradient;
          context.fillRect(0, 0, 128, 128);
        }
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        return texture;
      })();
      disposables.push(haloTexture);

      /* ---------------- planet orbits ---------------- */
      const sqrtMin = Math.sqrt(0.387);
      const sqrtMax = Math.sqrt(30.07);
      const orbitRadius = (au: number) => {
        const t = (Math.sqrt(au) - sqrtMin) / (sqrtMax - sqrtMin);
        return ORBIT_INNER + t * (ORBIT_OUTER - ORBIT_INNER);
      };

      const orbitLines = new Map<string, import("three").LineBasicMaterial>();

      /* A mild ellipse keeps each orbit from reading as a perfect ring,
         and the real inclinations are lifted a little so the planes are
         visibly separate at the camera's shallow angle. */
      const orbitShape = (base: number, e: number, angle: number) =>
        (base * (1 - e * e)) / (1 + e * Math.cos(angle));
      const orbitTilt = (planet: OrreryPlanet) => {
        const tilt = (((planet.inclination ?? 0) * Math.PI) / 180) * 1.7;
        return { sin: Math.sin(tilt), cos: Math.cos(tilt) };
      };

      planets.forEach((planet) => {
        const radius = orbitRadius(planet.distanceAu);
        const e = planet.eccentricity ?? 0;
        const tilt = orbitTilt(planet);
        const points: import("three").Vector3[] = [];
        const segments = 320;
        for (let i = 0; i < segments; i += 1) {
          const angle = (i / segments) * Math.PI * 2;
          const rr = orbitShape(radius, e, angle);
          points.push(
            new THREE.Vector3(
              Math.cos(angle) * rr,
              Math.sin(angle) * rr * tilt.sin,
              Math.sin(angle) * rr * tilt.cos,
            ),
          );
        }
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        const material = new THREE.LineBasicMaterial({
          color: 0x8fb2f0,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const line = new THREE.LineLoop(geometry, material);
        line.renderOrder = -1;
        scene.add(line);
        orbitLines.set(planet.slug, material);
        disposables.push(geometry, material);
      });

      /* ---------------- ecliptic plane ----------------
         A faint luminous disc beneath the orbits. This was a per-pixel
         shader with trigonometric rings; painting it once into a texture
         removes that cost from every frame while keeping the same look,
         which is the single biggest win for a steady frame rate. */
      const eclipticTexture = (() => {
        const size = 1024;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const g = canvas.getContext("2d");
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        if (!g) return texture;

        const c = size / 2;
        const gradient = g.createRadialGradient(c, c, 0, c, c, c);
        gradient.addColorStop(0, "rgba(26, 54, 104, 0.22)");
        gradient.addColorStop(0.45, "rgba(16, 38, 78, 0.11)");
        gradient.addColorStop(0.8, "rgba(8, 20, 44, 0.045)");
        gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
        g.fillStyle = gradient;
        g.fillRect(0, 0, size, size);

        const rings: Array<[number, number]> = [
          [0.42, 0.09],
          [0.63, 0.07],
          [0.86, 0.1],
        ];
        for (const [radius, alpha] of rings) {
          g.beginPath();
          g.arc(c, c, radius * c, 0, Math.PI * 2);
          g.lineWidth = size * 0.0016;
          g.strokeStyle = `rgba(96, 148, 232, ${alpha})`;
          g.stroke();
        }

        g.lineWidth = size * 0.001;
        g.strokeStyle = "rgba(86, 138, 220, 0.045)";
        for (let i = 0; i < 24; i += 1) {
          const angle = (i / 24) * Math.PI * 2;
          g.beginPath();
          g.moveTo(c + Math.cos(angle) * c * 0.2, c + Math.sin(angle) * c * 0.2);
          g.lineTo(c + Math.cos(angle) * c * 0.95, c + Math.sin(angle) * c * 0.95);
          g.stroke();
        }

        texture.needsUpdate = true;
        return texture;
      })();

      const eclipticMaterial = new THREE.MeshBasicMaterial({
        map: eclipticTexture,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const ecliptic = new THREE.Mesh(
        new THREE.PlaneGeometry(ORBIT_OUTER * 2.5, ORBIT_OUTER * 2.5),
        eclipticMaterial,
      );
      ecliptic.rotation.x = -Math.PI / 2;
      ecliptic.position.y = -0.4;
      ecliptic.renderOrder = -2;
      scene.add(ecliptic);
      disposables.push(ecliptic.geometry, eclipticMaterial, eclipticTexture);

      /* ---------------- asteroid belt ----------------
         A dusting of rock between Mars and Jupiter, scattered above and
         below the ecliptic so the belt has real volume. */
      const beltGroup = new THREE.Group();
      const beltLayers = [
        { count: 1500, size: 0.24, opacity: 0.38, color: 0xb9a88e, spread: 1.0 },
        { count: 900, size: 0.38, opacity: 0.52, color: 0xcbb89a, spread: 1.2 },
        { count: 260, size: 0.62, opacity: 0.68, color: 0xdcc9ad, spread: 1.45 },
      ];
      for (const layer of beltLayers) {
        const positions = new Float32Array(layer.count * 3);
        for (let i = 0; i < layer.count; i += 1) {
          const au = 2.1 + Math.random() * 1.25;
          const radius = orbitRadius(au) + (Math.random() - 0.5) * layer.spread;
          const angle = Math.random() * Math.PI * 2;
          positions[i * 3] = Math.cos(angle) * radius;
          positions[i * 3 + 1] = (Math.random() - 0.5) * 1.15;
          positions[i * 3 + 2] = Math.sin(angle) * radius;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          "position",
          new THREE.BufferAttribute(positions, 3),
        );
        const material = new THREE.PointsMaterial({
          color: layer.color,
          map: pointTexture,
          size: layer.size,
          sizeAttenuation: true,
          transparent: true,
          opacity: layer.opacity,
          depthWrite: false,
        });
        beltGroup.add(new THREE.Points(geometry, material));
        disposables.push(geometry, material);
      }
      scene.add(beltGroup);

      /* ---------------- Kuiper belt ----------------
         A colder, bluer ring just beyond Neptune. */
      const kuiperGroup = new THREE.Group();
      const kuiperLayers = [
        { count: 2200, size: 0.26, opacity: 0.34, color: 0x8fb6e0 },
        { count: 500, size: 0.42, opacity: 0.46, color: 0xa8c8ea },
      ];
      for (const layer of kuiperLayers) {
        const positions = new Float32Array(layer.count * 3);
        for (let i = 0; i < layer.count; i += 1) {
          const au = 30.2 + Math.random() * 12;
          const radius = orbitRadius(au) + (Math.random() - 0.5) * 2.6;
          const angle = Math.random() * Math.PI * 2;
          positions[i * 3] = Math.cos(angle) * radius;
          positions[i * 3 + 1] = (Math.random() - 0.5) * 2.2;
          positions[i * 3 + 2] = Math.sin(angle) * radius;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          "position",
          new THREE.BufferAttribute(positions, 3),
        );
        const material = new THREE.PointsMaterial({
          color: layer.color,
          map: pointTexture,
          size: layer.size,
          sizeAttenuation: true,
          transparent: true,
          opacity: layer.opacity,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        kuiperGroup.add(new THREE.Points(geometry, material));
        disposables.push(geometry, material);
      }
      scene.add(kuiperGroup);

      /* ---------------- Earth's live orbit arc ----------------
         The mint arc traces how far Earth has travelled since perihelion.
         In real-time mode its tip is where Earth actually is right now. */
      const earthPlanet = planets.find((planet) => planet.slug === "earth");
      const earthOrbit = orbitRadius(earthPlanet?.distanceAu ?? 1);
      const earthEcc = earthPlanet?.eccentricity ?? 0;
      const earthTilt = earthPlanet
        ? orbitTilt(earthPlanet)
        : { sin: 0, cos: 1 };
      const arcSegments = 192;
      const arcPositions = new Float32Array((arcSegments + 1) * 3);
      const arcGeometry = new THREE.BufferGeometry();
      arcGeometry.setAttribute(
        "position",
        new THREE.BufferAttribute(arcPositions, 3),
      );
      arcGeometry.setDrawRange(0, arcSegments + 1);
      const arcMaterial = new THREE.LineBasicMaterial({
        color: 0x6fd3ea,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const earthArc = new THREE.Line(arcGeometry, arcMaterial);
      earthArc.renderOrder = 0;
      earthArc.frustumCulled = false;
      scene.add(earthArc);
      disposables.push(arcGeometry, arcMaterial);

      const perihelionDays = (EARTH_PERIHELION_MS - J2000_MS) / DAY_MS;
      const perihelionAngle =
        ((earthPlanet?.startAngle ?? 100.46) +
          (perihelionDays / EARTH_YEAR_DAYS) * 360) *
        (Math.PI / 180);

      /* ---------------- saturn ring shader ---------------- */
      const ringMaterial = (
        inner: number,
        outer: number,
        tint: number,
        strength: number,
        planetRadius: number,
        shadowStrength: number,
      ) =>
        new THREE.ShaderMaterial({
          uniforms: {
            uInner: { value: inner },
            uOuter: { value: outer },
            uTint: { value: new THREE.Color(tint) },
            uStrength: { value: strength },
            uPlanetRadius: { value: planetRadius },
            uShadow: { value: shadowStrength },
          },
          vertexShader: `
            varying float vRadius;
            varying vec3 vWorld;
            varying vec3 vCenter;
            void main() {
              vRadius = length(position.xy);
              vec4 world = modelMatrix * vec4(position, 1.0);
              vWorld = world.xyz;
              vCenter = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
              gl_Position = projectionMatrix * viewMatrix * world;
            }
          `,
          fragmentShader: `
            uniform float uInner;
            uniform float uOuter;
            uniform vec3 uTint;
            uniform float uStrength;
            uniform float uPlanetRadius;
            uniform float uShadow;
            varying float vRadius;
            varying vec3 vWorld;
            varying vec3 vCenter;

            void main() {
              float t = clamp((vRadius - uInner) / (uOuter - uInner), 0.0, 1.0);
              float bands = 0.58 + 0.42 * sin(t * 46.0) * sin(t * 17.0 + 1.7);
              float fine = 0.72 + 0.28 * sin(t * 128.0 + 0.6);
              float cassini = smoothstep(0.0, 0.018, abs(t - 0.62));
              float encke = smoothstep(0.0, 0.008, abs(t - 0.88));
              float edge = smoothstep(0.0, 0.05, t) * smoothstep(1.0, 0.93, t);
              float alpha = bands * fine * cassini * encke * edge * uStrength;

              /* The planet's shadow falls across the rings: a point behind
                 the planet (relative to the Sun) inside the planet's radius
                 is eclipsed. This is cheap and updates as Saturn orbits. */
              vec3 rel = vWorld - vCenter;
              vec3 toSun = normalize(-vCenter);
              float along = dot(rel, toSun);
              float perp = length(rel - toSun * along);
              float shadow = 1.0;
              if (along < 0.0) {
                shadow = smoothstep(uPlanetRadius * 0.72, uPlanetRadius * 1.5, perp);
                shadow = mix(1.0, shadow, uShadow);
              }

              vec3 color = mix(uTint * 0.72, uTint * 1.12, t);
              color *= mix(0.32, 1.0, shadow);
              gl_FragColor = vec4(color, alpha);
            }
          `,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });

      /* ---------------- planets ---------------- */
      type BuiltPlanet = {
        planet: OrreryPlanet;
        pivot: import("three").Group;
        spin: import("three").Object3D;
        clouds?: import("three").Object3D;
        radius: number;
        halo: import("three").Sprite;
        eccentricity: number;
        tiltSin: number;
        tiltCos: number;
      };

      const built: BuiltPlanet[] = [];
      const hitTargets: import("three").Object3D[] = [];

      /* A selected or hovered world brightens its soft halo and gently
         grows it, instead of drawing a hard ring around the planet. */
      const applyHighlights = (
        selectedSlug: string,
        hoverSlug: string | null,
      ) => {
        built.forEach((item) => {
          const active =
            item.planet.slug === selectedSlug ||
            item.planet.slug === hoverSlug;
          const material = item.halo.material as import("three").SpriteMaterial;
          material.opacity = active ? 0.62 : 0.28;
          item.halo.scale.setScalar(item.radius * (active ? 4.9 : 3.4));
        });
      };

      /* Per-world surface and atmosphere tuning. Rocky worlds get a little
         relief from their own colour map; the giants stay smooth and get a
         wider, softer atmospheric limb. */
      const SURFACE: Record<
        string,
        {
          roughness: number;
          normal: number;
          normalScale: number;
          rimPower: number;
          rimStrength: number;
          atmoPower: number;
          atmoStrength: number;
          atmoScale: number;
        }
      > = {
        mercury: {
          roughness: 0.9,
          normal: 1.15,
          normalScale: 0.85,
          rimPower: 3.6,
          rimStrength: 0.32,
          atmoPower: 2.2,
          atmoStrength: 0.1,
          atmoScale: 1.035,
        },
        venus: {
          roughness: 0.86,
          normal: 0.32,
          normalScale: 0.55,
          rimPower: 3,
          rimStrength: 0.4,
          atmoPower: 2.1,
          atmoStrength: 0.4,
          atmoScale: 1.07,
        },
        earth: {
          roughness: 0.72,
          normal: 0.52,
          normalScale: 0.65,
          rimPower: 3.2,
          rimStrength: 0.46,
          atmoPower: 2,
          atmoStrength: 0.9,
          atmoScale: 1.095,
        },
        mars: {
          roughness: 0.92,
          normal: 1,
          normalScale: 0.8,
          rimPower: 3.4,
          rimStrength: 0.34,
          atmoPower: 2.1,
          atmoStrength: 0.26,
          atmoScale: 1.05,
        },
        jupiter: {
          roughness: 0.78,
          normal: 0.45,
          normalScale: 0.65,
          rimPower: 2.6,
          rimStrength: 0.36,
          atmoPower: 2,
          atmoStrength: 0.34,
          atmoScale: 1.06,
        },
        saturn: {
          roughness: 0.8,
          normal: 0.38,
          normalScale: 0.6,
          rimPower: 2.6,
          rimStrength: 0.34,
          atmoPower: 2,
          atmoStrength: 0.32,
          atmoScale: 1.06,
        },
        uranus: {
          roughness: 0.7,
          normal: 0.28,
          normalScale: 0.5,
          rimPower: 2.4,
          rimStrength: 0.38,
          atmoPower: 2,
          atmoStrength: 0.4,
          atmoScale: 1.08,
        },
        neptune: {
          roughness: 0.7,
          normal: 0.3,
          normalScale: 0.52,
          rimPower: 2.4,
          rimStrength: 0.4,
          atmoPower: 2,
          atmoStrength: 0.44,
          atmoScale: 1.08,
        },
      };
      const DEFAULT_SURFACE = {
        roughness: 0.85,
        normal: 0.4,
        normalScale: 0.6,
        rimPower: 3.2,
        rimStrength: 0.38,
        atmoPower: 2.1,
        atmoStrength: 0.3,
        atmoScale: 1.06,
      };

      planets.forEach((planet) => {
        const radius = BODY_RADIUS[planet.slug] ?? 2;
        const eccentricity = planet.eccentricity ?? 0;
        const orbitPlane = orbitTilt(planet);
        const accentParts = planet.accent.match(/[\d.]+/g) ?? [];
        const accentColor = new THREE.Color(
          accentParts.length >= 3
            ? `rgb(${accentParts[0]}, ${accentParts[1]}, ${accentParts[2]})`
            : 0x88aaff,
        );
        const surface = SURFACE[planet.slug] ?? DEFAULT_SURFACE;

        const pivot = new THREE.Group();
        const tilt = new THREE.Group();
        tilt.rotation.z =
          (Number.parseFloat(planet.axialTilt.replace("°", "")) * Math.PI) / 180;
        pivot.add(tilt);

        let material: import("three").MeshStandardMaterial | null = null;
        let normalReady = false;
        let roughnessReady = false;

        const applySurfaceMaps = () => {
          if (!material) return;
          if (!normalReady && surface.normal > 0) {
            const normalMap = makeNormalMap(texture, surface.normal);
            if (normalMap) {
              material.normalMap = normalMap;
              material.normalScale.set(
                surface.normalScale,
                surface.normalScale,
              );
              material.needsUpdate = true;
              normalReady = true;
              disposables.push(normalMap);
            }
          }
          if (!roughnessReady && planet.slug === "earth") {
            const roughnessMap = makeEarthRoughnessMap(texture);
            if (roughnessMap) {
              material.roughnessMap = roughnessMap;
              material.roughness = 1;
              material.needsUpdate = true;
              roughnessReady = true;
              disposables.push(roughnessMap);
            }
          }
        };

        const texture = loader.load(planet.texture, applySurfaceMaps);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = maxAnisotropy;
        disposables.push(texture);

        material = new THREE.MeshStandardMaterial({
          map: texture,
          roughness: surface.roughness,
          metalness: 0.02,
          envMapIntensity: 0.62,
          dithering: true,
        });
        if (texture.image) applySurfaceMaps();
        const mesh = new THREE.Mesh(unitSphere, material);
        mesh.scale.setScalar(radius);
        mesh.rotation.y = Math.random() * Math.PI;
        tilt.add(mesh);
        disposables.push(material);

        /* A thin fresnel rim and a soft halo read as atmosphere and give
           every sphere a rounded silhouette against the black. */
        const rimMaterial = new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: accentColor },
            uPower: { value: surface.rimPower },
            uStrength: { value: surface.rimStrength },
          },
          vertexShader: `
            varying vec3 vWorldNormal;
            varying vec3 vWorldPos;
            void main() {
              vWorldNormal = normalize(mat3(modelMatrix) * normal);
              vec4 world = modelMatrix * vec4(position, 1.0);
              vWorldPos = world.xyz;
              gl_Position = projectionMatrix * viewMatrix * world;
            }
          `,
          fragmentShader: `
            uniform vec3 uColor;
            uniform float uPower;
            uniform float uStrength;
            varying vec3 vWorldNormal;
            varying vec3 vWorldPos;
            void main() {
              vec3 n = normalize(vWorldNormal);
              vec3 viewDir = normalize(cameraPosition - vWorldPos);
              vec3 sunDir = normalize(-vWorldPos);
              float rim = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), uPower);
              float day = smoothstep(-0.35, 0.62, dot(n, sunDir));
              gl_FragColor = vec4(uColor, rim * uStrength * (0.3 + 0.7 * day));
            }
          `,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const rimShell = new THREE.Mesh(unitSphere, rimMaterial);
        rimShell.scale.setScalar(radius * 1.045);
        tilt.add(rimShell);
        disposables.push(rimMaterial);

        /* A wider, softer shell sits just outside the surface. It is what
           makes a world read as having air rather than a painted edge. */
        const atmosphereMaterial = new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: accentColor },
            uPower: { value: surface.atmoPower },
            uStrength: { value: surface.atmoStrength },
          },
          vertexShader: `
            varying vec3 vWorldNormal;
            varying vec3 vWorldPos;
            void main() {
              vWorldNormal = normalize(mat3(modelMatrix) * normal);
              vec4 world = modelMatrix * vec4(position, 1.0);
              vWorldPos = world.xyz;
              gl_Position = projectionMatrix * viewMatrix * world;
            }
          `,
          fragmentShader: `
            uniform vec3 uColor;
            uniform float uPower;
            uniform float uStrength;
            varying vec3 vWorldNormal;
            varying vec3 vWorldPos;
            void main() {
              vec3 n = normalize(vWorldNormal);
              vec3 viewDir = normalize(cameraPosition - vWorldPos);
              vec3 sunDir = normalize(-vWorldPos);
              float rim = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), uPower);
              float day = smoothstep(-0.4, 0.7, dot(n, sunDir));
              float forward = pow(max(dot(viewDir, -sunDir), 0.0), 6.0);
              float alpha = rim * uStrength * (0.24 + 0.76 * day)
                + forward * day * uStrength * 0.16;
              gl_FragColor = vec4(uColor, alpha);
            }
          `,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const atmosphere = new THREE.Mesh(unitSphere, atmosphereMaterial);
        atmosphere.scale.setScalar(radius * surface.atmoScale);
        tilt.add(atmosphere);
        disposables.push(atmosphereMaterial);

        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: haloTexture,
            color: accentColor,
            transparent: true,
            opacity: 0.3,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        halo.scale.setScalar(radius * 3.4);
        pivot.add(halo);
        disposables.push(halo.material);

        let clouds: import("three").Object3D | undefined;
        if (planet.slug === "earth") {
          const cloudTexture = loader.load("/textures/2k_earth_clouds.jpg");
          cloudTexture.colorSpace = THREE.SRGBColorSpace;
          cloudTexture.anisotropy = maxAnisotropy;
          disposables.push(cloudTexture);
          const cloudMaterial = new THREE.MeshStandardMaterial({
            map: cloudTexture,
            alphaMap: cloudTexture,
            transparent: true,
            opacity: 0.58,
            depthWrite: false,
            roughness: 0.9,
            metalness: 0,
            color: 0xf2f6ff,
            envMapIntensity: 0.35,
          });
          clouds = new THREE.Mesh(unitSphere, cloudMaterial);
          clouds.scale.setScalar(radius * 1.015);
          tilt.add(clouds);
          disposables.push(cloudMaterial);
        }

        if (planet.ring === "saturn") {
          const inner = radius * 1.32;
          const outer = radius * 2.34;
          const ringGeometry = new THREE.RingGeometry(inner, outer, 160, 1);
          const ringMat = ringMaterial(inner, outer, 0xe8d3a6, 0.72, radius, 1);
          const ring = new THREE.Mesh(ringGeometry, ringMat);
          ring.rotation.x = -Math.PI / 2;
          tilt.add(ring);
          disposables.push(ringGeometry, ringMat);
        }

        if (planet.ring === "uranus") {
          const inner = radius * 1.55;
          const outer = radius * 1.95;
          const ringGeometry = new THREE.RingGeometry(inner, outer, 128, 1);
          const ringMat = ringMaterial(inner, outer, 0x9fdde0, 0.3, radius, 0.35);
          const ring = new THREE.Mesh(ringGeometry, ringMat);
          ring.rotation.x = -Math.PI / 2;
          tilt.add(ring);
          disposables.push(ringGeometry, ringMat);
        }

        /* generous invisible hit area */
        const hitMaterial = new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0,
          depthWrite: false,
          colorWrite: false,
        });
        const hit = new THREE.Mesh(unitSphere, hitMaterial);
        hit.scale.setScalar(Math.max(radius * 1.8, 2.6));
        hit.userData.slug = planet.slug;
        pivot.add(hit);
        hitTargets.push(hit);
        disposables.push(hitMaterial);

        scene.add(pivot);

        built.push({
          planet,
          pivot,
          spin: mesh,
          clouds,
          radius,
          halo,
          eccentricity,
          tiltSin: orbitPlane.sin,
          tiltCos: orbitPlane.cos,
        });
      });

      /* The Sun is a first-class pick target as well. */
      const sunHitMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        colorWrite: false,
      });
      const sunHit = new THREE.Mesh(unitSphere, sunHitMaterial);
      sunHit.scale.setScalar(SUN_RADIUS * 1.35);
      sunHit.userData.slug = "sun";
      scene.add(sunHit);
      hitTargets.push(sunHit);
      disposables.push(sunHitMaterial);

      /* ---------------- selection ---------------- */
      let hoveredSlug: string | null = null;

      applySelectionRef.current = (slug: string) => {
        orbitLines.forEach((material, key) => {
          material.opacity = key === slug ? 0.62 : 0.26;
          material.color.setHex(key === slug ? 0xcfe0ff : 0x8fb2f0);
        });
        applyHighlights(slug, hoveredSlug);
      };
      applySelectionRef.current(selectedRef.current);

      /* ---------------- camera ---------------- */
      let azimuth = 0;
      let userAzimuth = 0;
      let elevation = 0.66;
      let cameraDistance = 170;
      let zoom = 1;
      let targetZoom = 1;
      const MIN_ZOOM = 0.7;
      const MAX_ZOOM = 7;
      let stageWidth = 0;
      let stageHeight = 0;
      let lastFitElevation = -10;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const fitPoint = new THREE.Vector3();
      const fitCamera = (width: number, height: number) => {
        camera.aspect = width / Math.max(height, 1);
        camera.updateProjectionMatrix();
        const cos = Math.cos(elevation);
        let distance = Math.max(cameraDistance, 60);
        let extentX = 0;
        let extentY = 0;
        /* Fit the projected outer orbit into the wide 16:9 frame. The
           horizontal and vertical budgets are measured separately so a
           shallow camera angle still fills the width of the stage. */
        for (let pass = 0; pass < 10; pass += 1) {
          camera.position.set(
            Math.sin(azimuth) * cos * distance,
            Math.sin(elevation) * distance,
            Math.cos(azimuth) * cos * distance,
          );
          camera.lookAt(0, 0, 0);
          camera.updateMatrixWorld();
          extentX = 0;
          extentY = 0;
          for (let i = 0; i < 48; i += 1) {
            const angle = (i / 48) * Math.PI * 2;
            fitPoint
              .set(
                Math.cos(angle) * (ORBIT_OUTER + 2),
                0,
                Math.sin(angle) * (ORBIT_OUTER + 2),
              )
              .project(camera);
            extentX = Math.max(extentX, Math.abs(fitPoint.x));
            extentY = Math.max(extentY, Math.abs(fitPoint.y));
          }
          const ratio = Math.max(extentX / 0.93, extentY / 0.9);
          if (Math.abs(ratio - 1) < 0.008) break;
          distance *= ratio;
        }
        cameraDistance = distance;
        lastFitElevation = elevation;
      };

      const placeCamera = () => {
        const cos = Math.cos(elevation);
        const distance = cameraDistance / zoom;
        camera.position.set(
          Math.sin(azimuth) * cos * distance,
          Math.sin(elevation) * distance,
          Math.cos(azimuth) * cos * distance,
        );
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
      };

      const resize = () => {
        const width = mount.clientWidth;
        const height = mount.clientHeight;
        if (!width || !height) return;
        stageWidth = width;
        stageHeight = height;
        renderer.setSize(width, height, false);
        fitCamera(width, height);
        placeCamera();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(mount);
      resize();

      /* ---------------- interaction ---------------- */
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const canvas = renderer.domElement;
      let dragging = false;
      let pointerId: number | null = null;
      let lastX = 0;
      let lastY = 0;
      let travelled = 0;
      let hovered: string | null = null;

      const hitAt = (clientX: number, clientY: number) => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(hitTargets, false);
        return (hits[0]?.object.userData.slug as string | undefined) ?? null;
      };

      const setHovered = (slug: string | null) => {
        if (hovered === slug) return;
        hovered = slug;
        hoveredSlug = slug;
        hoverRef.current = Boolean(slug);
        canvas.style.cursor = slug ? "pointer" : "grab";
        applyHighlights(selectedRef.current, slug);
      };

      const onPointerDown = (event: PointerEvent) => {
        dragging = true;
        pointerId = event.pointerId;
        lastX = event.clientX;
        lastY = event.clientY;
        travelled = 0;
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = "grabbing";
      };

      const onPointerMove = (event: PointerEvent) => {
        if (dragging) {
          const dx = event.clientX - lastX;
          const dy = event.pointerType === "touch" ? 0 : event.clientY - lastY;
          lastX = event.clientX;
          lastY = event.clientY;
          travelled += Math.abs(dx) + Math.abs(dy);
          userAzimuth = Math.max(-0.62, Math.min(0.62, userAzimuth + dx * 0.005));
          elevation = Math.max(0.44, Math.min(0.98, elevation + dy * 0.003));
          return;
        }
        setHovered(hitAt(event.clientX, event.clientY));
      };

      const onPointerUp = (event: PointerEvent) => {
        if (!dragging) return;
        dragging = false;
        canvas.style.cursor = hovered ? "pointer" : "grab";
        if (pointerId !== null && canvas.hasPointerCapture(pointerId)) {
          canvas.releasePointerCapture(pointerId);
        }
        pointerId = null;
        if (travelled < 7) {
          /* A click on a world opens that world. A click anywhere else
             still opens the highlighted world's preview, so the whole
             orrery behaves like one large preview target. */
          const slug =
            hitAt(event.clientX, event.clientY) ?? selectedRef.current;
          if (slug) onPickRef.current(slug);
        }
      };

      const onPointerLeave = () => {
        setHovered(null);
        if (!dragging) canvas.style.cursor = "grab";
      };

      /* Wheel zooms into the system; double-click eases back out. */
      const onWheel = (event: WheelEvent) => {
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * 0.0015);
        targetZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom * factor));
      };

      const onDoubleClick = () => {
        targetZoom = 1;
      };

      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointermove", onPointerMove);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointercancel", onPointerUp);
      canvas.addEventListener("pointerleave", onPointerLeave);
      canvas.addEventListener("wheel", onWheel, { passive: false });
      canvas.addEventListener("dblclick", onDoubleClick);

      /* ---------------- simulation ---------------- */
      let simDays = (Date.now() - J2000_MS) / DAY_MS;
      resetRef.current = () => {
        simDays = (Date.now() - J2000_MS) / DAY_MS;
      };

      /* Skip drawing while the stage is off screen or the tab is hidden.
         The clock is still advanced so resuming never produces a jump. */
      let onScreen = true;
      let tabVisible = !document.hidden;
      const visibilityObserver =
        typeof IntersectionObserver !== "undefined"
          ? new IntersectionObserver(
              (entries) => {
                onScreen = entries.some((entry) => entry.isIntersecting);
              },
              { rootMargin: "240px" },
            )
          : null;
      visibilityObserver?.observe(mount);
      const onVisibilityChange = () => {
        tabVisible = !document.hidden;
      };
      document.addEventListener("visibilitychange", onVisibilityChange);

      let frame = 0;
      let last = performance.now();

      const update = (now: number) => {
        const dt = Math.min((now - last) / 1000, 0.1);
        last = now;

        if (!onScreen || !tabVisible) {
          frame = window.requestAnimationFrame(update);
          return;
        }

        if (modeRef.current === "live") {
          simDays = (Date.now() - J2000_MS) / DAY_MS;
        } else if (modeRef.current === "play") {
          simDays +=
            dt *
            (EARTH_YEAR_DAYS / 40) *
            speedRef.current *
            (reduced ? 0.4 : 1);
        }

        /* gentle idle drift so the depth reads even before you touch it,
           while a drag keeps the angle the visitor chose */
        const idle = reduced ? 0 : Math.sin(now * 0.00009) * 0.022;
        const targetAzimuth = userAzimuth + idle;
        /* Exponential smoothing tied to elapsed time, so the easing feels
           identical at 30, 60 or 144 Hz instead of running faster on high
           refresh displays. */
        azimuth += (targetAzimuth - azimuth) * (1 - Math.exp(-6 * dt));
        if (Math.abs(targetZoom - zoom) > 0.0005) {
          zoom += (targetZoom - zoom) * (1 - Math.exp(-9 * dt));
        } else {
          zoom = targetZoom;
        }
        if (
          stageWidth &&
          stageHeight &&
          Math.abs(elevation - lastFitElevation) > 0.0005
        ) {
          fitCamera(stageWidth, stageHeight);
        }
        placeCamera();

        /* The belts turn almost imperceptibly, but the drift is enough to
           separate them from the orbit lines. */
        beltGroup.rotation.y += dt * 0.006;
        kuiperGroup.rotation.y -= dt * 0.003;

        const days = simDays;

        built.forEach((item) => {
          const orbit = orbitRadius(item.planet.distanceAu);
          const angle =
            ((item.planet.startAngle ?? 0) + (days / item.planet.periodDays) * 360) *
            (Math.PI / 180);
          const rr = orbitShape(orbit, item.eccentricity, angle);
          item.pivot.position.set(
            Math.cos(angle) * rr,
            Math.sin(angle) * rr * item.tiltSin,
            Math.sin(angle) * rr * item.tiltCos,
          );
          item.spin.rotation.y += dt * (Math.PI * 2) / Math.max(item.planet.spin, 1);
          if (item.clouds) {
            item.clouds.rotation.y += dt * (Math.PI * 2) / Math.max(item.planet.spin * 1.4, 1);
          }
          const active =
            item.planet.slug === selectedRef.current ||
            item.planet.slug === hoveredSlug;
          const haloPulse = active ? 1 + Math.sin(now * 0.0025) * 0.05 : 1;
          item.halo.scale.setScalar(item.radius * (active ? 4.9 : 3.4) * haloPulse);
        });

        sun.rotation.y += dt * 0.012;
        coronaMaterial.uniforms.uTime.value = now * 0.001;
        corona.quaternion.copy(camera.quaternion);

        /* real-time arc: sweep from perihelion to Earth's current angle */
        const earthPhase =
          (((days - perihelionDays) / EARTH_YEAR_DAYS) % 1 + 1) % 1;
        const sweep = earthPhase * Math.PI * 2;
        for (let i = 0; i <= arcSegments; i += 1) {
          const angle = perihelionAngle + (i / arcSegments) * sweep;
          const rr = orbitShape(earthOrbit, earthEcc, angle);
          arcPositions[i * 3] = Math.cos(angle) * rr;
          arcPositions[i * 3 + 1] = Math.sin(angle) * rr * earthTilt.sin + 0.04;
          arcPositions[i * 3 + 2] = Math.sin(angle) * rr * earthTilt.cos;
        }
        arcGeometry.attributes.position.needsUpdate = true;

        /* clock */
        if (clockRef.current) {
          const date = new Date(J2000_MS + days * DAY_MS);
          clockRef.current.textContent =
            modeRef.current === "live"
              ? `${dateFormatter.format(date)} · ${clockFormatter.format(date)} UTC`
              : dateFormatter.format(date);
        }

        renderer.render(scene, camera);
        frame = window.requestAnimationFrame(update);
      };

      /* Compile every shader before the first visible frame so the opening
         seconds do not stutter as materials are built lazily. */
      renderer.compile(scene, camera);
      setReady(true);
      frame = window.requestAnimationFrame(update);

      cleanup = () => {
        window.cancelAnimationFrame(frame);
        observer.disconnect();
        visibilityObserver?.disconnect();
        document.removeEventListener("visibilitychange", onVisibilityChange);
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerUp);
        canvas.removeEventListener("pointerleave", onPointerLeave);
        canvas.removeEventListener("wheel", onWheel);
        canvas.removeEventListener("dblclick", onDoubleClick);
        renderer.dispose();
        disposables.forEach((item) => item.dispose());
        canvas.remove();
      };
    })().catch(() => {
      if (!disposed) setFailed(true);
    });

    return () => {
      disposed = true;
      cleanup();
    };
  }, [planets]);

  const handlePause = useCallback(() => {
    setMode((value) => {
      if (value === "paused") return previousModeRef.current;
      previousModeRef.current = value;
      return "paused";
    });
  }, []);

  const handleSpeed = useCallback((value: number) => {
    setSpeed(value);
    setMode("play");
  }, []);

  const handleLive = useCallback(() => {
    setMode("live");
  }, []);

  const handleReset = useCallback(() => {
    setSpeed(2);
    setMode("play");
    resetRef.current();
  }, []);

  return (
    <div className={`orrery-shell${fullscreen ? " is-fullscreen" : ""}`} ref={shellRef}>
      <div className="orrery-toolbar">
        <div
          className={`sim-clock${mode === "paused" ? " is-paused" : ""}${mode === "live" ? " is-live" : ""}`}
        >
          <span className="sim-pulse" aria-hidden="true" />
          <span ref={clockRef} className="sim-time">
            Today
          </span>
          <span className="sim-epoch">
            {mode === "live"
              ? "Real-time rate"
              : mode === "paused"
                ? "Paused"
                : `×${speed} · 1 yr = ${Math.round(40 / speed)} s`}
          </span>
        </div>
        <div className="orrery-controls">
          <button
            type="button"
            className="control-button play-button"
            onClick={handlePause}
            aria-label={mode === "paused" ? "Resume the orbits" : "Pause the orbits"}
          >
            <span aria-hidden="true">{mode === "paused" ? "▶" : "❚❚"}</span>
            {mode === "paused" ? "Play" : "Pause"}
          </button>
          <div className="speed-group" role="group" aria-label="Simulation speed">
            {SPEEDS.map((value) => (
              <button
                type="button"
                key={value}
                className={`speed-button${mode === "play" && speed === value ? " active" : ""}`}
                onClick={() => handleSpeed(value)}
                aria-pressed={mode === "play" && speed === value}
                aria-label={`Set simulation speed to ${value} times`}
              >
                ×{value}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`control-button live-button${mode === "live" ? " is-live" : ""}`}
            onClick={handleLive}
            aria-pressed={mode === "live"}
            aria-label="Show Earth at its true position and run the planets at the real rate"
          >
            <span className="live-dot" aria-hidden="true" />
            Real time
          </button>
          <button
            type="button"
            className="control-button"
            onClick={handleReset}
            aria-label="Reset the simulation to today's positions"
          >
            ↺<span className="control-word">Today</span>
          </button>
        </div>
      </div>

      <div
        className={`orrery-stage${ready ? " is-ready" : ""}${failed ? " has-failed" : ""}`}
        ref={stageRef}
        role="group"
        aria-label="Interactive three-dimensional model of the Solar System. Drag to orbit the camera. Click a planet to open its dossier, or click anywhere to open the highlighted world's preview."
      >
        <div className="orrery-canvas-mount" ref={mountRef} />
        <button
          type="button"
          className={`stage-expand${fullscreen ? " is-active" : ""}`}
          onClick={handleFullscreen}
          aria-pressed={fullscreen}
          aria-label={
            fullscreen
              ? "Exit the Solar System fullscreen view"
              : "Open the Solar System in fullscreen"
          }
        >
          <span aria-hidden="true">{fullscreen ? "⤢" : "⛶"}</span>
          {fullscreen ? "Exit" : "Fullscreen"}
        </button>
        <span className="stage-hint" aria-hidden="true">
          Drag to orbit · Scroll to zoom · Click anywhere to preview
        </span>
        {!ready && !failed && (
          <div className="orrery-loading" aria-hidden="true">
            <span className="orrery-loading-star" />
            Charting the Solar System…
          </div>
        )}
        {failed && (
          <div className="orrery-fallback">
            <p>This browser could not open the 3D view.</p>
            <p>Use the planet list below to open a world&rsquo;s dossier.</p>
          </div>
        )}
      </div>

      <div className="earth-live">
        <div className="earth-live-head">
          <p className="earth-live-kicker">
            <span className="live-dot" aria-hidden="true" />
            Earth · live now
          </p>
          <p className="earth-live-date">
            <span ref={liveDateRef} />
          </p>
        </div>
        <div className="earth-live-track" aria-hidden="true">
          <span ref={liveBarRef} className="earth-live-fill" />
          <span ref={liveMarkerRef} className="earth-live-marker" />
        </div>
        <dl className="earth-live-stats">
          <div>
            <dt>Orbit phase</dt>
            <dd ref={livePhaseRef}>—</dd>
          </div>
          <div>
            <dt>Distance from the Sun</dt>
            <dd ref={liveDistanceRef}>—</dd>
          </div>
          <div>
            <dt>Orbital speed</dt>
            <dd>29.78 km/s</dd>
          </div>
          <div>
            <dt>Travelled since you arrived</dt>
            <dd ref={liveTravelRef}>—</dd>
          </div>
        </dl>
        <p className="earth-live-note">
          Earth carries you 2.57 million km around the Sun every day. The
          silver arc on its orbit traces the year since perihelion. The map
          opens at ×2 — press <strong>Real time</strong> to lock every world to
          this exact moment.
        </p>
      </div>

      <div className="orrery-footer">
        <p className="orbit-caption">
          Orbital periods keep their true ratios; distances are square-root
          compressed so Neptune stays in frame. The map opens at ×2, a step
          ahead of today&rsquo;s true positions. Drag to look around.
        </p>
        <div className="planet-picker" role="group" aria-label="Jump to a world">
          <button
            type="button"
            className={`picker-button${selectedSlug === "sun" ? " active" : ""}`}
            onClick={() => onPick("sun")}
            aria-pressed={selectedSlug === "sun"}
          >
            <span
              className="picker-dot"
              style={{ background: "rgba(236, 236, 236, 0.85)" }}
              aria-hidden="true"
            />
            Sun
          </button>
          {planets.map((planet) => (
            <button
              type="button"
              key={planet.slug}
              className={`picker-button${selectedSlug === planet.slug ? " active" : ""}`}
              onClick={() => onPick(planet.slug)}
              aria-pressed={selectedSlug === planet.slug}
            >
              <span
                className="picker-dot"
                style={{ background: planet.accent }}
                aria-hidden="true"
              />
              {planet.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
