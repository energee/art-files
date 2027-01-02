import { Copy, FileQuestion, FolderOpen, History, Maximize2, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { cn, errMsg, shortDate } from "@/lib/utils";
import { inspectLibraryMaster, removeFromLibrary, type LibraryMasterInspection, type ResolvedMaster } from "@/masters";
import { duplicateLibraryMaster, locateLibraryFile, locateLibraryMaster, renameLibraryMaster } from "@/masterLibraryFiles";
import type { MasterAssets } from "@/model/files";
import type { Master } from "@/model/layers";
import { duplicateMasterHealthIds, inspectMasterHealth, type MasterHealthCategory, type MasterHealthReport } from "@/masterHealth";
import { chooseMasterHealthFiles, inspectKnownMasterHealth, inspectMasterHealthFiles } from "@/masterHealthFiles";
import type { LibraryEntry } from "@/components/MasterPicker";
import { MasterPreview } from "@/components/MasterPreview";
import { LibraryThumbnail } from "./LibraryThumbnail";
import { MasterHistory } from "./MasterHistory";
import { MasterUsageExplorer } from "./MasterUsageExplorer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MasterPreviewMode } from "./masterPreviewRender";
import { MasterRepairPanel } from "@/components/MasterRepairPanel";
import { beginMasterRepair, beginMasterRepairBytes, validateMasterRepair, type MasterRepair } from "@/masterRepair";
import { healthRepairSource } from "@/masterRepairSources";

interface MasterLibraryProps {
  open: boolean;
  library: Record<string, LibraryEntry>;
  current: Master;
  currentAssets: MasterAssets;
  currentPath?: string;
  currentHandle?: FileSystemFileHandle;
  dirty: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onChoose: (resolved: ResolvedMaster) => void;
  onSaved: (resolved: ResolvedMaster) => void;
}

type Preview = LibraryMasterInspection & { id: string };

function searchable(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

export function MasterLibrary(props: MasterLibraryProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const dimensions = useMemo(() => new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 3 }), [i18n.resolvedLanguage]);
  const nameId = useId();
  const artworkId = useId();
  const artworkRegion = useRef<HTMLDivElement>(null);
  const artworkButton = useRef<HTMLButtonElement>(null);
  const nameHelpId = useId();
  const [previewMode, setPreviewMode] = useState<MasterPreviewMode>("label");
  const [variant, setVariant] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [enlarged, setEnlarged] = useState(false);
  const [search, setSearch] = useState("");
  const currentId = props.current.id;
  const [selected, setSelected] = useState(currentId);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [revision, setRevision] = useState(0);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"details" | "history" | "usage">("details");
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [usageVisited, setUsageVisited] = useState(false);
  const viewRunning = useRef(false);
  const [viewBusy, setViewBusy] = useState(false);
  const focusHealth = useRef(false);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const previousView = useRef(view);
  const [repair, setRepair] = useState<MasterRepair | null>(null);
  const running = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removed, setRemoved] = useState<{ name: string; undo: () => Promise<void> } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const locating = useRef<string | null>(null);
  const healthInput = useRef<HTMLInputElement>(null);
  const healthSection = useRef<HTMLElement>(null);
  const repairWasOpen = useRef(false);
  const [health, setHealth] = useState<{
    selected: string; master: Master; assets: MasterAssets; reports: MasterHealthReport[]; files: boolean;
  } | null>(null);
  const healthLabels: Record<MasterHealthCategory, string> = {
    artwork: t("Missing artwork"), data: t("Master data and bindings"), fonts: t("Unavailable fonts"),
  };
  const healthReview = health?.selected === selected && health.master === props.current && health.assets === props.currentAssets ? health : null;
  const duplicates = duplicateMasterHealthIds(healthReview?.files ? healthReview.reports : []);

  useEffect(() => {
    if (view === "details" && focusHealth.current) {
      healthSection.current?.focus();
      focusHealth.current = false;
    } else if (previousView.current !== "details" && view === "details") {
      returnFocus.current?.focus();
    }
    previousView.current = view;
  }, [view]);

  useEffect(() => {
    setPreviewMode("label");
    setVariant("");
    setEnlarged(false);
  }, [selected]);

  useEffect(() => {
    if (enlarged) artworkRegion.current?.focus({ preventScroll: true });
  }, [enlarged]);

  useEffect(() => {
    if (healthReview) healthSection.current?.focus();
  }, [healthReview]);

  useEffect(() => {
    if (repairWasOpen.current && !repair) healthSection.current?.focus();
    repairWasOpen.current = !!repair;
  }, [repair]);

  useEffect(() => {
    if (!props.open) return;
    setSelected(currentId);
    setSearch("");
    setError("");
    setNotice("");
    setHealth(null);
    setRepair(null);
    setView("details");
    setHistoryId(null);
    setUsageVisited(false);
  }, [props.open, currentId]);

  const current = selected === props.current.id;
  const selectedEntry = props.library[selected];
  const selectedPath = current ? props.currentPath ?? selectedEntry?.path : selectedEntry?.path;
  const entryName = current ? props.current.name : selectedEntry?.name ?? selected;
  useEffect(() => { setName(entryName); }, [selected, entryName]);

  // Inspection cannot retire a missing row or trigger a permission prompt.
  useEffect(() => {
    if (!props.open || current) return;
    let cancelled = false;
    setPreview(null);
    void inspectLibraryMaster(selected).then((result) => {
      if (!cancelled) setPreview({ ...result, id: selected });
    }).catch((err: unknown) => {
      if (!cancelled) { setError(errMsg(err)); setPreview({ id: selected, resolved: null, source: "missing" }); }
    });
    return () => { cancelled = true; };
  }, [props.open, selected, selectedEntry?.path, selectedEntry?.name, current, revision]);

  const resolved = current ? { master: props.current, assets: props.currentAssets }
    : preview?.id === selected ? preview.resolved : null;
  const loading = !current && preview?.id !== selected;
  const previewVariant = resolved?.master.variants.find((item) => item.id === variant);
  const previewLabel = useMemo(() => previewVariant ? {
    formatVersion: 3 as const, masterId: selected, values: {}, enabledVariants: [previewVariant.id],
  } : undefined, [selected, previewVariant]);
  const embeddedImages = Object.entries(resolved?.assets.customImages ?? {});
  const embeddedFonts = Object.entries(resolved?.assets.fonts ?? {});
  const renameDirty = current && props.dirty;
  const builtInOnly = Boolean(selectedEntry?.builtIn && !selectedEntry.inLibrary && !selectedEntry.path);
  const entries: [string, LibraryEntry][] = Object.entries(props.library);
  if (!Object.hasOwn(props.library, props.current.id)) entries.push([props.current.id, { name: props.current.name }]);
  const terms = searchable(search).trim().split(/\s+/).filter(Boolean);
  const visible = entries.filter(([id, entry]) => {
    const text = searchable(`${id === currentId ? props.current.name : entry.name} ${entry.path ?? ""} ${id}`);
    return terms.every((term) => text.includes(term));
  });
  visible.sort(([a, ea], [b, eb]) => {
    if (a === props.current.id) return -1;
    if (b === props.current.id) return 1;
    return ea.name.localeCompare(eb.name) || a.localeCompare(b);
  });

  function openView(next: "history" | "usage", trigger: HTMLButtonElement) {
    returnFocus.current = trigger;
    if (next === "history") setHistoryId(selected);
    else setUsageVisited(true);
    setView(next);
  }

  function closeView() {
    viewRunning.current = false;
    setViewBusy(false);
    setView("details");
  }

  const changeViewBusy = useCallback((value: boolean) => {
    viewRunning.current = value;
    setViewBusy(value);
  }, []);

  function showHealthSection() {
    if (view === "details") healthSection.current?.focus();
    else {
      focusHealth.current = true;
      setView("details");
    }
  }

  function refresh() {
    setHealth(null);
    props.onRefresh();
    setRevision((value) => value + 1);
  }

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (err) { setError(errMsg(err)); }
    finally { running.current = false; setBusy(false); }
  }

  function showCopy(copy: ResolvedMaster) {
    closeView();
    setHistoryId(null);
    refresh();
    setSelected(copy.master.id);
    setNotice(t("Created independent master “{{name}}”.", { name: copy.master.name }));
  }

  async function readSelected(): Promise<ResolvedMaster> {
    if (current) return { master: props.current, assets: props.currentAssets };
    const result = await inspectLibraryMaster(selected);
    if (!result.resolved) throw new Error(t("This master is unavailable. Locate its .master file to continue."));
    return result.resolved;
  }

  function showHealth(reports: MasterHealthReport[], files: boolean) {
    setHealth({ selected, master: props.current, assets: props.currentAssets, reports, files });
  }

  async function checkHealth() {
    let report: MasterHealthReport;
    if (current) {
      const location = t("Live document: {{name}}", { name: props.current.name });
      report = await inspectMasterHealth(props.current, props.currentAssets,
        props.currentPath ? `${location} (${props.currentPath})` : location);
    } else if (preview?.source === "built-in" && resolved) {
      report = await inspectMasterHealth(resolved.master, resolved.assets, t("Built in"));
    } else {
      report = await inspectKnownMasterHealth(selected, selectedEntry?.path);
    }
    showHealth([report], false);
  }

  async function checkFiles() {
    const reports = await chooseMasterHealthFiles();
    if (reports === undefined) healthInput.current?.click();
    else if (reports) showHealth(reports, true);
  }

  async function stageRepairs(report: MasterHealthReport) {
    const read = healthRepairSource(report);
    if (read) setRepair(await beginMasterRepairBytes(await read(), report.location));
    else {
      const source = await readSelected();
      setRepair(await beginMasterRepair(source.master, source.assets, report.location));
    }
  }

  async function saveRepairs() {
    if (!repair) return;
    const source = await validateMasterRepair(repair);
    const duplicate = await duplicateLibraryMaster(source);
    if (!duplicate) return;
    setRepair(null);
    refresh();
    setSelected(duplicate.master.id);
    setNotice(t("Repaired copy saved. The original and current label are unchanged."));
  }

  async function locate() {
    const result = await locateLibraryMaster(selected);
    if (result === undefined) {
      locating.current = selected;
      input.current?.click();
    } else if (result) {
      refresh();
      setNotice(t("Master file located."));
    }
  }

  const titles = { details: t("Master Library"), history: t("Revision history"), usage: t("Master usage") };
  return (
    <Dialog open={props.open} onOpenChange={(open) => {
      if (open || running.current || viewRunning.current || repair) return;
      if (view !== "details") closeView();
      else props.onClose();
    }}>
      <DialogContent showCloseButton={!busy && !repair && view === "details"}
        className="flex h-[min(94dvh,64rem)] max-h-[calc(100dvh-1rem)] min-w-0 flex-col gap-3 sm:max-w-[min(96vw,90rem)]">
        <DialogHeader className="shrink-0 pr-7">
          <DialogTitle>{titles[view]}</DialogTitle>
          <DialogDescription className="hidden sm:[@media(min-height:30rem)]:block">{t("Find, preview and manage your masters. Removing a master leaves its file untouched.")}</DialogDescription>
        </DialogHeader>
        <div aria-label={t("Selected master")} role="region" className="flex min-w-0 shrink-0 flex-col gap-1 rounded-lg border bg-muted/30 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate font-medium" title={entryName}>{entryName}</h2>
            {current && <span className="shrink-0 text-xs text-muted-foreground">{t("Current")}</span>}
          </div>
          <details className="min-w-0 text-xs text-muted-foreground">
            <summary className="cursor-pointer truncate" title={selectedPath}>
              {selectedPath || (selectedEntry?.builtIn ? t("Built in") : t("No file"))}
            </summary>
            <div className="flex flex-col gap-1 pt-1">
              {selectedPath && <p className="wrap-anywhere">{selectedPath}</p>}
              <p className="wrap-anywhere">{t("Master ID: {{id}}", { id: selected })}</p>
            </div>
          </details>
          <p className="text-xs text-muted-foreground">{t("Browsing does not change the current label. File actions apply to the selected master.")}</p>
        </div>
        <nav aria-label={t("Master workspace sections")} className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" variant={view === "details" ? "secondary" : "outline"} aria-current={view === "details" ? "page" : undefined}
            disabled={busy || viewBusy || !!repair} onClick={(event) => { returnFocus.current = event.currentTarget; setView("details"); }}>{t("Master details")}</Button>
          <Button size="sm" variant={view === "history" ? "secondary" : "outline"} aria-current={view === "history" ? "page" : undefined}
            disabled={busy || viewBusy || !!repair} onClick={(event) => openView("history", event.currentTarget)}>
            <History data-icon="inline-start" />{t("Revision history")}
          </Button>
          <Button size="sm" variant="outline" disabled={busy || viewBusy || !!repair} onClick={showHealthSection}>{t("Master health")}</Button>
          <Button size="sm" variant={view === "usage" ? "secondary" : "outline"} aria-current={view === "usage" ? "page" : undefined}
            disabled={busy || viewBusy || !!repair} onClick={(event) => openView("usage", event.currentTarget)}>{t("Master usage…")}</Button>
        </nav>
        {/* On short screens the dialog must scroll as a whole. A fixed header
            and footer can otherwise leave less than one row for the results. */}
        <div className={cn("flex min-h-48 flex-1 flex-col gap-4 [@media(max-height:30rem)]:flex-none", repair || view !== "details" ? "overflow-hidden" : "overflow-y-auto")}>
        {historyId === selected && <MasterHistory key={`${selected}:${revision}`} id={selected} name={entryName} active={view === "history"}
          path={current ? props.currentPath : undefined} handle={current ? props.currentHandle : undefined}
          onClose={closeView} onBusyChange={changeViewBusy}
          onCopy={showCopy} onRestore={(saved) => {
            props.onSaved(saved);
            refresh();
            setNotice(t("Master restored. Review the update in open labels."));
          }} />}
        {usageVisited && <MasterUsageExplorer inline active={view === "usage"} library={props.library} selectedId={selected} disabled={busy}
          onClose={closeView} onBusyChange={changeViewBusy} />}
        <div hidden={!!repair || view !== "details"} className={cn("min-w-0 gap-4 md:grid-cols-[minmax(14rem,20rem)_minmax(0,1fr)] md:items-start", repair || view !== "details" ? "hidden" : "grid")}>
          <aside className="flex min-w-0 flex-col gap-2 md:sticky md:top-0">
            <InputGroup>
              <InputGroupInput ref={searchInput} aria-label={t("Search masters")} placeholder={t("Search by name, location or ID")}
                disabled={busy || !!repair} value={search} onChange={(event) => setSearch(event.target.value)} />
              <InputGroupAddon><Search aria-hidden /></InputGroupAddon>
              {search && <InputGroupAddon align="inline-end">
                <InputGroupButton disabled={busy || !!repair} onClick={() => { setSearch(""); searchInput.current?.focus(); }}>{t("Clear search")}</InputGroupButton>
              </InputGroupAddon>}
            </InputGroup>
            <p role="status" className="text-xs text-muted-foreground">{t("{{shown}} of {{total}} masters", { shown: visible.length, total: entries.length })}</p>
            {terms.length > 0 && !visible.some(([id]) => id === selected) && <div className="flex flex-col gap-1">
              <p className="text-xs text-muted-foreground">{t("The selected master is outside these search results.")}</p>
              <Button size="sm" variant="outline" disabled={busy || !!repair} onClick={() => { setSearch(""); searchInput.current?.focus(); }}>{t("Show selected master")}</Button>
            </div>}
          <div className="max-h-44 overflow-y-auto overscroll-contain rounded-lg border md:max-h-[60dvh]" role="group" aria-label={t("Masters")}
            onKeyDown={(event) => {
              if (!(event.target instanceof HTMLButtonElement)) return;
              let next: Element | null;
              switch (event.key) {
                case "ArrowDown": next = event.target.nextElementSibling; break;
                case "ArrowUp": next = event.target.previousElementSibling; break;
                case "Home": next = event.currentTarget.firstElementChild; break;
                case "End": next = event.currentTarget.lastElementChild; break;
                default: return;
              }
              event.preventDefault();
              if (next instanceof HTMLButtonElement) next.focus();
            }}>
            {visible.map(([id, entry]) => (
              <button key={id} type="button" disabled={busy || !!repair} aria-pressed={selected === id}
                className={cn("flex w-full items-center gap-2 border-b px-3 py-3 text-left last:border-b-0 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50", selected === id && "bg-accent")}
                onClick={() => { setSelected(id); setError(""); setNotice(""); }}>
                <LibraryThumbnail key={`${entry.path}:${entry.lastSeen}:${revision}`} id={id}
                  master={id === currentId ? props.current : undefined} assets={id === currentId ? props.currentAssets : undefined} />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate font-medium" title={id === currentId ? props.current.name : entry.name}>{id === currentId ? props.current.name : entry.name}</span>
                  <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                    <span className="truncate" title={entry.path}>{entry.path || (entry.builtIn ? t("Built in") : t("No file"))}</span>
                    {id === currentId && <span className="ml-auto shrink-0">{t("Current")}</span>}
                  </span>
                  {terms.some((term) => searchable(id).includes(term)) &&
                    <span className="truncate text-xs text-muted-foreground" title={id}>{t("Master ID: {{id}}", { id })}</span>}
                  {entry.lastSeen && <span className="text-xs text-muted-foreground">{t("Used {{date}}", { date: shortDate(entry.lastSeen) })}</span>}
                </span>
              </button>
            ))}
            {visible.length === 0 && <p className="p-4 text-sm text-muted-foreground" role="status">{t("No masters match your search.")}</p>}
          </div>
          </aside>
          <div className="flex min-w-0 flex-col gap-4">
          <section className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,19rem)] xl:items-start" aria-label={t("Master details")} aria-busy={loading || busy}>
            <div className={cn("flex min-w-0 flex-col gap-3", enlarged && "xl:col-span-2")}>
              {resolved && <div className="flex min-w-0 flex-col gap-1 rounded-lg border p-3">
                <h3 className="text-sm font-medium">{t("Shared master properties")}</h3>
                <p className="text-sm">{t("{{width}} × {{height}} in; {{bleed}} in bleed", {
                  width: dimensions.format(resolved.master.physical.labelWidthIn), height: dimensions.format(resolved.master.physical.labelHeightIn),
                  bleed: dimensions.format(resolved.master.physical.bleedIn),
                })}</p>
                <p className="text-xs text-muted-foreground">{t("Layers: {{layers}} · Variants: {{variants}}", {
                  layers: resolved.master.layers.length, variants: resolved.master.variants.length,
                })}</p>
                <p className="text-xs text-muted-foreground">{t("Size, layers and variants belong to the shared master. Values and label-only overrides stay with each label.")}</p>
              </div>}
              {resolved && resolved.master.variants.length > 0 && <Select value={previewVariant?.id ?? ""} onValueChange={(value) => setVariant(value ?? "")}>
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={t("Preview document")}>
                  <SelectValue>{previewVariant?.name ?? t("Base master")}</SelectValue>
                </SelectTrigger>
                <SelectContent align="start" alignItemWithTrigger={false}>
                  <SelectGroup>
                    <SelectItem value="">{t("Base master")}</SelectItem>
                    {resolved.master.variants.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                  </SelectGroup>
                </SelectContent>
              </Select>}
              <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-popover">
                <ToggleGroup variant="outline" size="sm" value={[previewMode]} aria-label={t("Artwork view")} disabled={!resolved}
                  onValueChange={(values) => {
                    const mode = values[0];
                    if (mode === "label" || mode === "mask" || mode === "rendered") setPreviewMode(mode);
                  }}>
                  <ToggleGroupItem value="label">{t("Label")}</ToggleGroupItem>
                  <ToggleGroupItem value="mask">{t("Mask")}</ToggleGroupItem>
                  <ToggleGroupItem value="rendered">{t("Rendered")}</ToggleGroupItem>
                </ToggleGroup>
                <Button ref={artworkButton} size="sm" variant="outline" disabled={!resolved} aria-expanded={enlarged} aria-controls={artworkId}
                  onClick={() => setEnlarged((value) => !value)}>
                  <Maximize2 data-icon="inline-start" />{enlarged ? t("Fit artwork") : t("Enlarge artwork")}
                </Button>
              </div>
              <div ref={artworkRegion} id={artworkId} tabIndex={enlarged ? 0 : undefined} role="region" aria-label={t("Preview of {{name}}", { name: entryName })}
                className="flex min-h-48 min-w-0 items-center overflow-x-auto rounded-lg border bg-muted/30 p-3 outline-offset-2"
                onKeyDown={(event) => {
                  if (event.key === "Escape" && enlarged) {
                    event.stopPropagation();
                    setEnlarged(false);
                    artworkButton.current?.focus();
                  }
                }}>
                {resolved ? <MasterPreview master={resolved.master} assets={resolved.assets} label={previewLabel} mode={previewMode} edge={enlarged ? 1600 : 1024}
                  alt={t("Preview of {{name}}", { name: resolved.master.name })}
                  className={enlarged ? "max-xl:min-w-[min(160vw,64rem)]" : "max-h-[52dvh]"} /> : (
                  <div className="mx-auto flex flex-col items-center gap-2 py-6 text-muted-foreground" role="status">
                    <FileQuestion className="size-8" aria-hidden />
                    <span>{loading ? t("Loading preview…") : t("Preview unavailable")}</span>
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">{t("Master artwork only. Label-specific edits are not included.")}</p>
              {resolved && <details className="min-w-0 rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">{t("Artwork and fonts")}</summary>
                <div className="mt-3 flex min-w-0 flex-col gap-3 text-xs">
                  <p className="text-muted-foreground">{t("Files embedded in this master, not the label. Bundled fonts are not embedded. Use Master health to check missing references and fonts.")}</p>
                  <ul className="flex min-w-0 flex-col gap-2">
                    {resolved.assets.texture && <li className="wrap-anywhere">{t("Texture")}: {resolved.assets.texture.name}</li>}
                    {resolved.assets.mask && <li className="wrap-anywhere">{t("Mask")}: {resolved.assets.mask.name}</li>}
                    {embeddedImages.map(([id, asset]) => <li key={id} className="flex min-w-0 flex-col gap-1">
                      <span className="wrap-anywhere">{asset.name}</span>
                      <span className="wrap-anywhere text-muted-foreground">{t("Image asset: {{id}}", { id })}</span>
                    </li>)}
                    {embeddedFonts.map(([id, font]) => <li key={id} className="flex min-w-0 flex-col gap-1">
                      <span className="wrap-anywhere">{t("Font")}: {font.family}</span>
                      <span className="wrap-anywhere text-muted-foreground">{font.faces.regular.name}, {font.faces.semibold.name}, {font.faces.bold.name}</span>
                    </li>)}
                  </ul>
                  {!resolved.assets.texture && !resolved.assets.mask && !embeddedImages.length && !embeddedFonts.length &&
                    <p className="text-muted-foreground">{t("No embedded artwork or imported fonts.")}</p>}
                </div>
              </details>}
            </div>
            <div className="flex min-w-0 flex-col gap-4 rounded-lg border p-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h3 className="text-sm font-medium">{t("File actions")}</h3>
              {selectedEntry?.lastSeen && <p className="text-xs text-muted-foreground">{t("Used {{date}}", { date: shortDate(selectedEntry.lastSeen) })}</p>}
              {!current && preview?.id === selected && preview.source === "cache" &&
                <p className="text-xs text-muted-foreground">{t("Showing a remembered copy. Locate the file to manage it in place.")}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || !!repair} onClick={() => void run(locate)}><FolderOpen data-icon="inline-start" />{t("Locate file…")}</Button>
              <Button size="sm" variant="outline" disabled={busy || !!repair || renameDirty || !resolved} onClick={() => void run(async () => {
                const duplicate = await duplicateLibraryMaster(await readSelected());
                if (duplicate) showCopy(duplicate);
              })}><Copy data-icon="inline-start" />{t("Duplicate…")}</Button>
              {selectedEntry?.inLibrary && <Button size="sm" variant="ghost" disabled={busy || !!repair}
                onClick={() => void run(async () => {
                  const undo = await removeFromLibrary(selected);
                  setRemoved({ name: entryName, undo });
                  refresh();
                  if (!current) setSelected(props.current.id);
                })}><Trash2 data-icon="inline-start" />{t("Remove from library")}</Button>}
            </div>
            <form className="flex flex-col gap-2" onSubmit={(event) => {
              event.preventDefault();
              if (busy || repair || renameDirty || builtInOnly || !name.trim() || name.trim() === entryName) return;
              void run(async () => {
                const saved = await renameLibraryMaster(selected, name);
                if (!saved) return;
                props.onSaved(saved);
                refresh();
                setNotice(t("Master display name saved. The file name is unchanged."));
              });
            }}>
              <label htmlFor={nameId} className="text-xs font-medium">{t("Master display name")}</label>
              <div className="flex flex-wrap gap-2">
                <Input id={nameId} value={name} aria-describedby={nameHelpId} className="min-w-32 flex-1" disabled={busy || !!repair || renameDirty || builtInOnly}
                  onChange={(event) => setName(event.target.value)} />
                <Button type="submit" size="sm" variant="outline" disabled={busy || !!repair || renameDirty || builtInOnly || !name.trim() || name.trim() === entryName}>{t("Save name")}</Button>
              </div>
              <p id={nameHelpId} className="text-xs text-muted-foreground">{renameDirty
                ? t("Save this master's unsaved changes before renaming or duplicating it. Use Save Master As to review new artwork dependencies.")
                : builtInOnly ? t("Duplicate the built-in master to create your own named file.")
                : t("Renaming changes the name inside the .master, not the file name. Choose its original file if asked.")}</p>
            </form>
            </div>
          </section>
        <section ref={healthSection} tabIndex={-1} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 outline-offset-2" aria-label={t("Master health")} aria-busy={busy}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t("Master health")}</h3>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || !!repair || loading} onClick={() => void run(checkHealth)}>{t("Check this master")}</Button>
              <Button size="sm" variant="outline" disabled={busy || !!repair} onClick={() => void run(checkFiles)}>{t("Check files…")}</Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("Read-only review of artwork, data, bindings and embedded fonts. Check files also compares IDs, including files that cannot be opened. Nothing is registered or rewritten.")}</p>
          {healthReview && !repair && <div className="flex min-w-0 flex-col gap-3 text-xs" role="status">
            {healthReview.reports.map((report, index) => <div key={index} className="flex min-w-0 flex-col gap-2">
              <p className="break-all font-medium">{report.location}</p>
              {(healthRepairSource(report) || (!healthReview.files && (current || preview?.source === "built-in"))) &&
                <Button size="sm" variant="outline" disabled={busy || !!repair} onClick={() => void run(() => stageRepairs(report))}>{t("Stage repairs…")}</Button>}
              {report.id && <p className="break-all text-muted-foreground">{t("Master ID: {{id}}", { id: report.id })}</p>}
              {(Object.keys(healthLabels) as MasterHealthCategory[]).map((category) => {
                const findings = report.findings.filter((finding) => finding.category === category);
                return <div key={category} className="flex flex-col gap-1">
                  <h4 className="font-medium">{healthLabels[category]}</h4>
                  {findings.length > 0 && <ul className="flex list-disc flex-col gap-1 pl-4">
                    {findings.map((finding, findingIndex) => <li key={findingIndex} className="break-words">{finding.detail}</li>)}
                  </ul>}
                  {!report.checked.includes(category) ? <p className="text-muted-foreground">{t("Not fully checked. Select a readable .master file and review the errors above.")}</p>
                    : findings.length === 0 && <p className="text-muted-foreground">{t("No findings in checked data.")}</p>}
                </div>;
              })}
            </div>)}
            <div className="flex flex-col gap-1">
              <h4 className="font-medium">{t("Duplicate master IDs")}</h4>
              {duplicates.map((duplicate) => <div key={duplicate.id} className="flex flex-col gap-1">
                <p className="break-all">{t("Master ID {{id}} occurs in distinct selected files:", { id: duplicate.id })}</p>
                <ul className="list-disc pl-4">{duplicate.locations.map((location, index) => <li className="break-all" key={index}>{location}</li>)}</ul>
                <p>{t("For independent designs, open the intended original and use Duplicate to create a new master ID.")}</p>
              </div>)}
              {duplicates.length === 0 && <p className="text-muted-foreground">{healthReview.files && healthReview.reports.length > 1 && healthReview.reports.every((report) => report.id)
                ? t("No duplicate IDs among these selected files.")
                : t("Duplicate scope not checked. Select at least two original files together with Check files.")}</p>}
              <p className="text-muted-foreground">{t("Only the selected files are compared. The library index remembers one location per ID and cannot prove uniqueness. No folders are scanned.")}</p>
            </div>
          </div>}
        </section>
          </div>
        </div>
        {repair && <MasterRepairPanel repair={repair} busy={busy} onChange={setRepair} onRun={run} onSave={saveRepairs} onDiscard={() => setRepair(null)} />}
        </div>
        <DialogFooter hidden={view !== "details"} className={cn("flex-row flex-wrap items-center justify-end", view !== "details" && "hidden")}>
        {error && <Alert variant="destructive" className="max-h-24 overflow-y-auto"><AlertDescription>{error}</AlertDescription></Alert>}
        {notice && <p role="status" className="w-full text-sm text-muted-foreground">{notice}</p>}
        {removed && <div role="status" className="flex w-full flex-wrap items-center gap-2 text-sm">
          <span>{t("Removed “{{name}}” from the library. The file stays where it is.", { name: removed.name })}</span>
          <Button size="sm" variant="outline" disabled={busy || !!repair} onClick={() => void run(async () => {
            await removed.undo(); setRemoved(null); refresh();
          })}>{t("Undo")}</Button>
        </div>}
          {!repair && <p className="mr-auto min-w-0 flex-1 truncate text-xs text-muted-foreground" title={entryName}>{entryName}</p>}
          <Button variant="ghost" disabled={busy || !!repair} onClick={props.onClose}>{t("Close")}</Button>
          <Button disabled={busy || !!repair || current || !resolved} onClick={() => void run(async () => {
            await props.onChoose(await readSelected());
          })}>{busy ? t("Working…") : t("Use this master")}</Button>
        </DialogFooter>
        <input ref={healthInput} type="file" className="hidden" accept=".master" multiple aria-label={t("Check master files")}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length) void run(async () => { showHealth(await inspectMasterHealthFiles(files), true); });
          }} />
        <input ref={input} type="file" className="hidden" accept=".master" aria-label={t("Locate master file")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            const id = locating.current;
            event.currentTarget.value = "";
            locating.current = null;
            if (!file || !id) return;
            void run(async () => { await locateLibraryFile(id, file); refresh(); setNotice(t("Master file located.")); });
          }} />
      </DialogContent>
    </Dialog>
  );
}
