// DesktopUpdater.tsx — checks signed Tauri releases, installs one in place
// with progress in the header, and relaunches when the operator chooses
// (Windows' installer closes the app itself, so it relaunches during install).
// The header shows only what can be acted on or is under way:
// an available update, the download, a restart to finish, a failed install.
// "Up to date" answers a manual check in the update bar (a non-modal dialog
// laid out as a bar under the tabs) and nowhere else.
// Before anything closes the app it runs the shell's beforeRestart — the
// same walk through unsaved tabs and wait for running exports a quit gets —
// and stops if that is cancelled or an export fails.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { createPortal } from "react-dom";
import { Download, RotateCw } from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { errMsg, shortDate } from "@/lib/utils";

export const AUTO_CHECK_DELAY_MS = 2_000;
// ponytail: quiet re-checks are focus-driven, not a timer — zero network while idle;
// add a daily interval only if a never-blurred window turns out to miss releases.
export const RECHECK_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
// The updater plugin applies this as a whole-request timeout, not an idle one:
// the entire installer must arrive within it, and a timed-out download starts
// over. 15 minutes lets a ~0.1 Mbps link finish where 2 minutes failed below
// ~0.8 Mbps. check() keeps its own short timeout.
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

type CheckResult =
  | { kind: "available"; update: Update }
  | { kind: "current" }
  | { kind: "disabled" }
  | { kind: "error"; message: string };

type Status =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; version: string; currentVersion: string; body?: string; date?: string }
  | { kind: "current" }
  | { kind: "disabled" }
  | { kind: "downloading"; version: string; downloaded: number; total?: number }
  /** Installed on disk; the running process is still the old version until relaunch. */
  | { kind: "installed"; version: string }
  /** `installed` = a failed restart: the update is still on disk, so
   *  dismissing the error returns to the installed state, not idle.
   *  `install` = a failed install, which stays in the header with a
   *  retry; a failed check just closes back to idle. */
  | { kind: "error"; message: string; installed?: string; install?: true };

async function checkForUpdate(): Promise<CheckResult> {
  try {
    // Local builds deliberately omit the release key. Avoid invoking a
    // half-configured updater while keeping its UI testable in `tauri dev`.
    if (!await invoke<boolean>("updater_enabled")) return { kind: "disabled" };
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 15_000, headers: { "Cache-Control": "no-cache" } });
    return update ? { kind: "available", update } : { kind: "current" };
  } catch (error) {
    return { kind: "error", message: errMsg(error) };
  }
}

// Release bodies arrive as markdown-ish text from the release feed (the
// CHANGELOG section, whose bullets wrap at 80 columns). Classify each line so
// the dialog can style headings and bullets without a markdown dependency;
// an indented line after a bullet is that bullet's continuation.
// Inline **bold** becomes React <strong> nodes; HTML remains plain text.
const HEADING_RE = /^#{1,6}\s+(.*)/;
const BULLET_RE = /^[-*]\s+(.*)/;

export function releaseNoteLines(body: string) {
  const out: { kind: "heading" | "bullet" | "text"; text: string }[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = HEADING_RE.exec(line);
    const bullet = BULLET_RE.exec(line);
    const last = out.at(-1);
    if (heading) out.push({ kind: "heading", text: heading[1] });
    else if (bullet) out.push({ kind: "bullet", text: bullet[1] });
    else if (last?.kind === "bullet" && /^\s/.test(raw)) last.text += ` ${line}`;
    else out.push({ kind: "text", text: line });
  }
  return out;
}

const NOTE_CLASS = {
  heading: "pt-1.5 font-semibold first:pt-0",
  bullet: "relative pl-3 text-muted-foreground before:absolute before:left-0 before:content-['•']",
  text: "text-muted-foreground",
} as const;

/** Whole-number percent of the download in flight; undefined until the
 *  release's size is known. */
function downloadPct(downloaded: number, total?: number) {
  return total ? Math.min(100, Math.round(downloaded / total * 100)) : undefined;
}

function releaseUpdate(update: Update) {
  void update.close().catch((error) => {
    console.error(`Could not release the updater resource: ${errMsg(error)}`);
  });
}

// Windows hands the download to the NSIS installer, which closes Captiva
// itself, so "install now, restart later" only exists on macOS and Linux.
const INSTALL_EXITS_APP = /Windows/.test(navigator.userAgent);

export function DesktopUpdater(props: {
  /** Walks the unsaved tabs the way a quit does (TabsShell's sweep);
   *  resolves false when the operator cancels, which stops the restart.
   *  Omitted: nothing to walk. */
  beforeRestart?: () => Promise<boolean>;
  checkRequest: number;
  statusHost?: HTMLElement | null;
  /** Where the update bar sits: the tab strip's slot. */
  barHost?: HTMLElement | null;
  /** Fires with the version once an update is installed and awaiting a relaunch. */
  onInstalled?: () => void;
}) {
  const { t } = useTranslation();
  const desktop = isTauri();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const updateRef = useRef<Update | null>(null);
  /** The update whose installer is already downloaded (Windows), so a retry
   *  after a cancelled unsaved-tabs walk installs it instead of downloading
   *  again. */
  const downloadedRef = useRef<Update | null>(null);
  const checkRef = useRef<Promise<CheckResult> | null>(null);
  const lastQuietCheckRef = useRef(0);
  const mountedRef = useRef(true);
  const lastRequestRef = useRef(props.checkRequest);

  const dropUpdate = useCallback(() => {
    const update = updateRef.current;
    updateRef.current = null;
    if (update) releaseUpdate(update);
  }, []);

  const performCheck = useCallback(() => {
    if (checkRef.current) return checkRef.current;
    const operation = checkForUpdate();
    checkRef.current = operation;
    void operation.finally(() => {
      if (checkRef.current === operation) checkRef.current = null;
    });
    return operation;
  }, []);

  const present = useCallback((result: CheckResult, manual: boolean) => {
    if (!mountedRef.current) {
      if (result.kind === "available") releaseUpdate(result.update);
      return;
    }
    if (manual) setOpen(true);
    if (result.kind === "available") {
      if (updateRef.current && updateRef.current !== result.update) dropUpdate();
      updateRef.current = result.update;
      setStatus({
        kind: "available",
        version: result.update.version,
        currentVersion: result.update.currentVersion,
        body: result.update.body,
        date: result.update.date,
      });
    } else if (manual) {
      setStatus(result);
    } else if (result.kind === "error") {
      // Being offline at launch must not block label work. A manual check
      // shows this same error in the dialog instead.
      console.error(`Automatic update check failed: ${result.message}`);
    }
  }, [dropUpdate]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dropUpdate();
    };
  }, [dropUpdate]);

  // Quiet checks: once shortly after launch (off the first-paint path) and again on
  // window focus, throttled, so a long-running app still notices a release. Skipped
  // while a fetched update is held (awaiting Install, a retry, or Restart).
  useEffect(() => {
    if (!desktop) return;
    const quietCheck = () => {
      if (updateRef.current || Date.now() - lastQuietCheckRef.current < RECHECK_MIN_INTERVAL_MS) return;
      lastQuietCheckRef.current = Date.now();
      void performCheck().then((result) => present(result, false));
    };
    const timer = window.setTimeout(quietCheck, AUTO_CHECK_DELAY_MS);
    window.addEventListener("focus", quietCheck);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", quietCheck);
    };
  }, [desktop, performCheck, present]);

  // macOS Captiva menu → Check for Updates… requests a visible result even
  // when the current version is already latest or this is a local build.
  // Once an update is installed the same item reads "Restart to Update" and
  // opens the restart confirmation instead (updateRef stays set until then).
  useEffect(() => {
    if (!desktop || props.checkRequest === lastRequestRef.current) return;
    lastRequestRef.current = props.checkRequest;
    setOpen(true);
    if (updateRef.current) return;
    setStatus({ kind: "checking" });
    void performCheck().then((result) => present(result, true));
  }, [desktop, performCheck, present, props.checkRequest]);

  const dismiss = () => {
    setOpen(false);
    if (status.kind === "error" && status.installed) setStatus({ kind: "installed", version: status.installed });
    else if (status.kind === "error" ? !status.install : !["available", "installed", "downloading"].includes(status.kind)) {
      setStatus({ kind: "idle" });
    }
  };

  /** Retry the held installer unless its download link has expired. */
  const install = async () => {
    const update = updateRef.current;
    if (!update || status.kind === "downloading") return;
    let downloaded = 0;
    let total: number | undefined;
    let shownPct = -1;
    const showProgress = (event: DownloadEvent) => {
      if (event.event === "Started") total = event.data.contentLength;
      if (event.event === "Progress") downloaded += event.data.chunkLength;
      if (event.event === "Finished" && total !== undefined) downloaded = total;
      // Chunk events arrive many times a second; re-render only when the
      // percentage actually changes.
      const pct = downloadPct(downloaded, total) ?? -1;
      if (event.event === "Progress" && pct === shownPct) return;
      shownPct = pct;
      setStatus({ kind: "downloading", version: update.version, downloaded, total });
    };
    setStatus({ kind: "downloading", version: update.version, downloaded: 0 });
    setOpen(false); // progress moves to the header
    try {
      if (INSTALL_EXITS_APP) {
        if (downloadedRef.current !== update) {
          await update.download(showProgress, { timeout: DOWNLOAD_TIMEOUT_MS });
          downloadedRef.current = update;
        }
        // The installer closes Captiva. Editing stays available during
        // the download, so the unsaved tabs are walked only now; a cancel
        // leaves the downloaded update available from the header.
        if (!await (props.beforeRestart?.() ?? true)) {
          setStatus({ kind: "available", version: update.version, currentVersion: update.currentVersion, body: update.body });
          return;
        }
        await update.install();
      } else {
        await update.downloadAndInstall(showProgress, { timeout: DOWNLOAD_TIMEOUT_MS });
      }
      if (INSTALL_EXITS_APP) { await invoke("relaunch_app"); return; }
      setStatus({ kind: "installed", version: update.version });
      props.onInstalled?.();
    } catch (error) {
      const message = errMsg(error);
      // Tauri reports HTTP failures as text. Release a missing download so
      // both Try again and Check for Updates fetch a new signed offer.
      const expired = /Download request failed with status:\s*(404|410)\b/i.test(message);
      if (expired) dropUpdate();
      setStatus({
        kind: "error", install: true,
        message: expired ? t("This download has expired. Try again to check for a new link.")
          : t("Could not install the update: {{error}}", { error: message }),
      });
      setOpen(true);
    }
  };

  /** Restart Now: walk the unsaved tabs (the dialog steps aside for it),
   *  then relaunch. A cancelled walk leaves "Restart to finish" in the
   *  header; a failed relaunch reopens the dialog with the error. */
  const restart = async (version: string) => {
    setOpen(false);
    if (!await (props.beforeRestart?.() ?? true)) return;
    try {
      await invoke("relaunch_app");
    } catch (error) {
      setStatus({ kind: "error", message: t("Could not restart: {{error}}", { error: errMsg(error) }), installed: version });
      setOpen(true);
    }
  };

  const pct = status.kind === "downloading" ? downloadPct(status.downloaded, status.total) : undefined;
  // One header action follows the update through installation and restart.
  const barAction = status.kind === "available" ? { Icon: Download, label: t("Update available"), version: status.version }
    : status.kind === "installed" ? { Icon: RotateCw, label: t("Restart to finish"), version: status.version }
    : status.kind === "error" ? { Icon: Download, label: t("Update failed. Try again"), version: undefined }
    : null;
  const releasedOn = status.kind === "available" && status.date
    ? ` · ${t("Released {{date}}", { date: shortDate(status.date) })}`
    : "";
  const busy = status.kind === "checking";

  return (
    <>
      {desktop && props.statusHost && barAction && createPortal(
        <span role="status">
          <Button
            variant={status.kind === "error" ? "destructive" : "default"} size="xs"
            onClick={() => setOpen(true)}>
            <barAction.Icon data-icon="inline-start" aria-hidden="true" />
            {barAction.label}{barAction.version && ` · ${barAction.version}`}
          </Button>
        </span>, props.statusHost,
      )}
      {desktop && props.statusHost && status.kind === "downloading" && createPortal(
        <span role="status" aria-live="polite" className="inline-flex items-center gap-2 px-2 text-xs text-muted-foreground">
          <span className="size-3 animate-spin rounded-full border border-muted-foreground/40 border-t-foreground" aria-hidden />
          {pct === 100 ? t("Finishing…") : t("Installing {{version}}", { version: `${status.version}${pct === undefined ? "…" : ` · ${pct}%`}` })}
        </span>,
        props.statusHost,
      )}
    {/* A plain bar under the tabs, not a modal: the label stays usable. */}
    <Dialog modal={false} disablePointerDismissal open={open}
      onOpenChange={(open) => { if (!open && !busy) dismiss(); }}>
      <DialogContent bar="plain" container={props.barHost} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {status.kind === "available" && t("Update available")}
            {status.kind === "installed" && t("Restart to finish updating")}
            {status.kind === "downloading" && t("Installing Captiva {{version}}", { version: status.version })}
            {status.kind === "checking" && t("Checking for updates")}
            {status.kind === "current" && t("Captiva is up to date")}
            {status.kind === "disabled" && t("Updates are not configured")}
            {status.kind === "error" && t("Update failed")}
          </DialogTitle>
          <DialogDescription className={status.kind === "error" ? "text-destructive-text" : undefined}>
            {status.kind === "available" && t("{{currentVersion}} → {{version}}{{releasedOn}}", { currentVersion: status.currentVersion, version: status.version, releasedOn })}
            {status.kind === "installed" && t("Captiva {{version}} is ready. Restart when you're ready to use it.", { version: status.version })}
            {status.kind === "downloading" && t("Downloading your update. Progress appears at the top right.")}
            {status.kind === "checking" && (
              <span className="flex items-center gap-2">
                <span className="size-3 animate-spin rounded-full border border-muted-foreground/40 border-t-foreground" aria-hidden />
                {t("Checking for a new version…")}
              </span>
            )}
            {status.kind === "current" && t("You're all set. This is the latest version.")}
            {status.kind === "disabled" && t("This build can't check for updates. Install an official release to get them.")}
            {status.kind === "error" && status.message}
          </DialogDescription>
        </DialogHeader>

        {status.kind === "available" && status.body && (
          <div className="order-last w-full space-y-1.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{t("What's new")}</p>
            <div className="max-h-24 space-y-1.5 overflow-y-auto rounded-md bg-muted p-3 text-xs">
              {releaseNoteLines(status.body).map((line, i) => (
                <p key={i} className={NOTE_CLASS[line.kind]}>
                  {line.text.split(/(\*\*[^*]+\*\*)/g).map((part, j) =>
                    j % 2 === 1
                      ? <strong key={j}>{part.slice(2, -2)}</strong> : part)}
                </p>
              ))}
            </div>
          </div>
        )}

        {status.kind === "available" && (
          <DialogFooter>
            <Button variant="outline" onClick={dismiss}>{t("Later")}</Button>
            <Button onClick={() => void install()}>{t(INSTALL_EXITS_APP ? "Install and Restart" : "Install")}</Button>
          </DialogFooter>
        )}
        {status.kind === "installed" && (
          <DialogFooter>
            <Button variant="outline" onClick={dismiss}>{t("Later")}</Button>
            <Button onClick={() => void restart(status.version)}>{t("Restart Now")}</Button>
          </DialogFooter>
        )}
        {(status.kind === "current" || status.kind === "disabled" || status.kind === "error" || status.kind === "downloading") && (
          <DialogFooter>
            <Button onClick={dismiss}>{t("Close")}</Button>
            {status.kind === "error" && !status.installed && <Button onClick={() => {
              if (status.install && updateRef.current) { void install(); return; }
              setStatus({ kind: "checking" });
              void performCheck().then((result) => present(result, true));
            }}>{t("Try again")}</Button>}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
