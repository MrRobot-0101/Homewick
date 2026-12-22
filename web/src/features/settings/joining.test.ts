import { describe, expect, it } from 'vitest';
import type { TrustedDevice, TrustedDevicesView } from '@homewick/shared';
import { joinStart, joinStep, requestsFor } from './joining';

const ALEX = { id: 'alex', name: 'Alex' };
const SAM = { id: 'sam', name: 'Sam' };

const device = (id: string, over: Partial<TrustedDevice> = {}): TrustedDevice => ({
  id, kind: 'member', name: 'Phone', device: 'Safari on iPhone', type: 'phone', status: 'approved', via: 'invite', requestedBy: ALEX, requestedAt: '2026-06-15T10:00:00.000Z',
  expiresAt: null, network: null, approvedAt: null, decidedBy: null, decidedAt: null, lastActiveAt: null, displayLinkId: null, signedIn: [], current: false, ...over,
});
const asks = (id: string, over: Partial<TrustedDevice> = {}) => device(id, { status: 'pending', ...over });
const view = (requests: TrustedDevice[], devices: TrustedDevice[] = []): TrustedDevicesView => ({ requests, devices });

const empty = joinStart(view([]), 'alex');

describe('following someone from their link to being signed in', () => {
  it('goes from waiting, to asking, to approved, to signed in', () => {
    expect(joinStep(view([]), empty, 'alex', null, []).is).toBe('waiting');
    expect(joinStep(view([asks('new')]), empty, 'alex', null, [])).toMatchObject({ is: 'asking', request: { id: 'new' } });
    // Just approved: the same request is not asked for again, and it is on no list until the phone collects it.
    expect(joinStep(view([asks('new')]), empty, 'alex', 'new', ['new']).is).toBe('opening');
    expect(joinStep(view([]), empty, 'alex', 'new', ['new']).is).toBe('opening');
    expect(joinStep(view([], [device('new', { signedIn: [ALEX] })]), empty, 'alex', 'new', ['new'])).toMatchObject({ is: 'joined', device: { id: 'new' } });
  });

  it('says so when they sign in on a device that needs no approval', () => {
    expect(joinStep(view([], [device('tablet', { requestedBy: SAM, signedIn: [SAM, ALEX] })]), empty, 'alex', null, []).is).toBe('joined');
  });

  it('never says someone has joined because of a device they were signed in on before', () => {
    const before = view([], [device('old', { signedIn: [ALEX] })]);
    const start = joinStart(before, 'alex');
    expect(joinStep(before, start, 'alex', null, []).is).toBe('waiting');
    expect(joinStep(view([], [device('old', { signedIn: [ALEX] }), device('new', { signedIn: [ALEX] })]), start, 'alex', null, []).is).toBe('joined');
  });

  it('keeps their link up while an earlier request of theirs is still waiting', () => {
    const before = view([asks('old')]);
    expect(joinStep(before, joinStart(before, 'alex'), 'alex', null, []).is).toBe('waiting');
    expect(requestsFor(before, 'alex').map((d) => d.id)).toEqual(['old']);
  });

  it('tells a request that was turned down from one that ran out', () => {
    expect(joinStep(view([], [device('new', { status: 'rejected' })]), empty, 'alex', 'new', []).is).toBe('refused');
    expect(joinStep(view([]), empty, 'alex', 'new', []).is).toBe('gone');
    // Approved by another admin, but nobody is signed in on it: not turned down.
    expect(joinStep(view([], [device('new')]), empty, 'alex', 'new', []).is).toBe('gone');
  });

  it('never offers someone else’s device, a wall display, or one from before trusted devices', () => {
    const others = view([asks('a', { requestedBy: SAM }), asks('b', { requestedBy: null }), asks('c', { kind: 'display' }), asks('d', { via: 'migrated' })]);
    expect(requestsFor(others, 'alex')).toEqual([]);
    expect(joinStep(others, empty, 'alex', null, []).is).toBe('waiting');
  });
});
