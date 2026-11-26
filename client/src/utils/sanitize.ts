type DOMPurifyModule = typeof import('dompurify').default;

let domPurifyPromise: Promise<DOMPurifyModule> | null = null;

function loadDOMPurify(): Promise<DOMPurifyModule> {
  if (!domPurifyPromise) {
    domPurifyPromise = import('dompurify').then((mod) => mod.default ?? (mod as unknown as DOMPurifyModule));
  }
  return domPurifyPromise;
}

const ALLOWED_ELEMENTS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'strong',
  'em',
  'b',
  'i',
  'code',
  'pre',
  'blockquote',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'span',
  'del',
];

const ALLOWED_ATTRIBUTES = ['href', 'title', 'class'];

interface ElementWithSetHTML extends HTMLElement {
  setHTML(html: string, options?: { sanitizer?: { elements?: string[]; attributes?: string[] } }): void;
}

/**
 * Safely renders untrusted HTML (e.g. from local SKILL.md markdown) using the
 * native Sanitizer API `Element.setHTML()` when available, falling back to a
 * code-split DOMPurify configuration aligned with native Sanitizer semantics.
 */
export async function safeSetHTML(el: HTMLElement, html: string): Promise<void> {
  if ('setHTML' in Element.prototype) {
    (el as ElementWithSetHTML).setHTML(html, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
    return;
  }

  const DOMPurify = await loadDOMPurify();
  el.innerHTML = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: false,
  });
}
