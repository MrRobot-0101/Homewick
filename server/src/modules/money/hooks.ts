/**
 * Money's use of the platform services: the activity log and Recently deleted. Every line is for the
 * grown-ups (`adultOnly`), and a record private to one person (their present spending) is logged and
 * kept in Recently deleted for that person only (`memberIds`). Nothing here ever throws: a missing or
 * failing platform service never breaks a money request.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID } from '@homewick/shared';
import { gbp } from './maths.js';

export interface Change {
  field: string;
  from: string | null;
  to: string | null;
}

/** "Kate", or "Someone" when the request has no member (or they are not known). */
export function nameOf(app: FastifyInstance, req: FastifyRequest): string {
  const id = req.auth?.memberId;
  if (!id) return 'Someone';
  return app.listMembers().find((m) => m.id === id)?.name ?? 'Someone';
}

/** Record one line in the household activity log (grown-ups only; `onlyFor` narrows it to those people). */
export function logActivity(
  app: FastifyInstance,
  req: FastifyRequest,
  entry: { module?: string; action: string; recordType: string; recordId: ID | null; summary: string; changes?: Change[]; url?: string | null; onlyFor?: ID[] },
): void {
  try {
    app.services.activity?.record({
      module: entry.module ?? 'money',
      action: entry.action,
      recordType: entry.recordType,
      recordId: entry.recordId,
      summary: entry.summary,
      changes: entry.changes?.filter((c) => c.from !== c.to),
      url: entry.url ?? null,
      actor: req,
      adultOnly: true,
      ...(entry.onlyFor?.length ? { memberIds: entry.onlyFor } : {}),
    });
  } catch (err) {
    app.log.warn({ err }, 'money: could not write to the activity log');
  }
}

/** Keep a deleted record in Recently deleted (grown-ups only; `onlyFor` narrows it to those people). */
export function keepDeleted(app: FastifyInstance, req: FastifyRequest, item: { recordType: string; recordId: ID; title: string; snapshot: unknown; onlyFor?: ID[] }): void {
  try {
    app.services.trash?.put({
      recordType: item.recordType,
      recordId: item.recordId,
      title: item.title,
      snapshot: item.snapshot,
      actor: req,
      adultOnly: true,
      ...(item.onlyFor?.length ? { memberIds: item.onlyFor } : {}),
    });
  } catch (err) {
    app.log.warn({ err }, 'money: could not keep a deleted record');
  }
}

/** A before → after pair of amounts in pence, as display text. */
export const moneyChange = (field: string, from: number | null, to: number | null): Change => ({ field, from: from === null ? null : gbp(from), to: to === null ? null : gbp(to) });
export const textChange = (field: string, from: string | null | undefined, to: string | null | undefined): Change => ({ field, from: from || null, to: to || null });
