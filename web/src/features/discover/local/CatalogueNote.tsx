import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPinOff } from 'lucide-react';
import type { CatalogueEventsStatus } from '@homewick/shared';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { PROVIDER_CREDITS } from '../ProviderCredits';

const KEY = ['discover', 'catalogue'] as const;

/** Homewick Cloud's local listings as Discover's Events list sees it (inactive on self-hosted servers). */
export function useCatalogueStatus(enabled = true) {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<CatalogueEventsStatus>('/api/discover/catalogue'), enabled, retry: false, staleTime: 60_000 });
}

/**
 * Above the Events list on Homewick Cloud: asks for any areas that are due when the list opens, says plainly when the
 * household has no home position to look near, and carries the credit a provider's terms require where its listings
 * appear. Renders nothing elsewhere.
 */
export function CatalogueNote() {
  const { role } = useAuth();
  const member = role !== null && role !== 'display';
  const qc = useQueryClient();
  const status = useCatalogueStatus(member);
  const refresh = useMutation({
    mutationFn: () => api.post<CatalogueEventsStatus>('/api/discover/catalogue/refresh', {}),
    onSuccess: (s) => {
      qc.setQueryData(KEY, s);
      void qc.invalidateQueries({ queryKey: ['discover', 'local'] });
    },
  });
  const asked = useRef(false);
  const s = status.data;
  useEffect(() => {
    if (!s?.active || !s.hasHome || asked.current) return;
    asked.current = true;
    refresh.mutate();
  }, [s?.active, s?.hasHome, refresh]);

  if (!s || !s.active) return null;
  if (!s.hasHome) {
    return (
      <div className="lev-catalogue lev-catalogue--warn" role="status">
        <MapPinOff size={18} aria-hidden="true" />
        <p>
          {s.locationName ? <>Homewick knows your home as “{s.locationName}” but not where it is on the map, so it can’t look for events near you. </> : <>Homewick doesn’t know where your home is yet. </>}
          Set your home location in <Link to="/settings/household">Settings → Household</Link> to see local events.
        </p>
      </div>
    );
  }
  const credits = s.credits.filter((c) => PROVIDER_CREDITS[c]);
  if (!s.events || !credits.length) return null;
  return (
    <div className="lev-catalogue muted">
      <p>
        {credits.map((c, i) => {
          const Credit = PROVIDER_CREDITS[c]!;
          return (
            <span key={c}>
              {i > 0 && ' · '}
              <Credit />
            </span>
          );
        })}
      </p>
    </div>
  );
}
