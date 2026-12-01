"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";

/* ------------------------------------------------------------------ */
/*  Black hole hero                                                     */
/*                                                                     */
/*  A still illustration of a lensed accretion disk, brought to life    */
/*  with slow, GPU-only motion: a gentle Ken-Burns drift, a rotating    */
/*  sheen masked to the disk, and a soft pulse on the inner edge.       */
/*  Everything is composited in CSS so the animation stays smooth on    */
/*  low-power devices.                                                  */
/* ------------------------------------------------------------------ */

export default function BlackHoleCanvas() {
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  /* The image may already be decoded from cache before React hydrates,
     in which case onLoad never fires. Check once on mount too. */
  useEffect(() => {
    if (imgRef.current?.complete) setLoaded(true);
  }, []);

  return (
    <div className="bh-canvas-wrap">
      <div className={`bh-canvas${loaded ? " is-ready" : ""}`}>
        <Image
          ref={imgRef}
          src="/blackhole.webp"
          alt="An illustrated black hole with a glowing, gravitationally lensed accretion disk"
          fill
          priority
          sizes="(min-width: 1080px) 1080px, 100vw"
          className="bh-photo"
          onLoad={() => setLoaded(true)}
        />
        <span className="bh-sheen" aria-hidden="true">
          <span className="bh-sheen-turn" />
        </span>
        <span className="bh-core-glow" aria-hidden="true" />
        <span className="bh-vignette" aria-hidden="true" />
      </div>
      {!loaded && (
        <span className="bh-rendering">
          <span className="bh-rendering-dot" />
          Loading the black hole
        </span>
      )}
    </div>
  );
}
