/**
 * A bare stand-in for the browser page, for tests that need real hooks, effects and timers without a DOM library.
 * Call it from `vi.hoisted`, so it is there before React and react-query load.
 */
export function standInPage() {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = new Map<string, string>();
  const storage = {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, String(v)),
    removeItem: (k: string) => void saved.delete(k),
  };
  const nothing = () => undefined;
  const made: Record<string, unknown>[] = [];
  const element = (tag: string): Record<string, unknown> => {
    const node: Record<string, unknown> = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      nodeName: tag.toUpperCase(),
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      style: { setProperty: nothing },
      setAttribute: nothing,
      removeAttribute: nothing,
      addEventListener: nothing,
      removeEventListener: nothing,
      appendChild: nothing,
      insertBefore: nothing,
      removeChild: nothing,
      contains: () => false,
      focus: nothing,
      textContent: '',
    };
    node.ownerDocument = document;
    made.push(node);
    return node;
  };
  const document: Record<string, unknown> = Object.assign(new EventTarget(), {
    nodeType: 9,
    visibilityState: 'visible',
    activeElement: null,
    documentElement: { style: {} },
    createElement: (tag: string) => element(tag),
    createElementNS: (_ns: string, tag: string) => element(tag),
    createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text, ownerDocument: document }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    contains: () => false,
  }) as unknown as Record<string, unknown>;
  document.body = element('body');
  const window = Object.assign(new EventTarget(), {
    document,
    localStorage: storage,
    HTMLIFrameElement: class {},
    location: { origin: 'https://homewick.example', pathname: '/', search: '', hash: '' },
    history: { replaceState: nothing, pushState: nothing },
    matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }),
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
  });
  g.window = window;
  g.document = document;
  g.localStorage = storage;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  /** What React last gave the newest element of this kind: its handlers, so a test can press or submit it. */
  const propsOf = <P>(tag: string): P => {
    const node = made.filter((n) => n.tagName === tag.toUpperCase()).at(-1)!;
    return node[Object.keys(node).find((k) => k.startsWith('__reactProps'))!] as P;
  };
  /** The same for every element of this kind React has made, oldest first. */
  const allPropsOf = <P>(tag: string): P[] =>
    made.filter((n) => n.tagName === tag.toUpperCase()).map((n) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!] as P);
  return { window, document, saved, propsOf, allPropsOf, container: () => element('div') as unknown as Element };
}

/** Let React and its timers run until `done()` is true (or give up after two seconds). */
export async function until(act: (fn: () => Promise<unknown>) => Promise<unknown>, done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await act(() => new Promise((r) => setTimeout(r, 5)));
    if (await done()) return;
  }
  throw new Error('gave up waiting');
}
