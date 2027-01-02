import type { Command } from "@/components/CommandMenu";
import type { useExport } from "@/useExport";

type Outputs = Pick<ReturnType<typeof useExport>, "buildFull" | "exportPdfPlate" | "exportPsd" | "exportAi">;

/** Normal export can reuse a destination. Export As and retries always ask.
 * The same pair setting controls the rows, shortcuts and actual output. */
export function printCommands(
  t: (key: string) => string, { buildFull, exportPdfPlate, exportPsd, exportAi }: Outputs,
  labelPath: string | null, pair: boolean, disabled: boolean, guard: (run: () => void) => () => void,
): Command[] {
  const destination = { labelPath };
  const choose = { labelPath, ask: true };
  const mode = pair ? "pair" : "print";
  const commands: Command[] = [
    { id: pair ? "export-both" : "export-pdf", label: pair ? t("Export PDFs") : t("Export PDF"), key: "e", mods: "⌘",
      disabled, run: guard(() => void buildFull(destination, mode)) },
    { id: pair ? "export-both-as" : "export-pdf-as", label: pair ? t("Export PDFs As…") : t("Export PDF As…"),
      disabled, run: guard(() => void buildFull(choose, mode)) },
  ];
  if (pair) commands.push(
    { id: "export-art", label: t("Export Label PDF"), disabled, run: guard(() => void exportPdfPlate("art", destination)) },
    { id: "export-mask", label: t("Export Mask PDF"), disabled, run: guard(() => void exportPdfPlate("mask", destination)) },
  );
  commands.push(
    { id: pair ? "export-psds" : "export-psd", label: pair ? t("Export PSDs") : t("Export PSD"), key: "e", mods: "⇧⌘",
      disabled, run: guard(() => void exportPsd(destination, mode)) },
    { id: pair ? "export-psds-as" : "export-psd-as", label: pair ? t("Export PSDs As…") : t("Export PSD As…"),
      disabled, run: guard(() => void exportPsd(choose, mode)) },
    { id: "export-ai", label: t("Export Illustrator (.ai)"), disabled, run: guard(() => void exportAi(destination)) },
    { id: "export-ai-as", label: t("Export Illustrator (.ai) As…"), disabled, run: guard(() => void exportAi(choose)) },
  );
  return commands;
}
