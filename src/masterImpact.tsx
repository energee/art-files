import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { strFromU8 } from "fflate";
import type { LabelFile } from "@/model/layers";
import { parseLabel, type MasterAssets } from "@/model/files";
import { assetManifest, inspectLabelArchive, sameAssetManifest, type AssetManifest } from "@/model/masterAssetManifest";
import type { KnownLabel } from "@/model/masterImpact";
import { deepEqual } from "@/model/merge";
import { readNativeFile } from "@/files";
import { recentLabels, recentTitles } from "@/recent";

type LiveLabel = {
  title: string;
  filePath: string | null;
  saved?: boolean;
  label: LabelFile;
  /** Label-owned bytes only, excluding inherited template assets. */
  assets?: MasterAssets;
  getAssets?: () => MasterAssets;
};
type Registry = Map<string, () => KnownLabel>;
const KnownLabelsContext = createContext<Registry | null>(null);

export function KnownLabelsProvider({ children }: { children: ReactNode }) {
  const [registry] = useState<Registry>(() => new Map());
  return <KnownLabelsContext.Provider value={registry}>{children}</KnownLabelsContext.Provider>;
}

/** One stable registration per editor. Keystrokes only advance a ref, never
 * shell state or hidden editors. The review samples the refs when it opens. */
export function useMasterImpact(source: LiveLabel): (masterId: string) => boolean {
  const registry = useContext(KnownLabelsContext);
  const key = useId();
  const live = useRef(source);
  live.current = source;
  useEffect(() => {
    if (!registry) return;
    registry.set(key, () => ({ ...live.current, key, source: "open" }));
    return () => { registry.delete(key); };
  }, [registry, key]);
  return (masterId) => {
    for (const [id, get] of registry ?? []) {
      const entry = get();
      if (entry.label.masterId === masterId && (id !== key || entry.filePath || entry.saved)) return true;
    }
    // Browser recent entries are paths, not readable handles. Never ask for
    // permission or imply that those files were inspected.
    return isTauri() && (live.current.filePath !== null || recentLabels().length > 0);
  };
}

export function useKnownLabels(): () => KnownLabel[] {
  const registry = useContext(KnownLabelsContext);
  return useCallback(() => Array.from(registry?.values() ?? [], (get) => get()), [registry]);
}

/** Read only already-known paths using the existing native read scope. No
 * picker, directory listing, master-hint traversal or permission request.
 * Read saved files even when open: their on-disk overrides can differ. */
export async function readKnownRecentLabels(open: readonly KnownLabel[]): Promise<{ labels: KnownLabel[]; unavailable: number }> {
  const paths = [...new Set([...recentLabels(), ...open.flatMap((entry) => entry.filePath ? [entry.filePath] : [])])];
  if (!isTauri()) return { labels: [], unavailable: paths.length };
  const labels: KnownLabel[] = [];
  const signatures = new WeakMap<Uint8Array, string>();
  const liveManifests = new Map<KnownLabel, AssetManifest>();
  let unavailable = 0;
  const titles = recentTitles(paths);
  for (const [index, path] of paths.entries()) {
    try {
      const archive = inspectLabelArchive(await readNativeFile(path));
      if (!archive.label) { unavailable++; continue; }
      const label = parseLabel(JSON.parse(strFromU8(archive.label)));
      // Legacy labels require their master for conversion. Don't open other
      // masters or load assets just to enlarge the impact estimate.
      if (!("masterId" in label)) { unavailable++; continue; }
      if (open.some((entry) => {
        if (entry.filePath !== path || !deepEqual(entry.label, label)) return false;
        let manifest = liveManifests.get(entry);
        if (!manifest) {
          manifest = entry.assetManifest ?? assetManifest(entry.assets ?? entry.getAssets?.() ?? {}, signatures);
          liveManifests.set(entry, manifest);
        }
        return sameAssetManifest(manifest, archive.manifest);
      })) continue;
      labels.push({
        key: `recent:${path}`, title: titles[index], filePath: path,
        label, source: "recent", assetManifest: archive.manifest,
      });
    } catch {
      // Missing, inaccessible, corrupt and unsupported files all mean unknown
      // impact. Count that uncertainty without exposing unrelated paths.
      unavailable++;
    }
  }
  return { labels, unavailable };
}
