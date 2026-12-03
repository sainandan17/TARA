"use client";

export default function BlackHoleCanvas() {
  return (
    <div className="bh-canvas-wrap">
      <iframe
        className="bh-canvas-frame"
        src="/blackhole.html"
        title="Black hole render"
      />
    </div>
  );
}
