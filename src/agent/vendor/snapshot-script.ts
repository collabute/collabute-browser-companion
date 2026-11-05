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
      return out;
    }

    if (kind === "radio") {
      const members = radioMembers(el).filter((m) => !isDisabled(m));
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
    if (kind === "checkbox") out.checked = checkboxChecked(el);
    else out.value = cap(valueOf(el, kind), 500);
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

  // ── Gmail draft: the compose window around an element (its Send) ──────────
  // Every Gmail hook is here, so a Gmail change is a one-place fix. They're
  // attributes, not English labels, so they hold in every locale:
  //   compose     the nearest ancestor of the element holding exactly one
  //               subject and one body (other open drafts are never inside it)
  //   subject     input[name=subjectbox]
  //   body        [g_editable="true"], read as plain text (innerText)
  //   recipients  [name=to|cc|bcc]: a hidden input per recipient ("Name <addr>"),
  //               the field's typing box, or its wrapper
  //   chips       [email] / [data-hovercard-id] hold the address, name / data-name the name
  // Anything unsure is null (the user gets the plain confirmation): no compose,
  // no real address, a chip without one, chips and hidden inputs that disagree,
  // or text still typed in any box but the subject and body (an unconfirmed
  // recipient may or may not be sent).
  const GMAIL = {
    subject: "input[name=subjectbox]",
    body: '[g_editable="true"]',
    fields: ["to", "cc", "bcc"],
    otherFields: "[name=from]",
    chip: "[email], [data-hovercard-id]",
    chipAddress: ["email", "data-hovercard-id"],
    chipName: ["name", "data-name"],
  };
  const TYPABLE =
    "input:not([type]), input[type=''], input[type=text], input[type=email], input[type=search], input[type=url], input[type=tel], " +
    "textarea, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']";
  const isAddress = (value: string): boolean => /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/.test(value);
  const recipientText = (address: string, name: string): string =>
    name && name.toLowerCase() !== address.toLowerCase() ? `${name} <${address}>` : address;
  // "Name <addr>", "\"Name\" <addr>" or "addr"; anything else (two addresses) is null.
  const parseRecipient = (value: string): { address: string; name: string } | null => {
    const text = norm(value);
    const angled = /^(.*?)\s*<([^<>]+)>$/.exec(text);
    const address = angled ? angled[2].trim() : text;
    if (!isAddress(address)) return null;
    const name = angled ? angled[1].trim().replace(/^"(.*)"$/, "$1").trim() : "";
    return { address, name };
  };
  const composeAround = (el: Element): Element | null => {
    for (let node = el.parentElement; node; node = node.parentElement) {
      const subjects = node.querySelectorAll(GMAIL.subject).length;
      const bodies = node.querySelectorAll(GMAIL.body).length;
      if (subjects > 1 || bodies > 1) return null;
      if (subjects === 1 && bodies === 1) return node;
    }
    return null;
  };
  // A typing box's row: its highest ancestor below the compose holding no
  // other field, the subject or the body.
  const fieldRow = (box: Element, field: string, compose: Element): Element => {
    const others = [
      ...GMAIL.fields.filter((f) => f !== field).map((f) => `[name="${f}"]`),
      GMAIL.otherFields,
      GMAIL.subject,
      GMAIL.body,
    ].join(", ");
    let row = box;
    while (row.parentElement && row.parentElement !== compose && !row.parentElement.querySelector(others)) {
      row = row.parentElement;
    }
    return row;
  };
  const fieldRecipients = (compose: Element, field: string): string[] | null => {
    const named = Array.from(compose.querySelectorAll(`[name="${field}"]`));
    const isHidden = (n: Element) => n.tagName === "INPUT" && (n as HTMLInputElement).type === "hidden";
    const fromHidden = new Map<string, { address: string; name: string }>();
    for (const input of named.filter(isHidden)) {
      const parsed = parseRecipient((input as HTMLInputElement).value);
      if (!parsed) return null;
      fromHidden.set(parsed.address.toLowerCase(), parsed);
    }
    const rows = new Set<Element>();
    for (const n of named) {
      if (isHidden(n)) continue;
      rows.add(n.tagName === "INPUT" || n.tagName === "TEXTAREA" ? fieldRow(n, field, compose) : n);
    }
    const fromChips = new Map<string, { address: string; name: string }>();
    for (const row of rows) {
      const chips = [...(row.matches(GMAIL.chip) ? [row] : []), ...Array.from(row.querySelectorAll(GMAIL.chip))];
      for (const chip of chips) {
        const raw = GMAIL.chipAddress.map((a) => norm(chip.getAttribute(a))).find(Boolean) || "";
        if (!isAddress(raw)) return null;
        const key = raw.toLowerCase();
        const name = GMAIL.chipName.map((a) => norm(chip.getAttribute(a))).find(Boolean) || "";
        const known = fromChips.get(key);
        if (!known || (!known.name && name)) fromChips.set(key, { address: raw, name });
      }
    }
    // Both present: they must name the same people.
    if (fromHidden.size && fromChips.size) {
      if (fromHidden.size !== fromChips.size) return null;
      for (const key of fromHidden.keys()) if (!fromChips.has(key)) return null;
    }
    const source = fromHidden.size ? fromHidden : fromChips;
    return Array.from(source.entries()).map(([key, r]) =>
      recipientText(r.address, r.name || fromChips.get(key)?.name || ""),
    );
  };
  const plainText = (el: Element): string => {
    const html = el as HTMLElement;
    const text = typeof html.innerText === "string" ? html.innerText : el.textContent || "";
    return text.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  };
  const gmailDraft = (el: Element) => {
    const compose = composeAround(el);
    if (!compose) return null;
    const subject = compose.querySelector(GMAIL.subject) as HTMLInputElement | null;
    const body = compose.querySelector(GMAIL.body);
    if (!subject || !body) return null;
    for (const box of Array.from(compose.querySelectorAll(TYPABLE))) {
      if (box === subject || box === body || body.contains(box) || box.contains(body)) continue;
      const typed =
        box.tagName === "INPUT" || box.tagName === "TEXTAREA" ? (box as HTMLInputElement).value : box.textContent;
      if (norm(typed)) return null;
    }
    const [to, cc, bcc] = GMAIL.fields.map((field) => fieldRecipients(compose, field));
    if (!to || !cc || !bcc || to.length + cc.length + bcc.length === 0) return null;
    return { site: "gmail" as const, to, cc, bcc, subject: subject.value, body: plainText(body) };
  };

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
      let clickable: HTMLElement = el;
      if (kindOf(el) === "radio") {
        const members = radioMembers(el).filter((m) => !isDisabled(m));
        const index = findOption(members.map(radioOptionLabel), String(arg?.option ?? ""));
        if (index < 0) return { ok: false };
        clickable = members[index] as HTMLElement;
      }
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
    case "gmailDraft": {
      // The Gmail draft whose compose holds arg.ref (its Send), or null.
      const el = findRef(String(arg?.ref ?? ""));
      return el ? gmailDraft(el) : null;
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
