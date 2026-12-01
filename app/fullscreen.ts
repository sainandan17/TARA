type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

export function getFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export async function enterFullscreen(element: HTMLElement) {
  const target = element as FullscreenElement;
  try {
    if (target.requestFullscreen) {
      await target.requestFullscreen();
    } else if (target.webkitRequestFullscreen) {
      await target.webkitRequestFullscreen();
    }
  } catch {
    /* Fullscreen can be blocked by the browser; fail quietly. */
  }
}

export async function exitFullscreen() {
  const doc = document as FullscreenDocument;
  try {
    if (doc.exitFullscreen) {
      await doc.exitFullscreen();
    } else if (doc.webkitExitFullscreen) {
      await doc.webkitExitFullscreen();
    }
  } catch {
    /* Nothing to exit, or the browser refused. */
  }
}

export async function toggleFullscreen(element: HTMLElement) {
  if (getFullscreenElement() === element) {
    await exitFullscreen();
  } else {
    await enterFullscreen(element);
  }
}

export function isFullscreenFor(element: HTMLElement | null) {
  if (!element) return false;
  const current = getFullscreenElement();
  return current === element || Boolean(current && element.contains(current));
}

export function listenForFullscreenChange(handler: () => void) {
  document.addEventListener("fullscreenchange", handler);
  document.addEventListener("webkitfullscreenchange", handler);
  return () => {
    document.removeEventListener("fullscreenchange", handler);
    document.removeEventListener("webkitfullscreenchange", handler);
  };
}
