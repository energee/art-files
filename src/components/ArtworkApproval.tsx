import { useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalInput, ApprovalSettings } from "@/artworkApproval";
import { buildProofOutput } from "@/artworkComparison";
import type { useExport } from "@/useExport";
import { saveBytes } from "@/assets/io";
import { ArtworkComparison } from "@/components/ArtworkComparison";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { exportBegan, exportEnded } from "@/exportsRunning";
import { saveThrough } from "@/files";
import { useCachedT } from "@/i18n";
import { errMsg } from "@/lib/utils";
import type { BarcodeLayer, LabelFile, PrintApproval, QrLayer } from "@/model/layers";
import { notify } from "@/notify";
import type { PlanAssets } from "@/plan";
import type { RenderSettings } from "@/settings";

interface Inputs extends ApprovalInput {
  active: boolean;
  approval?: PrintApproval;
  render: RenderSettings;
  guides: PlanAssets["guides"];
  editLabel: (edit: (label: LabelFile) => LabelFile) => boolean;
  exportBase: string;
  title: string;
}

type JobFactory = ReturnType<typeof useExport>["createBatchJob"];

export function useArtworkApproval(props: Inputs) {
  const t = useCachedT();
  const { active, approval, render, drawLayers, family, texture, mask, liveImages, guides, planAssets } = props;
  const [opened, setOpened] = useState(false);
  const [phase, setPhase] = useState<"checking" | "writing" | null>(null);
  const saving = phase !== null;
  const [saveError, setSaveError] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (saveError) alert.current?.focus(); }, [saveError]);
  const codes = useMemo(() => opened ? drawLayers.filter((layer): layer is BarcodeLayer | QrLayer =>
    layer.enabled && (layer.kind === "barcode" || layer.kind === "qr") && !!layer.value) : [], [opened, drawLayers]);
  const [comparing, setComparing] = useState(false);
  const running = useRef<AbortController | null>(null);
  // planAssets closes over exactly these source inputs. An unrelated repaint
  // must neither cancel a save nor start a new comparison.
  const input = useMemo(() => ({ drawLayers, family, texture, mask, liveImages, planAssets }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawLayers, family, texture, mask, liveImages, guides]);
  const warning = useMemo(() => async (pair = render.twoFilePdfExport, settings: ApprovalSettings = render) => {
    if (!approval) return null;
    try {
      const { printSignature, approvalDifference } = await import("@/artworkApproval");
      return approvalDifference(approval, await printSignature(input, settings, pair));
    } catch (error) {
      return t("Approval could not be verified: {{error}}", { error: errMsg(error) });
    }
  }, [approval, input, render, t]);
  const [check, setCheck] = useState<{ source: typeof warning; message: string | null }>();
  const [review, setReview] = useState<{ source: typeof warning; issues: string[] }>();
  const issues = review?.source === warning ? review.issues : undefined;
  useEffect(() => {
    if (!active) setOpened(false);
    if (!active || !approval) return;
    let disposed = false;
    const timer = setTimeout(async () => {
      const message = await warning();
      if (!disposed) setCheck({ source: warning, message });
    }, 200);
    return () => { disposed = true; clearTimeout(timer); };
  }, [active, approval, warning]);
  useEffect(() => () => { running.current?.abort(); }, [active, warning]);

  const open = () => { setReview(undefined); setSaveError(""); setOpened(true); };
  const message = check?.source === warning ? check.message : undefined;
  const state = message === undefined ? t("Checking approval…") : message ?? t("Matches approved artwork");
  function status({ dirty, exportBusy, onSave, onReview }: {
    dirty: boolean; exportBusy: boolean; onSave: () => void; onReview: () => void;
  }) {
    return <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted px-3 py-1 text-xs">
      <span role="status" className={message ? "flex-auto wrap-anywhere text-destructive-text" : "flex-auto"}>{state}</span>
      <Button variant="outline" size="sm" disabled={exportBusy} onClick={onReview}>{t("Artwork approval…")}</Button>
      {dirty && message === null && <Button size="sm" onClick={onSave}>{t("Save Label")}</Button>}
    </div>;
  }

  async function save(createJob: JobFactory) {
    if (running.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setSaveError("");
    setPhase("checking");
    exportBegan();
    let failed = false;
    let job: ReturnType<JobFactory> | undefined;
    try {
      const pair = render.twoFilePdfExport;
      job = createJob({ pair, approving: true });
      const findings = await job.inspect();
      if (signal.aborted) return;
      if (findings.length && (!issues || findings.length !== issues.length || findings.some((item, i) => item !== issues[i]))) {
        setReview({ source: warning, issues: findings });
        return;
      }
      const { printSignature, proofArchive } = await import("@/artworkApproval");
      const output = await job.planned();
      const signature = await printSignature({ ...input, output }, render, pair);
      signal.throwIfAborted();
      const proof = await buildProofOutput(job, pair, signal);
      const verified = codes.length
        ? await (await import("@/verifyProofCodes")).verifyProofCodes(proof.art, codes, output.items, output.bleedIn, signal)
        : [];
      const record = { ...signature, approvedAt: Date.now() };
      const bytes = await proofArchive(proof, record, {
        title: props.title, profileName: render.printerProfile?.name, recommendations: findings, verified,
      }, signal);
      signal.throwIfAborted();
      setPhase("writing");
      const description = t("Approved print proof");
      const result = await saveThrough(bytes, {
        name: `${props.exportBase}-approved-${record.approvedAt}.zip`, type: "application/zip",
        filter: { name: description, extensions: ["zip"] },
        types: [{ description, accept: { "application/zip": [".zip"] } }],
        beforeWrite: async () => !signal.aborted,
      }, saveBytes);
      if (!result || signal.aborted) return;
      if (props.editLabel(label => ({ ...label, approval: record }))) {
        setOpened(false);
        notify.success(t("Proof exported. Save the label to keep its approval."));
      }
    } catch (error) {
      if (!signal.aborted) {
        failed = true;
        setSaveError(errMsg(error));
      }
    } finally {
      job?.release();
      exportEnded(failed);
      running.current = null;
      setPhase(null);
    }
  }

  function dialog(createJob: JobFactory, blocked: string) {
    if (!active || !opened) return null;
    const progress = phase === "checking" ? t("Checking PDF…") : saving ? t("Saving…") : "";
    const cancel = () => {
      if (phase === "writing") return;
      running.current?.abort();
      setOpened(false);
    };
    return <Dialog open onOpenChange={next => { if (!next) cancel(); }}>
      <DialogContent showCloseButton={!saving} className={approval ? "grid-cols-1 sm:max-w-5xl" : "grid-cols-1 sm:max-w-lg"}>
        <DialogHeader>
          <DialogTitle>{t("Artwork approval")}</DialogTitle>
          <DialogDescription>{t("Send the proof ZIP with the PDFs and print specifications to your printer. Save this label to keep its approval.")}</DialogDescription>
        </DialogHeader>
        {approval && <div className="flex flex-col gap-1 text-sm">
          <p>{t("Approved {{date}}", { date: new Date(approval.approvedAt).toLocaleString() })}</p>
          <p role="status" className={message ? "text-destructive-text" : undefined}>{state}</p>
        </div>}
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border p-3 wrap-anywhere [&_dt]:text-muted-foreground">
          <dt>{t("Label")}</dt>
          <dd className="font-medium">{props.title}</dd>
          <dt>{t("Output")}</dt>
          <dd>{render.twoFilePdfExport ? t("Art and mask PDFs") : t("PDF with White Ink")}</dd>
          <dt>{t("Color")}</dt>
          <dd>{render.cmykPdf ? `CMYK${render.printerProfile ? ` · ${render.printerProfile.name}` : ""}` : "RGB"}</dd>
          <dt>{t("Settings")}</dt>
          <dd className="tabular-nums">{t("{{dpi}} dpi · {{bleed}} in bleed", { dpi: render.dpi, bleed: render.bleedIn })}</dd>
        </dl>
        {codes.length > 0 && <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
          <p>{t("Before approval, each code must scan in the PDF at 300 and 600 dpi.")}</p>
          <ul className="text-muted-foreground">
            {codes.map(layer => <li key={layer.id}>{layer.name}: <bdi>{layer.value}</bdi></li>)}
          </ul>
        </div>}
        {(blocked || saveError) && <p role="alert" tabIndex={-1} ref={alert} className="wrap-anywhere text-sm whitespace-pre-line text-destructive-text">{blocked || saveError}</p>}
        {issues && <ul role="alert" className="flex list-inside list-disc flex-col gap-1 wrap-anywhere rounded-md bg-warning-soft p-3 text-warning-text">
          {issues.map((issue, index) => <li key={index}>{issue}</li>)}
        </ul>}
        {approval && <ArtworkComparison approval={approval} settings={render} source={warning}
          createJob={createJob} blocked={blocked} disabled={saving} onBusy={setComparing} />}
        <span role="status" className="sr-only">{progress}</span>
        <DialogFooter className="flex-wrap">
          {approval && <Button variant="destructive" className="sm:mr-auto" disabled={saving || comparing} onClick={() => {
            props.editLabel(({ approval: _approval, ...label }) => label);
            setOpened(false);
          }}>{t("Remove approval")}</Button>}
          <Button variant="outline" disabled={phase === "writing"} onClick={cancel}>{t("Cancel")}</Button>
          <Button disabled={saving || comparing || !!blocked} onClick={() => void save(createJob)}>
            {progress || (issues ? t("Approve anyway and save…") : t("Approve and save proof…"))}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>;
  }
  return { open, warning, saving: saving || comparing, dialog, status };
}
