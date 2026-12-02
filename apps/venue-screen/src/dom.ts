export type Child = Node | string | number | null | false | undefined;

/**
 * Tiny element builder. Text is always inserted with append(), i.e. as TEXT, never parsed as HTML:
 * a player called `<img onerror=...>` is displayed literally instead of running code (XSS-safe by construction).
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on') && typeof v === 'function') (n as unknown as Record<string, unknown>)[k] = v;
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, String(v));
  }
  n.append(
    ...kids
      .filter((c): c is Node | string | number => c !== null && c !== false && c !== undefined)
      .map((c) => (typeof c === 'number' ? String(c) : c)),
  );
  return n;
}

export function cacheGet<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(`cuesync.cache.${key}`) ?? 'null') as T | null;
  } catch {
    return null;
  }
}
export function cacheSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(`cuesync.cache.${key}`, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the cache is a convenience only */
  }
}

/** replaceChildren that also accepts null/false (skipped), like el(). */
export function fill(parent: Element, ...kids: Child[]): void {
  parent.replaceChildren(
    ...kids
      .filter((c): c is Node | string | number => c !== null && c !== false && c !== undefined)
      .map((c) => (typeof c === 'number' ? String(c) : c)),
  );
}
