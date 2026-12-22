/** Who and where in a quick add line: "for Sam and Mia", "with Nan", "at the Leisure Centre". */

/** Someone in the household, as far as quick add needs to know them. */
export interface QuickPerson {
  id: string;
  name: string;
  child?: boolean;
}

export interface QuickPeople {
  ids: string[];
  /** "for everyone": nobody is singled out. */
  everyone: boolean;
  /** Parts to cut out of the line ("for Sam"); [start, end). */
  cuts: [number, number][];
  /** "for Sam" when two people go by Sam. Nobody is picked. */
  unclear: string[];
  /** "with Sam": Sam is picked and the words stay in the title. */
  joined: string[];
  /** Names seen elsewhere in the line. Nobody is picked for them. */
  mentioned: string[];
}

/** Names that are also ordinary words or months. They count only after "for" or "with". */
const WORD_NAMES = new Set(['april', 'art', 'august', 'autumn', 'bill', 'dawn', 'grant', 'hope', 'june', 'mark', 'may', 'pat', 'skip', 'summer', 'will']);
const MONTH_NAMES = new Set(['april', 'may', 'june', 'august']);

/** Lower case without accents, one character for one character, so positions still match the line as typed. */
function fold(text: string): string {
  return Array.from(text, (c) => {
    const plain = c === '’' ? "'" : c.normalize('NFD').charAt(0).toLowerCase();
    return plain.length === c.length ? plain : c;
  }).join('');
}

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

interface Found {
  ids: string[];
  end: number;
  label: string;
}

/** What people are called: their name, or the first word of it when nobody has exactly that name. */
function labelsOf(people: QuickPerson[]): { label: string; ids: string[] }[] {
  const full = new Map<string, string[]>();
  const first = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, label: string, id: string) => map.set(label, [...(map.get(label) ?? []), id]);
  for (const p of people) {
    const name = fold(p.name.normalize('NFC').trim()).replace(/\s+/g, ' ');
    if (!name) continue;
    add(full, name, p.id);
    if (name.includes(' ')) add(first, name.split(' ')[0], p.id);
  }
  for (const [label, ids] of first) if (!full.has(label)) full.set(label, ids);
  return [...full].map(([label, ids]) => ({ label, ids })).sort((a, b) => b.label.length - a.label.length);
}

export function findPeople(line: string, people: QuickPerson[], me?: string | null): QuickPeople {
  const out: QuickPeople = { ids: [], everyone: false, cuts: [], unclear: [], joined: [], mentioned: [] };
  const text = fold(line);
  const labels = labelsOf(people);
  const seen: [number, number][] = [];

  const nameAt = (at: number, possessive = false): Found | null => {
    if (isWordChar(text[at - 1])) return null;
    for (const { label, ids } of labels) {
      if (!text.startsWith(label, at)) continue;
      const end = at + label.length;
      if (isWordChar(text[end])) continue;
      if (!possessive && /^'(?:s\b)?/.test(text.slice(end))) continue;
      // "for May 4" is a date even when someone is called May.
      if (MONTH_NAMES.has(label) && /^\.?\s+\d{1,2}(?:st|nd|rd|th)?\b(?!\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/.test(text.slice(end))) continue;
      return { ids, end, label };
    }
    return null;
  };

  /** "Sam", "Sam and Mia", "Sam, Mia & Jo" from `at` on. */
  const listAt = (at: number): Found[] => {
    const list: Found[] = [];
    for (let next: Found | null = nameAt(at); next; ) {
      list.push(next);
      const gap = /^\s*(?:,\s*(?:and\s+)?|&\s*|\+\s*|and\s+)/.exec(text.slice(next.end));
      next = gap ? nameAt(next.end + gap[0].length) : null;
    }
    return list;
  };

  const pick = (ids: string[]) => ids.forEach((id) => !out.ids.includes(id) && out.ids.push(id));

  const lead = /\b(for|with)\s+/g;
  for (let m = lead.exec(text); m; m = lead.exec(text)) {
    const at = m.index + m[0].length;
    const words = text.slice(at);
    const cut = (length: number) => out.cuts.push([m!.index, at + length]);
    if (m[1] === 'for') {
      const all = /^(?:everyone|everybody|all of us|us all|us|(?:the |our )?(?:whole )?family)(?![\p{L}\p{N}'])(?!\s+(?:tree|room|name|photos?))/u.exec(words);
      if (all) {
        out.everyone = true;
        cut(all[0].length);
        continue;
      }
      const mine = me ? /^(?:me|myself)(?![\p{L}\p{N}'])/u.exec(words) : null;
      if (mine) {
        pick([me!]);
        cut(mine[0].length);
        continue;
      }
      const children = people.filter((p) => p.child).map((p) => p.id);
      const kids = children.length ? /^(?:all )?the (?:kids|children)(?![\p{L}\p{N}'])/u.exec(words) : null;
      if (kids) {
        pick(children);
        cut(kids[0].length);
        continue;
      }
    }
    const list = listAt(at);
    if (!list.length) continue;
    const end = list[list.length - 1].end;
    seen.push([m.index, end]);
    lead.lastIndex = end;
    const typed = line.slice(m.index, end);
    if (list.some((f) => f.ids.length > 1)) {
      out.unclear.push(typed);
      continue;
    }
    pick(list.flatMap((f) => f.ids));
    if (m[1] === 'for') out.cuts.push([m.index, end]);
    else out.joined.push(line.slice(at, end));
  }

  // "Sam dentist Tuesday": a name that opens the line. The words stay in the title.
  const open = text.search(/\S/);
  const first = open < 0 ? [] : listAt(open);
  if (first.some((f) => WORD_NAMES.has(f.label) && !MONTH_NAMES.has(f.label))) out.mentioned.push(line.slice(open, first[first.length - 1].end));
  else if (first.length && !first.some((f) => MONTH_NAMES.has(f.label)) && /\S/.test(text.slice(first[first.length - 1].end))) {
    const end = first[first.length - 1].end;
    seen.push([open, end]);
    if (first.some((f) => f.ids.length > 1)) out.unclear.push(line.slice(open, end));
    else pick(first.flatMap((f) => f.ids));
  }

  // Names anywhere else ("Collect Sam", "Sam's dentist") are not proof of who is going, so nobody is picked.
  for (let i = 0; i < text.length; i += 1) {
    const f = seen.some(([a, b]) => i >= a && i < b) ? null : nameAt(i, true);
    if (!f) continue;
    if (!WORD_NAMES.has(f.label) && !out.ids.some((id) => f.ids.includes(id)) && !/\bat\s+$/.test(text.slice(0, i))) out.mentioned.push(line.slice(i, f.end));
    i = f.end;
  }
  return out;
}

/** "at lunchtime" says when, not where, and Homewick cannot tell what time is meant. */
const WHEN_NOT_WHERE = /^(?:(?:the\s+)?(?:lunch|lunchtime|lunch\s+time|dinner\s*time|teatime|tea\s*time|bedtime|bed\s*time|breakfast|night|dawn|dusk|sunrise|sunset|playtime|break\s*time|home\s*time|half[\s-]*time|weekend|christmas|easter|half[\s-]*term|(?:start|end|beginning)\s+of\b.*))$/i;

export interface QuickPlace {
  location: string;
  /** The line without the place. */
  rest: string;
  /** "at lunchtime": looks like a time that could not be read. It stays in the line. */
  when: string | null;
}

/**
 * Take "at <place>" out of a line whose dates, times and people are gone. `breaks` are the marks they left behind,
 * so words on both sides of a removed date are not joined up into one place.
 */
export function takePlace(line: string, breaks: string): QuickPlace {
  const re = new RegExp(`(?:\\bat[ \\t]+|(?:^|\\s)@[ \\t]*)([^${breaks};]+?)(?=\\s+(?:with|for|bring|and\\s+bring)\\s|[${breaks};]|\\s*$)`, 'gi');
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const location = m[1].trim().replace(/[\s,.–—-]+$/, '');
    if (!/[\p{L}\p{N}]/u.test(location) || /^\d{1,2}(?:[:.]\d{2})?$/.test(location)) continue;
    // "at 25:00 at Mill Road": what follows "at" is a time that could not be read, and the place comes after it.
    const clock = /^\d{1,4}(?:[:.]\d{2})?\s*(?:[ap]m)?\s+(?=(?:at|in|on|by|near)\s)/i.exec(m[1]);
    if (clock) {
      re.lastIndex = m.index + m[0].length - m[1].length + clock[0].length - 1;
      continue;
    }
    // "Look at new kitchens" is not a place.
    if (/\b(?:look|looking|good|laugh|guess|chance|go|attempt)\s+$/i.test(line.slice(0, m.index))) continue;
    if (WHEN_NOT_WHERE.test(location)) return { location: '', rest: line, when: m[0].trim() };
    return { location, rest: `${line.slice(0, m.index)} ${line.slice(m.index + m[0].length)}`, when: null };
  }
  return { location: '', rest: line, when: null };
}
