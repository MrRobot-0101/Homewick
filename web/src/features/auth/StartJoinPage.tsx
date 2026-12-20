import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DeviceTrust } from '@homewick/shared';
import { api, ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { backToStart, takeTicket } from '../../lib/startSite';
import { LoadingBlock } from '../../ui';
import { AuthFrame } from './AuthPages';

/**
 * /display/join: a wall display sent here by start.homewick.app collects the credential a parent has just approved
 * for it, with the one-time ticket in the address's fragment, then shows the display. A ticket that has expired or
 * was used goes back to the start site for a new code.
 */
export function StartJoinPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  // Once only: the ticket leaves the address the first time it is read (and StrictMode runs effects twice).
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const ticket = takeTicket();
    if (!ticket) {
      setProblem('This set-up link is incomplete.');
      return;
    }
    api
      .post<DeviceTrust>('/api/auth/device/start-ticket', { ticket })
      .then(async () => {
        await refresh();
        navigate('/display', { replace: true });
      })
      .catch((err: unknown) => setProblem(err instanceof ApiRequestError ? err.message : 'Could not finish setting up this display.'));
  }, [navigate, refresh]);

  useEffect(() => {
    if (!problem) return;
    const timer = setTimeout(backToStart, 8000);
    return () => clearTimeout(timer);
  }, [problem]);

  if (!problem) return <LoadingBlock />;
  return (
    <AuthFrame title="Couldn't set up this display" subtitle={problem}>
      <p className="muted">Getting a new code from start.homewick.app…</p>
    </AuthFrame>
  );
}

/** A display the start site sent here that this household does not trust (any more): back for a new code. */
export function BackToStart() {
  useEffect(backToStart, []);
  return <LoadingBlock />;
}
