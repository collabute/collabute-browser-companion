// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.
// In-page script for the browser agent. It runs in a CDP isolated world (the
// page's own JS can't see or patch it) and is serialized with
// Function.prototype.toString(), so it must stay fully self-contained: no
// imports, no references to module scope, no helpers outside the function.
//
// It walks the DOM and reports raw facts (see RawElement in snapshot.ts).
// Labels, limits, and policy are decided in the main process.
//
// Refs: interactive elements get a `data-collabute-ref="eN"` attribute. Refs
// are reused on later snapshots of the same document, and new ones continue
// from the highest ref already in the DOM, so they stay stable per document.

/* eslint-disable @typescript-eslint/no-explicit-any */

// Types only: erased at build, so the serialized function stays self-contained.
import type { BrowserDraftSkipReason } from "./types";

export type PageOp =
  | "snapshot"
  | "describe"
  | "read"
  | "target"
  | "focus"
  | "blur"
  | "setValue"
  | "setSelect"
  | "readValue"
  | "scroll"
  | "findText"
  | "markFilled"
  | "domClick"
  | "armClick"
  | "clickSeen"
  | "signInProbe"
  | "gmailDraft"
  | "pressIfDraft"
  | "location";

export function collabutePageScript(op: PageOp, arg: any): any {
  // Run in every frame (Flow in Chrome): a frame its parent can reach is
  // already covered by the parent's run.
  if (arg && arg.skipIfParentReaches && window !== window.parent) {
    let reachable = false;
    try {
      reachable = Boolean(window.parent.document);
    } catch {
      reachable = false;
    }
    if (reachable) return null;
  }
  const REF_ATTR = "data-collabute-ref";
  const FILLED_ATTR = "data-collabute-filled";
  const MAX_LINKS = 40;
  const MAX_ELEMENTS = 800;
  /** Controls by tag or role. Options, tree items and the like are in lists and menus. */
  const CORE_INTERACTIVE_SELECTOR = [
    "input", "textarea", "select", "button", "summary", "a[href]",
    "[contenteditable='']", "[contenteditable='true']", "[contenteditable='plaintext-only']",
    "[role=textbox]", "[role=searchbox]", "[role=combobox]", "[role=radiogroup]", "[role=checkbox]", "[role=switch]",
    "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=menuitemcheckbox]",
    "[role=menuitemradio]", "[role=option]", "[role=treeitem]",
  ].join(", ");

  const norm = (value: string | null | undefined): string =>
    (value ?? "").replace(/\s+/g, " ").trim();
  const cap = (value: string, max: number): string =>
    value.length > max ? value.slice(0, max) : value;

  // ── documents (main + same-origin iframes) and their shadow roots ─────────
  const unreadableFrames: string[] = [];
  const docs: (Document | ShadowRoot)[] = [];
  // Apps build whole UIs inside shadow roots. Open ones are readable as is;
  // closed ones only through the extension API (chrome.dom), when present.
  const MAX_SHADOW_ROOTS = 500;
  let shadowRoots = 0;
  const shadowOf = (el: Element): ShadowRoot | null => {
    const open = (el as HTMLElement).shadowRoot;
    if (open) return open;
    const dom = (globalThis as any).chrome?.dom;
    if (dom && typeof dom.openOrClosedShadowRoot === "function") {
      try {
        return dom.openOrClosedShadowRoot(el) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  };
  const collectShadows = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (shadowRoots >= MAX_SHADOW_ROOTS) return;
      const shadow = shadowOf(el);
      if (shadow) {
        shadowRoots += 1;
        docs.push(shadow);
        collectShadows(shadow);
      }
    }
  };
  const collectDocs = (doc: Document, depth: number) => {
    docs.push(doc);
    collectShadows(doc);
    if (depth > 3) return;
    const frames = Array.from(doc.querySelectorAll("iframe, frame"));
    for (const frame of frames) {
      const el = frame as HTMLIFrameElement;
      let child: Document | null = null;
      try {
        child = el.contentDocument;
      } catch {
        child = null;
      }
      if (child && child.documentElement) {
        collectDocs(child, depth + 1);
      } else {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 80 && rect.height >= 40 && isVisible(el)) {
          let origin = el.getAttribute("src") || "";
          try {
            origin = new URL(origin, doc.baseURI).origin;
          } catch {
            /* keep raw src */
          }
          unreadableFrames.push(norm(el.title) ? `${origin} "${norm(el.title)}"` : origin);
        }
      }
    }
  };

  function isVisible(el: Element): boolean {
    if (!el.isConnected) return false;
    if (el.closest('[aria-hidden="true"], [inert]')) return false;
    const view = el.ownerDocument.defaultView;
    if (!view) return false;
    const style = view.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
      return false;
    }
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === "function" && !anyEl.checkVisibility({ visibilityProperty: true })) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  const isDisabled = (el: Element): boolean => {
    const anyEl = el as any;
    if (anyEl.disabled === true) return true;
    if (el.getAttribute("aria-disabled") === "true") return true;
    return Boolean(el.closest("fieldset[disabled]"));
  };

  const textOf = (el: Element | null | undefined): string => {
    if (!el) return "";
    const html = el as HTMLElement;
    const text = typeof html.innerText === "string" ? html.innerText : el.textContent;
    return norm(text);
  };

  // Text of a label without the controls nested in it (e.g. a select's options).
  const labelText = (label: Element): string => {
    const clone = label.cloneNode(true) as Element;
    clone.querySelectorAll("input, select, textarea, option, button, script, style").forEach((n) => n.remove());
    return norm(clone.textContent);
  };

  const byIds = (doc: Document | ShadowRoot, ids: string | null): string => {
    if (!ids) return "";
    return norm(
      ids
        .split(/\s+/)
        .map((id) => textOf(doc.getElementById(id)))
        .filter(Boolean)
        .join(" ")
    );
  };

  const hasControls = (el: Element): boolean =>
    Boolean(el.querySelector("input:not([type=hidden]), select, textarea, [contenteditable=''], [contenteditable='true']"));

  // Nearest preceding text block that reads like the field's question.
  const questionText = (el: Element): string => {
    let node: Element | null = el;
    for (let depth = 0; node && depth < 5; depth += 1) {
      let sibling = node.previousElementSibling;
      for (let hops = 0; sibling && hops < 3; hops += 1) {
        if (!hasControls(sibling)) {
          const text = textOf(sibling);
          if (text && text.length <= 500) return text;
        }
        sibling = sibling.previousElementSibling;
      }
      node = node.parentElement;
      if (node && (node.tagName === "FORM" || node.tagName === "BODY")) break;
    }
    return "";
  };

  // Help text near the field, used only to find word/character limits.
  const helpText = (el: Element): string => {
    const doc = el.getRootNode() as Document | ShadowRoot;
    const parts: string[] = [byIds(doc, el.getAttribute("aria-describedby"))];
    // Only text that follows the field before the next field starts: in flat
    // forms the next sibling is often the next question's <label>.
    const endsHelp = (sibling: Element) =>
      /^(LABEL|LEGEND|FIELDSET|H[1-6]|INPUT|SELECT|TEXTAREA|BUTTON|FORM)$/.test(sibling.tagName) ||
      hasControls(sibling);
    let node: Element | null = el;
    for (let depth = 0; node && depth < 3; depth += 1) {
      let sibling = node.nextElementSibling;
      let ended = false;
      for (let hops = 0; sibling && hops < 2; hops += 1) {
        if (endsHelp(sibling)) {
          ended = true;
          break;
        }
        const text = textOf(sibling);
        if (text && text.length <= 300) parts.push(text);
        sibling = sibling.nextElementSibling;
      }
      if (ended) break;
      node = node.parentElement;
      // Don't climb into a container that holds other fields too.
      if (node && node.querySelectorAll("input:not([type=hidden]), select, textarea").length > 1) break;
    }
    return cap(norm(parts.join(" ")), 600);
  };

  const fieldLabels = (el: Element): Record<string, string> => {
    const doc = el.getRootNode() as Document | ShadowRoot;
    const out: Record<string, string> = {};
    const labels = (el as HTMLInputElement).labels;
    if (labels) {
      for (const label of Array.from(labels)) {
        const text = labelText(label);
        if (!text) continue;
        if (label.contains(el)) out.labelWrap = out.labelWrap || text;
        else out.labelFor = out.labelFor || text;
      }
    }
    out.labelledBy = byIds(doc, el.getAttribute("aria-labelledby"));
    out.ariaLabel = norm(el.getAttribute("aria-label"));
    out.question = questionText(el);
    out.placeholder = norm(el.getAttribute("placeholder") || el.getAttribute("aria-placeholder"));
    out.name = norm(el.getAttribute("name"));
    out.title = norm(el.getAttribute("title"));
    return out;
  };

  // ── refs ─────────────────────────────────────────────────────────────────
  // The isolated world's global holds the ref → element map, which the page
  // can't read or rewrite. The DOM attribute only keeps refs stable if the
  // world is rebuilt (debugger re-attach) on the same document.
  type Registry = { byRef: Map<string, WeakRef<Element>>; byEl: WeakMap<Element, string>; next: number };
  const globalScope = window as any;
  const registry: Registry =
    globalScope.__collabuteRefs ||
    (globalScope.__collabuteRefs = { byRef: new Map(), byEl: new WeakMap(), next: 0 });
  const register = (el: Element, ref: string) => {
    registry.byRef.set(ref, new WeakRef(el));
    registry.byEl.set(el, ref);
    const num = Number(ref.slice(1));
    if (num > registry.next) registry.next = num;
  };
  const liveRef = (ref: string): Element | null => {
    const el = registry.byRef.get(ref)?.deref();
    return el && el.isConnected ? el : null;
  };
  const initRefs = () => {
    for (const doc of docs) {
      doc.querySelectorAll(`[${REF_ATTR}]`).forEach((n) => {
        const num = Number((n.getAttribute(REF_ATTR) || "").replace(/^e/, ""));
        if (Number.isFinite(num) && num > registry.next) registry.next = num;
      });
    }
  };
  const refFor = (el: Element): string => {
    const known = registry.byEl.get(el);
    if (known && liveRef(known) === el) return known;
    const attr = el.getAttribute(REF_ATTR);
    if (attr && /^e\d+$/.test(attr) && !liveRef(attr)) {
      register(el, attr);
      return attr;
    }
    registry.next += 1;
    const ref = `e${registry.next}`;
    register(el, ref);
    el.setAttribute(REF_ATTR, ref);
    return ref;
  };
  const findRef = (ref: string): Element | null => {
    if (!/^e\d+$/.test(ref)) return null;
    const known = liveRef(ref);
    if (known) return known;
    if (registry.byRef.has(ref)) return null; // that element is gone
    // Fallback for a rebuilt world: trust the attribute once, then remember it.
    for (const doc of docs) {
      const found = doc.querySelector(`[${REF_ATTR}="${ref}"]`);
      if (found && !registry.byEl.has(found)) {
        register(found, ref);
        return found;
      }
    }
    return null;
  };

  // ── element classification ──────────────────────────────────────────────
  const TEXTLIKE = new Set([
    "", "text", "email", "tel", "url", "search", "number", "password",
    "date", "datetime-local", "time", "month", "week",
  ]);
  const BUTTON_INPUTS = new Set(["submit", "button", "reset", "image"]);

  type Kind = "input" | "textarea" | "editable" | "select" | "radio" | "checkbox" | "file" | "button" | "link";

  const kindOf = (el: Element): Kind | null => {
    const tag = el.tagName;
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (tag === "INPUT") {
      const type = ((el as HTMLInputElement).type || "text").toLowerCase();
      if (type === "hidden") return null;
      if (type === "radio") return "radio";
      if (type === "checkbox") return "checkbox";
      if (type === "file") return "file";
      if (BUTTON_INPUTS.has(type)) return "button";
      if (TEXTLIKE.has(type)) return "input";
      return null; // range, color: not supported in phase 1
    }
    if (tag === "TEXTAREA") return "textarea";
    if (tag === "SELECT") return "select";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "A" && el.hasAttribute("href")) return "link";
    const html = el as HTMLElement;
    if (html.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return "editable";
    if (role === "textbox") return "editable";
    // Native radios inside an ARIA radiogroup are reported as their own group.
    if (role === "radiogroup") return el.querySelector("input[type=radio]") ? null : "radio";
    if (role === "checkbox" || role === "switch") return "checkbox";
    if (
      role === "button" ||
      role === "tab" ||
      role === "menuitem" ||
      role === "menuitemcheckbox" ||
      role === "menuitemradio" ||
      role === "option" ||
      role === "treeitem" ||
      role === "combobox"
    ) {
      return "button";
    }
    if (role === "searchbox") return "editable";
    if (role === "link") return "link";
    // A plain box an app made clickable (focusable or with a click handler,
    // pointer cursor, no controls inside): list rows, cards, chips.
    if (!role && (el.hasAttribute("onclick") || (el.hasAttribute("tabindex") && Number(el.getAttribute("tabindex")) >= 0))) {
      return clickableBox(el) ? "button" : null;
    }
    return null;
  };

  function clickableBox(el: Element): boolean {
    if (el === el.ownerDocument.body || el === el.ownerDocument.documentElement) return false;
    const view = el.ownerDocument.defaultView;
    if (!view || view.getComputedStyle(el).cursor !== "pointer") return false;
    if (el.querySelector(CORE_INTERACTIVE_SELECTOR)) return false;
    const text = norm((el as HTMLElement).innerText || el.textContent);
    return text.length > 0 && text.length <= 200;
  }

  const isReadOnly = (el: Element): boolean =>
    (el as HTMLInputElement).readOnly === true || el.getAttribute("aria-readonly") === "true";

  const smallBox = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    return rect.width < 6 || rect.height < 6;
  };

  // Visible stand-in for visually hidden radios/checkboxes (custom styling).
  const visualFor = (el: Element): Element => {
    if (!smallBox(el) && isVisible(el)) return el;
    const labels = (el as HTMLInputElement).labels;
    if (labels) {
      for (const label of Array.from(labels)) {
        if (isVisible(label) && !smallBox(label)) return label;
      }
    }
    const parent = el.parentElement;
    if (parent && isVisible(parent) && !smallBox(parent)) return parent;
    return el;
  };

  const usable = (el: Element, kind: Kind): boolean => {
    if (isDisabled(el)) return false;
    if ((kind === "radio" || kind === "checkbox") && el.tagName === "INPUT") {
      return isVisible(visualFor(el));
    }
    return isVisible(el);
  };

  // Members of a radio group. Ref sits on the first native radio, or on the
  // role=radiogroup container for ARIA widgets.
  const radioMembers = (el: Element): Element[] => {
    if (el.tagName === "INPUT") {
      const input = el as HTMLInputElement;
      if (!input.name) return [input];
      const scope: ParentNode = input.form || input.ownerDocument;
      return Array.from(scope.querySelectorAll("input[type=radio]")).filter(
        (r) => (r as HTMLInputElement).name === input.name && (r as HTMLInputElement).form === input.form
      );
    }
    return Array.from(el.querySelectorAll("[role=radio]"));
  };
  const radioOptionLabel = (member: Element): string => {
    if (member.tagName === "INPUT") {
      const labels = (member as HTMLInputElement).labels;
      if (labels && labels.length) {
        const text = labelText(labels[0]);
        if (text) return text;
      }
      const aria = norm(member.getAttribute("aria-label"));
      if (aria) return aria;
      const next = member.nextSibling;
      const sibling = norm(next ? next.textContent : "");
      return sibling || norm((member as HTMLInputElement).value);
    }
    return norm(member.getAttribute("aria-label")) || textOf(member);
  };
  const radioChecked = (member: Element): boolean =>
    member.tagName === "INPUT"
      ? (member as HTMLInputElement).checked
      : member.getAttribute("aria-checked") === "true";

  const groupLabels = (el: Element, members: Element[]): Record<string, string> => {
    const doc = el.getRootNode() as Document | ShadowRoot;
    const container =
      el.getAttribute("role") === "radiogroup" ? el : el.closest("[role=radiogroup]");
    const fieldset = (members[0] || el).closest("fieldset");
    const legend = fieldset ? fieldset.querySelector("legend") : null;
    // The question sits before the first option's wrapper, not before the option itself.
    let anchor: Element = members[0] || el;
    const commonParent = members.length > 1 ? members[0].parentElement : null;
    if (commonParent && members.every((m) => commonParent.contains(m))) anchor = commonParent;
    else {
      let node: Element | null = anchor.parentElement;
      while (node && !members.every((m) => node!.contains(m))) node = node.parentElement;
      if (node) anchor = node;
    }
    return {
      labelledBy: container ? byIds(doc, container.getAttribute("aria-labelledby")) : "",
      ariaLabel: container ? norm(container.getAttribute("aria-label")) : "",
      legend: legend ? textOf(legend) : "",
      question: questionText(anchor),
      name: norm(el.getAttribute("name")),
    };
  };

  const checkboxChecked = (el: Element): boolean =>
    el.tagName === "INPUT" ? (el as HTMLInputElement).checked : el.getAttribute("aria-checked") === "true";

  // value="" options are placeholders ("Select…"): not an answer, not a choice.
  const isPlaceholderOption = (option: HTMLOptionElement): boolean => option.value === "";
  const selectedLabel = (select: HTMLSelectElement): string => {
    const option = select.selectedOptions && select.selectedOptions[0];
    return option && !isPlaceholderOption(option) ? norm(option.label || option.text) : "";
  };

  const buttonType = (el: Element): string => {
    if (el.tagName === "BUTTON") {
      const attr = (el.getAttribute("type") || "").toLowerCase();
      if (attr === "button" || attr === "reset") return attr;
      return (el as HTMLButtonElement).form ? "submit" : "button";
    }
    if (el.tagName === "INPUT") {
      const type = (el as HTMLInputElement).type.toLowerCase();
      return type === "image" ? "submit" : type;
    }
    return "button";
  };

  const isFormDefault = (el: Element): boolean => {
    const form = (el as HTMLButtonElement).form;
    if (!form) return false;
    const candidates = Array.from(
      form.querySelectorAll("button, input[type=submit], input[type=image]")
    ).filter((b) => buttonType(b) === "submit");
    return candidates[0] === el;
  };

  const valueOf = (el: Element, kind: Kind): string => {
    switch (kind) {
      case "input":
      case "textarea":
        return (el as HTMLInputElement).value ?? "";
      case "editable":
        return norm((el as HTMLElement).innerText);
      case "select":
        return el.tagName === "SELECT" ? selectedLabel(el as HTMLSelectElement) : "";
      case "radio": {
        const checked = radioMembers(el).find(radioChecked);
        return checked ? radioOptionLabel(checked) : "";
      }
      case "checkbox":
        return checkboxChecked(el) ? "true" : "false";
      default:
        return "";
    }
  };

  const describe = (el: Element, kind: Kind, section: string): any => {
    const out: any = {
      ref: refFor(el),
      kind,
      tag: el.tagName.toLowerCase(),
      section,
      labels: {},
    };
    if (el.tagName === "INPUT") out.inputType = ((el as HTMLInputElement).type || "text").toLowerCase();
    out.name = el.getAttribute("name") || undefined;
    out.id = el.id || undefined;
    out.autocomplete = el.getAttribute("autocomplete") || undefined;
    out.required =
      (el as HTMLInputElement).required === true || el.getAttribute("aria-required") === "true" || undefined;

    if (kind === "button" || kind === "link") {
      const anyEl = el as HTMLInputElement;
      let text = textOf(el);
      if (!text && el.tagName === "INPUT") text = norm(anyEl.value);
      if (!text) {
        const img = el.querySelector("img[alt]");
        text = img ? norm(img.getAttribute("alt")) : "";
      }
      out.labels = {
        ariaLabel: norm(el.getAttribute("aria-label")),
        labelledBy: byIds(el.getRootNode() as Document | ShadowRoot, el.getAttribute("aria-labelledby")),
        text: cap(text, 200),
        title: norm(el.getAttribute("title")),
        name: out.name,
      };
      if (kind === "link") out.href = (el as HTMLAnchorElement).href || el.getAttribute("href") || undefined;
      if (kind === "button") {
        out.buttonType = buttonType(el);
        out.isFormDefault = out.buttonType === "submit" && isFormDefault(el);
      }
      gmailFlags(out, [el], kind);
      return out;
    }

    if (kind === "radio") {
      const members = radioMembers(el).filter((m) => !isDisabled(m));
      // [pre-release review] A radio's options are clicked too (browserFill).
      gmailFlags(out, [el, ...members], kind);
      out.labels = groupLabels(el, members);
      out.options = members.map(radioOptionLabel).filter(Boolean).slice(0, 50);
      out.value = valueOf(el, kind);
      out.required = out.required || members.some((m) => (m as HTMLInputElement).required) || undefined;
      return out;
    }

    out.labels = fieldLabels(el);
    out.helpText = helpText(el);
    if (kind === "select" && el.tagName === "SELECT") {
      out.options = Array.from((el as HTMLSelectElement).options)
        .filter((o) => (!o.disabled || o.selected) && !isPlaceholderOption(o))
        .map((o) => norm(o.label || o.text))
        .filter(Boolean)
        .slice(0, 80);
    }
    if (kind === "checkbox") {
      out.checked = checkboxChecked(el);
      // [pre-release review] browserFill clicks checkboxes too.
      gmailFlags(out, [el], kind);
    } else out.value = cap(valueOf(el, kind), 500);
    const max = (el as HTMLInputElement).maxLength;
    if (typeof max === "number" && max > 0) out.maxLength = max;
    return out;
  };

  const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6, [role=heading]";
  const INTERACTIVE_SELECTOR = [
    CORE_INTERACTIVE_SELECTOR,
    // Plain boxes made clickable; kindOf keeps only real ones (clickableBox).
    "[onclick]:not([role])", "[tabindex]:not([role]):not([tabindex^='-'])",
  ].join(", ");

  const snapshot = () => {
    const elements: any[] = [];
    const seenGroups = new Set<Element>();
    let links = 0;
    let omittedLinks = 0;
    for (const doc of docs) {
      let section = "";
      const nodes = doc.querySelectorAll(`${HEADING_SELECTOR}, ${INTERACTIVE_SELECTOR}`);
      for (const node of Array.from(nodes)) {
        if (elements.length >= MAX_ELEMENTS) break;
        if (node.matches(HEADING_SELECTOR)) {
          if (isVisible(node)) {
            const text = cap(textOf(node), 160);
            if (text) section = text;
          }
          continue;
        }
        const kind = kindOf(node);
        if (!kind) continue;
        // Radios inside an ARIA radiogroup are reported through the group.
        if (node.getAttribute("role") === "radio") continue;
        if (!usable(node, kind)) continue;
        if ((kind === "input" || kind === "textarea" || kind === "editable") && isReadOnly(node)) continue;
        if (kind === "radio") {
          const members = radioMembers(node);
          const key = node.tagName === "INPUT" ? members[0] || node : node;
          if (seenGroups.has(key)) continue;
          seenGroups.add(key);
          elements.push(describe(key, kind, section));
          continue;
        }
        // Links within the app (#chat, javascript:) are its controls, like
        // Telegram's chat rows; only links to other pages are capped.
        const href = node.getAttribute("href") || "";
        if (kind === "link" && !/^(#|javascript:)/i.test(href.trim())) {
          if (links >= MAX_LINKS) {
            omittedLinks += 1;
            continue;
          }
          links += 1;
        }
        elements.push(describe(node, kind, section));
      }
    }
    return {
      title: document.title || "",
      url: location.href,
      elements,
      unreadableFrames: unreadableFrames.slice(0, 10),
      omittedLinks,
    };
  };

  // ── readable markdown ─────────────────────────────────────────────────────
  const read = (maxChars: number) => {
    const limit = Math.max(500, Math.min(Number(maxChars) || 20000, 100000));
    const budget = limit * 1.2;
    const blocks: string[] = [];
    let size = 0;
    const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS", "IFRAME", "OBJECT", "VIDEO", "AUDIO", "HEAD", "INPUT", "SELECT", "TEXTAREA", "BUTTON"]);
    const root =
      document.querySelector("main, [role=main]") ||
      (document.querySelectorAll("article").length === 1 ? document.querySelector("article") : null) ||
      document.body;
    if (!root) return { markdown: "", truncated: false };
    const skipChrome = root === document.body;

    const push = (block: string) => {
      const text = block.replace(/[ \t]+\n/g, "\n").trim();
      if (!text) return;
      blocks.push(text);
      size += text.length + 2;
    };

    const inline = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return (node.textContent || "").replace(/\s+/g, " ");
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const el = node as Element;
      if (SKIP.has(el.tagName.toUpperCase())) return "";
      if (!isVisible(el) && el.tagName !== "BR") return "";
      const inner = () => Array.from(el.childNodes).map(inline).join("");
      switch (el.tagName) {
        case "BR":
          return "\n";
        case "A": {
          const text = norm(inner());
          const href = (el as HTMLAnchorElement).href;
          if (!text) return "";
          return href && /^https?:/.test(href) ? `[${text}](${href})` : text;
        }
        case "STRONG":
        case "B": {
          const text = norm(inner());
          return text ? `**${text}** ` : "";
        }
        case "EM":
        case "I": {
          const text = norm(inner());
          return text ? `_${text}_ ` : "";
        }
        case "CODE": {
          const text = norm(el.textContent);
          return text ? `\`${text}\`` : "";
        }
        case "IMG":
          return "";
        default:
          return inner();
      }
    };

    const isBlock = (el: Element): boolean => {
      const view = el.ownerDocument.defaultView;
      if (!view) return true;
      const display = view.getComputedStyle(el).display;
      return !(display === "inline" || display === "inline-block" || display === "contents" || display === "inline-flex");
    };

    const listLines = (list: Element, depth: number): string[] => {
      const lines: string[] = [];
      let index = 1;
      for (const li of Array.from(list.children)) {
        if (li.tagName !== "LI" || !isVisible(li)) continue;
        const own = Array.from(li.childNodes)
          .filter((n) => !(n.nodeType === Node.ELEMENT_NODE && /^(UL|OL)$/.test((n as Element).tagName)))
          .map(inline)
          .join("");
        const bullet = list.tagName === "OL" ? `${index}.` : "-";
        index += 1;
        lines.push(`${"  ".repeat(depth)}${bullet} ${norm(own)}`);
        for (const nested of Array.from(li.children)) {
          if (/^(UL|OL)$/.test(nested.tagName)) lines.push(...listLines(nested, depth + 1));
        }
      }
      return lines;
    };

    const walk = (el: Element, listDepth: number) => {
      if (size > budget) return;
      const tag = el.tagName;
      if (SKIP.has(tag.toUpperCase())) return;
      if (skipChrome && (tag === "NAV" || tag === "FOOTER" || tag === "ASIDE" || el.getAttribute("role") === "navigation")) return;
      if (!isVisible(el)) return;
      if (/^H[1-6]$/.test(tag)) {
        push(`${"#".repeat(Number(tag[1]))} ${norm(inline(el))}`);
        return;
      }
      if (tag === "UL" || tag === "OL") {
        push(listLines(el, listDepth).join("\n"));
        return;
      }
      if (tag === "TABLE") {
        const rows = Array.from((el as HTMLTableElement).rows).slice(0, 60);
        const lines = rows.map((row) =>
          `| ${Array.from(row.cells).map((c) => norm(inline(c)).replace(/\|/g, "\\|")).join(" | ")} |`
        );
        if (lines.length > 1) {
          const cols = rows[0].cells.length;
          lines.splice(1, 0, `|${" --- |".repeat(Math.max(cols, 1))}`);
        }
        push(lines.join("\n"));
        return;
      }
      if (tag === "PRE") {
        push(`\`\`\`\n${(el.textContent || "").trim()}\n\`\`\``);
        return;
      }
      if (tag === "BLOCKQUOTE") {
        push(norm(inline(el)).split("\n").map((l) => `> ${l}`).join("\n"));
        return;
      }
      // Generic container: flush inline runs between block children.
      let run = "";
      const flush = () => {
        const text = run.replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();
        if (text) push(text);
        run = "";
      };
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.ELEMENT_NODE && isBlock(child as Element)) {
          flush();
          walk(child as Element, listDepth);
        } else {
          run += inline(child);
        }
      }
      flush();
    };

    walk(root, 0);
    let markdown = blocks.join("\n\n");
    let truncated = false;
    if (markdown.length > limit) {
      const cut = markdown.lastIndexOf("\n", limit);
      markdown = markdown.slice(0, cut > limit * 0.6 ? cut : limit);
      truncated = true;
    } else if (size > budget) {
      truncated = true;
    }
    if (unreadableFrames.length) {
      markdown += `\n\n${unreadableFrames.map((f) => `[iframe: not readable] ${f}`).join("\n")}`;
    }
    return { markdown, truncated };
  };

  // ── actions ─────────────────────────────────────────────────────────────
  const frameOffset = (el: Element) => {
    let x = 0;
    let y = 0;
    let view = el.ownerDocument.defaultView;
    while (view && view.frameElement) {
      const frame = view.frameElement as HTMLElement;
      const rect = frame.getBoundingClientRect();
      x += rect.left + frame.clientLeft;
      y += rect.top + frame.clientTop;
      view = frame.ownerDocument.defaultView;
    }
    return { x, y };
  };

  const pointFor = (el: Element) => {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" as ScrollBehavior });
    const rect = el.getBoundingClientRect();
    const offset = frameOffset(el);
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y);
    const obscured = !hit || !(hit === el || el.contains(hit) || hit.contains(el) || (hit as any).control === el);
    return {
      x: Math.round(x + offset.x),
      y: Math.round(y + offset.y),
      width: rect.width,
      height: rect.height,
      obscured,
    };
  };

  /**
   * Clicks the way a mouse does: pointer and mouse down/up, then click. Many
   * web apps (Telegram's chat list, menus, React Aria buttons) act on
   * pointerdown or mousedown and ignore a bare element.click().
   */
  const pressLikeAUser = (el: HTMLElement) => {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" as ScrollBehavior });
    const rect = el.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    // The event goes to the innermost element under the point, as a real click would.
    const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(clientX, clientY);
    const target = hit && el.contains(hit) ? (hit as HTMLElement) : el;
    const view = el.ownerDocument.defaultView ?? window;
    const mouse = { bubbles: true, cancelable: true, composed: true, view, clientX, clientY, button: 0 };
    const pointer = { ...mouse, pointerId: 1, pointerType: "mouse", isPrimary: true };
    const Pointer = (view as any).PointerEvent ?? MouseEvent;
    target.dispatchEvent(new Pointer("pointerover", pointer));
    target.dispatchEvent(new MouseEvent("mouseover", mouse));
    target.dispatchEvent(new Pointer("pointerdown", { ...pointer, buttons: 1 }));
    target.dispatchEvent(new MouseEvent("mousedown", { ...mouse, buttons: 1 }));
    el.focus?.({ preventScroll: true });
    target.dispatchEvent(new Pointer("pointerup", pointer));
    target.dispatchEvent(new MouseEvent("mouseup", mouse));
    target.click();
  };

  const findOption = (options: string[], wanted: string): number => {
    const target = norm(wanted).toLowerCase();
    let index = options.findIndex((o) => o.toLowerCase() === target);
    if (index < 0) index = options.findIndex((o) => o.toLowerCase().startsWith(target));
    if (index < 0 && target.length >= 2) index = options.findIndex((o) => o.toLowerCase().includes(target));
    return index;
  };

  const activeDeep = (): Element | null => {
    let active: Element | null = document.activeElement;
    for (let i = 0; i < 10 && active; i += 1) {
      let inner: Element | null = null;
      if (active.tagName === "IFRAME" || active.tagName === "FRAME") {
        try {
          inner = (active as HTMLIFrameElement).contentDocument?.activeElement ?? null;
        } catch {
          inner = null;
        }
      } else {
        inner = shadowOf(active)?.activeElement ?? null;
      }
      if (!inner || inner === active) break;
      active = inner;
    }
    return active;
  };

  const rootText = (root: Document | ShadowRoot): string => {
    if ("body" in root) return root.body ? (root.body as HTMLElement).innerText : "";
    return Array.from(root.children)
      .map((child) => (child as HTMLElement).innerText ?? child.textContent ?? "")
      .join(" ");
  };

  const fire = (el: Element, type: string) =>
    el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));

  // Native setter so frameworks that track the value property see a change.
  const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    const proto = Object.getPrototypeOf(el);
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && descriptor.set) descriptor.set.call(el, value);
    else el.value = value;
  };

  // ── Gmail draft: the compose around its own Send ─────────────────────────
  // Every Gmail hook is here, so a Gmail change is a one-place fix. Unless
  // marked otherwise they're InboxSDK's (github.com/InboxSDK/InboxSDK at
  // 5c87965: views/gmail-compose-view.ts, gmail-compose-view/page-parser.ts,
  // get-recipients.ts, gmail-driver/setup-compose-view-driver-stream.ts), and
  // none is an English label, so they hold in every locale:
  //   compose     the nearest [role=dialog] (popup, full screen) or
  //               div[role=region] (inline reply) around the element that
  //               holds a form, and exactly one subject and one body
  //   send        .IZ .Up div > div[role=button], not .Uo (Send & Archive) or
  //               [aria-haspopup=true] (the schedule menu); the only one there
  //   sendArchive .IZ .Up div > div[role=button].Uo, Send & Archive (a
  //               reply's); read and checked exactly like send
  //   moreSend    .IZ .Up div > [role=button][aria-haspopup=true], the arrow
  //               beside Send that opens the schedule menu
  //   schedule    [selector=scheduledSend], the menu's "Schedule send"
  //   subject     input[name=subjectbox]
  //   body        .Ap [g_editable=true], read as plain text (innerText)
  //   from        input[name="from"]; the From picker's choices are
  //               div.J-M.jQjAxd.J-M-awS[role=menu] > div.SK.AX >
  //               div[value][role=menuitem] (from-manager.ts). Without a
  //               picker (one account) and without the input, from is "".
  //   recipients  current UI: .GS .anm[name=to|cc|bcc] [role=listbox]
  //               [role=option][data-name], the address on data-hovercard-id,
  //               the name on data-name. No hidden inputs here: chips are the
  //               truth. Older UI: the .GS tr holding textarea.vO[name=to] or
  //               input[name=to], one .vR > input[type=hidden] per chip
  //               ("Name <addr>").
  //   cover       .aoD.hl, a reply's collapsed recipient summary. It doesn't
  //               take chips out of the DOM, but if it shows a count the
  //               chips don't match, the chips aren't trusted.
  // From memory, NOT InboxSDK, so the least certain hooks here; if Gmail
  // renames them, what they guard goes unnoticed:
  //   attachment  [name=attach], .dL (and any img in the body)
  //   trimmed     .ajR, the "show trimmed content" toggle of a quoted reply
  //   compose     any Gmail dialog opened while a compose is open: the
  //   dialog      schedule dialog (presets such as "Tomorrow morning", "Pick
  //               date & time"), "Send without a subject?", "Send anyway",
  //               Insert link. No hook is known, so it's matched loosely:
  //               see composeDialog below. "A compose is open" is told
  //               without the send hooks (a form plus a subject or editor).
  //   safe        a compose's controls Flow may press without a pause
  //   controls    (composeSafe): recipients (.GS), the body (.Ap), the
  //               formatting toolbar (.J-Z-I, .J-Z-M-I), the bottom bar's
  //               attach/insert icons (.aaA, .wG), the title bar's
  //               close/minimize/full screen (.Hm, img.Ha/.Hl/.Hq), Discard
  //               (.og). A miss only means a hand-off: any other button,
  //               link, checkbox or radio in a compose is the user's
  //               (gmail-unknown-control), so a renamed Send in any language
  //               isn't pressed unasked. An area counts only with what it
  //               holds in Gmail (composeSafeAreaHolds) and none of the
  //               compose's bottom buttons; a control only on the element
  //               itself, wrapping no other button, with no send-like text
  //               (see unknownComposeControl).
  //   compose     [review round 4] with no [role=dialog]/div[role=region]
  //   fallback    compose anywhere on the page, the nearest ancestor holding
  //               a form with a subject box or recipient field, and an
  //               editor (composeRoot). Unverified on real Gmail: the
  //               release guide's manual check records whether it's needed.
  // Anything unsure is no draft. Flow in Chrome then hands the press to the
  // user (they press Send in Gmail); it never asks a plain "Send?".
  // The reason (DraftSkipReason) names a check, never an address or any text.
  //
  // Send controls (sendControl): send, Send & Archive ([role=button].Uo),
  // every schedule control (scheduleControl) and every compose dialog's
  // control (composeDialog) are submit-like whatever their label says, since
  // the label is localized ("Senden", "ارسال", "送信") and SUBMIT_TEXT only
  // knows English. describe() reports them as gmailSend; schedule controls
  // also as gmailSchedule and dialog controls as gmailDialog, which Flow
  // never presses (it hands them to the user). A missed hook here means a
  // click without approval, so these are matched loosely (anywhere on the
  // page), and any other compose button is gmailUnknownControl.
  const GMAIL = {
    composeRoot: "[role=dialog], div[role=region]",
    send: ".IZ .Up div > div[role=button]:not(.Uo):not([aria-haspopup=true])",
    // [store review] Send & Archive inside a compose's own toolbar.
    sendArchive: ".IZ .Up div > div[role=button].Uo:not([aria-haspopup=true])",
    moreSend: ".IZ .Up div > [role=button][aria-haspopup=true], .IZ .Up .hG[role=button]",
    subject: "input[name=subjectbox]",
    body: ".Ap [g_editable=true]",
    from: 'input[name="from"]',
    // [store review] The From picker's choices: present only with several aliases.
    fromChoice: "div.J-M.jQjAxd.J-M-awS[role=menu] > div.SK.AX > div[value][role=menuitem]",
    fields: ["to", "cc", "bcc"],
    recipients: ".GS",
    row: (field: string) => `.anm[name="${field}"]`,
    listbox: "[role=listbox]",
    chip: "[role=option]",
    oldBox: (field: string) => `textarea.vO[name="${field}"], input[name="${field}"]`,
    oldChip: ".vR",
    oldChipInput: "input[type=hidden]",
    cover: ".aoD.hl",
    attachment: "[name=attach], .dL",
    trimmed: ".ajR",
    sendAndArchive: "[role=button].Uo",
    // [store review] InboxSDK's getScheduleSendButton: any element, not only a menuitem.
    scheduleSend: "[selector=scheduledSend]",
    dialog: "[role=dialog], [role=alertdialog]",
    // Every chip or token a recipient area can hold, read or not.
    recipientToken: "[role=option], .vR, [data-hovercard-id]",
    // [final review] What carries a person's name, an address or a file name
    // rather than a control's label: chips, suggestions, attachment chips.
    // (Every [role=option], so every suggestion of a [role=listbox], is a recipientToken.)
    namedItem: "[role=option], .vR, [data-hovercard-id], .dL",
    // [pre-release review] Areas, and controls, of a compose that never send.
    composeSafeArea: ".GS, .Ap, .Hm",
    // [review round 4] What each area holds in Gmail; without it, it's not that area.
    composeSafeAreaHolds: {
      GS: '.anm[name], [role=listbox], textarea.vO',
      Ap: "[g_editable=true]",
      Hm: "img.Ha, img.Hl, img.Hq",
    } as Record<string, string>,
    // [review round 4] No [command]: which values Gmail uses isn't known, and
    // its formatting buttons carry the toolbar classes (.J-Z-I, .J-Z-M-I) too.
    composeSafe: ".J-Z-I, .J-Z-M-I, .aaA, .wG, img.Ha, img.Hl, img.Hq, .og",
    // [review round 3] What makes a compose root a compose, send hooks aside.
    composeEditor: "input[name=subjectbox], [g_editable=true], [contenteditable=''], [contenteditable=true]",
    // [review round 4] An editor (the body), and a field only a compose's form holds.
    bodyEditor: "[g_editable=true], [contenteditable=''], [contenteditable=true]",
    composeField:
      'input[name=subjectbox], .anm[name], textarea.vO, input[name="to"], input[name="cc"], input[name="bcc"]',
    // Anything a click could press, to tell a safe control from a wrapper.
    clickable:
      "button, a[href], input[type=button], input[type=submit], [role=button], [role=link], [role=menuitem], " +
      '[role=checkbox], [role=radio], [role=option], [tabindex]:not([tabindex^="-"])',
  };
  // [review round 4] "Send" in Gmail's languages, matched on a control's text
  // and labels. Whole words in scripts with spaces; substrings in the rest.
  const SEND_TEXT = new RegExp(
    "(?<![\\p{L}\\p{N}\\p{M}])(?:" +
      [
        "send", "sende", "senda", "senden", "absenden", "versenden", "envoyer", "envoi", "enviar", "envia",
        "envie", "envíe", "invia", "inviare", "invio", "verzenden", "verzend", "versturen", "verstuur",
        "skicka", "lähetä", "küldés", "küld", "gönder", "göndər", "wyślij", "wysłać", "odeslat", "odeslání",
        "odoslať", "poslať", "pošlji", "pošalji", "trimite", "trimiteți", "saada", "sūtīt", "siųsti",
        "bidali", "dërgo", "kirim", "hantar", "ipadala", "gửi", "tuma", "stuur", "yuborish", "отправить",
        "отправка", "отправь", "надіслати", "надіслать", "изпрати", "изпращане", "пошаљи", "испрати",
        "илгээх", "жіберу", "αποστολή", "στείλε", "שלח", "שליחה", "إرسال", "ارسال", "أرسل", "بفرست",
        "بھیجیں", "भेजें", "भेजो", "पाठवा", "পাঠান", "পাঠাও", "ਭੇਜੋ", "મોકલો", "அனுப்பு", "పంపు", "పంపండి",
        "ಕಳುಹಿಸಿ", "അയയ്ക്കുക", "යවන්න", "გაგზავნა", "ուղարկել", "ላክ",
      ].join("|") +
      ")(?![\\p{L}\\p{N}\\p{M}])|" +
      ["送信", "发送", "發送", "传送", "傳送", "寄出", "送出", "보내기", "전송", "ส่ง", "ສົ່ງ", "ផ្ញើ", "ပို့"].join("|"),
    "iu",
  );
  const sendText = (el: Element): boolean =>
    [
      el.getAttribute("aria-label"),
      el.getAttribute("title"),
      el.getAttribute("data-tooltip"),
      el.getAttribute("alt"),
      cap(norm(el.textContent), 200),
    ].some((text) => Boolean(text) && SEND_TEXT.test(norm(text)));
  // [final review] An area's send-text scan: only the labels of its controls
  // (aria-label, title, data-tooltip, alt) and the text a control shows itself
  // (not a nested control's, nor a chip's, a suggestion's or an attachment's).
  // Anything that is or sits inside a chip, a suggestion or an attachment chip
  // carries a name, not a label ("Saada Ahmed", "전송희", "send-list.pdf"), and
  // isn't scanned at all.
  const controlSendText = (el: Element): boolean => {
    if (el.closest(GMAIL.namedItem)) return false;
    const labels = [el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("data-tooltip"), el.getAttribute("alt")];
    let own = "";
    const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode(); node && own.length < 400; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest(GMAIL.clickable) !== el || parent.closest(GMAIL.namedItem)) continue;
      own += ` ${node.nodeValue ?? ""}`;
    }
    return [...labels, cap(norm(own), 200)].some((text) => Boolean(text) && SEND_TEXT.test(norm(text)));
  };
  const isGmail = (): boolean => location.protocol === "https:" && location.hostname === "mail.google.com";
  // [review round 3] A compose, told without Gmail's send hooks (they may be
  // renamed): a compose root holding a form and a subject box or an editor.
  const holdsCompose = (node: Element): boolean =>
    Boolean(node.querySelector("form")) && Boolean(node.querySelector(GMAIL.composeEditor));
  // [review round 4] The page's composes as seen without a [role=dialog] or
  // div[role=region] around them: a form holding a subject box or recipient
  // field, paired with an editor. [final review] Only an editor held by one
  // of the form's ancestors up to COMPOSE_REACH levels above it: a stray
  // search form and an unrelated editor elsewhere on the page aren't a
  // compose. Read once per call (the page doesn't change within one).
  const COMPOSE_REACH = 6;
  type LooseCompose = { form: Element; editor: Element };
  const pageComposeCache = new WeakMap<Document, { roleRoot: boolean; composes: LooseCompose[] }>();
  const pageComposes = (doc: Document) => {
    let page = pageComposeCache.get(doc);
    if (!page) {
      const editors = Array.from(doc.querySelectorAll(GMAIL.bodyEditor));
      const composes: LooseCompose[] = [];
      for (const form of Array.from(doc.querySelectorAll("form")).filter((f) => f.querySelector(GMAIL.composeField))) {
        let node = form.parentElement;
        for (let level = 1; node && level <= COMPOSE_REACH; level++, node = node.parentElement) {
          const held = editors.filter((e) => node!.contains(e));
          if (held.length) {
            composes.push(...held.map((editor) => ({ form, editor })));
            break;
          }
        }
      }
      page = { roleRoot: Array.from(doc.querySelectorAll(GMAIL.composeRoot)).some(holdsCompose), composes };
      pageComposeCache.set(doc, page);
    }
    return page;
  };
  // A node holding a compose by the fallback: a paired form and editor.
  const holdsLooseCompose = (node: Element, page: ReturnType<typeof pageComposes>): boolean =>
    page.composes.some((c) => node.contains(c.form) && node.contains(c.editor));
  // [store review] A dialog opened while composing: the schedule dialog
  // (presets, "Pick date & time", its own "Schedule send"), "Send without
  // a subject?" ("Send anyway"), Insert link. Their markup isn't known, so:
  // any Gmail dialog that isn't a compose, while a compose is open
  // somewhere on the page. [pre-release review] Reported as its own flag
  // (gmailDialog), not as Schedule send: which dialog it is can't be told.
  // Flow hands its buttons to the user: one could send. [review round 3]
  // "A compose is open" no longer needs the send toolbar (.IZ .Up): with
  // renamed hooks no dialog would be flagged.
  const composeDialog = (el: Element): boolean => {
    if (!isGmail()) return false;
    const dialog = el.closest(GMAIL.dialog);
    if (!dialog || holdsCompose(dialog) || dialog.querySelector(".IZ .Up")) return false;
    if (dialog.closest("form") || dialog.closest(".IZ")) return false;
    if (Array.from(el.ownerDocument.querySelectorAll(GMAIL.composeRoot)).some((node) => !dialog.contains(node) && holdsCompose(node))) {
      return true;
    }
    // [review round 4] Or a compose without the role wrapper (composeRoot's
    // fallback). [final review] A paired form and editor, as there.
    const page = pageComposes(el.ownerDocument);
    return page.composes.some((c) => !dialog.contains(c.form) && !dialog.contains(c.editor));
  };
  // [store review] Schedule send: the arrow beside Send and its menu item.
  // Flow never presses these.
  const scheduleControl = (el: Element): boolean =>
    isGmail() && el.matches([GMAIL.moreSend, GMAIL.scheduleSend].join(", "));
  // One of Gmail's own send controls (see above), or a compose dialog's
  // button, on Gmail only.
  const sendControl = (el: Element): boolean =>
    isGmail() && (el.matches([GMAIL.send, GMAIL.sendAndArchive].join(", ")) || scheduleControl(el) || composeDialog(el));
  // [pre-release review] A button inside a compose that's neither a send
  // control nor a known safe one (see "safe controls" above): if Gmail
  // renames its hooks, Send in any language lands here, so it's the user's.
  // [review round 3] A safe match counts only inside the compose (an
  // ancestor of the compose matching a safe hook made everything safe), and
  // never in or around the send cluster (.IZ .Up). [review round 4] With
  // .IZ renamed too, the send cluster can't be told by its hooks, so:
  //   - an area (.GS, .Ap, .Hm) must hold what it holds in Gmail
  //     (composeSafeAreaHolds), and neither the form, the subject, any of the
  //     compose's last button group (bottomButtons: where Send sits) nor
  //     several buttons of which one reads as "send" in any language;
  //   - a control counts only on the element itself (never an ancestor),
  //     wraps no other button and doesn't read as "send";
  //   - anything in a dialog inside the compose is never safe;
  //   - a recipient suggestion (an option of the listbox a recipient input
  //     controls) is safe wherever in the compose its list sits.
  const unknownComposeControl = (el: Element): boolean => {
    if (!isGmail() || sendControl(el)) return false;
    const root = composeRoot(el);
    if (!root) return false;
    if (inComposeDialog(el)) return true;
    const inCompose = (match: Element | null): match is Element => Boolean(match) && match !== root && root.contains(match);
    const sendCluster = Array.from(root.querySelectorAll(".IZ .Up"));
    const nearSend = (match: Element) => sendCluster.some((c) => c.contains(match) || match.contains(c));
    const area = el.closest(GMAIL.composeSafeArea);
    if (inCompose(area) && !nearSend(area) && !area.closest(".IZ") && safeArea(area, root)) return false;
    if (recipientSuggestion(el, root)) return false;
    const safeControl =
      el.matches(GMAIL.composeSafe) && inCompose(el) && !nearSend(el) && !el.querySelector(GMAIL.clickable) && !sendText(el);
    return !safeControl;
  };
  // [review round 4] Inside a dialog that sits strictly inside a compose
  // (one opened in the form, the body or the toolbar). [final review] A
  // dialog that is itself a compose (or wraps one, such as the popup's own
  // [role=dialog] inside an outer role wrapper) isn't a nested dialog.
  const inComposeDialog = (el: Element): boolean => {
    const page = pageComposes(el.ownerDocument);
    for (let d = el.closest(GMAIL.dialog); d; d = d.parentElement?.closest(GMAIL.dialog) ?? null) {
      if (holdsCompose(d) || holdsLooseCompose(d, page)) continue;
      const outer = d.parentElement ? composeRoot(d.parentElement) : null;
      if (outer && (holdsCompose(outer) || holdsLooseCompose(outer, page))) return true;
    }
    return false;
  };
  const inEditor = (el: Element): boolean => Boolean(el.closest(GMAIL.bodyEditor));
  // [review round 4] The compose's last button group: the last control
  // outside the body and outside menus, lists and dialogs, and the controls
  // of its nearest ancestor holding several (never one holding the form, the
  // subject or the body). In Gmail it's the bottom bar, where Send sits.
  const bottomCache = new WeakMap<Element, Element[]>();
  const bottomButtons = (root: Element): Element[] => {
    const cached = bottomCache.get(root);
    if (cached) return cached;
    const buttons = Array.from(root.querySelectorAll(GMAIL.clickable)).filter((b) => !inEditor(b));
    const bar = buttons.filter((b) => !b.closest("[role=menu], [role=listbox]") && !(b.closest(GMAIL.dialog) && root.contains(b.closest(GMAIL.dialog))));
    const last = bar[bar.length - 1];
    let group: Element[] = last ? [last] : [];
    for (let node = last?.parentElement ?? null; node && node !== root; node = node.parentElement) {
      if (node.querySelector(`form, ${GMAIL.subject}, ${GMAIL.bodyEditor}`)) break;
      const held = buttons.filter((b) => node.contains(b));
      if (held.length > 1) {
        group = held;
        break;
      }
    }
    bottomCache.set(root, group);
    return group;
  };
  // [review round 4] An area that's really that area: see unknownComposeControl.
  const safeArea = (area: Element, root: Element): boolean => {
    if (area.querySelector(`form, .IZ, ${GMAIL.subject}`)) return false;
    for (const [name, holds] of Object.entries(GMAIL.composeSafeAreaHolds)) {
      if (area.classList.contains(name) && !area.querySelector(holds)) return false;
    }
    if (bottomButtons(root).some((b) => area.contains(b))) return false;
    const buttons = Array.from(area.querySelectorAll(GMAIL.clickable)).filter((b) => !inEditor(b));
    // [final review] Labels only, chips, suggestions and attachments skipped: see controlSendText.
    return !(buttons.length > 1 && buttons.some(controlSendText));
  };
  // [review round 4] An option of the listbox a recipient input (in a real
  // .GS of this compose) controls or owns: picking an autocomplete suggestion.
  // [final review] Its text isn't checked: it's a person's name or address
  // ("Saada Ahmed", "send@acme.com"), and an option of that list is never a Send.
  const recipientSuggestion = (el: Element, root: Element): boolean => {
    const listbox = el.matches("[role=option]") ? el.closest("[role=listbox]") : null;
    if (!listbox?.id || !root.contains(listbox) || el.querySelector(GMAIL.clickable)) return false;
    return Array.from(root.querySelectorAll(`${GMAIL.recipients} input`)).some((input) => {
      const area = input.closest(GMAIL.composeSafeArea);
      const ids = `${input.getAttribute("aria-controls") ?? ""} ${input.getAttribute("aria-owns") ?? ""}`.split(/\s+/);
      return Boolean(area) && area !== root && root.contains(area!) && safeArea(area!, root) && ids.includes(listbox.id);
    });
  };
  // describe()'s Gmail flags for a control and, for a radio group, its
  // options: any one flagged flags the element.
  const gmailFlags = (out: any, targets: Element[], kind: Kind) => {
    if (targets.some(sendControl)) out.gmailSend = true;
    // [store review] Schedule send: Flow hands it to the user, never presses it.
    if (targets.some(scheduleControl)) out.gmailSchedule = true;
    if (targets.some(composeDialog)) out.gmailDialog = true;
    // [review round 3] Links, checkboxes and radios are clicked too.
    const clicked = kind === "button" || kind === "link" || kind === "checkbox" || kind === "radio";
    if (clicked && !out.gmailSend && targets.some(unknownComposeControl)) out.gmailUnknownControl = true;
  };
  type DraftSkip = BrowserDraftSkipReason;
  type DraftRead = { site: "gmail"; from: string; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string };
  class Skip {
    constructor(readonly reason: DraftSkip) {}
  }
  const TYPABLE =
    "input:not([type]), input[type=''], input[type=text], input[type=email], input[type=search], input[type=url], input[type=tel], " +
    "textarea, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']";
  // Control, format (direction marks, zero-width), line/paragraph separators,
  // and everything else Unicode says renders as nothing (fillers, variation selectors).
  const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
  const isAddress = (value: string): boolean => /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/.test(value);
  // A name that could pass for an address or reorder the card is dropped.
  const recipientText = (address: string, name: string): string =>
    name && !/[<>@]/.test(name) && !INVISIBLE.test(name) && name.toLowerCase() !== address.toLowerCase()
      ? `${name} <${address}>`
      : address;
  const checkedAddress = (raw: string | null, fail: DraftSkip): string => {
    const value = (raw ?? "").trim();
    if (INVISIBLE.test(value)) throw new Skip("address-invisible");
    if (!isAddress(value)) throw new Skip(fail);
    return value;
  };
  // "Name <addr>", "\"Name, Jr.\" <addr>" or "addr". Anything that could be
  // two recipients (a bare comma, a second <, an @ in an unquoted name) fails.
  const parseRecipient = (value: string, fail: DraftSkip): string => {
    const angled = /^(.*?)\s*<([^<>]*)>$/s.exec(value.trim());
    if (!angled) return checkedAddress(value, fail);
    const address = checkedAddress(angled[2], fail);
    const raw = angled[1].trim();
    const quoted = /^"([^"]*)"$/.exec(raw);
    if (quoted ? /[<>]/.test(quoted[1]) : /[<>",;@]/.test(raw)) throw new Skip(fail);
    return recipientText(address, norm(quoted ? quoted[1] : raw));
  };
  const unique = <T,>(items: T[]): T[] => Array.from(new Set(items));
  // Shown, as far as inline and computed styles say, up to the compose.
  const shown = (el: Element, root: Element): boolean => {
    const view = el.ownerDocument.defaultView;
    for (let node: Element | null = el; node && node !== root.parentElement; node = node.parentElement) {
      if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") return false;
      const style = view?.getComputedStyle(node);
      if (style && (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")) {
        return false;
      }
    }
    return true;
  };
  // The nearest compose root around el that holds a form. [review round 4]
  // On Gmail with no such root holding a compose anywhere on the page (a
  // full-page ?view=cm compose, or a popped-out one, should Gmail drop the
  // role wrapper): the nearest ancestor holding a form with a subject box or
  // recipient field, and an editor. Too wide a root only hands controls off.
  const composeRoot = (el: Element): Element | null => {
    for (let node = el.closest(GMAIL.composeRoot); node; node = node.parentElement?.closest(GMAIL.composeRoot) ?? null) {
      if (node.querySelector("form")) return node;
    }
    if (!isGmail()) return null;
    const page = pageComposes(el.ownerDocument);
    if (page.roleRoot || !page.composes.length) return null;
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (holdsLooseCompose(node, page)) return node;
    }
    return null;
  };
  // The compose's recipient areas (.GS), outside the body.
  const recipientSections = (root: Element, body: Element): Element[] =>
    Array.from(root.querySelectorAll(GMAIL.recipients)).filter((n) => !body.contains(n));
  // A field's chips: the current UI's row, else the older UI's. [store
  // review] Every chip it reads (or judges empty) goes into `seen`, so
  // checkAllChipsRead can tell a chip no field accounts for.
  const fieldRecipients = (root: Element, body: Element, field: string, seen: Set<Element>): string[] => {
    const outsideBody = (n: Element) => !body.contains(n);
    const sections = recipientSections(root, body);
    const inSections = (selector: string) =>
      unique(sections.flatMap((s) => Array.from(s.querySelectorAll(selector)))).filter(outsideBody);
    const rows = inSections(GMAIL.row(field));
    // Older UI: a typing box (or a chip's hidden input) whose tr is in .GS.
    const oldRows = unique(
      inSections(GMAIL.oldBox(field))
        .map((box) => box.closest("tr"))
        .filter((tr): tr is HTMLTableRowElement => Boolean(tr) && sections.some((s) => s.contains(tr))),
    );
    if (rows.length + oldRows.length > 1) throw new Skip("recipient-row");
    if (rows.length === 1) {
      // As for the older UI: a row that wraps another field's row, the
      // subject or the body isn't one field's row.
      const others = [
        ...GMAIL.fields.filter((f) => f !== field).map((f) => GMAIL.row(f)),
        GMAIL.subject,
        GMAIL.body,
      ].join(", ");
      if (rows[0].querySelector(others) || rows[0].contains(body)) throw new Skip("recipient-row");
      const listboxes = Array.from(rows[0].querySelectorAll(GMAIL.listbox));
      if (listboxes.length > 1) throw new Skip("recipient-row");
      if (!listboxes.length) {
        if (rows[0].querySelector(GMAIL.chip)) throw new Skip("recipient-row");
        return [];
      }
      return Array.from(listboxes[0].querySelectorAll(GMAIL.chip)).map((chip) => {
        seen.add(chip);
        // InboxSDK reads [role=option][data-name]; any other option that
        // holds an address or text is a chip we can't read.
        if (!chip.hasAttribute("data-name")) {
          if (chip.hasAttribute("data-hovercard-id") || norm(chip.textContent)) throw new Skip("chip-without-address");
          return null;
        }
        const address = checkedAddress(chip.getAttribute("data-hovercard-id"), "chip-without-address");
        return recipientText(address, norm(chip.getAttribute("data-name")));
      }).filter((r): r is string => r !== null);
    }
    if (oldRows.length === 1) {
      const row = oldRows[0];
      const others = [
        ...GMAIL.fields.filter((f) => f !== field).map((f) => GMAIL.oldBox(f)),
        GMAIL.row(field),
        GMAIL.subject,
        GMAIL.body,
      ].join(", ");
      if (row.querySelector(others)) throw new Skip("recipient-row");
      return Array.from(row.querySelectorAll(GMAIL.oldChip)).map((chip) => {
        seen.add(chip);
        const inputs = Array.from(chip.children).filter((c) => c.matches(GMAIL.oldChipInput));
        if (inputs.length !== 1) throw new Skip("chip-without-address");
        if (inputs[0].getAttribute("name") !== field) throw new Skip("recipient-row");
        return parseRecipient((inputs[0] as HTMLInputElement).value, "chip-without-address");
      });
    }
    return [];
  };
  // [store review] Every chip or token in the recipient area must be one a
  // field read: a row we couldn't place (a renamed Bcc row, a new UI) would
  // otherwise hide its recipients from the card while Gmail sends to them.
  // A token inside a chip (its address span) counts as that chip.
  // [pre-release review] A token in the collapsed summary (cover, "To:
  // Alice, Bob") isn't a chip: checkCover holds it to the chips instead.
  // [review round 3] Only a summary inside this recipient area that holds
  // no recipient row or listbox: a "summary" around the rows isn't one.
  const inSummary = (section: Element, token: Element): boolean => {
    const cover = token.closest(GMAIL.cover);
    if (!cover || !section.contains(cover)) return false;
    const rows = [GMAIL.listbox, ...GMAIL.fields.flatMap((f) => [GMAIL.row(f), GMAIL.oldBox(f)])].join(", ");
    return !cover.querySelector(rows);
  };
  const checkAllChipsRead = (root: Element, body: Element, seen: Set<Element>) => {
    for (const section of recipientSections(root, body)) {
      for (const token of Array.from(section.querySelectorAll(GMAIL.recipientToken))) {
        if (body.contains(token) || inSummary(section, token)) continue;
        const chip = token.closest(`${GMAIL.chip}, ${GMAIL.oldChip}`) ?? token;
        if (!seen.has(chip)) throw new Skip("recipient-row");
      }
    }
  };
  // [store review] From, decided from the DOM: the From input when there is
  // one; a compose whose From picker is present (several aliases) must have
  // a readable From that is one of the picker's choices, else it fails. A
  // compose with neither (one account, no picker) keeps from "".
  const readFrom = (root: Element, body: Element): string => {
    const froms = Array.from(root.querySelectorAll(GMAIL.from)).filter((n) => !body.contains(n));
    const choices = Array.from(root.querySelectorAll(GMAIL.fromChoice)).filter((n) => !body.contains(n));
    if (froms.length > 1) throw new Skip("from-unreadable");
    if (!froms.length) {
      if (choices.length) throw new Skip("from-unreadable");
      return "";
    }
    const from = parseRecipient((froms[0] as HTMLInputElement).value, "from-unreadable");
    if (choices.length) {
      const address = (/<([^<>]+)>$/.exec(from)?.[1] ?? from).toLowerCase();
      const listed = choices.some((c) => norm(c.getAttribute("value")).toLowerCase() === address);
      if (!listed) throw new Skip("from-unreadable");
    }
    return from;
  };
  // A shown collapsed summary must agree with the chips: every address it
  // names is one, and with a "+N", it names all of them.
  const checkCover = (root: Element, body: Element, recipients: string[]) => {
    const addresses = new Set(recipients.map((r) => (/<([^<>]+)>$/.exec(r)?.[1] ?? r).toLowerCase()));
    for (const cover of Array.from(root.querySelectorAll(GMAIL.cover))) {
      if (body.contains(cover) || !shown(cover, root)) continue;
      const named = unique(
        Array.from(cover.querySelectorAll("[email]")).map((n) => norm(n.getAttribute("email")).toLowerCase()),
      );
      const more = /\+\s*(\d+)/.exec(cover.textContent ?? "");
      if (!named.length && !more) continue;
      if (named.some((a) => !addresses.has(a))) throw new Skip("recipient-count");
      if (named.length + (more ? Number(more[1]) : 0) !== addresses.size) throw new Skip("recipient-count");
    }
  };
  // Content the card wouldn't show but Gmail would send.
  const checkBody = (root: Element, body: Element) => {
    if (body.querySelector("img") || Array.from(root.querySelectorAll(GMAIL.attachment)).length) {
      throw new Skip("attachment");
    }
    if (Array.from(root.querySelectorAll(GMAIL.trimmed)).some((t) => shown(t, root))) throw new Skip("hidden-content");
    if (body.querySelector("[hidden], [aria-hidden=true], style, script, template, noscript")) {
      throw new Skip("hidden-content");
    }
    const view = body.ownerDocument.defaultView;
    for (const el of Array.from(body.querySelectorAll("[style]"))) {
      const style = view?.getComputedStyle(el);
      if (!style) continue;
      const zero = (value: string) => value !== "" && parseFloat(value) === 0;
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        zero(style.opacity) ||
        zero(style.fontSize) ||
        ((zero(style.height) || zero(style.maxHeight)) && style.overflow !== "" && style.overflow !== "visible")
      ) {
        throw new Skip("hidden-content");
      }
    }
    // What innerText leaves out (display: none and the like) is hidden too.
    const squeeze = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, "");
    if (squeeze((body as HTMLElement).innerText) !== squeeze(body.textContent)) throw new Skip("hidden-content");
  };
  // [store review] A link's target, unless its text already says it.
  const linkTarget = (a: Element): string | null => {
    const raw = (a.getAttribute("href") ?? "").trim();
    const href = (a as HTMLAnchorElement).href || raw;
    if (!href) return null;
    const text = norm(a.textContent);
    if (text === href || text === raw || `mailto:${text}` === href || `${text}/` === href) return null;
    return href;
  };
  // The body as plain text (innerText), with each link's target after it as
  // "text <href>" [store review], so the card shows, and the hash covers,
  // where links go. No DOM is changed: the insertion point is found by
  // counting non-space characters up to the link's end (a Range over the
  // DOM), which match innerText's one to one because checkBody already
  // made sure innerText and textContent differ only in whitespace.
  const plainText = (el: Element): string => {
    const html = el as HTMLElement;
    let text = typeof html.innerText === "string" ? html.innerText : el.textContent || "";
    const inserts: { at: number; text: string }[] = [];
    for (const a of Array.from(el.querySelectorAll("a[href]"))) {
      const href = linkTarget(a);
      if (!href) continue;
      const range = el.ownerDocument.createRange();
      range.setStart(el, 0);
      range.setEndAfter(a);
      const solid = range.toString().replace(/\s+/g, "").length;
      // Index in text just after its solid-th non-space character.
      let at = 0;
      let count = 0;
      for (; at < text.length && count < solid; at += 1) {
        if (!/\s/.test(text[at])) count += 1;
      }
      // innerText has fewer characters than the DOM: something is hidden.
      if (count < solid) throw new Skip("hidden-content");
      inserts.push({ at, text: ` <${href}>` });
    }
    for (const insert of inserts.sort((x, y) => y.at - x.at)) {
      text = text.slice(0, insert.at) + insert.text + text.slice(insert.at);
    }
    return text.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  };
  const readGmailDraft = (el: Element | null): DraftRead => {
    if (!isGmail()) throw new Skip("not-gmail");
    if (!el) throw new Skip("no-element");
    // [store review] Send & Archive is read and checked exactly like Send.
    const control = el.matches(GMAIL.send) ? GMAIL.send : el.matches(GMAIL.sendArchive) ? GMAIL.sendArchive : null;
    if (!control) throw new Skip("not-send");
    const root = composeRoot(el);
    if (!root) throw new Skip("no-compose");
    const subjects = Array.from(root.querySelectorAll(GMAIL.subject));
    const bodies = Array.from(root.querySelectorAll(GMAIL.body)).filter((b) => root.contains(b.closest(".Ap")));
    if (subjects.length !== 1 || bodies.length !== 1) throw new Skip("compose-ambiguous");
    const subject = subjects[0] as HTMLInputElement;
    const body = bodies[0];
    if (body.contains(el)) throw new Skip("not-send");
    const sends = Array.from(root.querySelectorAll(control)).filter(
      (s) => !body.contains(s) && root.contains(s.closest(".Up")?.closest(".IZ") ?? null),
    );
    if (!sends.includes(el)) throw new Skip("not-send");
    if (sends.length !== 1) throw new Skip("send-ambiguous");
    // Text still typed in any box but the subject and body (an unconfirmed
    // recipient) may or may not be sent.
    for (const box of Array.from(root.querySelectorAll(TYPABLE))) {
      if (box === subject || body.contains(box) || box.contains(body)) continue;
      const typed =
        box.tagName === "INPUT" || box.tagName === "TEXTAREA" ? (box as HTMLInputElement).value : box.textContent;
      if (norm(typed)) throw new Skip("typed-text");
    }
    const from = readFrom(root, body);
    const seen = new Set<Element>();
    const [to, cc, bcc] = GMAIL.fields.map((field) => fieldRecipients(root, body, field, seen));
    checkAllChipsRead(root, body, seen);
    if (to.length + cc.length + bcc.length === 0) throw new Skip("no-recipient");
    checkCover(root, body, [...to, ...cc, ...bcc]);
    checkBody(root, body);
    return { site: "gmail", from, to, cc, bcc, subject: subject.value, body: plainText(body) };
  };
  const gmailDraft = (el: Element | null): { draft: DraftRead } | { skipped: DraftSkip } => {
    try {
      return { draft: readGmailDraft(el) };
    } catch (error) {
      // Anything else that throws is a page we didn't expect: no draft either.
      return { skipped: error instanceof Skip ? error.reason : "page-error" };
    }
  };
  // The string the hash is taken of, and pressIfDraft compares.
  const draftJson = (d: DraftRead): string => JSON.stringify([d.from, d.to, d.cc, d.bcc, d.subject, d.body]);
  // [pre-release review] arg.deadline (epoch ms): the caller's time is up,
  // and a press now would come after it answered TIMEOUT. None: no limit.
  const pastDeadline = (a: any): boolean => typeof a?.deadline === "number" && Date.now() >= a.deadline;

  collectDocs(document, 0);
  initRefs();

  switch (op) {
    case "location":
      return { url: location.href, title: document.title || "" };
    case "signInProbe": {
      // Inputs for looksLikeSignIn() in sign-in.ts.
      let hasVisiblePasswordField = false;
      let pageText = "";
      for (const doc of docs) {
        if (!hasVisiblePasswordField) {
          hasVisiblePasswordField = Array.from(doc.querySelectorAll("input[type=password]")).some(
            (el) => !isDisabled(el) && isVisible(el)
          );
        }
        if (pageText.length < 2000) {
          pageText += ` ${cap(norm(rootText(doc)), 2000 - pageText.length)}`;
        }
      }
      let visibleFieldCount = 0;
      for (const doc of docs) {
        doc.querySelectorAll("input, select, textarea").forEach((el) => {
          const kind = kindOf(el);
          if ((kind === "input" || kind === "textarea" || kind === "select") && usable(el, kind)) {
            visibleFieldCount += 1;
          }
        });
      }
      return { url: location.href, hasVisiblePasswordField, visibleFieldCount, pageText: pageText.trim() };
    }
    case "snapshot":
      return snapshot();
    case "describe": {
      const refs: string[] = Array.isArray(arg?.refs) ? arg.refs : [];
      return refs.map((ref) => {
        const el = findRef(ref);
        if (!el) return null;
        const kind = kindOf(el);
        if (!kind) return null;
        const out = describe(el, kind, "");
        out.visible = usable(el, kind);
        out.readOnly = isReadOnly(el);
        return out;
      });
    }
    case "read":
      return read(arg?.maxChars);
    case "target": {
      // Click point for a ref; for radio groups, for the option matching arg.option.
      // With arg.describe, the element's description comes from this same
      // evaluation, so main's policy check and the click point can't diverge.
      const el = findRef(String(arg?.ref ?? ""));
      if (!el) return { found: false };
      const kind = kindOf(el);
      if (!kind) return { found: false };
      const element = arg?.describe
        ? { ...describe(el, kind, ""), visible: usable(el, kind), readOnly: isReadOnly(el) }
        : undefined;
      if (kind === "radio") {
        const members = radioMembers(el).filter((m) => !isDisabled(m));
        const labels = members.map(radioOptionLabel);
        const index = findOption(labels, String(arg?.option ?? ""));
        if (index < 0) return { found: true, element, optionFound: false, options: labels };
        const member = members[index];
        return {
          found: true,
          element,
          optionFound: true,
          option: labels[index],
          checked: radioChecked(member),
          ...pointFor(visualFor(member)),
        };
      }
      if (kind === "checkbox") {
        return { found: true, element, checked: checkboxChecked(el), ...pointFor(visualFor(el)) };
      }
      return { found: true, element, ...pointFor(el) };
    }
    case "armClick": {
      // Isolated-world expando: records whether a trusted click reaches the page.
      const state = { seen: false, handler: (event: Event) => {
        if (event.isTrusted) state.seen = true;
      } };
      const anyDoc = document as any;
      if (anyDoc.__collabuteClick) {
        for (const doc of docs) doc.removeEventListener("click", anyDoc.__collabuteClick.handler, true);
      }
      for (const doc of docs) doc.addEventListener("click", state.handler, true);
      anyDoc.__collabuteClick = state;
      return { ok: true };
    }
    case "clickSeen": {
      const anyDoc = document as any;
      const state = anyDoc.__collabuteClick;
      // A new document (the click navigated) has no state: the click landed.
      if (!state) return { seen: true };
      for (const doc of docs) doc.removeEventListener("click", state.handler, true);
      anyDoc.__collabuteClick = null;
      return { seen: state.seen };
    }
    case "domClick": {
      const el = findRef(String(arg?.ref ?? "")) as HTMLElement | null;
      if (!el) return { ok: false };
      if (pastDeadline(arg)) return { ok: false, timedOut: true };
      let clickable: HTMLElement = el;
      if (kindOf(el) === "radio") {
        const members = radioMembers(el).filter((m) => !isDisabled(m));
        const index = findOption(members.map(radioOptionLabel), String(arg?.option ?? ""));
        if (index < 0) return { ok: false };
        clickable = members[index] as HTMLElement;
      }
      if (pastDeadline(arg)) return { ok: false, timedOut: true };
      pressLikeAUser(clickable);
      return { ok: true };
    }
    case "focus": {
      const el = findRef(String(arg?.ref ?? "")) as HTMLElement | null;
      if (!el) return { found: false };
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" as ScrollBehavior });
      el.focus({ preventScroll: true });
      const active = activeDeep();
      const focused = active === el || el.contains(active);
      // Select the current contents in-page so the next insertText replaces
      // them. A Cmd+A key event would also reach the app menu.
      if (focused && arg?.selectAll) {
        const target = (active ?? el) as HTMLElement;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
          try {
            target.select();
          } catch {
            /* input types without selection support (email, number) */
            try {
              target.setSelectionRange?.(0, target.value.length);
            } catch {
              /* email/number inputs reject selection ranges too */
            }
          }
        } else if (target.isContentEditable) {
          const selection = target.ownerDocument.getSelection();
          const range = target.ownerDocument.createRange();
          range.selectNodeContents(target);
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      }
      return { found: true, focused };
    }
    case "blur": {
      const el = findRef(String(arg?.ref ?? "")) as HTMLElement | null;
      if (!el) return { found: false };
      // Blur fires the native change event (the value changed since focus);
      // frameworks validate there.
      el.blur();
      return { found: true };
    }
    case "setValue": {
      // Date/time inputs, which don't take typed text reliably.
      const el = findRef(String(arg?.ref ?? "")) as HTMLInputElement | null;
      if (!el) return { found: false };
      el.focus({ preventScroll: true });
      setNativeValue(el, String(arg?.value ?? ""));
      fire(el, "input");
      fire(el, "change");
      el.blur();
      return { found: true, value: el.value };
    }
    case "setSelect": {
      const el = findRef(String(arg?.ref ?? "")) as HTMLSelectElement | null;
      if (!el || el.tagName !== "SELECT") return { found: false };
      const options = Array.from(el.options);
      const labels = options.map((o) => norm(o.label || o.text));
      let index = findOption(labels, String(arg?.label ?? ""));
      if (index < 0) index = options.findIndex((o) => o.value === String(arg?.label ?? ""));
      if (index < 0) return { found: true, optionFound: false, options: labels };
      el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
      el.focus({ preventScroll: true });
      setNativeValue(el, options[index].value);
      fire(el, "input");
      fire(el, "change");
      el.blur();
      return { found: true, optionFound: true, value: labels[index] };
    }
    case "readValue": {
      const el = findRef(String(arg?.ref ?? ""));
      if (!el) return { found: false };
      const kind = kindOf(el);
      return { found: true, value: kind ? valueOf(el, kind) : "" };
    }
    case "scroll": {
      const pages = Math.max(0.25, Math.min(Number(arg?.pages) || 1, 10));
      const down = arg?.direction !== "up";
      let scroller: Element = document.scrollingElement || document.documentElement;
      if (scroller.scrollHeight <= scroller.clientHeight + 2) {
        // App-style layouts scroll an inner container instead of the document.
        let node: Element | null = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        while (node && node !== document.body) {
          const style = getComputedStyle(node);
          if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 2) {
            scroller = node;
            break;
          }
          node = node.parentElement;
        }
      }
      const viewport = scroller === document.scrollingElement ? window.innerHeight : scroller.clientHeight;
      const amount = Math.round(viewport * 0.85 * pages) * (down ? 1 : -1);
      scroller.scrollBy({ top: amount, behavior: "instant" as ScrollBehavior });
      const top = scroller.scrollTop;
      return {
        atTop: top <= 1,
        atBottom: top + scroller.clientHeight >= scroller.scrollHeight - 2,
      };
    }
    case "findText": {
      const wanted = norm(String(arg?.text ?? "")).toLowerCase();
      if (!wanted) return { found: false };
      for (const doc of docs) {
        if (norm(rootText(doc)).toLowerCase().includes(wanted)) return { found: true };
      }
      return { found: false };
    }
    case "gmailDraft":
      // { draft } around arg.ref, which must be its compose's Send, or { skipped }.
      return gmailDraft(findRef(String(arg?.ref ?? "")));
    case "pressIfDraft": {
      // Approved Send (or Send & Archive), one synchronous step: re-read the
      // draft, and press only if it is still exactly arg.expected (draftJson
      // of the approved read, link targets included). Nothing can run
      // between the compare and the click.
      const el = findRef(String(arg?.ref ?? ""));
      // [pre-release review] Never Schedule send or a dialog's button,
      // whatever the send selectors match.
      if (el && (scheduleControl(el) || composeDialog(el))) return { pressed: false, skipped: "not-send" };
      const read = gmailDraft(el);
      if ("skipped" in read) return { pressed: false, skipped: read.skipped };
      if (draftJson(read.draft) !== String(arg?.expected ?? "")) return { pressed: false, skipped: "changed" };
      // [pre-release review] Checked last, right before the press.
      if (pastDeadline(arg)) return { pressed: false, timedOut: true };
      pressLikeAUser(el as HTMLElement);
      return { pressed: true };
    }
    case "markFilled": {
      const refs: string[] = Array.isArray(arg?.refs) ? arg.refs : [];
      for (const ref of refs) {
        const el = findRef(ref);
        if (!el) continue;
        const kind = kindOf(el);
        let target: Element = el;
        if (kind === "radio") {
          const members = radioMembers(el);
          target =
            (members[0] && members[0].closest("fieldset, [role=radiogroup]")) ||
            (el.getAttribute("role") === "radiogroup" ? el : visualFor(members[0] || el).parentElement || el);
        } else if (kind === "checkbox") {
          target = visualFor(el);
        }
        target.setAttribute(FILLED_ATTR, "");
      }
      return { ok: true };
    }
    default:
      return null;
  }
}

/** CDP expression that runs one page operation in the isolated world. */
export function pageScriptExpression(op: PageOp, arg?: unknown): string {
  return `(${collabutePageScript.toString()})(${JSON.stringify(op)}, ${JSON.stringify(arg ?? null)})`;
}

export const FILLED_OUTLINE_CSS =
  "[data-collabute-filled]{outline:2px solid rgba(94,129,244,0.55)!important;outline-offset:0!important;}";
