import { CanScene, preloadCanAssets } from "@/three/canScene";
import type { LabelTextures } from "@/three/labelTextures";
import { withGeometry, type Geometry } from "@/layout";

/** Capture the editor's actual flat foil scene, not an RGB approximation of
 * its mask. Only the detached raster survives; every capture releases its GL
 * context, texture uploads and offscreen host, including on cancellation. */
export function renderMasterScene(textures: LabelTextures, geometry: Geometry, signal: AbortSignal): Promise<HTMLCanvasElement> {
  signal.throwIfAborted();
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.inert = true;
  const width = Math.min(800, textures.art.width);
  Object.assign(host.style, {
    position: "fixed", left: "-100000px", top: "0", opacity: "0", pointerEvents: "none",
    width: `${width}px`, height: `${Math.max(1, Math.round(width * textures.art.height / textures.art.width))}px`,
  });
  let scene: CanScene | undefined;
  const result = document.createElement("canvas");
  result.width = textures.art.width;
  result.height = textures.art.height;
  let cancel: () => void;
  let contextLost: () => void;
  // Keep the app's ES2022 runtime target; withResolvers requires ES2024.
  return new Promise<HTMLCanvasElement>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    contextLost = () => reject(new Error("The rendered preview lost its graphics context"));
    signal.addEventListener("abort", cancel, { once: true });
    // Fail before creating a scene if its real studio lighting cannot load.
    void preloadCanAssets("flat").then(() => {
      signal.throwIfAborted();
      document.body.append(host);
      withGeometry(geometry, () => {
        scene = new CanScene(host, "flat");
        host.querySelector("canvas")!.addEventListener("webglcontextlost", contextLost);
        scene.onDraw = () => {
          try {
            signal.throwIfAborted();
            const canvas = host.querySelector("canvas");
            const context = result.getContext("2d");
            if (!canvas || !context) throw new Error("Could not capture the rendered preview");
            // onDraw runs immediately after WebGL draws, before its default
            // drawing buffer is cleared by the browser's next composite.
            context.drawImage(canvas, 0, 0, result.width, result.height);
            resolve(result);
          } catch (error) { reject(error); }
        };
        scene.applyTextures(textures);
      });
    }).catch(reject);
  }).catch((error: unknown) => {
    result.width = result.height = 0;
    throw error;
  }).finally(() => {
    signal.removeEventListener("abort", cancel);
    host.querySelector("canvas")?.removeEventListener("webglcontextlost", contextLost);
    scene?.dispose();
    host.remove();
  });
}
