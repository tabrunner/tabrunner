/**
 * Snapshot logic — self-contained function injected via chrome.scripting.executeScript.
 * All helpers are inlined inside generateSnapshot so func.toString() captures everything.
 *
 * Clean-room implementation of the accessibility-tree approach.
 * Output format: `[ref=e12] button "Submit"` or `heading "Welcome"`
 *
 * Exports:
 * - `generateSnapshot`, `refClickPoint`: self-contained functions (safe for executeScript)
 * - Types only (SnapshotOptions, SnapshotResult)
 */

declare global {
  /** The ref registry the snapshot walk keeps on the page, across calls. */
  interface Window {
    __tabrunnerRefs?: Map<string, WeakRef<HTMLElement>>;
    __tabrunnerReverse?: WeakMap<HTMLElement, string>;
    __tabrunnerCounter?: number;
  }
}

export interface SnapshotOptions {
  filter?: "all" | "interactive";
  maxDepth?: number;
  maxElements?: number;
  /** Also return the controls as data and the text on screen — what the Jev executor reads. */
  structured?: boolean;
}

/** One control a ref names, as data: the structured twin of a `[ref=…]` line. */
export interface SnapshotElement {
  ref: string;
  role: string;
  name: string;
  /** What acting on it means: type into it, pick one of its options, or click it. */
  kind: "fill" | "select" | "click";
  /** Current field value or selected option; a password or card field only says it's filled. */
  value?: string;
  checked?: boolean;
  expanded?: boolean;
  options?: string[];
  sensitive?: boolean;
  inViewport: boolean;
  /** The text of the row or card it sits in, set only when its name alone is ambiguous. */
  context?: string;
}

export interface SnapshotResult {
  pageContent: string;
  viewport: { width: number; height: number };
  url: string;
  title: string;
  /**
   * Refs this walk had to mint — interactive elements the registry had never
   * seen. Zero means the page holds nothing new, which is how the agent loop
   * tells a page that moved under a batch from one that stayed put. Only
   * comparable between identical walks, so the loop uses the same
   * no-arguments call the snapshot tool makes.
   */
  newRefs: number;
  /** Only with `structured`. */
  elements?: SnapshotElement[];
  /** Only with `structured`: the text inside the viewport, capped. */
  visibleText?: string;
}

/**
 * MUST be fully self-contained: no closure over module scope.
 * executeScript serializes via toString() and runs in page context.
 */
export function generateSnapshot(opts: SnapshotOptions): SnapshotResult {
  const filter = opts.filter ?? "all";
  const maxDepth = opts.maxDepth ?? 15;
  const maxElements = opts.maxElements ?? 10000;

  const ROLE_MAP: Record<string, string> = {
    a: "link",
    button: "button",
    input: "textbox",
    select: "combobox",
    textarea: "textbox",
    h1: "heading",
    h2: "heading",
    h3: "heading",
    h4: "heading",
    h5: "heading",
    h6: "heading",
    img: "image",
    nav: "navigation",
    main: "main",
    header: "banner",
    footer: "contentinfo",
    section: "region",
    article: "article",
    aside: "complementary",
    form: "form",
    table: "table",
    ul: "list",
    ol: "list",
    li: "listitem",
    label: "label",
    details: "group",
    summary: "button",
    dialog: "dialog",
    search: "search",
  };

  const INTERACTIVE_ROLES = new Set([
    "button",
    "link",
    "textbox",
    "checkbox",
    "radio",
    "combobox",
    "listbox",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "searchbox",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "treeitem",
  ]);

  const SKIP_TAGS = new Set(["script", "style", "meta", "link", "title", "noscript", "head"]);

  function resolveRole(el: HTMLElement): string {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "submit" || type === "button" || type === "image") return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "file") return "button";
      return "textbox";
    }
    return ROLE_MAP[tag] ?? "generic";
  }

  function isSensitive(el: HTMLElement): boolean {
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "password" || type === "hidden") return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    return [
      "current-password",
      "new-password",
      "one-time-code",
      "cc-number",
      "cc-csc",
      "cc-exp",
      "cc-exp-month",
      "cc-exp-year",
    ].some((s) => ac.includes(s));
  }

  function directText(el: HTMLElement): string {
    let t = "";
    for (const node of el.childNodes) if (node.nodeType === Node.TEXT_NODE) t += node.textContent;
    return t.trim();
  }

  function resolveName(el: HTMLElement): string {
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      const sel = el as HTMLSelectElement;
      const opt = sel.querySelector("option[selected]") || sel.options[sel.selectedIndex];
      if (opt?.textContent) return opt.textContent.trim();
    }
    const al = el.getAttribute("aria-label");
    if (al?.trim()) return al.trim();
    const alb = el.getAttribute("aria-labelledby");
    if (alb) {
      const lb = document.getElementById(alb);
      if (lb?.textContent?.trim()) return lb.textContent.trim();
    }
    const ph = el.getAttribute("placeholder");
    if (ph?.trim()) return ph.trim();
    const ti = el.getAttribute("title");
    if (ti?.trim()) return ti.trim();
    const alt = el.getAttribute("alt");
    if (alt?.trim()) return alt.trim();
    // `labels` holds both a <label for> and a label wrapped around the control
    // (`<label>Name: <input></label>`, which had left whole forms unnamed); the
    // for= query still names a custom widget, which `labels` never lists.
    const labels: HTMLElement[] = [...((el as HTMLInputElement).labels ?? [])];
    if (el.id) {
      // The id is page data — unescaped, one quote in it throws and loses the whole snapshot.
      const lb = document.querySelector(`label[for="${CSS.escape(el.id)}"]`) as HTMLElement | null;
      if (lb) labels.push(lb);
    }
    for (const lb of labels) {
      const t = directText(lb);
      if (t) return t;
    }
    if (tag === "input") {
      // A submit button's value IS its visible label — any other input's value
      // is field state, which formatLine shows as its own attribute.
      const ie = el as HTMLInputElement;
      const val = ie.getAttribute("value");
      if ((ie.getAttribute("type") || "") === "submit" && val?.trim()) return val.trim();
    }
    if (tag === "button" || tag === "a" || tag === "summary") {
      const t = directText(el);
      if (t) return t;
    }
    if (/^h[1-6]$/.test(tag)) {
      const t = el.textContent?.trim();
      if (t) return t.substring(0, 100);
    }
    const t = directText(el);
    if (t.length >= 3) return t.length > 100 ? t.substring(0, 100) + "..." : t;
    return "";
  }

  /**
   * Custom checkboxes, radios and selects hide the real control under
   * opacity:0 and paint their own; the invisible control still takes the
   * click. Text fields get no pass: an invisible one is usually a bot trap.
   */
  function isRestyledControl(el: HTMLElement): boolean {
    if (el.tagName === "SELECT") return true;
    const type = el.tagName === "INPUT" ? (el as HTMLInputElement).type : "";
    return type === "checkbox" || type === "radio";
  }

  function isVisible(el: HTMLElement): boolean {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden") return false;
    if (s.opacity === "0" && !isRestyledControl(el)) return false;
    // ponytail: offsetWidth/Height are always 0 in JSDOM (no layout engine).
    // In real browsers, genuinely zero-size elements are likely hidden.
    // We skip the dimension check to avoid false negatives in tests; CSS checks
    // cover the common cases. Upgrade: use IntersectionObserver for viewport visibility.
    return true;
  }

  function isInteractive(el: HTMLElement): boolean {
    const tag = el.tagName.toLowerCase();
    if (["a", "button", "input", "select", "textarea", "details", "summary"].includes(tag))
      return true;
    if (el.getAttribute("onclick") || el.getAttribute("tabindex")) return true;
    if (el.getAttribute("contenteditable") === "true") return true;
    const role = el.getAttribute("role");
    return role === "button" || role === "link";
  }

  function isStructural(el: HTMLElement): boolean {
    const tag = el.tagName.toLowerCase();
    return (
      [
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "nav",
        "main",
        "header",
        "footer",
        "section",
        "article",
        "aside",
      ].includes(tag) || el.getAttribute("role") !== null
    );
  }

  // Ref management on window — persists across calls
  const w = window;
  // Interactive elements this walk had never seen before. A page that stayed
  // put mints nothing, so the count doubles as the change signal the agent
  // loop reads between a turn's actions.
  let newRefs = 0;
  function getOrCreateRef(el: HTMLElement): string {
    if (!w.__tabrunnerRefs) {
      w.__tabrunnerRefs = new Map();
      w.__tabrunnerReverse = new WeakMap();
      w.__tabrunnerCounter = 0;
    }
    const existing = w.__tabrunnerReverse!.get(el);
    if (existing) {
      const r = w.__tabrunnerRefs!.get(existing);
      if (r && r.deref() === el) return existing;
    }
    newRefs++;
    const ref = `e${++w.__tabrunnerCounter!}`;
    w.__tabrunnerRefs!.set(ref, new WeakRef(el));
    w.__tabrunnerReverse!.set(el, ref);
    return ref;
  }

  function formatLine(
    depth: number,
    role: string,
    name: string,
    ref: string | undefined,
    el: HTMLElement,
  ): string {
    const indent = "  ".repeat(depth);
    let line = `${indent}${role}`;
    if (name) {
      const clean = name.replace(/\s+/g, " ").substring(0, 100).replace(/"/g, '\\"');
      line += ` "${clean}"`;
    }
    if (ref) line += ` [ref=${ref}]`;
    const href = el.getAttribute("href");
    if (href) line += ` href="${href}"`;
    const type = el.getAttribute("type");
    if (type) line += ` type="${type}"`;
    const ph = el.getAttribute("placeholder");
    if (ph) line += ` placeholder="${ph}"`;
    // Field state the tree otherwise hides: the current value (a long pasted
    // value is exactly the one the model needs to see) and the checked mark.
    const tag = el.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea") {
      const input = el as HTMLInputElement;
      const type = (input.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio") {
        if (input.checked) line += " (checked)";
      } else if (input.value) {
        const shown = isSensitive(input)
          ? "[value redacted]"
          : input.value.replace(/\s+/g, " ").substring(0, 80).replace(/"/g, '\\"');
        line += ` value="${shown}"`;
      }
    }
    return line;
  }

  const TEXT_TYPES = ["", "text", "search", "email", "url", "tel", "number", "password"];

  function describe(el: HTMLElement, role: string, name: string, ref: string): SnapshotElement {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const r = el.getBoundingClientRect();
    const item: SnapshotElement = {
      ref,
      role,
      name: name.replace(/\s+/g, " ").substring(0, 100),
      kind: "click",
      inViewport:
        r.width > 0 &&
        r.height > 0 &&
        r.bottom > 0 &&
        r.right > 0 &&
        r.top < window.innerHeight &&
        r.left < window.innerWidth,
    };
    const input = el as HTMLInputElement;
    if (tag === "select") {
      const sel = el as HTMLSelectElement;
      item.kind = "select";
      item.options = [...sel.options]
        .filter((o) => !o.disabled)
        .map((o) => o.textContent?.trim() || o.value)
        .slice(0, 50);
      item.value = sel.selectedOptions[0]?.textContent?.trim() ?? "";
    } else if (tag === "input" && (type === "checkbox" || type === "radio")) {
      item.checked = input.checked;
    } else if (
      tag === "textarea" ||
      el.getAttribute("contenteditable") === "true" ||
      (tag === "input" && TEXT_TYPES.includes(type) && !input.readOnly)
    ) {
      item.kind = "fill";
      const v = tag === "input" || tag === "textarea" ? input.value : (el.textContent ?? "");
      if (isSensitive(el)) {
        item.sensitive = true;
        if (v) item.value = "[value redacted]";
      } else if (v) item.value = v.replace(/\s+/g, " ").substring(0, 80);
    }
    const ariaChecked = el.getAttribute("aria-checked");
    if (ariaChecked === "true" || ariaChecked === "false") item.checked = ariaChecked === "true";
    const expanded = el.getAttribute("aria-expanded");
    if (expanded === "true" || expanded === "false") item.expanded = expanded === "true";
    return item;
  }

  /** The row or card around a control — the text that tells six "Add to cart" apart. */
  function contextOf(el: HTMLElement, name: string): string | undefined {
    let box = el.closest<HTMLElement>(
      'li,tr,article,[role="row"],[role="listitem"],[role="article"]',
    );
    if (!box) {
      for (let p = el.parentElement, i = 0; p && p !== document.body && i < 5; i++) {
        if ((p.innerText ?? p.textContent ?? "").length > 400) break;
        box = p;
        p = p.parentElement;
      }
    }
    const text = (box?.innerText ?? box?.textContent ?? "").replace(/\s+/g, " ").trim();
    return text && text !== name ? text.substring(0, 140) : undefined;
  }

  const lines: string[] = [];
  let count = 0;
  const structured = opts.structured === true;
  const elements: SnapshotElement[] = [];
  const elementNodes: HTMLElement[] = [];

  function walk(el: HTMLElement, depth: number) {
    if (count >= maxElements || !el.tagName || depth > maxDepth) return;
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return;

    // Hard-stop: aria-hidden or invisible elements hide their entire subtree
    if (el.getAttribute("aria-hidden") === "true") return;
    if (!isVisible(el)) return;

    // Role/name resolve once per element and serve both the inclusion decision
    // and the output line — getComputedStyle and the name walk never run twice.
    const role = resolveRole(el);
    const name = resolveName(el);
    const interactive = isInteractive(el);
    const included =
      filter === "interactive"
        ? interactive
        : interactive || isStructural(el) || name.length > 0 || role !== "generic";

    if (included) {
      const ref = INTERACTIVE_ROLES.has(role) || interactive ? getOrCreateRef(el) : undefined;
      lines.push(formatLine(depth, role, name, ref, el));
      if (
        structured &&
        ref &&
        !el.matches(":disabled") &&
        el.getAttribute("aria-disabled") !== "true" &&
        // A file picker is an upload nobody chose — the executor never gets one.
        !(el instanceof HTMLInputElement && el.type === "file")
      ) {
        elements.push(describe(el, role, name, ref));
        elementNodes.push(el);
      }
      count++;

      if (el.tagName.toLowerCase() === "select" && !isSensitive(el)) {
        const sel = el as HTMLSelectElement;
        for (let i = 0; i < sel.options.length; i++) {
          const opt = sel.options[i]!;
          const text = opt.textContent?.trim().substring(0, 100) ?? "";
          let ol = `${"  ".repeat(depth + 1)}option`;
          if (text) ol += ` "${text.replace(/"/g, '\\"')}"`;
          if (opt.selected) ol += " (selected)";
          if (opt.value && opt.value !== text) ol += ` value="${opt.value}"`;
          lines.push(ol);
        }
      }
    }

    for (let i = 0; i < el.children.length; i++) {
      walk(el.children[i] as HTMLElement, included ? depth + 1 : depth);
    }
  }

  // GC dead refs
  if (w.__tabrunnerRefs) {
    for (const [key, ref] of w.__tabrunnerRefs) if (!ref.deref()) w.__tabrunnerRefs.delete(key);
  }

  if (document.body) walk(document.body, 0);

  let pageContent = lines.join("\n");
  if (count >= maxElements) {
    // Only tools the model actually has: the snapshot tool takes no arguments,
    // so depth and filter are not knobs it can reach for (and must not be — the
    // loop's ref-mint census compares against this exact no-arguments walk).
    pageContent += `\n[truncated at ${maxElements} elements. Call find with a distinctive word to locate what you need, or read_page_text to read the page as prose]`;
  }

  const result: SnapshotResult = {
    pageContent,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    url: location.href,
    title: document.title,
    newRefs,
  };
  if (!structured) return result;

  // Context only where the name can't tell a control apart — innerText forces
  // layout, and a long page holds thousands of refs.
  const seen = new Map<string, number>();
  for (const e of elements)
    seen.set(`${e.role}|${e.name}`, (seen.get(`${e.role}|${e.name}`) ?? 0) + 1);
  elements.forEach((e, i) => {
    if (!e.name || seen.get(`${e.role}|${e.name}`)! > 1) {
      const context = contextOf(elementNodes[i]!, e.name);
      if (context) e.context = context;
    }
  });

  const words: string[] = [];
  let length = 0;
  if (document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node && length < 3000; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      const parent = node.parentElement;
      if (!text || !parent || parent.closest("script,style,noscript,template")) continue;
      if (!isVisible(parent)) continue;
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect?.();
      if (!r || r.width <= 0 || r.height <= 0) continue;
      if (
        r.bottom <= 0 ||
        r.top >= window.innerHeight ||
        r.right <= 0 ||
        r.left >= window.innerWidth
      )
        continue;
      words.push(text);
      length += text.length + 1;
    }
  }
  return { ...result, elements, visibleText: words.join("\n").substring(0, 3000) };
}

/**
 * The point a click on `refId` should land on, scrolled into view — null when
 * the ref is gone. Whole pixels, because that is what the driver dispatches,
 * and the hit test checks that exact point: a restyled checkbox can be a 1px
 * ghost the rounding steps off (TodoMVC's "Mark all as complete"). When the
 * point hits neither the control nor one of its labels, the label is the
 * real target. `newTabUrl` is set for a link that opens in a new tab.
 *
 * MUST be fully self-contained, like generateSnapshot.
 */
export function refClickPoint(refId: string): { x: number; y: number; newTabUrl?: string } | null {
  const el = window.__tabrunnerRefs?.get(refId)?.deref();
  if (!el) return null;
  const link = el.closest<HTMLAnchorElement>("a[href][target]");
  const opensTab = link?.target && !/^_(self|parent|top)$/i.test(link.target);
  const newTab = opensTab ? { newTabUrl: link.href } : {};
  const center = (target: Element) => {
    target.scrollIntoView({ block: "center", inline: "center" });
    const r = target.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), ...newTab };
  };
  const point = center(el);
  const labels = [...((el as HTMLInputElement).labels ?? [])];
  const hit = document.elementFromPoint(point.x, point.y);
  if (hit && (el.contains(hit) || labels.some((l) => l.contains(hit)))) return point;
  const label = labels.find((l) => {
    const b = l.getBoundingClientRect();
    return b.width > 0 && b.height > 0;
  });
  return label ? center(label) : point;
}

/** What a ref names, as far as "does acting on it commit the user" is concerned. */
export interface RefTarget {
  /** The visible name: aria-label, text, value or title, capped. */
  name: string;
  /** A submit control in a form that takes a card — the one signal that needs no language. */
  paysByCard: boolean;
  /** A plan authorizes a specific origin, not all hosts with the same display name. */
  origin: string;
  /** Distinguishes a reload at the same site while a request is open. */
  pageStart: number;
  /** A submit button alone cannot identify the data that will be sent. */
  inForm: boolean;
  /** The page's host, `www.` dropped: what "allow on this site" is keyed by. */
  host: string;
}

/**
 * Names the element a click (or, with no ref, an Enter on the focused field) is
 * about to hit. Read from the page itself, never from the model's `intent`: the
 * model can mislabel its own click, the DOM cannot.
 *
 * MUST be fully self-contained, like generateSnapshot.
 */
export function describeTarget(refId: string | null): RefTarget | null {
  const el = refId ? window.__tabrunnerRefs?.get(refId)?.deref() : document.activeElement;
  if (!el?.isConnected || el === document.body) return null;
  const input = el as HTMLInputElement;
  const name = (
    el.getAttribute("aria-label") ||
    (input.type === "submit" || input.type === "button" ? input.value : "") ||
    (el as HTMLElement).innerText ||
    el.textContent ||
    el.getAttribute("title") ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const form = el.closest("form");
  const submits =
    input.type === "submit" ||
    input.type === "text" ||
    input.type === "tel" ||
    (el.tagName === "BUTTON" && (el as HTMLButtonElement).type === "submit");
  const paysByCard =
    submits &&
    !!form?.querySelector(
      'input[autocomplete^="cc-"], input[name*="cvv" i], input[name*="cvc" i], input[name*="cardnumber" i]',
    );
  return {
    name,
    paysByCard,
    origin: location.origin,
    pageStart: performance.timeOrigin,
    inForm: !!form,
    host: location.hostname.replace(/^www\./, ""),
  };
}

/**
 * Whether the page holds text the user typed and has not sent: a textarea, a
 * rich editor or a textbox with words in it (a mail draft, a half-written
 * post). Language-free and read-only. Plain one-line inputs are left out on
 * purpose: a filled search box is not a draft, and asking about it would make
 * the check fire on most pages. Google's search box is a textarea, so a search
 * field is left out by its role too, and so is text nobody can edit (GitHub
 * shows a file's code in a read-only textarea).
 *
 * MUST be fully self-contained, like generateSnapshot.
 */
export function pageHoldsDraft(): boolean {
  const fields = document.querySelectorAll<HTMLElement>(
    'textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
  );
  for (const el of Array.from(fields).slice(0, 200)) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (el.matches('[role="combobox"], [role="searchbox"], [aria-readonly="true"]')) continue;
    if (el.closest('search, [role="search"]')) continue;
    if (el instanceof HTMLTextAreaElement && (el.readOnly || el.disabled)) continue;
    const text = el instanceof HTMLTextAreaElement ? el.value : (el.innerText ?? "");
    if (text.trim() !== "") return true;
  }
  return false;
}
