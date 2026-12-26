import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPinOff, RefreshCw } from 'lucide-react';
import type { CatalogueEventsStatus } from '@homewick/shared';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { Button, toastError } from '../../../ui';
import { PROVIDER_CREDITS } from '../ProviderCredits';

const KEY = ['discover', 'catalogue'] as const;

/** Homewick Cloud's regional catalogue as Discover's Events list sees it (inactive on self-hosted servers). */
export function useCatalogueStatus(enabled = true) {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<CatalogueEventsStatus>('/api/discover/catalogue'), enabled, retry: false, staleTime: 60_000 });
}

/**
 * Above the Events list on Homewick Cloud: asks the catalogue for any areas that are due when the list opens (an
 * admin can ask for everything now), says plainly when the household has no home position to look near, and carries
 * the credit a provider's terms require where its listings appear. Renders nothing elsewhere.
 */
export function CatalogueNote({ sessions = false }: { /** Classes and sessions are listed, which are counted apart. */ sessions?: boolean }) {
  const { role, isAdmin } = useAuth();
  const member = role !== null && role !== 'display';
  const qc = useQueryClient();
  const status = useCatalogueStatus(member);
  const refresh = useMutation({
    mutationFn: (force: boolean) => api.post<CatalogueEventsStatus>('/api/discover/catalogue/refresh', { force }),
    onSuccess: (s) => {
      qc.setQueryData(KEY, s);
      void qc.invalidateQueries({ queryKey: ['discover', 'local'] });
    },
    onError: (err, force) => {
      if (force) toastError(err);
    },
  });
  const asked = useRef(false);
  const s = status.data;
  useEffect(() => {
    if (!s?.active || !s.hasHome || asked.current) return;
    asked.current = true;
    refresh.mutate(false);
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
  if (!s.events && !isAdmin) return null;
  const none = sessions ? 'Includes classes and sessions from Homewick Cloud.' : 'No local listings from Homewick Cloud for your area yet.';
  const credits = s.credits.filter((c) => PROVIDER_CREDITS[c]);
  return (
    <div className="lev-catalogue muted">
      <p>
        {s.events ? (
          <>
            Includes {s.events === 1 ? 'one local listing' : `${s.events} local listings`} from Homewick Cloud
            {credits.map((c) => {
              const Credit = PROVIDER_CREDITS[c]!;
              return (
                <span key={c}>
                  {' · '}
                  <Credit />
                </span>
              );
            })}
          </>
        ) : (
          none
        )}
      </p>
      {isAdmin && (
        <Button size="sm" variant="ghost" icon={<RefreshCw size={16} />} loading={refresh.isPending} onClick={() => refresh.mutate(true)}>
          Refresh now
        </Button>
      )}
    </div>
  );
}
