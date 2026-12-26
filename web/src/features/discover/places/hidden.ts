/**
 * Places hidden with "Not for us" on this page, each with its Undo where the card was. A row is added on the tap, not
 * when the answer comes, so that two quick taps each keep their own; it is taken away again if saving fails.
 */
export interface Hidden {
  id: string;
  name: string;
  /** Where in the list the card was. */
  at: number;
  /** The filters and order it was hidden under: elsewhere its place in the list means nothing. */
  view: string;
}

export type Row<P> = { place: P; hidden?: undefined } | { hidden: Hidden; place?: undefined };

/** The list as shown: the places still there, with a row where each one hidden in this view was. */
export function withHidden<P extends { id: string }>(places: P[], hidden: Hidden[], view: string): Row<P>[] {
  const rows: Row<P>[] = places.filter((p) => !hidden.some((h) => h.id === p.id)).map((place) => ({ place }));
  for (const h of hidden.filter((x) => x.view === view).sort((a, b) => a.at - b.at)) rows.splice(h.at, 0, { hidden: h });
  return rows;
}

export function hider(
  save: (v: { placeId: string; mark: 'never' | null }) => Promise<unknown>,
  change: (next: (list: Hidden[]) => Hidden[]) => void,
  failed: (yes: boolean) => void,
) {
  const without = (id: string) => (list: Hidden[]) => list.filter((h) => h.id !== id);
  /** True when it was saved. */
  const send = async (placeId: string, mark: 'never' | null): Promise<boolean> => {
    failed(false);
    try {
      await save({ placeId, mark });
      return true;
    } catch {
      failed(true);
      return false;
    }
  };
  return {
    async hide(h: Hidden): Promise<boolean> {
      change((list) => [...without(h.id)(list), h]);
      const saved = await send(h.id, 'never');
      if (!saved) change(without(h.id));
      return saved;
    },
    /** The row stays until the server has said yes, and the list with the place in it has been read again. */
    async undo(id: string): Promise<boolean> {
      const saved = await send(id, null);
      if (saved) change(without(id));
      return saved;
    },
  };
}
