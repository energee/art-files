import { isTauri } from "@tauri-apps/api/core";
import { t } from "@/i18n";
import { errMsg } from "@/lib/utils";
import { notify } from "@/notify";

const GUIDE_URL = "https://energ.ee/art-files/guide/docs/";

export async function openGuide(): Promise<void> {
  try {
    if (isTauri()) {
      // The desktop-only opener's IPC module stays out of browser startup.
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(GUIDE_URL);
    } else {
      // Keep the browser open synchronous with the menu's user gesture.
      window.open(GUIDE_URL, "_blank", "noopener,noreferrer");
    }
  } catch (error) {
    notify.error(t("Could not open {{name}}: {{error}}", { name: t("Captiva Guide"), error: errMsg(error) }));
  }
}
