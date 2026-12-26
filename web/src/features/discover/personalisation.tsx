import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { toastError } from '../../ui';
import { pathId } from '../../lib/apiPath';

const path = '/api/discover/personalisation';
const ideas = ['discover', 'suggestions'];

// Only a built-in topic is sent, never provider text, URLs, search terms or listing IDs.
const topics: Record<string, string> = {
  music: 'live-music', 'markets-crafts': 'market-town', 'food-drink': 'dinner-out',
  'comedy-theatre': 'theatre-night', 'christmas-seasonal': 'christmas-market',
  'date-night': 'date-night-in', 'car-shows': 'car-show', outdoor: 'woodland-walk',
  restaurant: 'dinner-out', spa: 'spa-day', hotel: 'night-away-country',
  'cinema-theatre': 'cinema', 'theme-park': 'theme-park',
};

function usePersonalisation() {
  const { me } = useAuth();
  return useQuery({
    queryKey: ['discover', 'personalisation', me?.id],
    queryFn: () => api.get<{ available: boolean; enabled: boolean }>(path),
    enabled: !!me,
    staleTime: 300_000,
  });
}

export function useIdeaTap() {
  const qc = useQueryClient();
  const prefs = usePersonalisation();
  return (item: string | string[]) => {
    if (!prefs.data?.enabled) return;
    const id = typeof item === 'string' ? item : 'idea-' + (item.map((key) => topics[key]).find(Boolean) ?? '');
    if (!/^idea-[a-z0-9-]+$/.test(id)) return;
    void api.post(`/api/discover/suggestions/${pathId(id)}/open`)
      .then(() => qc.invalidateQueries({ queryKey: ideas, refetchType: 'none' }))
      .catch(() => {}); // Learning must never block opening an idea.
  };
}

export function Personalisation() {
  const prefs = usePersonalisation();
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: (enabled: boolean) => api.put(path, { enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['discover'] }),
    onError: toastError,
  });
  if (!prefs.data?.available) return null;
  return (
    <details>
      <summary>Personalised ideas · {prefs.data.enabled ? 'On' : 'Off'}</summary>
      <p>Homewick uses your own and shared calendar activities and topics you open here. It counts each topic once a day for 30 days. Turning this off clears your taps. Your calendar stays intact.</p>
      <button type="button" className="dsc-textlink" disabled={change.isPending} onClick={() => change.mutate(!prefs.data.enabled)}>
        {prefs.data.enabled ? 'Turn off and clear taps' : 'Turn on personalised ideas'}
      </button>
    </details>
  );
}
