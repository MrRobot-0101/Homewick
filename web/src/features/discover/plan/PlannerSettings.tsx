import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChildLearning, PlannerSettings as Settings } from '@homewick/shared';
import { api } from '../../../lib/api';
import type { RegionalStatus } from '@homewick/shared';
import { Button, Card, Field, SectionTitle, Select, Switch, TextInput, toast, toastError } from '../../../ui';
import { usePlannerInfo } from './data';
import { pathId } from '../../../lib/apiPath';

/** Discover settings → Plan my day (admins): the household switches and defaults. */
export function PlannerSettings() {
  const info = usePlannerInfo();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (p: Partial<Settings>) => api.put<Settings>('/api/discover/planner/settings', p),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['discover'] }),
    onError: toastError,
  });
  const refresh = useMutation({
    mutationFn: () => api.post<RegionalStatus>('/api/discover/regional/refresh'),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['discover'] });
      toast(r.lastError ? `Catalogue not available (${r.lastError}). Plans use local places.` : `Catalogue up to date: ${r.items} places.`, r.lastError ? 'error' : 'success');
    },
    onError: toastError,
  });
  // Each child, and whether an admin has turned learning and suggestions on for them (off to begin with).
  const children = useQuery({ queryKey: ['discover', 'planner', 'children'], queryFn: () => api.get<ChildLearning[]>('/api/discover/planner/children'), staleTime: 60_000 });
  const setChild = useMutation({
    mutationFn: (v: { memberId: string; learning: boolean }) => api.put<ChildLearning[]>(`/api/discover/planner/children/${pathId(v.memberId)}`, { learning: v.learning }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['discover'] }),
    onError: toastError,
  });
  if (!info.data) return null;
  const s = info.data.settings;
  return (
    <section>
      <SectionTitle>Plan my day</SectionTitle>
      <Card>
        <Switch checked={s.learning} onChange={(learning) => save.mutate({ learning })} label="Learn from what people do" description="Off: nobody's activity is learned from or used. Each person's own choices still count." />
        <Switch checked={s.proactive} onChange={(proactive) => save.mutate({ proactive })} label="Suggestions on Today" description="At most one at a time, for each person who wants them." />
        {(children.data ?? []).map((c) => (
          <Switch
            key={c.memberId}
            checked={c.learning}
            disabled={setChild.isPending}
            onChange={(learning) => setChild.mutate({ memberId: c.memberId, learning })}
            label={`Learn from what ${c.name} does, and suggest things to them`}
            description="Off for children unless you turn it on. Off: nothing is learned about them, what was learned is removed, and they get no suggestions on Today."
          />
        ))}
        <Switch checked={s.modelAssist} onChange={(modelAssist) => save.mutate({ modelAssist })} label="Ember can plan in chat" description="Uses your Ember AI set-up. Plans work without it." />
        <Field label="Usual longest journey each way (minutes)">
          <TextInput inputMode="numeric" defaultValue={s.defaultMaxTravelMinutes} onBlur={(e) => { const n = Number(e.target.value); if (n >= 5 && n <= 240) save.mutate({ defaultMaxTravelMinutes: Math.round(n) }); }} />
        </Field>
        <Field label="Usual way of getting about">
          <Select value={s.defaultTransport} onChange={(e) => save.mutate({ defaultTransport: e.target.value as Settings['defaultTransport'] })}>
            <option value="car">Car</option><option value="public-transport">Bus or train</option><option value="walk">On foot</option><option value="cycle">Bike</option>
          </Select>
        </Field>
        <Field label="Fuel or charging, pence per mile" hint="Used for estimates only.">
          <TextInput inputMode="numeric" defaultValue={s.pencePerMile} onBlur={(e) => { const n = Number(e.target.value); if (n >= 0 && n <= 200) save.mutate({ pencePerMile: Math.round(n) }); }} />
        </Field>
        <Field label="Monthly leisure allowance (£, optional)" hint="Chosen by you. Homewick never reads bank transactions.">
          <TextInput inputMode="decimal" defaultValue={s.monthlyAllowanceMinor === null ? '' : s.monthlyAllowanceMinor / 100} onBlur={(e) => save.mutate({ monthlyAllowanceMinor: e.target.value.trim() ? Math.round(Number(e.target.value) * 100) || 0 : null })} />
        </Field>
        {info.data.regional.configured && (
          <div className="pln-actions">
            <p className="pln-small">
              Regional catalogue (Homewick Cloud): {info.data.regional.mode}, {info.data.regional.items} places
              {info.data.regional.lastSuccessAt ? `, updated ${new Date(info.data.regional.lastSuccessAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
              {info.data.regional.lastError ? `, last problem: ${info.data.regional.lastError}` : ''}.
            </p>
            {info.data.regional.mode !== 'off' && (
              <Button size="sm" loading={refresh.isPending} onClick={() => refresh.mutate()}>
                Refresh now
              </Button>
            )}
          </div>
        )}
      </Card>
    </section>
  );
}
