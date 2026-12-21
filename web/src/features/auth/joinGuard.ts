/**
 * Opening an invite on a phone or browser that is already signed in as someone else would sign them out there. The
 * join page asks first; only a "Continue" is passed on to the server (as `replaceSession`), and "Cancel" leaves the
 * session as it was.
 */
export interface SignedInHere {
  id: string;
  name: string;
}

/** Who would be signed out by this invite, or null when nobody would (not signed in, or it is their own invite). */
export function whoWouldBeSignedOut(me: SignedInHere | null, inviteMemberId: string | null): SignedInHere | null {
  if (!me) return null;
  return inviteMemberId === me.id ? null : me;
}

export function replaceSessionQuestion(who: SignedInHere) {
  return {
    title: `Sign ${who.name} out on this device?`,
    body: `This device is signed in as ${who.name}. Open this invite as a new person here? ${who.name} will be signed out on this device.`,
    confirmLabel: 'Continue',
    cancelLabel: 'Cancel',
  };
}

/**
 * Ask before the invite is used. Resolves to what the page should send: `{ replaceSession: true }` after Continue,
 * `{}` when nobody needs asking, and null after Cancel (the page then goes back and nothing has been sent).
 */
export async function askBeforeReplacing(
  who: SignedInHere | null,
  ask: (q: ReturnType<typeof replaceSessionQuestion>) => Promise<boolean>,
): Promise<{ replaceSession?: true } | null> {
  if (!who) return {};
  return (await ask(replaceSessionQuestion(who))) ? { replaceSession: true } : null;
}
