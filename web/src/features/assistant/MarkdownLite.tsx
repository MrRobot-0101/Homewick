import { Fragment, type ReactNode } from 'react';
import clsx from 'clsx';
import './markdown.css';

/*
 * The assistant's "markdown-lite" contract: paragraphs, **bold** and "- " bullet
 * lists. Rendered as React elements only — the text never touches innerHTML.
 */

type Block = { kind: 'p'; lines: string[] } | { kind: 'ul'; items: string[] };

const BULLET = /^\s*(?:[-•]|\*(?!\*))\s+(.*)$/;

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const bullet = BULLET.exec(raw);
    if (bullet) {
      if (current?.kind !== 'ul') blocks.push((current = { kind: 'ul', items: [] }));
      current.items.push(bullet[1] ?? '');
    } else if (!raw.trim()) {
      current = null;
    } else {
      // The model occasionally reaches for a heading; show it as a bold line rather than literal hashes.
      const heading = /^\s*#{1,6}\s+(.*)$/.exec(raw);
      const line = heading ? `**${(heading[1] ?? '').replace(/\*\*/g, '')}**` : raw.trim();
      if (current?.kind !== 'p') blocks.push((current = { kind: 'p', lines: [] }));
      current.lines.push(line);
    }
  }
  return blocks;
}

/** `a **b** c` → text, <strong>, text. An unclosed `**` (mid-stream) is bold to the end. */
function inline(text: string): ReactNode[] {
  return text.split('**').map((part, i) => {
    if (!part) return null;
    return i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>;
  });
}

export function MarkdownLite({ text, className, caret }: { text: string; className?: string; /** Show a typing caret after the last character. */ caret?: boolean }) {
  const blocks = parseBlocks(text);
  const tail = caret ? <span className="ember-md__caret" aria-hidden="true" /> : null;
  return (
    <div className={clsx('ember-md', className)}>
      {blocks.map((b, i) => {
        const last = i === blocks.length - 1;
        if (b.kind === 'ul')
          return (
            <ul key={i}>
              {b.items.map((item, j) => (
                <li key={j}>
                  {inline(item)}
                  {last && j === b.items.length - 1 && tail}
                </li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            {b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </Fragment>
            ))}
            {last && tail}
          </p>
        );
      })}
      {blocks.length === 0 && tail}
    </div>
  );
}
