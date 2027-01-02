// text-editor-dom.test.ts — the DOM half of the text-layer field
// (src/components/TextEditor.tsx): useTextField seeds a TextLine[] into
// line-divs and run-spans and reads them back on every input, the Bold /
// White ink / Header toggles edit the live nodes, a paste keeps its line
// breaks but loses control characters, and the TextEditor component picks the
// number / code / rich widget off `input`. Same harness as
// tests/description-editor-dom.test.ts (which this file will replace when
// the old editor is deleted): happy-dom per-file, react-dom/client + act,
// no testing library — every assertion is on the emitted lines or the DOM.
// @vitest-environment happy-dom
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextEditor, TextToolbarButtons, useTextField } from "../src/components/TextEditor";
import { TooltipProvider } from "../src/components/ui/tooltip";
import type { TextLine } from "../src/model/layers";
import { GOLD } from "./legacy/layout";

const base = { fill: GOLD, layer: "metallic" } as const;
const line = (text: string, extra: Partial<TextLine> = {}): TextLine => ({ ...base, text, ...extra });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

/** Mounts the hook over `lines` and hands back its actions, the live root,
 *  and every TextLine[] onChange emitted. `lines` never changes (the harness
 *  only records), so the seed effect runs once and an edit is never reseeded
 *  out from under the assertions. */
function mountField(lines: TextLine[], opts: { uppercase?: boolean } = {}) {
  const emitted: TextLine[][] = [];
  let api!: ReturnType<typeof useTextField>;
  function Harness(): ReactNode {
    api = useTextField({
      lines, base, uppercase: opts.uppercase,
      onChange: (out) => { emitted.push(out); },
    });
    return createElement("div", api.fieldProps);
  }
  act(() => { root.render(createElement(Harness)); });
  const el = container.firstElementChild as HTMLDivElement;
  return {
    emitted, el,
    toggle: (attr: "bold" | "white") => act(() => { api.toggle(attr); }),
    toggleHeader: () => act(() => { api.toggleHeader(); }),
    /** A native input event — what every keystroke fires. */
    input: () => act(() => { el.dispatchEvent(new Event("input", { bubbles: true })); }),
  };
}

/** Puts a real selection over `text` inside `el` — or a collapsed caret just
 *  before it when `collapsed`. Walks text nodes because a line's runs are
 *  spans, so its text is spread across several. */
function select(el: HTMLElement, text: string, collapsed = false) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = (n.textContent ?? "").indexOf(text);
    if (i === -1) continue;
    const range = document.createRange();
    range.setStart(n, i);
    range.setEnd(n, collapsed ? i : i + text.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return;
  }
  throw new Error(`no text node containing ${JSON.stringify(text)}`);
}

describe("useTextField round-trips lines through the DOM", () => {
  const block: TextLine[] = [
    line("HOPS", { bold: true, header: true }),
    line("Freestyle **Motueka**"), // an inline bold run
    line("_Roy_ Farms"), // an inline white run
    line(""), // a blank line — renders as a vertical gap
    line("tail", { layer: "white" }), // a whole white-ink line
  ];

  it("paints one line-div per line, runs as spans, and reads them back unchanged", () => {
    const { emitted, el, input } = mountField(block);
    expect(el.children).toHaveLength(5);
    expect(el.querySelectorAll("span")).toHaveLength(2);
    expect(el.children[0].getAttribute("data-header")).toBe("true");
    input();
    expect(emitted.at(-1)).toStrictEqual(block);
  });

  it("gives an empty layer one focusable line", () => {
    const { emitted, el, input } = mountField([]);
    expect(el.children).toHaveLength(1);
    input();
    expect(emitted.at(-1)).toStrictEqual([line("")]);
  });
});

describe("Bold / White ink / Header toggles over the live field", () => {
  it("wraps a partial selection in a bold run, and a second press unwraps it", () => {
    const { emitted, toggle, el } = mountField([line("hello world")]);
    select(el, "hello");
    toggle("bold");
    expect(emitted.at(-1)).toStrictEqual([line("**hello** world")]);
    toggle("bold");
    expect(emitted.at(-1)).toStrictEqual([line("hello world")]);
  });

  it("wraps a partial selection in white ink", () => {
    const { emitted, toggle, el } = mountField([line("hello world")]);
    select(el, "world");
    toggle("white");
    expect(emitted.at(-1)).toStrictEqual([line("hello _world_")]);
  });

  // Regression carried over: a bare caret inside a run reads as pressed, so
  // pressing it turns THAT run off rather than emboldening the whole line.
  it("unwraps the run a collapsed caret sits in", () => {
    const { emitted, toggle, el } = mountField([line("**a** b")]);
    select(el, "a", true);
    toggle("bold");
    expect(emitted.at(-1)).toStrictEqual([line("a b")]);
  });

  // Range.toString() has no "\n" at a line-div boundary, so a selection from
  // mid-line to the START of the next line (Shift+End, Shift+→) looked
  // single-line: extractContents moved the text into a span outside every
  // line-div and readLines dropped it.
  it("never runs-wraps a selection that ends at the start of the next line", () => {
    const { emitted, toggle, el } = mountField([line("A Hazy beer"), line("Second line")]);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode()!;
    const second = walker.nextNode()!;
    const range = document.createRange();
    range.setStart(first, "A Hazy ".length);
    range.setEnd(second, 0);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    toggle("bold");
    expect(emitted.at(-1)).toStrictEqual([line("A Hazy beer", { bold: true }), line("Second line")]);
  });

  it("falls through to the whole line when the selection fills it", () => {
    const { emitted, toggle, el } = mountField([line("hello")]);
    select(el, "hello");
    toggle("bold");
    expect(emitted.at(-1)).toStrictEqual([line("hello", { bold: true })]);
    select(el, "hello");
    toggle("white");
    expect(emitted.at(-1)).toStrictEqual([line("hello", { bold: true, layer: "white" })]);
  });

  // `header` is a flag on any line now (TextLayer.headerScale sets every
  // header line), not the markdown format's single first-line slot.
  it("toggles header on the line the caret is in, whichever line that is", () => {
    const { emitted, toggleHeader, el } = mountField([line("first"), line("second")]);
    select(el, "second", true);
    toggleHeader();
    expect(emitted.at(-1)).toStrictEqual([line("first"), line("second", { header: true })]);
    toggleHeader();
    expect(emitted.at(-1)).toStrictEqual([line("first"), line("second")]);
  });
});

describe("Enter and paste", () => {
  it("lets Enter through", () => {
    const { el } = mountField([line("first")]);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    el.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(el.getAttribute("aria-multiline")).toBe("true");
  });

  it("pastes a tab as a space and drops other control characters (#282)", () => {
    const { emitted, el } = mountField([line("Pere")]);
    window.getSelection()!.collapse(el.firstChild!.firstChild, 4);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "grine\tFalcon\u0007" },
    });
    act(() => { el.dispatchEvent(paste); });
    expect(emitted.at(-1)).toStrictEqual([line("Peregrine Falcon")]);
  });
});

describe("uppercase", () => {
  it("displays uppercase without touching the stored text", () => {
    const { emitted, el, input } = mountField([line("peregrine")], { uppercase: true });
    expect(el.style.textTransform).toBe("uppercase");
    expect(el.textContent).toBe("peregrine");
    input();
    expect(emitted.at(-1)).toStrictEqual([line("peregrine")]);
  });

  it("leaves the transform off by default", () => {
    const { el } = mountField([line("peregrine")]);
    expect(el.style.textTransform).toBe("");
  });
});

// ---- the TextEditor component ------------------------------------------

type EditorProps = Parameters<typeof TextEditor>[0];
function renderEditor(props: Partial<EditorProps> & Pick<EditorProps, "lines">) {
  const onChange = vi.fn();
  const full: EditorProps = {
    id: "layer", label: "Layer", base, onChange, ...props,
  };
  act(() => {
    root.render(createElement(TooltipProvider, null, createElement(TextEditor, full)));
  });
  return { onChange };
}

/** Drives a controlled <input> the way React listens for it. */
function change(el: Element, value: string) {
  const input = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Whether a pointerdown and a mousedown on `el` are each cancelled: engines
 *  differ on which of the two moves focus, so both must be. */
const pressCancelled = (el: Element) => [
  new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
  new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
].map((down) => { act(() => { el.dispatchEvent(down); }); return down.defaultPrevented; });

const focusTextbox = () => {
  const box = container.querySelector('[role="textbox"]') as HTMLElement;
  act(() => { box.focus(); });
  return box;
};

describe("TextEditor", () => {
  it("renders the label and the rich field with the layer's lines", () => {
    renderEditor({ id: "description", label: "Description", lines: [line("HOPS", { header: true })] });
    expect(container.textContent).toContain("Description");
    const box = container.querySelector("#description") as HTMLElement;
    expect(box.getAttribute("role")).toBe("textbox");
    expect(box.textContent).toBe("HOPS");
  });

  // #617: a <label for> can't name a contenteditable div; the caption names
  // it through aria-labelledby instead, as the number box's caption does.
  it("names the rich field by its caption, without a label[for]", () => {
    renderEditor({ id: "description", label: "Description", title: "Tasting notes", lines: [] });
    expect(container.querySelector("label[for]")).toBeNull();
    const box = container.querySelector("#description") as HTMLElement;
    const caption = document.getElementById(box.getAttribute("aria-labelledby") ?? "");
    expect(caption?.textContent).toBe("Tasting notes");
    expect(box.hasAttribute("aria-label")).toBe(false);
  });

  it("shows the toolbar with Header only while focused", () => {
    renderEditor({ lines: [line("x")] });
    expect(container.querySelector('[aria-label="Toggle bold"]')).toBeNull();
    focusTextbox();
    expect(container.querySelector('[aria-label="Toggle bold"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Toggle white ink underlay"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Toggle header"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/markdown/i);
  });

  // Issue #120: Shift+Tab out of the field lands on the toolbar, so the
  // toggles must stay mounted while focus is anywhere in the field's row —
  // and still act on the selection the field left behind.
  it("keeps the toolbar reachable by keyboard from the field", () => {
    const { onChange } = renderEditor({ lines: [line("x")] });
    const box = focusTextbox();
    act(() => { window.getSelection()!.selectAllChildren(box.firstElementChild!); });
    const bold = container.querySelector('[aria-label="Toggle bold"]') as HTMLElement;
    act(() => { bold.focus(); });
    expect(container.querySelector('[aria-label="Toggle bold"]')).toBe(bold);
    act(() => { bold.click(); });
    expect(onChange.mock.lastCall?.[0][0]).toMatchObject({ text: "x", bold: true });
    expect(document.activeElement).toBe(bold);
    act(() => { bold.blur(); });
    expect(container.querySelector('[aria-label="Toggle bold"]')).toBeNull();
  });

  it("keeps a word selected and the keyboard on Bold for a second press", () => {
    const { onChange } = renderEditor({ lines: [line("Hazy beer")] });
    const box = focusTextbox();
    select(box, "Hazy");
    const bold = container.querySelector<HTMLButtonElement>('[aria-label="Toggle bold"]')!;
    act(() => { bold.focus(); });
    act(() => { bold.click(); });
    expect(onChange.mock.lastCall?.[0][0].text).toBe("**Hazy** beer");
    expect(document.activeElement).toBe(bold);
    expect(window.getSelection()!.toString()).toBe("Hazy");
    act(() => { bold.click(); });
    expect(onChange.mock.lastCall?.[0][0].text).toBe("Hazy beer");
  });

  it("the toolbar's toggles cancel their press, so the field keeps its focus and selection", () => {
    renderEditor({ lines: [line("x")] });
    focusTextbox();
    const bold = container.querySelector('[aria-label="Toggle bold"]')!;
    expect(pressCancelled(bold)).toEqual([true, true]);
  });

  it("never shows the layer's placeholder in the field; the canvas draws it", () => {
    renderEditor({ lines: [line("")] });
    expect(container.querySelector("[placeholder]")).toBeNull();
  });

  // A one-word layer gets a one-line box, not a fixed 8.5rem block; the
  // contenteditable grows with its lines on its own.
  it("starts the rich field one line tall, with no fixed block minimum", () => {
    renderEditor({ id: "name", lines: [line("peregrine")] });
    const box = container.querySelector("#name") as HTMLElement;
    expect(box.className).not.toContain("min-h-[8.5rem]");
    expect(box.classList.contains("min-h-8")).toBe(true);
  });

  it("passes uppercase through to the field", () => {
    renderEditor({ id: "name", lines: [line("peregrine")], uppercase: true });
    const box = container.querySelector("#name") as HTMLElement;
    expect(box.style.textTransform).toBe("uppercase");
  });

  describe("input: number", () => {
    it("renders a number box that writes one plain line, with the suffix shown after it", () => {
      const { onChange } = renderEditor({
        id: "abv", label: "ABV", lines: [line("")],
        input: "number", min: 0, max: 20, suffix: "% alc by vol",
      });
      const box = container.querySelector("#abv") as HTMLInputElement;
      expect(box.type).toBe("number");
      expect(box.min).toBe("0");
      expect(box.max).toBe("20");
      // Decimals like 5.8 are valid to the native control too, and arrow
      // keys don't snap them to whole numbers (ledger ux-decimal-input).
      expect(box.step).toBe("any");
      expect(box.placeholder).toBe("");
      expect(container.textContent).toContain("% alc by vol");
      expect(container.querySelector('[role="textbox"]')).toBeNull();
      change(box, "6.5");
      expect(onChange).toHaveBeenCalledWith([line("6.5")]);
    });

    it("shows the current value and flags one outside min/max", () => {
      renderEditor({
        id: "abv", lines: [line("25")], input: "number", min: 0, max: 20,
      });
      const box = container.querySelector("#abv") as HTMLInputElement;
      expect(box.value).toBe("25");
      // The error is tied to the box, as the canvas box's is (#520 review).
      expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toMatch(/at most 20/);
    });
  });

  describe("input: code", () => {
    it("flags a bad UPC inline", () => {
      renderEditor({
        id: "upc", label: "UPC", lines: [line("123")],
        input: "code", symbology: "upc-a",
      });
      const box = container.querySelector("#upc") as HTMLInputElement;
      expect(box.type).toBe("text");
      // Pinned to validateUpc's real message (src/upc.ts): `"…" is not a
      // valid UPC-A code (12 digits).`
      expect(container.textContent).toMatch(/12 digits/);
    });

    it("accepts a real UPC and writes it as one plain line", () => {
      const { onChange } = renderEditor({
        id: "upc", lines: [line("")], input: "code", symbology: "upc-a",
      });
      expect(container.textContent).not.toMatch(/digits/);
      change(container.querySelector("#upc")!, "850051366224");
      expect(onChange).toHaveBeenCalledWith([line("850051366224")]);
    });

    it("does not judge an empty code", () => {
      renderEditor({ id: "upc", lines: [line("")], input: "code" });
      expect(container.textContent).not.toMatch(/digits/);
    });
  });
});

// docs/plans/choice-input.md, Task 5. `choices` is not an input mode: it rides
// alongside whatever `input` says, so the same picker serves a style (no
// input, rich text underneath) and a barcode tier (input "code", still
// validated). It always takes typing — the list suggests, it never constrains.
describe("TextEditor with a vocabulary", () => {
  afterEach(() => { localStorage.clear(); });
  const STYLES = [
    { value: "Ultra Hopped Ale" },
    { title: "Hazy IPA", value: "Hazy India Pale Ale" },
  ];
  const TIERS = [
    { title: "Tier 1", value: "850051366040" },
    { title: "Tier 2", value: "860009737631" },
  ];
  /** The vocabulary's own rows; the "Use …" row is `[data-novel]`. */
  const options = () =>
    Array.from(document.querySelectorAll("[data-choice]")) as HTMLElement[];
  const novel = () => document.querySelector("[data-novel]") as HTMLElement | null;
  /** A real click: pointerdown first (the list cancels it to keep the field's
   *  focus), then the click, which commits. */
  const pick = (el: HTMLElement) => act(() => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    el.click();
  });
  const openList = (id = "layer") => {
    const box = container.querySelector(`#${id}`) as HTMLInputElement;
    act(() => { box.focus(); });
    return box;
  };
  const key = (el: Element, k: string) =>
    act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });

  it("offers the list, showing each choice's title and drawing its value", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    openList();
    expect(options().map((o) => o.textContent?.trim()))
      .toEqual(["Ultra Hopped Ale", "Hazy IPA"]);
    pick(options()[1]);
    expect(onChange).toHaveBeenCalledWith([{ ...base, text: "Hazy India Pale Ale" }]);
  });

  it("keeps the field's focus on a press, and commits on the click", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    openList();
    const option = options()[1];
    expect(pressCancelled(option)).toEqual([true, true]);
    expect(onChange).not.toHaveBeenCalled();
    act(() => { option.click(); });
    expect(onChange).toHaveBeenCalledWith([{ ...base, text: "Hazy India Pale Ale" }]);
  });

  it("commits nothing when a finger scrolls the list from an option", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    openList();
    act(() => {
      options()[1].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch" }));
      options()[1].dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch" }));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(options()).toHaveLength(2);
  });

  it("filters as you type, matching title or value", () => {
    renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    change(box, "hazy");
    expect(options().map((o) => o.textContent?.trim())).toEqual(["Hazy IPA"]);
    change(box, "Ultra");
    expect(options().map((o) => o.textContent?.trim())).toEqual(["Ultra Hopped Ale"]);
  });

  it("takes anything typed, and says so when it matches nothing", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    change(box, "Saison");
    expect(novel()?.textContent).toContain("Saison");
    expect(pressCancelled(novel()!)).toEqual([true, true]);
    expect(onChange).not.toHaveBeenCalled();
    key(box, "Enter");
    expect(onChange).toHaveBeenLastCalledWith([{ ...base, text: "Saison" }]);
  });

  it("moves through the list with the arrow keys and commits on Enter", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    key(box, "ArrowDown");
    key(box, "ArrowDown");
    key(box, "Enter");
    expect(onChange).toHaveBeenLastCalledWith([{ ...base, text: "Hazy India Pale Ale" }]);
  });

  it("recovers keyboard selection when the open vocabulary shrinks", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    key(box, "ArrowUp");
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    renderEditor({ lines: [], choices: [STYLES[0]], onChange });
    expect(box.hasAttribute("aria-activedescendant")).toBe(false);
    key(box, "ArrowDown");
    expect(document.getElementById(box.getAttribute("aria-activedescendant")!)?.textContent).toBe("Ultra Hopped Ale");
    key(box, "Enter");
    expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...base, text: "Ultra Hopped Ale" }]);
  });

  it.each([
    { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
    { isComposing: true }, { keyCode: 229 },
  ])("keeps modified and composing arrows out of the vocabulary (%j)", (init) => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    const event = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true, ...init });
    act(() => { box.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(box.hasAttribute("aria-activedescendant")).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    key(box, "ArrowDown");
    key(box, "Enter");
    expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...base, text: "Ultra Hopped Ale" }]);
  });

  it("starts ArrowUp at the last choice and wraps back to the first", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    key(box, "ArrowUp");
    expect(options().at(-1)?.getAttribute("aria-selected")).toBe("true");
    key(box, "Enter");
    expect(onChange).toHaveBeenLastCalledWith([{ ...base, text: "Hazy India Pale Ale" }]);
    act(() => { box.blur(); box.focus(); });
    key(box, "ArrowUp");
    expect(options().at(-1)?.getAttribute("aria-selected")).toBe("true");
    key(box, "ArrowDown");
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
  });

  it("ranks by picks then recency, keeping filtered matches ranked and untouched values in master order", () => {
    const choices = [...STYLES, { value: "Amber Ale" }, { value: "Brown Ale" }];
    renderEditor({ lines: [], choices });
    const box = openList();
    const names = () => options().map((o) => o.textContent);
    const reopen = () => act(() => { box.blur(); box.focus(); });
    pick(options()[3]);
    reopen();
    expect(names()).toEqual(["Brown Ale", "Ultra Hopped Ale", "Hazy IPA", "Amber Ale"]);
    key(box, "ArrowDown");
    key(box, "Enter");
    reopen();
    pick(options()[2]);
    reopen();
    expect(names()).toEqual(["Brown Ale", "Hazy IPA", "Ultra Hopped Ale", "Amber Ale"]);
    pick(options()[1]);
    reopen();
    change(box, "ale");
    expect(names()).toEqual(["Hazy IPA", "Brown Ale", "Ultra Hopped Ale", "Amber Ale"]);
    key(box, "Escape");
    reopen();
    expect(names()).toEqual(["Hazy IPA", "Brown Ale", "Ultra Hopped Ale", "Amber Ale"]);
  });

  it("starts ArrowUp at the typed-value option when no choice matches", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    change(box, "Saison");
    key(box, "ArrowUp");
    expect(novel()?.getAttribute("aria-selected")).toBe("true");
    key(box, "Enter");
    expect(onChange).toHaveBeenLastCalledWith([{ ...base, text: "Saison" }]);
  });

  // #784: focus stays in the input, so the highlight only reaches a screen
  // reader through aria-activedescendant, and the list takes the field's name.
  it("ties the input to the list, the highlighted option and the field's label", () => {
    renderEditor({ lines: [], choices: STYLES, label: "Style line", title: "Style" });
    const box = openList();
    key(box, "ArrowDown");
    const list = document.querySelector('[role="listbox"]')!;
    const selected = list.querySelector('[role="option"][aria-selected="true"]')!;
    expect(selected.id).not.toBe("");
    expect(box.getAttribute("aria-activedescendant")).toBe(selected.id);
    expect(list.id).not.toBe("");
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    expect(list.hasAttribute("aria-label")).toBe(false);
    expect(document.getElementById(list.getAttribute("aria-labelledby")!))
      .toBe(container.querySelector('label[for="layer"]'));
  });

  it("ties a choice field's error text to its input (#784)", () => {
    renderEditor({ lines: [line("12345")], choices: TIERS, input: "code", symbology: "upc-a" });
    const box = container.querySelector("#layer")!;
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toMatch(/12 digits/);
  });

  it("closes on Escape without committing", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    change(box, "Sais");
    onChange.mockClear();
    key(box, "Escape");
    expect(options()).toHaveLength(0);
    expect(novel()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  // The bug this covers: blur reverted to the prop value, so typing a tier
  // code and clicking the canvas threw the edit away — while the plain box
  // beside it commits on every keystroke.
  it("commits what was typed when the field loses focus", () => {
    const { onChange } = renderEditor({ lines: [], choices: STYLES });
    const box = openList();
    change(box, "Saison");
    act(() => { box.blur(); });
    expect(onChange).toHaveBeenLastCalledWith([{ ...base, text: "Saison" }]);
  });

  it("still cancels on Escape, even though blur commits", () => {
    const { onChange } = renderEditor({ lines: [line("Hazy India Pale Ale")], choices: STYLES });
    const box = openList();
    change(box, "Sais");
    onChange.mockClear();
    key(box, "Escape");
    act(() => { box.blur(); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("captions the field with the layer's title when it has one", () => {
    renderEditor({ lines: [], choices: STYLES, label: "Style line", title: "Style" });
    expect(container.textContent).toContain("Style");
    expect(container.textContent).not.toContain("Style line");
  });

  // Task 8's acceptance: a barcode tier picker is the same widget, and the
  // code validation it already had still runs. No barcode branch anywhere.
  it("keeps code validation while offering tiers", () => {
    const { onChange } = renderEditor({
      lines: [], choices: TIERS, input: "code", symbology: "upc-a",
    });
    openList();
    pick(options()[0]);
    expect(onChange).toHaveBeenCalledWith([{ ...base, text: "850051366040" }]);

    renderEditor({ lines: [line("12345")], choices: TIERS, input: "code", symbology: "upc-a" });
    expect(container.textContent).toMatch(/12 digits|invalid|check/i);
  });
});

// `title` is offered on every text layer by the fill contract, so every
// widget has to honour it — the picker was the only one that did.
describe("the layer's title captions every widget", () => {
  it("captions a number box", () => {
    renderEditor({ lines: [], label: "ABV line", title: "ABV", input: "number" });
    expect(container.textContent).toContain("ABV");
    expect(container.textContent).not.toContain("ABV line");
  });

  it("captions the rich field", () => {
    renderEditor({ lines: [], label: "Description layer", title: "Tasting notes" });
    expect(container.textContent).toContain("Tasting notes");
    expect(container.textContent).not.toContain("Description layer");
  });
});

// The flaw the App-level wiring found: a picker opened on a filled field
// filtered itself down to the value already in the box, so a barcode showing
// Tier 6 offered only Tier 6.
it("shows the whole list when a filled field is opened", () => {
  const CHOICES = [{ title: "Tier 1", value: "8500" }, { title: "Tier 6", value: "8600" }];
  renderEditor({ lines: [line("8600")], choices: CHOICES });
  const box = container.querySelector("#layer") as HTMLInputElement;
  act(() => { box.focus(); });
  expect(document.querySelectorAll("[data-choice]")).toHaveLength(2);
});


it("toggles uppercase display from the WYSIWYG toolbar without rewriting text", () => {
  const lines = [line("Mixed case")];
  const onChange = vi.fn();
  function Harness() {
    const [uppercase, setUppercase] = useState(false);
    const field = useTextField({ lines, base, uppercase, onChange });
    return createElement(TooltipProvider, null,
      createElement("div", field.fieldProps),
      createElement(TextToolbarButtons, {
        caret: field.caret, toggle: field.toggle, toggleHeader: field.toggleHeader,
        uppercase, onUppercase: setUppercase,
      }));
  }
  act(() => { root.render(createElement(Harness)); });
  const button = container.querySelector('[aria-label="Toggle uppercase"]') as HTMLElement;
  const field = container.querySelector('[contenteditable="true"]') as HTMLElement;
  expect(button.getAttribute("aria-pressed")).toBe("false");
  act(() => { button.click(); });
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(field.style.textTransform).toBe("uppercase");
  expect(field.textContent).toBe("Mixed case");
  act(() => { button.click(); });
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(field.style.textTransform).toBe("");
  expect(field.textContent).toBe("Mixed case");
  expect(onChange).not.toHaveBeenCalled();
});


it("unstyles a selected mixed-case run even if Selection stringifies uppercase (#285)", () => {
  const { el, emitted, toggle } = mountField([line("A **Hazy** beer")], { uppercase: true });
  select(el, "Hazy");
  const spy = vi.spyOn(window.getSelection()!, "toString").mockReturnValue("HAZY");
  try { toggle("bold"); expect(emitted.at(-1)?.[0].text).toBe("A Hazy beer"); }
  finally { spy.mockRestore(); }
});
