import { useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ExternalLink } from "lucide-react";
import { parseRuns } from "@/description";
import { useTranslation } from "@/i18n";
import { errMsg } from "@/lib/utils";
import { formatLink } from "@/model/format";
import type { LayerRow } from "@/model/rows";
import { notify } from "@/notify";
import { tabOutKey } from "./TextEditor";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

function webLink(value: string) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    // Older WKWebView versions lack URL.canParse.
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

// Only join ordinary path segments. Keep explicit separators (beer-, id=),
// query values and fragments directly adjacent to the field.
function baseUrl(value: string) {
  if (/[?#]/.test(value) || !/[\p{L}\p{N}\]]$/u.test(value)) return value;
  return webLink(value) ? `${value}/` : value;
}

export function QrDestination({ id, link, value, rows, error, onChange, onTabOut }: {
  id: string;
  link: { prefix: string; id?: string };
  value: string;
  rows: LayerRow[];
  error?: string;
  onChange: (template: string, typing: boolean) => void;
  onTabOut: () => boolean;
}) {
  const { t } = useTranslation();
  const sources = rows.flatMap(({ layer, variant }) => layer.kind === "text" && variant?.enabled !== false
    ? [{ value: layer.id, label: layer.name, layer }] : []);
  const source = sources.find((s) => s.value === link.id);
  const lastSource = useRef(link.id);
  const generated = !!link.id;
  const suffix = value.slice(link.prefix.length);
  const blank = source && !source.layer.lines.some((line) => parseRuns(line).some((run) => run.text.trim()));
  // Store the separator immediately, but don't move the caret past it as
  // the user types. Blur reveals the normalized base. Undo wins over a draft.
  const [draft, setDraft] = useState<string>();
  const input = generated && draft !== undefined && `${draft}/` === link.prefix ? draft : link.prefix;
  const destination = <>{link.prefix}<strong className="text-primary-text">{suffix}</strong></>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span id={`${id}-mode`} className="text-xs font-medium">{t("QR destination")}</span>
      <ToggleGroup aria-labelledby={`${id}-mode`} variant="format" size="sm" spacing={1}
        className="w-full border p-0.5" value={[generated ? "field" : "fixed"]}
        onValueChange={([mode]) => {
          if (mode === "fixed") {
            lastSource.current = link.id;
            onChange(link.prefix, false);
          } else if (mode === "field") {
            const next = sources.find((s) => s.value === lastSource.current)
              ?? sources.find((s) => s.value === "name") ?? sources[0];
            onChange(formatLink(baseUrl(link.prefix), next.value), false);
          }
        }}>
        <ToggleGroupItem value="fixed" className="h-auto min-h-7 flex-1 whitespace-normal px-1 text-xs">{t("Fixed URL")}</ToggleGroupItem>
        <ToggleGroupItem value="field" disabled={!sources.length} className="h-auto min-h-7 flex-1 whitespace-normal px-1 text-xs">{t("Generate from field")}</ToggleGroupItem>
      </ToggleGroup>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-[2_1_11rem] flex-col gap-1">
          <Label htmlFor={id} className="text-xs text-muted-foreground">{generated ? t("Base URL") : t("Link")}</Label>
          <Input id={id} className="h-7 font-mono text-xs" value={input} spellCheck={false}
            placeholder="https://example.com/beer/" aria-invalid={!!error}
            onKeyDown={generated ? undefined : tabOutKey(onTabOut)} onBlur={() => setDraft(undefined)}
            onChange={(e) => {
              const raw = e.target.value;
              const prefix = generated ? baseUrl(raw) : raw;
              setDraft(prefix === raw ? undefined : raw);
              onChange(formatLink(prefix, link.id ?? ""), true);
            }} />
        </div>
        {generated && <div className="flex min-w-0 flex-[1_1_6.5rem] flex-col gap-1">
          <Label htmlFor={`${id}-src`} className="text-xs text-muted-foreground">{t("Source field")}</Label>
          <Select items={sources} value={link.id} onValueChange={(next) => {
            if (next) onChange(formatLink(link.prefix, next), false);
          }}>
            <SelectTrigger id={`${id}-src`} size="sm" className="w-full text-xs" onKeyDown={tabOutKey(onTabOut)}>
              <SelectValue className="min-w-0 truncate">{source?.label ?? t("Missing field")}</SelectValue>
            </SelectTrigger>
            <SelectContent><SelectGroup>
              {sources.map((s) => <SelectItem key={s.value} value={s.value} className="text-xs">{s.label}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
        </div>}
      </div>
      {error && <p className="text-xs text-destructive-text">{error}</p>}
      {!sources.length && <p className="text-xs text-muted-foreground">{t("Add a text layer to generate a URL.")}</p>}
      {generated && <div className="flex min-w-0 flex-col gap-1 border-t pt-2 text-xs text-muted-foreground">
        <span>{t("Generated URL")}</span>
        <div className="font-mono text-foreground [overflow-wrap:anywhere]">
          {source && webLink(value) ? <a href={value} target="_blank" rel="noopener noreferrer" className="hover:underline"
            onClick={(event) => {
              if (!isTauri()) return;
              event.preventDefault();
              void import("@tauri-apps/plugin-opener").then(({ openUrl }) => openUrl(value))
                .catch((err: unknown) => notify.error(t("Could not open {{name}}: {{error}}", { name: value, error: errMsg(err) })));
            }}>{destination}<ExternalLink className="ml-1 inline size-3" aria-hidden="true" /></a> : destination}
        </div>
        {source && <p>{!blank ? t("Updates automatically when {{name}} changes.", { name: source.label })
          : suffix ? t("{{name}} is empty. The QR uses the placeholder “{{slug}}”.", { name: source.label, slug: suffix })
          : t("{{name}} is empty.", { name: source.label })}</p>}
      </div>}
    </div>
  );
}
