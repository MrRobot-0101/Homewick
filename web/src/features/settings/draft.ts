/** The fields of `next` that differ from `base`: what a form has to send, and no more. */
export function changedFields<T extends object>(base: T, next: T): Partial<T> {
  return Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(base[k as keyof T]))) as Partial<T>;
}

/** A draft moved onto newer saved values: fields nobody has touched follow them, edited ones stay. */
export function rebase<T extends object>(draft: T, base: T, next: T): T {
  return { ...next, ...changedFields(base, draft) };
}
