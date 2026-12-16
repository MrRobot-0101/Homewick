import clsx from 'clsx';
import { EyeOff, ExternalLink } from 'lucide-react';
import type { GiftIdea } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, toast, toastError } from '../../ui';
import { useSaveGift } from './api';
import { STATUS, pounds } from './format';
import { Pill } from './parts';
import { safeHref } from '../../lib/safeLink';

/** Who cannot see it, in a few words. */
function secretLine(gift: GiftIdea, names: (id: string) => string): string | null {
  const parts: string[] = [];
  if (gift.hideFromChildren) parts.push('the children');
  for (const id of gift.hiddenFrom) parts.push(names(id));
  return parts.length ? `Hidden from ${parts.join(', ')}` : null;
}

/** One present: what it is, how far along, and a single button to move it on a step. */
export function GiftRow({ gift, onOpen, showStatusButton = true }: { gift: GiftIdea; onOpen: (gift: GiftIdea) => void; showStatusButton?: boolean }) {
  const { me, isAdult } = useAuth();
  const members = useMemberMap();
  const save = useSaveGift();
  const meta = STATUS[gift.status];
  const buyer = gift.buyerId ? members.get(gift.buyerId) : null;
  const canChange = isAdult || gift.createdBy === me?.id;
  const secret = secretLine(gift, (id) => members.get(id)?.name ?? 'someone');

  const advance = () => {
    if (!meta.next) return;
    const next = meta.next;
    save.mutate({ id: gift.id, input: { status: next } }, { onSuccess: () => toast(`${gift.name}: ${STATUS[next].label.toLowerCase()}`, 'success'), onError: toastError });
  };

  return (
    <li className={clsx('occ-gift', `occ-gift--${gift.status}`)}>
      <button type="button" className="occ-gift__main" onClick={() => onOpen(gift)}>
        <span className="occ-gift__status" aria-hidden>
          {meta.emoji}
        </span>
        <span className="occ-gift__text">
          <span className="occ-gift__name">{gift.name}</span>
          <span className="occ-gift__meta">
            <span>{meta.label}</span>
            {gift.price !== null && <span>{pounds(gift.price)}</span>}
            {gift.shop && <span>{gift.shop}</span>}
            {buyer && (
              <span className="occ-gift__buyer">
                <Avatar member={buyer} size={18} /> {buyer.id === me?.id ? 'You' : buyer.name}
              </span>
            )}
          </span>
          {(secret || gift.carriedOver || gift.wishlistItemId) && (
            <span className="occ-gift__tags">
              {gift.wishlistItemId && <Pill tone="info">From their wishlist</Pill>}
              {gift.carriedOver && <Pill>Left over from {gift.year}</Pill>}
              {secret && (
                <span className="occ-gift__secret">
                  <EyeOff size={14} aria-hidden /> {secret}
                </span>
              )}
            </span>
          )}
        </span>
      </button>
      <span className="occ-gift__actions">
        {gift.link && (
          <a className="h-iconbtn h-iconbtn--ghost h-iconbtn--md" href={safeHref(gift.link)} target="_blank" rel="noopener noreferrer" aria-label={`Open the link for ${gift.name} (new tab)`} title="Open link">
            <ExternalLink size={18} />
          </a>
        )}
        {showStatusButton && canChange && meta.next && (
          <Button size="sm" variant={gift.status === 'idea' ? 'primary' : 'secondary'} onClick={advance} disabled={save.isPending}>
            {meta.nextLabel}
          </Button>
        )}
      </span>
    </li>
  );
}
