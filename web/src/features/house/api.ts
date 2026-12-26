import { useCallback, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CostItem,
  EventInput,
  HouseChecklistItem,
  HouseContact,
  HouseContactInput,
  HouseEmergencyInfo,
  HouseEmergencyNumberInput,
  HouseInventory,
  HouseItem,
  HouseItemInput,
  HouseJob,
  HouseJobDoneInput,
  HouseJobInput,
  HouseJobTemplate,
  HouseMeter,
  HouseMeterInput,
  HouseMortgageBalanceInput,
  HouseMortgageEstimate,
  HouseMortgageInput,
  HouseMortgageOverpaymentInput,
  HouseMortgageOverview,
  HouseMortgageView,
  HousePlaceInput,
  HouseProject,
  HouseProjectInput,
  HouseProjectQuoteInput,
  HouseProjectSpendInput,
  HousePropertyInput,
  HouseReadingInput,
  HouseReadingPatch,
  HouseMortgagePaymentInput,
  HouseSettings,
  HouseSettingsInput,
  HouseSummary,
  HouseUtility,
  HouseUtilityInput,
  ID,
  MoveAddressPatch,
  MoveFamilyView,
  MoveInput,
  MovePatch,
  MoveStepInput,
  MoveStepPatch,
  MoveView,
  MovingState,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { toast, toastError } from '../../ui';
import { pathId, pathKey } from '../../lib/apiPath';

/* Every key starts with the 'house' topic so realtime invalidation reaches it. */
const ALL = ['house'] as const;
const e = pathId;
const B = '/api/house';

/* ───────── Reading ───────── */

export const useSummary = (enabled = true) => useQuery({ queryKey: ['house', 'summary'], queryFn: () => api.get<HouseSummary>(`${B}/summary`), enabled });
export const useHouseSettings = () => useQuery({ queryKey: ['house', 'settings'], queryFn: () => api.get<HouseSettings>(`${B}/settings`) });
export const useChecklist = (enabled = true) => useQuery({ queryKey: ['house', 'checklist'], queryFn: () => api.get<HouseChecklistItem[]>(`${B}/checklist`), enabled });

export interface InventoryFilters {
  room: string;
  category: string;
  q: string;
}
export const useInventory = (filters: InventoryFilters) =>
  useQuery({
    queryKey: ['house', 'items', filters],
    queryFn: () => api.get<HouseInventory>(`${B}/items${qs({ ...filters })}`),
    // Keep the old list on screen while a new filter loads, so typing in the search box does not flicker.
    placeholderData: keepPreviousData,
  });

export const useJobs = () => useQuery({ queryKey: ['house', 'jobs'], queryFn: () => api.get<HouseJob[]>(`${B}/jobs`) });
export const useJobTemplates = () => useQuery({ queryKey: ['house', 'jobs', 'templates'], queryFn: () => api.get<HouseJobTemplate[]>(`${B}/jobs/templates`) });

export const useMortgage = () => useQuery({ queryKey: ['house', 'mortgage'], queryFn: () => api.get<HouseMortgageOverview>(`${B}/mortgage`) });
export interface EstimateAsk {
  rate: number | null;
  extraMonthly: number;
  lumpSum: number;
}
export const useEstimate = (partId: ID, ask: EstimateAsk, enabled = true) =>
  useQuery({
    enabled,
    queryKey: ['house', 'mortgage', 'estimate', partId, ask],
    queryFn: () => api.get<HouseMortgageEstimate>(`${B}/mortgage/parts/${e(partId)}/estimate${qs({ rate: ask.rate, extraMonthly: ask.extraMonthly || null, lumpSum: ask.lumpSum || null })}`),
    placeholderData: keepPreviousData,
  });

export const useUtilities = () => useQuery({ queryKey: ['house', 'utilities'], queryFn: () => api.get<HouseUtility[]>(`${B}/utilities`) });
/**
 * Every household cost Homewick knows about, from all areas (adults only). The bills form uses it to
 * notice a bill that another area already reports. Keyed under 'money', which is told when costs change.
 */
export const useAllCosts = (enabled = true) =>
  useQuery({ queryKey: ['money', 'costs'], queryFn: () => api.get<CostItem[]>('/api/costs'), enabled, staleTime: 30_000 });
export const useMeters = () => useQuery({ queryKey: ['house', 'meters'], queryFn: () => api.get<HouseMeter[]>(`${B}/meters`) });
export const useContacts = (enabled = true) => useQuery({ queryKey: ['house', 'contacts'], queryFn: () => api.get<HouseContact[]>(`${B}/contacts`), enabled });
/** The one house page children and the wall display may read. */
export const useEmergency = () => useQuery({ queryKey: ['house', 'emergency'], queryFn: () => api.get<HouseEmergencyInfo>(`${B}/emergency`) });
export const useProjects = () => useQuery({ queryKey: ['house', 'projects'], queryFn: () => api.get<HouseProject[]>(`${B}/projects`) });
export const useProject = (id: ID) => {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['house', 'projects', id],
    queryFn: () => api.get<HouseProject>(`${B}/projects/${e(id)}`),
    placeholderData: () => qc.getQueryData<HouseProject[]>(['house', 'projects'])?.find((p) => p.id === id),
  });
};

/** Moving house mode: the move under way (switched on or off) and the moves already finished. */
export const useMoving = (enabled = true) => useQuery({ queryKey: ['house', 'moving'], queryFn: () => api.get<MovingState>(`${B}/moving`), enabled });
/** Moving day and the family's steps, for everyone (children and the wall display too) once the move is shared. */
export const useMovingFamily = () =>
  useQuery({ queryKey: ['house', 'moving', 'family'], queryFn: () => api.get<MoveFamilyView>(`${B}/moving/family`), retry: false });

/* ───────── Writing ───────── */

/** Every change the house pages can make, as plain calls. Run them through `useAct()`. */
export const houseApi = {
  patchSettings: (patch: HouseSettingsInput) => api.patch<HouseSettings>(`${B}/settings`, patch),
  renameRoom: (from: string, to: string) => api.post<HouseSettings>(`${B}/rooms/rename`, { from, to }),
  // One room at a time, so two changes made before the list is back on screen both stick.
  addRoom: (name: string) => api.post<HouseSettings>(`${B}/rooms`, { name }),
  removeRoom: (name: string) => api.post<HouseSettings>(`${B}/rooms/remove`, { name }),
  tickChecklist: (id: string, done: boolean) => api.patch<HouseChecklistItem>(`${B}/checklist/${e(id)}`, { done }),
  addChecklist: (title: string) => api.post<HouseChecklistItem>(`${B}/checklist`, { title }),
  removeChecklist: (id: string) => api.delete(`${B}/checklist/${e(id)}`),

  createItem: (input: HouseItemInput) => api.post<HouseItem>(`${B}/items`, input),
  updateItem: (id: ID, patch: Partial<HouseItemInput>) => api.patch<HouseItem>(`${B}/items/${e(id)}`, patch),
  deleteItem: (id: ID) => api.delete(`${B}/items/${e(id)}`),

  createJob: (input: Partial<HouseJobInput>) => api.post<HouseJob>(`${B}/jobs`, input),
  updateJob: (id: ID, patch: Partial<HouseJobInput>) => api.patch<HouseJob>(`${B}/jobs/${e(id)}`, patch),
  deleteJob: (id: ID) => api.delete(`${B}/jobs/${e(id)}`),
  jobDone: (id: ID, input: HouseJobDoneInput) => api.post<HouseJob>(`${B}/jobs/${e(id)}/done`, input),
  deleteJobHistory: (id: ID, entryId: ID) => api.delete<HouseJob>(`${B}/jobs/${e(id)}/history/${e(entryId)}`),

  setProperty: (input: HousePropertyInput) => api.put<HouseMortgageOverview>(`${B}/mortgage/property`, input),
  createPart: (input: HouseMortgageInput) => api.post<HouseMortgageView>(`${B}/mortgage/parts`, input),
  updatePart: (id: ID, patch: HouseMortgageInput) => api.patch<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}`, patch),
  deletePart: (id: ID) => api.delete(`${B}/mortgage/parts/${e(id)}`),
  logBalance: (id: ID, input: HouseMortgageBalanceInput) => api.post<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}/balances`, input),
  deleteBalance: (id: ID, entryId: ID) => api.delete<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}/balances/${e(entryId)}`),
  addOverpayment: (id: ID, input: HouseMortgageOverpaymentInput) => api.post<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}/overpayments`, input),
  deleteOverpayment: (id: ID, entryId: ID) => api.delete<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}/overpayments/${e(entryId)}`),
  addPayment: (id: ID, input: HouseMortgagePaymentInput) => api.post<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}/payments`, input),
  deletePayment: (id: ID, entryId: ID) => api.delete<HouseMortgageView>(`${B}/mortgage/parts/${e(id)}/payments/${e(entryId)}`),

  createUtility: (input: HouseUtilityInput) => api.post<HouseUtility>(`${B}/utilities`, input),
  updateUtility: (id: ID, patch: Partial<HouseUtilityInput>) => api.patch<HouseUtility>(`${B}/utilities/${e(id)}`, patch),
  deleteUtility: (id: ID) => api.delete(`${B}/utilities/${e(id)}`),
  createMeter: (input: HouseMeterInput) => api.post<HouseMeter>(`${B}/meters`, input),
  updateMeter: (id: ID, patch: Partial<HouseMeterInput>) => api.patch<HouseMeter>(`${B}/meters/${e(id)}`, patch),
  deleteMeter: (id: ID) => api.delete(`${B}/meters/${e(id)}`),
  addReading: (meterId: ID, input: HouseReadingInput) => api.post<HouseMeter>(`${B}/meters/${e(meterId)}/readings`, input),
  deleteReading: (meterId: ID, readingId: ID) => api.delete<HouseMeter>(`${B}/meters/${e(meterId)}/readings/${e(readingId)}`),
  /** A new value (or date/time) is saved as a correction: the original stays in the history, marked corrected. A note alone is changed in place. */
  correctReading: (meterId: ID, readingId: ID, patch: HouseReadingPatch) => api.patch<HouseMeter>(`${B}/meters/${e(meterId)}/readings/${e(readingId)}`, patch),

  createContact: (input: HouseContactInput) => api.post<HouseContact>(`${B}/contacts`, input),
  updateContact: (id: ID, patch: Partial<HouseContactInput>) => api.patch<HouseContact>(`${B}/contacts/${e(id)}`, patch),
  deleteContact: (id: ID) => api.delete(`${B}/contacts/${e(id)}`),

  setAddress: (address: string) => api.put<HouseEmergencyInfo>(`${B}/emergency/address`, { address }),
  createNumber: (input: HouseEmergencyNumberInput) => api.post<HouseEmergencyInfo>(`${B}/emergency/numbers`, input),
  updateNumber: (id: ID, patch: Partial<HouseEmergencyNumberInput>) => api.patch<HouseEmergencyInfo>(`${B}/emergency/numbers/${e(id)}`, patch),
  deleteNumber: (id: ID) => api.delete<HouseEmergencyInfo>(`${B}/emergency/numbers/${e(id)}`),
  createPlace: (input: HousePlaceInput) => api.post<HouseEmergencyInfo>(`${B}/emergency/places`, input),
  updatePlace: (id: ID, patch: Partial<HousePlaceInput>) => api.patch<HouseEmergencyInfo>(`${B}/emergency/places/${e(id)}`, patch),
  deletePlace: (id: ID) => api.delete<HouseEmergencyInfo>(`${B}/emergency/places/${e(id)}`),

  createProject: (input: HouseProjectInput) => api.post<HouseProject>(`${B}/projects`, input),
  updateProject: (id: ID, patch: Partial<HouseProjectInput>) => api.patch<HouseProject>(`${B}/projects/${e(id)}`, patch),
  deleteProject: (id: ID) => api.delete(`${B}/projects/${e(id)}`),
  addTask: (id: ID, title: string) => api.post<HouseProject>(`${B}/projects/${e(id)}/tasks`, { title }),
  updateTask: (id: ID, taskId: ID, patch: { title?: string; done?: boolean }) => api.patch<HouseProject>(`${B}/projects/${e(id)}/tasks/${e(taskId)}`, patch),
  deleteTask: (id: ID, taskId: ID) => api.delete<HouseProject>(`${B}/projects/${e(id)}/tasks/${e(taskId)}`),
  addQuote: (id: ID, input: HouseProjectQuoteInput) => api.post<HouseProject>(`${B}/projects/${e(id)}/quotes`, input),
  updateQuote: (id: ID, quoteId: ID, patch: Partial<HouseProjectQuoteInput>) => api.patch<HouseProject>(`${B}/projects/${e(id)}/quotes/${e(quoteId)}`, patch),
  deleteQuote: (id: ID, quoteId: ID) => api.delete<HouseProject>(`${B}/projects/${e(id)}/quotes/${e(quoteId)}`),
  addSpend: (id: ID, input: HouseProjectSpendInput) => api.post<HouseProject>(`${B}/projects/${e(id)}/spending`, input),
  deleteSpend: (id: ID, spendId: ID) => api.delete<HouseProject>(`${B}/projects/${e(id)}/spending/${e(spendId)}`),

  chooseQuote: (id: ID, quoteId: ID) => api.post<HouseProject>(`${B}/projects/${e(id)}/quotes/${e(quoteId)}/choose`, {}),

  startMove: (input: MoveInput) => api.post<MoveView>(`${B}/moving`, input),
  updateMove: (id: ID, patch: MovePatch) => api.patch<MoveView>(`${B}/moving/${e(id)}`, patch),
  deleteMove: (id: ID) => api.delete(`${B}/moving/${e(id)}`),
  finishMove: (id: ID, movedInOn?: string) => api.post<MovingState>(`${B}/moving/${e(id)}/finish`, movedInOn ? { movedInOn } : {}),
  addStep: (id: ID, input: MoveStepInput) => api.post<MoveView>(`${B}/moving/${e(id)}/steps`, input),
  updateStep: (id: ID, stepId: ID, patch: MoveStepPatch) => api.patch<MoveView>(`${B}/moving/${e(id)}/steps/${e(stepId)}`, patch),
  deleteStep: (id: ID, stepId: ID) => api.delete<MoveView>(`${B}/moving/${e(id)}/steps/${e(stepId)}`),
  addAddress: (id: ID, name: string) => api.post<MoveView>(`${B}/moving/${e(id)}/addresses`, { name }),
  updateAddress: (id: ID, key: string, patch: MoveAddressPatch) => api.patch<MoveView>(`${B}/moving/${e(id)}/addresses/${pathKey(key)}`, patch),
  deleteAddress: (id: ID, key: string) => api.delete<MoveView>(`${B}/moving/${e(id)}/addresses/${pathKey(key)}`),

  /** "Add to calendar": an ordinary event through the calendar's own API. */
  addEvent: (input: EventInput) => api.post('/api/events', input),
};

/**
 * Run a change: shows a spinner state, toasts the error if it fails (and returns undefined),
 * optionally toasts success, and refreshes every house query afterwards.
 */
export function useAct() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, done?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const result = await fn();
        if (done) toast(done, 'success');
        return result;
      } catch (err) {
        toastError(err);
        return undefined;
      } finally {
        setBusy(false);
        void qc.invalidateQueries({ queryKey: ALL });
      }
    },
    [qc],
  );
  return { run, busy };
}
