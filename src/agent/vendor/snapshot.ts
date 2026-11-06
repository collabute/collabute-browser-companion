// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.
// Pure snapshot logic for the browser agent. The in-page script
// (snapshot-script.ts) only walks the DOM and reports raw facts; labels,
// limits, policy classification, and the contract text format live here so
// they're testable without a browser.
// Contract: docs/superpowers/specs/2026-10-12-browser-agent-design.md

import type { FillFieldKind } from "./types";

export type RawElementKind =
  | "input"
  | "textarea"
  | "editable"
  | "select"
  | "radio"
  | "checkbox"
  | "file"
  | "button"
  | "link";

// Label sources in resolution order (see resolveLabel).
export interface LabelCandidates {
  labelFor?: string;
  labelWrap?: string;
  labelledBy?: string;
  ariaLabel?: string;
  legend?: string;
  question?: string;
  placeholder?: string;
  name?: string;
  title?: string;
  text?: string;
}

export interface RawElement {
  ref: string;
  kind: RawElementKind;
  tag: string;
  inputType?: string;
  section?: string;
  labels: LabelCandidates;
  helpText?: string;
  value?: string;
  checked?: boolean;
  options?: string[];
  required?: boolean;
  maxLength?: number;
  autocomplete?: string;
  name?: string;
  id?: string;
  href?: string;
  // "submit" | "button" | "reset" for buttons (implicit types resolved).
  buttonType?: string;
  // The form's implicit default (first) submit button.
  isFormDefault?: boolean;
  // Gmail's Send, Send & Archive or Schedule send, found by Gmail's own hooks
  // whatever the label's language (page script, sendControl). Flow in Chrome
  // asks for approval on it.
  gmailSend?: boolean;
  // [store review] Gmail's Schedule send (the arrow beside Send, its menu
  // item), also gmailSend. Flow in Chrome never presses it: it hands it to
  // the user.
  gmailSchedule?: boolean;
  // [pre-release review] A control in a Gmail dialog opened while composing
  // (the schedule dialog, "Send without a subject?", Insert link), also
  // gmailSend. Flow in Chrome hands it to the user: one could send.
  gmailDialog?: boolean;
  // [pre-release review] A button inside a Gmail compose that is neither a
  // send control nor a known safe one (fields, formatting, attach/insert,
  // close/minimize, Discard): a renamed Send in any language. Flow in Chrome
  // hands it to the user.
  gmailUnknownControl?: boolean;
}

export interface RawSnapshot {
  title: string;
  url: string;
  elements: RawElement[];
  unreadableFrames: string[];
  omittedLinks: number;
}

export interface AnalyzedElement {
  raw: RawElement;
  label: string;
  sensitive: boolean;
  submitLike: boolean;
  maxLength?: number;
  wordLimit?: number;
}

export const SNAPSHOT_MAX_CHARS = 24_000;
const VALUE_MAX_CHARS = 200;

const clean = (value: string | undefined): string =>
  (value ?? "").replace(/\s+/g, " ").trim();

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * Label resolution order: <label for>, wrapping <label>, aria-labelledby,
 * aria-label, fieldset legend (radio groups only, the page script only sets
 * it there), nearest preceding question text, placeholder, name. Buttons and
 * links fall back to their visible text and title.
 */
export function resolveLabel(el: RawElement): string {
  const c = el.labels;
  const order =
    el.kind === "button" || el.kind === "link"
      ? [c.ariaLabel, c.labelledBy, c.text, c.labelFor, c.title, c.name]
      : [
          c.labelFor,
          c.labelWrap,
          c.labelledBy,
          c.ariaLabel,
          c.legend,
          c.question,
          c.placeholder,
          c.title,
          c.name,
        ];
  for (const candidate of order) {
    const text = clean(candidate);
    if (text) return truncate(text, 300);
  }
  return "";
}

const WORD_LIMIT_PATTERNS: RegExp[] = [
  /\b(?:max(?:imum)?|up to|limit(?:ed)?(?: to| of)?|no more than|not more than|under|at most|less than|fewer than|within)\s*(?:of\s*)?(\d{1,4})\s*words?\b/i,
  /\b(\d{1,4})\s*words?\s*(?:or (?:less|fewer)|max(?:imum)?|limit|at most)\b/i,
  /\b(\d{1,4})[- ]word\s*(?:limit|max(?:imum)?|answer|response|summary|description)?\b/i,
  /\b(\d{1,4})\s*words?\b/i,
];

/** Word limit from label or help text: "50 words", "max 200 words", "(150-word limit)". */
export function parseWordLimit(text: string | undefined): number | undefined {
  if (!text) return undefined;
  for (const pattern of WORD_LIMIT_PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      const n = Number(match[1]);
      if (n > 0) return n;
    }
  }
  return undefined;
}

const CHAR_LIMIT_PATTERNS: RegExp[] = [
  /\b(?:max(?:imum)?|up to|limit(?:ed)?(?: to| of)?|no more than|under|at most|less than|fewer than|within)\s*(?:of\s*)?(\d{1,5})\s*(?:characters|chars)\b/i,
  /\b(\d{1,5})\s*(?:characters|chars)\s*(?:or (?:less|fewer)|max(?:imum)?|limit|at most)\b/i,
  /\b(\d{1,5})[- ](?:character|char)\s*(?:limit|max(?:imum)?)\b/i,
];

/** Character limit from text, used only when the field has no maxlength. */
export function parseCharLimit(text: string | undefined): number | undefined {
  if (!text) return undefined;
  for (const pattern of CHAR_LIMIT_PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      const n = Number(match[1]);
      if (n > 0) return n;
    }
  }
  return undefined;
}

const SENSITIVE_AUTOCOMPLETE =
  /(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/i;
const SENSITIVE_LABEL =
  /\b(ssn|social security|bank account|routing (?:number|no\.?)|routing|account number|card number|credit card|debit card|cvv|cvc|csc|card security code|card verification|iban|sort code)\b/i;
const SENSITIVE_ATTR =
  /(^|[^a-z])(ssn|cvv2?|cvc2?|iban|cc-?num(ber)?|card-?num(ber)?|card-?no|routing-?(number|num|no)?|account-?(number|num|no)|bank-?account|social-?security)([^a-z]|$)/i;

/** Fields only the user may type into. Values are redacted everywhere. */
export function isSensitiveField(el: RawElement, label: string): boolean {
  if (el.kind === "button" || el.kind === "link") return false;
  if (el.inputType === "password") return true;
  if (el.autocomplete && SENSITIVE_AUTOCOMPLETE.test(el.autocomplete)) return true;
  if (SENSITIVE_LABEL.test(label)) return true;
  const c = el.labels;
  for (const text of [c.placeholder, c.ariaLabel, c.labelFor, c.labelWrap]) {
    if (text && SENSITIVE_LABEL.test(text)) return true;
  }
  for (const attr of [el.name, el.id]) {
    if (attr && SENSITIVE_ATTR.test(attr)) return true;
  }
  return false;
}

export const SUBMIT_TEXT =
  /\b(submit|apply|pay(?:ment)?|purchase|buy|send|delete|remove|confirm|place (?:your )?order|sign|check ?out|finish|complete|publish|post|save|transfer|withdraw|book|reserve|subscribe|upgrade|accept|agree|authori[sz]e|approve)\b/i;
// Paging and draft actions stay clickable. The whole text must be one of
// these, so "Continue to payment" is still treated as submit-like.
const SAFE_NAVIGATION_TEXT =
  /^(?:next|next (?:step|page|section)|continue|save(?: as)? draft|save (?:and|&) (?:continue|next)|save progress|save for later|back|go back|previous|prev)\s*[.!→›>»]*$/i;

/**
 * Submit-like targets the agent may not click (SUBMIT_REQUIRES_USER). Every
 * text source counts (visible text, aria-label, labelledby, title), so a
 * harmless aria-label can't hide a "Submit" button. type=submit and the form's
 * implicit submit button are allowed only when every text is a paging/draft
 * phrase ("Next", "Continue", "Save draft").
 */
export function isSubmitLike(el: RawElement, label: string): boolean {
  // Gmail's Send, Send & Archive and Schedule send need the user in every
  // language: the page script marks them, whatever their label says.
  if (el.gmailSend || el.gmailSchedule) return true;
  if (el.kind !== "button" && el.kind !== "link") return false;
  const texts = [label, el.labels.text, el.labels.ariaLabel, el.labels.labelledBy, el.labels.title]
    .map(clean)
    .filter(Boolean);
  const safe = (text: string) => SAFE_NAVIGATION_TEXT.test(text);
  if (texts.some((text) => !safe(text) && SUBMIT_TEXT.test(text))) return true;
  if (el.kind === "button" && (el.buttonType === "submit" || el.isFormDefault)) {
    return !(texts.length > 0 && texts.every(safe));
  }
  return false;
}

const FORWARD_PAGING_TEXT =
  /^(?:next|next (?:step|page|section)|continue|save (?:and|&) (?:continue|next))\s*[.!→›>»]*$/i;

/** The page's "Next"/"Continue" button, if it has one the agent may click. */
export function findForwardPagingButton(
  elements: RawElement[]
): { ref: string; label: string } | null {
  for (const raw of elements) {
    if (raw.kind !== "button") continue;
    const item = analyzeElement(raw);
    if (item.submitLike || item.sensitive) continue;
    if (FORWARD_PAGING_TEXT.test(clean(item.label))) {
      return { ref: raw.ref, label: item.label };
    }
  }
  return null;
}

export function analyzeElement(raw: RawElement): AnalyzedElement {
  const label = resolveLabel(raw);
  const limitText = [label, raw.labels.question, raw.helpText]
    .filter(Boolean)
    .join(" \n ");
  const isText =
    raw.kind === "input" || raw.kind === "textarea" || raw.kind === "editable";
  return {
    raw,
    label,
    sensitive: isSensitiveField(raw, label),
    submitLike: isSubmitLike(raw, label),
    maxLength: isText
      ? raw.maxLength && raw.maxLength > 0
        ? raw.maxLength
        : parseCharLimit(limitText)
      : undefined,
    wordLimit: isText ? parseWordLimit(limitText) : undefined,
  };
}

const TEXT_INPUT_TYPES = new Set([
  "text",
  "email",
  "tel",
  "url",
  "search",
  "number",
  "password",
  "date",
  "datetime-local",
  "time",
  "month",
  "week",
]);

/** Kind word shown in a snapshot line. */
export function snapshotKind(el: RawElement): string {
  switch (el.kind) {
    case "input":
      return el.inputType && TEXT_INPUT_TYPES.has(el.inputType)
        ? el.inputType
        : "text";
    case "editable":
      return "textarea";
    default:
      return el.kind;
  }
}

export function fillKind(el: RawElement): FillFieldKind {
  switch (el.kind) {
    case "input":
      return "text";
    case "textarea":
    case "editable":
      return "textarea";
    case "select":
      return "select";
    case "radio":
      return "radio";
    case "checkbox":
      return "checkbox";
    default:
      return "other";
  }
}

export function isFillable(el: RawElement): boolean {
  return (
    el.kind === "input" ||
    el.kind === "textarea" ||
    el.kind === "editable" ||
    el.kind === "select" ||
    el.kind === "radio" ||
    el.kind === "checkbox"
  );
}

/** Same-origin hrefs as path+query (shorter); others absolute. */
export function displayHref(href: string, pageUrl: string): string {
  try {
    const target = new URL(href, pageUrl);
    const page = new URL(pageUrl);
    if (target.origin === page.origin) {
      return truncate(`${target.pathname}${target.search}${target.hash}`, 120);
    }
    return truncate(target.toString(), 120);
  } catch {
    return truncate(href, 120);
  }
}

const quote = (value: string): string => JSON.stringify(value);

export function formatElementLine(item: AnalyzedElement, pageUrl: string): string {
  const el = item.raw;
  const parts = [`[${el.ref}]`, snapshotKind(el), quote(item.label)];

  if (item.sensitive) {
    if (el.required) parts.push("required");
    parts.push("[sensitive: user only]");
    return parts.join(" ");
  }

  if (el.required) parts.push("required");
  if (item.maxLength) parts.push(`maxlength=${item.maxLength}`);
  if (item.wordLimit) parts.push(`wordlimit=${item.wordLimit}`);

  switch (el.kind) {
    case "input":
    case "textarea":
    case "editable":
      parts.push(`value=${quote(truncate(el.value ?? "", VALUE_MAX_CHARS))}`);
      break;
    case "select":
    case "radio":
      parts.push(`options=${JSON.stringify(el.options ?? [])}`);
      parts.push(`value=${quote(truncate(el.value ?? "", VALUE_MAX_CHARS))}`);
      break;
    case "checkbox":
      parts.push(`value=${quote(el.checked ? "true" : "false")}`);
      break;
    case "file":
      parts.push("[upload: user only]");
      break;
    case "link":
      if (el.href) {
        const href = displayHref(el.href, pageUrl);
        parts.push(`href=${/\s|"/.test(href) ? quote(href) : href}`);
      }
      break;
    default:
      break;
  }

  if (item.submitLike) parts.push("[submit: user only]");
  return parts.join(" ");
}

export interface FormattedSnapshot {
  text: string;
  elementCount: number;
  truncated: boolean;
}

/** Contract text format: "# Page", "## section", one "[eN] kind ..." line per element. */
export function formatSnapshot(
  page: RawSnapshot,
  maxChars: number = SNAPSHOT_MAX_CHARS
): FormattedSnapshot {
  const lines: string[] = [
    `# Page: ${truncate(clean(page.title) || "Untitled", 200)} (${truncate(page.url, 300)})`,
  ];
  let size = lines[0].length + 1;
  let section: string | undefined;
  let elementCount = 0;
  let truncated = false;

  const push = (line: string): boolean => {
    if (size + line.length + 1 > maxChars) return false;
    lines.push(line);
    size += line.length + 1;
    return true;
  };

  for (let i = 0; i < page.elements.length; i += 1) {
    const raw = page.elements[i];
    const item = analyzeElement(raw);
    if (!item.label && raw.kind === "link") continue;
    const nextSection = clean(raw.section) || undefined;
    if (nextSection && nextSection !== section) {
      if (!push(`## ${truncate(nextSection, 160)}`)) {
        truncated = true;
        break;
      }
      section = nextSection;
    }
    if (!push(formatElementLine(item, page.url))) {
      truncated = true;
      break;
    }
    elementCount += 1;
  }

  if (!truncated) {
    for (const frame of page.unreadableFrames) {
      if (!push(`[iframe: not readable] ${truncate(frame, 160)}`)) {
        truncated = true;
        break;
      }
    }
  }
  if (!truncated && page.omittedLinks > 0) {
    push(`(${page.omittedLinks} more links not listed)`);
  }
  if (truncated) {
    lines.push("(truncated: snapshot limit reached; scroll or read for more)");
  }
  return { text: lines.join("\n"), elementCount, truncated };
}
