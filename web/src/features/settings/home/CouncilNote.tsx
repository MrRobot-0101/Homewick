import { Fragment, type ReactNode } from 'react';

/**
 * A council's own guidance, shown safely.
 *
 * The text comes from a list Homewick did not write, so it is never treated as
 * HTML: it is split into plain text, `code` and links, and each piece is
 * rendered as a React text node. Only http(s) links become links, and they
 * open in a new tab without handing this page to the site they lead to.
 */
const TOKEN = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)|`([^`\n]{1,300})`|(https?:\/\/[^\s<>"'`]{1,500})/g;

function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export function noteParts(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(<Fragment key={key++}>{text.slice(last, at)}</Fragment>);
    last = at + m[0].length;
    if (m[1] !== undefined && m[2] !== undefined) {
      const href = safeHref(m[2]);
      out.push(
        href ? (
          <ExternalLink key={key++} href={href}>
            {m[1]}
          </ExternalLink>
        ) : (
          <Fragment key={key++}>{m[1]}</Fragment>
        ),
      );
    } else if (m[3] !== undefined) {
      out.push(<code key={key++}>{m[3]}</code>);
    } else if (m[4] !== undefined) {
      // A bare address: keep any full stop or comma that ends the sentence out of the link.
      const trailing = /[.,;:!?)]+$/.exec(m[4])?.[0] ?? '';
      const bare = trailing ? m[4].slice(0, -trailing.length) : m[4];
      const href = safeHref(bare);
      out.push(
        href ? (
          <ExternalLink key={key++} href={href}>
            {bare.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
          </ExternalLink>
        ) : (
          <Fragment key={key++}>{bare}</Fragment>
        ),
      );
      if (trailing) out.push(<Fragment key={key++}>{trailing}</Fragment>);
    }
  }
  if (last < text.length) out.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
  return out;
}

export function CouncilNote({ text }: { text: string }) {
  return <p className="hs-council__note">{noteParts(text)}</p>;
}
