import { useIdeaTap } from './personalisation';
import { ExternalLink } from 'lucide-react';
import type { Suggestion } from '@homewick/shared';
import { safeUrl } from './format';
import { safeHref } from '../../lib/safeLink';

export function SuggestionLinks({ suggestion, limit }: { suggestion: Suggestion; limit?: number }) {
  const tap = useIdeaTap();
  const links = suggestion.links
    .map((l) => ({ label: l.label.trim() || 'More info', url: safeUrl(l.url) }))
    .filter((l): l is { label: string; url: string } => l.url !== null)
    .slice(0, limit);

  const plan = suggestion.planning;
  if (!links.length && !plan) return null;
  return (
    <div className="dsc-links">
      {plan && (
        <div>
          <strong>{[plan.cost, plan.saving, plan.source].filter(Boolean).join(' · ')}</strong>
          <div>{plan.availability}</div>
        </div>
      )}
      {links.map((l) => (
        <a key={`${l.label}|${l.url}`} className="dsc-textlink" href={safeHref(l.url)} onClick={() => tap(suggestion.id)} target="_blank" rel="noopener noreferrer">
          {l.label}
          <ExternalLink size={14} aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ))}
    </div>
  );
}
