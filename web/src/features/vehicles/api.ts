import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChargeEntry,
  ChargeInput,
  ChargePlan,
  ChargePriceSlot,
  ChargingSetup,
  ChargingSetupInput,
  DvlaLookup,
  DvlaStatus,
  FuelEntry,
  FuelFeedInput,
  FuelInput,
  ID,
  OdometerReading,
  VehicleBatteryInput,
  VehicleCandidate,
  VehicleCandidateInput,
  VehicleDetail,
  VehicleFinanceInput,
  VehicleInput,
  VehicleKeyDate,
  VehicleKeyDateDoneInput,
  VehicleKeyDateInput,
  VehicleOdometerInput,
  VehicleReplacementInput,
  VehicleServiceEntry,
  VehicleServiceInput,
  VehicleSummary,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'vehicles' topic so realtime invalidation reaches it. */
const ALL = ['vehicles'] as const;
const LIST = ['vehicles', 'list'] as const;
const detailKey = (id: ID) => ['vehicles', 'detail', id] as const;
const SETUP = ['vehicles', 'charging', 'setup'] as const;
const PRICES = ['vehicles', 'charging', 'prices'] as const;
const DVLA = ['vehicles', 'dvla'] as const;

const v = (id: ID) => `/api/vehicles/${pathId(id)}`;

/** Every vehicle, including ones the family no longer has (the list splits them itself). */
export function useVehicles() {
  return useQuery({ queryKey: LIST, queryFn: () => api.get<VehicleSummary[]>('/api/vehicles?includeArchived=1') });
}

export function useVehicle(id: ID) {
  // Battery and prices move on their own, so look again every few minutes while the page is open.
  return useQuery({ queryKey: detailKey(id), queryFn: () => api.get<VehicleDetail>(v(id)), refetchInterval: 5 * 60_000 });
}

export function useChargingSetup(enabled = true) {
  return useQuery({ queryKey: SETUP, queryFn: () => api.get<ChargingSetup>('/api/vehicles/charging/setup'), enabled });
}

export function usePrices(enabled = true) {
  return useQuery({ queryKey: PRICES, queryFn: () => api.get<ChargePriceSlot[]>('/api/vehicles/charging/prices'), enabled, refetchInterval: 15 * 60_000 });
}

export function useDvlaStatus() {
  return useQuery({ queryKey: DVLA, queryFn: () => api.get<DvlaStatus>('/api/vehicles/dvla/status') });
}

/** A "what if" plan; refetched whenever the numbers change. */
export function usePlan(id: ID, what: { current: number | null; target: number | null; readyBy: string | null }, enabled: boolean) {
  return useQuery({
    queryKey: ['vehicles', 'plan', id, what.current, what.target, what.readyBy],
    queryFn: () => api.get<ChargePlan>(`${v(id)}/plan${qs({ current: what.current, target: what.target, readyBy: what.readyBy })}`),
    enabled,
    placeholderData: (previous) => previous,
  });
}

/** The fetchers, one per route. Use with `useAct`. */
export const calls = {
  create: (input: VehicleInput) => api.post<VehicleDetail>('/api/vehicles', input),
  update: (a: { id: ID; patch: Partial<VehicleInput> }) => api.patch<VehicleDetail>(v(a.id), a.patch),
  remove: (id: ID) => api.delete(v(id)),
  setBattery: (a: { id: ID; input: VehicleBatteryInput }) => api.put<VehicleDetail>(`${v(a.id)}/battery`, a.input),

  addDate: (a: { id: ID; input: VehicleKeyDateInput }) => api.post<VehicleKeyDate>(`${v(a.id)}/dates`, a.input),
  updateDate: (a: { id: ID; dateId: ID; patch: Partial<VehicleKeyDateInput> }) => api.patch<VehicleKeyDate>(`${v(a.id)}/dates/${a.dateId}`, a.patch),
  removeDate: (a: { id: ID; dateId: ID }) => api.delete(`${v(a.id)}/dates/${a.dateId}`),
  dateDone: (a: { id: ID; dateId: ID; input: VehicleKeyDateDoneInput }) => api.post<VehicleKeyDate>(`${v(a.id)}/dates/${a.dateId}/done`, a.input),

  addService: (a: { id: ID; input: VehicleServiceInput }) => api.post<VehicleServiceEntry>(`${v(a.id)}/services`, a.input),
  updateService: (a: { id: ID; serviceId: ID; patch: Partial<VehicleServiceInput> }) => api.patch<VehicleServiceEntry>(`${v(a.id)}/services/${a.serviceId}`, a.patch),
  removeService: (a: { id: ID; serviceId: ID }) => api.delete(`${v(a.id)}/services/${a.serviceId}`),

  addReading: (a: { id: ID; input: VehicleOdometerInput }) => api.post<OdometerReading>(`${v(a.id)}/odometer`, a.input),
  removeReading: (a: { id: ID; readingId: ID }) => api.delete(`${v(a.id)}/odometer/${a.readingId}`),

  saveFinance: (a: { id: ID; input: VehicleFinanceInput }) => api.put<VehicleDetail>(`${v(a.id)}/finance`, a.input),
  removeFinance: (id: ID) => api.delete<VehicleDetail>(`${v(id)}/finance`),

  saveReplacement: (a: { id: ID; input: VehicleReplacementInput }) => api.put<VehicleDetail>(`${v(a.id)}/replacement`, a.input),
  addCandidate: (a: { id: ID; input: VehicleCandidateInput }) => api.post<VehicleCandidate>(`${v(a.id)}/candidates`, a.input),
  updateCandidate: (a: { id: ID; candidateId: ID; patch: Partial<VehicleCandidateInput> }) => api.patch<VehicleCandidate>(`${v(a.id)}/candidates/${a.candidateId}`, a.patch),
  removeCandidate: (a: { id: ID; candidateId: ID }) => api.delete(`${v(a.id)}/candidates/${a.candidateId}`),

  addCharge: (a: { id: ID; input: ChargeInput }) => api.post<ChargeEntry>(`${v(a.id)}/charges`, a.input),
  updateCharge: (a: { id: ID; chargeId: ID; patch: Partial<ChargeInput> }) => api.patch<ChargeEntry>(`${v(a.id)}/charges/${a.chargeId}`, a.patch),
  removeCharge: (a: { id: ID; chargeId: ID }) => api.delete(`${v(a.id)}/charges/${a.chargeId}`),

  addFuel: (a: { id: ID; input: FuelInput }) => api.post<FuelEntry>(`${v(a.id)}/fuel`, a.input),
  updateFuel: (a: { id: ID; fuelId: ID; patch: Partial<FuelInput> }) => api.patch<FuelEntry>(`${v(a.id)}/fuel/${a.fuelId}`, a.patch),
  removeFuel: (a: { id: ID; fuelId: ID }) => api.delete(`${v(a.id)}/fuel/${a.fuelId}`),

  saveSetup: (input: ChargingSetupInput) => api.put<ChargingSetup>('/api/vehicles/charging/setup', input),
  saveFuelFeed: (input: FuelFeedInput) => api.put<ChargingSetup>('/api/vehicles/charging/fuel-feed', input),
  refreshFuelFeed: () => api.post<ChargingSetup>('/api/vehicles/charging/fuel-feed/refresh'),
  refreshPrices: () => api.post<ChargingSetup>('/api/vehicles/charging/refresh'),

  saveDvlaKey: (apiKey: string) => api.put<DvlaStatus>('/api/vehicles/dvla/key', { apiKey }),
  removeDvlaKey: () => api.delete<DvlaStatus>('/api/vehicles/dvla/key'),
  dvlaLookup: (registration: string) => api.post<DvlaLookup>('/api/vehicles/dvla/lookup', { registration }),
  dvlaRefresh: (id: ID) => api.post<VehicleDetail>(`${v(id)}/dvla/refresh`),
};

/**
 * Delete a vehicle. The caller leaves the vehicle's page first (so nothing asks for it again once
 * it is gone); the outcome is reported from here because that page is no longer around to hear it.
 */
export function useRemoveVehicle(done: { onSuccess: () => void; onError: (err: unknown) => void }) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: calls.remove,
    onSuccess: (_gone, id) => {
      qc.removeQueries({ queryKey: detailKey(id) });
      done.onSuccess();
    },
    onError: done.onError,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: LIST });
    },
  });
}

/** A mutation over one of `calls` that refreshes everything under the 'vehicles' topic afterwards. */
export function useAct<TVars, TData>(fn: (vars: TVars) => Promise<TData>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    // Not awaited: the caller's own onSuccess (close the sheet, say "Saved") should not wait for the refetch.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ALL });
    },
  });
}
