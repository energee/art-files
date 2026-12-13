// render/i18n-stub.ts — stands in for @/i18n in the label-render bundle
// (vite.render.config.ts aliases it). The real module starts i18next and
// react-i18next for the app's language menu; the modules renderLabelPlates
// reaches (model/layers, model/fields, logo, upc, code128, ...) only call
// t(key, options) for an error message. English keys are the English text, so
// returning the key with its {{name}} placeholders filled in is the same
// message the real t gives in English, without dragging React into the bundle.
// Keeps t's call signature so those modules compile unchanged.

/** The English message: `key` with each `{{name}}` replaced from `options`. */
export function t(key: string, options?: Record<string, unknown>): string {
  return key.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, name: string) =>
    options && name in options ? String(options[name]) : placeholder,
  );
}
