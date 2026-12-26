import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ID,
  SmartAlertSettings,
  SmartApplianceConfig,
  SmartApplianceInput,
  SmartAccess,
  SmartAllowListInput,
  SmartCommandResult,
  SmartCommandStatus,
  SmartConfirmation,
  SmartHeatingLimitInput,
  SmartHistory,
  SmartHistorySettings,
  SmartEnergySetup,
  SmartHeatingCommand,
  SmartHomeConnectionInput,
  SmartHomeConnectionTest,
  SmartHomeSetup,
  SmartHomeStatus,
  SmartHomeView,
  SmartLightCommand,
  SmartPeopleInput,
  SmartPermissions,
  SmartRoomPatch,
  SmartScene,
  SmartThingPatch,
} from '@homewick/shared';
import { api, apiRequest } from '../../lib/api';
import { toast, toastError } from '../../ui';
import { sameSession } from '../../lib/sessionOwner';
import { withParentPin } from '../auth/ParentPin';
import { pathId } from '../../lib/apiPath';

/* ───────────── Following a command up ───────────── */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A slow device: the instruction went out but Home Assistant had not confirmed it in time. That is
 * never shown as success — the person sees "Confirmation pending" and then, once Homewick has seen the
 * device's real state, whether it worked, did not, or could not be confirmed. Nothing is sent again.
 */
export async function followCommand(result: SmartCommandResult | undefined | null, label: string): Promise<SmartConfirmation | null> {
  if (!result || result.outcome !== 'pending' || !result.commandId) return result?.outcome === 'confirmed' || result?.confirmed ? 'confirmed' : null;
  toast(`${label}: waiting for confirmation`);
  const id = result.commandId;
  const until = Date.now() + 90_000;
  const still = sameSession();
  while (Date.now() < until) {
    await sleep(2_000);
    // Signed out, or someone else is here now: nothing more is asked or said about it.
    if (!still()) return null;
    let status: SmartCommandStatus;
    try {
      status = await api.get<SmartCommandStatus>(`/api/smarthome/commands/${enc(id)}`);
    } catch {
      break;
    }
    if (status.outcome === 'pending') continue;
    if (status.outcome === 'confirmed') toast(`${label}: confirmed`, 'success');
    else toast(status.message, 'error');
    return status.outcome;
  }
  toast(`${label}: not confirmed. Check it before trying again.`, 'error');
  return 'unknown';
}

/* Every key starts with the 'smarthome' topic so live updates reach it. */
const ALL = ['smarthome'] as const;
const VIEW = ['smarthome', 'view'] as const;
const SETUP = ['smarthome', 'setup'] as const;

const enc = pathId;

/** The whole dashboard. Refreshed by the 'smarthome' topic; once a minute as well so the little chart keeps moving. */
export function useSmartHome() {
  return useQuery({
    queryKey: VIEW,
    queryFn: () => api.get<SmartHomeView>('/api/smarthome'),
    refetchInterval: 60_000,
    staleTime: 1_000,
  });
}

export function useSmartSetup(enabled = true) {
  return useQuery({ queryKey: SETUP, queryFn: () => api.get<SmartHomeSetup>('/api/smarthome/setup'), enabled });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ALL });
}

/* ───────────── Controls (optimistic, so a tap feels instant) ───────────── */

/** The latest tap on each thing, so a check on an earlier tap does not speak over a newer one. */
const latestTap = new Map<string, number>();
let taps = 0;
/** How long a device gets to show its new state before "it didn't change" is said. */
const DIDNT_CHANGE_MS = 6_000;

function useOptimisticView<V>(
  mutationFn: (vars: V) => Promise<unknown>,
  apply: (view: SmartHomeView, vars: V) => SmartHomeView,
  labelOf?: (view: SmartHomeView | undefined, vars: V) => string,
  /** For a single thing: its id, and whether a view shows what was asked for. */
  check?: { id: (vars: V) => string; done: (view: SmartHomeView, vars: V) => boolean },
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onMutate: async (vars: V) => {
      const still = sameSession();
      await qc.cancelQueries({ queryKey: VIEW });
      const previous = qc.getQueryData<SmartHomeView>(VIEW);
      if (previous) qc.setQueryData<SmartHomeView>(VIEW, apply(previous, vars));
      const tap = ++taps;
      if (check) latestTap.set(check.id(vars), tap);
      return { previous, tap, still };
    },
    onSuccess: (result, vars, ctx) => {
      if (!labelOf) return;
      const still = sameSession();
      const label = labelOf(ctx?.previous, vars);
      void followCommand(result as SmartCommandResult, label).then((outcome) => {
        if (outcome && outcome !== 'confirmed') void qc.invalidateQueries({ queryKey: VIEW });
        // Home Assistant took the instruction, but a device can still ignore it: say so rather than let the switch quietly flip back.
        if (outcome !== 'confirmed' || !check) return;
        setTimeout(() => {
          if (!still()) return;
          void qc.fetchQuery({ queryKey: VIEW, queryFn: () => api.get<SmartHomeView>('/api/smarthome'), staleTime: 0 }).then((view) => {
            if (latestTap.get(check.id(vars)) !== ctx?.tap || check.done(view, vars)) return;
            toast(`${label} didn’t change. The device ignored the instruction.`, 'error');
          }, () => undefined);
        }, DIDNT_CHANGE_MS);
      });
    },
    onError: (err, _vars, ctx) => {
      // Never put back once someone else may be here: the old view was the person's who tapped.
      if (ctx?.previous && ctx.still()) qc.setQueryData(VIEW, ctx.previous);
      toastError(err);
    },
    // The real state arrives over the live channel a moment later; ask anyway in case it does not.
    onSettled: () => {
      setTimeout(() => void qc.invalidateQueries({ queryKey: VIEW }), 900);
    },
  });
}

export function useLightCommand() {
  return useOptimisticView(
    ({ id, command }: { id: ID; command: SmartLightCommand }) => api.post<SmartCommandResult>(`/api/smarthome/lights/${enc(id)}`, command),
    (view, { id, command }) => ({
      ...view,
      lights: view.lights.map((l) => {
        if (l.id !== id) return l;
        const on = command.on ?? true;
        return {
          ...l,
          on,
          brightness: !on ? null : (command.brightness ?? l.brightness ?? (l.dimmable ? 100 : null)),
          colourTemp: l.colourTemp && command.colourTemp ? { ...l.colourTemp, kelvin: command.colourTemp } : l.colourTemp,
        };
      }),
    }),
    (view, { id }) => view?.lights.find((l) => l.id === id)?.name ?? 'The light',
    { id: ({ id }) => id, done: (view, { id, command }) => (view.lights.find((l) => l.id === id)?.on ?? (command.on ?? true)) === (command.on ?? true) },
  );
}

export function useAllOff() {
  return useOptimisticView(
    ({ roomId }: { roomId: ID | null }) => api.post<SmartCommandResult>('/api/smarthome/lights/all-off', roomId ? { roomId } : {}),
    (view, { roomId }) => ({
      ...view,
      lights: view.lights.map((l) => (l.kind === 'light' && (!roomId || l.roomId === roomId) ? { ...l, on: false, brightness: null } : l)),
    }),
    (view, { roomId }) => {
      const room = roomId ? view?.rooms.find((r) => r.id === roomId)?.name : null;
      return room ? `${room} lights off` : 'All lights off';
    },
  );
}

export function useHeatingCommand() {
  return useOptimisticView(
    ({ id, command }: { id: ID; command: SmartHeatingCommand }) => api.post<SmartCommandResult>(`/api/smarthome/heating/${enc(id)}`, command),
    (view, { id, command }) => ({
      ...view,
      heating: view.heating.map((z) => {
        if (z.id !== id) return z;
        const mode = command.mode ?? (command.on === false ? 'off' : command.on === true && !z.on ? (z.modes.includes('heat') ? 'heat' : 'auto') : z.mode);
        return {
          ...z,
          target: command.target ?? z.target,
          mode,
          on: mode !== 'off',
          boost: command.boost === undefined ? z.boost : { ...z.boost, active: command.boost, until: command.boost ? new Date(Date.now() + 3_600_000).toISOString() : null },
        };
      }),
    }),
    (view, { id }) => `${view?.heating.find((z) => z.id === id)?.name ?? 'The'} heating`,
  );
}

export function useHotWaterCommand() {
  return useOptimisticView(
    ({ id, on }: { id: ID; on: boolean }) => api.post<SmartCommandResult>(`/api/smarthome/hot-water/${enc(id)}`, { on }),
    (view, { id, on }) => ({ ...view, hotWater: view.hotWater.map((w) => (w.id === id ? { ...w, on } : w)) }),
    (view, { id }) => view?.hotWater.find((w) => w.id === id)?.name ?? 'Hot water',
  );
}

/** A scene; on a wall display `client` carries the step-up PIN check. Follows a slow scene up. */
export function useActivateScene() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ scene, client }: { scene: SmartScene; client?: Pick<typeof api, 'post'> }) =>
      (client ?? api).post<SmartCommandResult>(`/api/smarthome/scenes/${enc(scene.id)}/activate`),
    onSuccess: (r, { scene }) => {
      if (r.outcome === 'pending' || r.confirmed === false) void followCommand(r, scene.name);
      else toast(`${scene.name}: done.`, 'success');
    },
    onError: toastError,
    onSettled: invalidate,
  });
}

export function usePresencePref() {
  return useOptimisticView(
    (shown: boolean) => api.put('/api/smarthome/presence/me', { shown }),
    (view, shown) => ({ ...view, me: view.me ? { presenceShown: shown } : view.me }),
  );
}

/** "This isn't me": undo your own match with a Home Assistant person. */
export function useReleaseMatch() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: () => api.delete('/api/smarthome/presence/match'), onError: toastError, onSettled: invalidate });
}

/** Say that an earlier match with a Home Assistant person was not right ("it isn't mine" or "it isn't theirs"). */
export function useNotTheirs() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.post('/api/smarthome/presence/not-theirs', { id }), onError: toastError, onSettled: invalidate });
}

/* ───────────── Set-up (admin) ───────────── */

export function useTestConnection() {
  return useMutation({ mutationFn: (input: SmartHomeConnectionInput) => api.post<SmartHomeConnectionTest>('/api/smarthome/connection/test', input) });
}

export function useConnect() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: SmartHomeConnectionInput) => api.put<SmartHomeStatus>('/api/smarthome/connection', input),
    onSettled: invalidate,
  });
}

export function useDisconnect() {
  const invalidate = useInvalidate();
  return useMutation({
    // Deleting the set-up as well takes the admin's PIN.
    mutationFn: (forget: boolean) =>
      forget
        ? withParentPin({ title: 'Delete the Home Assistant set-up?', body: 'Rooms, names and who can use what are deleted.', confirmLabel: 'Delete', danger: true }, (parentPin) =>
            apiRequest('DELETE', '/api/smarthome/connection?forget=1', { parentPin }),
          )
        : api.delete('/api/smarthome/connection'),
    onError: toastError,
    onSettled: invalidate,
  });
}

/** One hook for the small set-up writes: each takes a value, saves it, and refreshes everything. */
function useSetupWrite<V, R = unknown>(mutationFn: (vars: V) => Promise<R>) {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn, onError: toastError, onSettled: invalidate });
}

export const useRescan = () => useSetupWrite(() => api.post<{ added: number }>('/api/smarthome/setup/rescan'));
export const useFinishSetup = () => useSetupWrite(() => api.post<SmartHomeStatus>('/api/smarthome/setup/done'));
export const usePatchRoom = () => useSetupWrite(({ id, patch }: { id: ID; patch: SmartRoomPatch }) => api.patch(`/api/smarthome/rooms/${enc(id)}`, patch));
export const useIncludeThings = () => useSetupWrite((input: { ids: ID[]; included: boolean }) => api.post('/api/smarthome/things/include', input));
export const useSaveEnergy = () => useSetupWrite((input: Partial<SmartEnergySetup>) => api.put<SmartEnergySetup>('/api/smarthome/setup/energy', input));
export const useSavePeople = () => useSetupWrite((input: SmartPeopleInput) => api.put('/api/smarthome/setup/people', input));
export const useSaveAlerts = () => useSetupWrite((input: SmartAlertSettings) => api.put<SmartAlertSettings>('/api/smarthome/setup/alerts', input));
export const useSavePermissions = () => useSetupWrite((input: Partial<SmartPermissions>) => api.put<SmartPermissions>('/api/smarthome/setup/permissions', input));
export const useCreateAppliance = () => useSetupWrite((input: Partial<SmartApplianceInput>) => api.post<SmartApplianceConfig>('/api/smarthome/appliances', input));
export const useUpdateAppliance = () => useSetupWrite(({ id, patch }: { id: ID; patch: Partial<SmartApplianceInput> }) => api.patch<SmartApplianceConfig>(`/api/smarthome/appliances/${enc(id)}`, patch));
export const useDeleteAppliance = () => useSetupWrite((id: ID) => api.delete(`/api/smarthome/appliances/${enc(id)}`));

/** Include/leave out, rename or re-icon one thing; the tick is optimistic so the review list feels quick. */
export function usePatchThing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: ID; patch: SmartThingPatch }) => api.patch(`/api/smarthome/things/${enc(id)}`, patch),
    onMutate: async ({ id, patch }) => {
      const still = sameSession();
      await qc.cancelQueries({ queryKey: SETUP });
      const previous = qc.getQueryData<SmartHomeSetup>(SETUP);
      if (previous) {
        const apply = <T extends { id: ID }>(t: T): T => (t.id === id ? { ...t, ...patch } : t);
        qc.setQueryData<SmartHomeSetup>(SETUP, { ...previous, rooms: previous.rooms.map((r) => ({ ...r, things: r.things.map(apply) })), unassigned: previous.unassigned.map(apply) });
      }
      return { previous, still };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous && ctx.still()) qc.setQueryData(SETUP, ctx.previous);
      toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

/* ───────────── Who can use what (grown-ups) ───────────── */

const ACCESS = ['smarthome', 'access'] as const;

export function useSmartAccess(enabled = true) {
  return useQuery({ queryKey: ACCESS, queryFn: () => api.get<SmartAccess>('/api/smarthome/access'), enabled });
}

export const useSaveAccessPermissions = () => useSetupWrite((input: Partial<SmartPermissions>) => api.put<SmartPermissions>('/api/smarthome/access/permissions', input));
export const useSaveChildList = () => useSetupWrite(({ memberId, input }: { memberId: ID; input: SmartAllowListInput }) => api.put<SmartAllowListInput>(`/api/smarthome/access/members/${enc(memberId)}`, input));
export const useSaveDisplayList = () => useSetupWrite(({ displayId, input }: { displayId: ID; input: SmartAllowListInput }) => api.put<SmartAllowListInput>(`/api/smarthome/access/displays/${enc(displayId)}`, input));
export const useSaveHeatingLimit = () => useSetupWrite(({ id, input }: { id: ID; input: SmartHeatingLimitInput }) => api.put<SmartHeatingLimitInput>(`/api/smarthome/access/heating/${enc(id)}`, input));

/* ───────────── History ───────────── */

export const useSaveHistory = () => useSetupWrite((input: SmartHistorySettings) => api.put<SmartHistorySettings>('/api/smarthome/setup/history', input));

export function useSmartHistory(id: ID | null, hours = 24) {
  return useQuery({ queryKey: ['smarthome', 'history', id, hours], queryFn: () => api.get<SmartHistory>(`/api/smarthome/history/${enc(id!)}?hours=${hours}`), enabled: !!id });
}
