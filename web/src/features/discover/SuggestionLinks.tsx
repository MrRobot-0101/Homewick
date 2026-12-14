import { ExternalLink } from 'lucide-react';
import type { Suggestion } from '@homewick/shared';
import { safeUrl } from './format';

export function SuggestionLinks({ suggestion, limit }: { suggestion: Suggestion; limit?: number }) {
  const links = suggestion.links
    .map((l) => ({ label: l.label.trim() || 'More info', url: safeUrl(l.url) }))
    .filter((l): l is { label: string; url: string } => l.url !== null)
    .slice(0, limit);

  if (!links.length) return null;
  return (
    <div className="dsc-links">
      {links.map((l) => (
        <a key={`${l.label}|${l.url}`} className="dsc-textlink" href={l.url} target="_blank" rel="noopener noreferrer">
          {l.label}
          <ExternalLink size={14} aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ))}
    </div>
  );
}
