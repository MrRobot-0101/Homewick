import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SmartHomeView } from '@homewick/shared';
import { OpeningsSection, PresenceSection, RoomsSection } from './Dashboard';

const show = (presenceShown: boolean) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <PresenceSection view={{ presence: [], me: { presenceShown } } as unknown as SmartHomeView} />
    </QueryClientProvider>,
  );

describe('“Show whether I’m home”', () => {
  it('says that the name of a place is shown too, before and after it is switched on', () => {
    for (const on of [false, true]) expect(show(on)).toContain('name of the place');
  });
});

describe('a match that was somebody else’s before', () => {
  const asked = (own: boolean) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <PresenceSection view={{ presence: [], me: null, matchQuestions: [{ id: 'p1', name: 'Work phone', memberId: 'a', earlier: ['b'], own }] } as unknown as SmartHomeView} />
      </QueryClientProvider>,
    );
  it('can be answered by the person it was, or by another grown-up', () => {
    expect(asked(true)).toContain('It isn’t mine');
    expect(asked(false)).toContain('It isn’t theirs');
    expect(asked(true)).toContain('Work phone');
  });
});

const sensor = (name: string, over: object = {}) => ({ id: name, name, kind: 'door', roomId: null, since: null, available: true, open: false, stateText: 'Closed', ...over });
const silent = { available: false, stateText: 'No signal' };
const openings = (...list: ReturnType<typeof sensor>[]) => renderToStaticMarkup(<OpeningsSection view={{ openings: list } as unknown as SmartHomeView} />);

describe('doors and windows with no signal', () => {
  it('are not said to be closed', () => {
    expect(openings(sensor('Front door'), sensor('Side window'))).toContain('Everything is closed.');
    const one = openings(sensor('Front door'), sensor('Back door', silent));
    expect(one).not.toContain('Everything is closed.');
    expect(one).toContain('Nothing is open that Homewick can see. No signal from Back door.');
    expect(openings(sensor('Front door', { open: true, stateText: 'Open' }), sensor('Back door', silent))).toContain('Front door is open. No signal from Back door.');
  });

  it('do not show a closed padlock', () => {
    expect(openings(sensor('Gate lock', { kind: 'lock' }))).toContain('lucide-lock');
    expect(openings(sensor('Gate lock', { kind: 'lock', ...silent }))).not.toContain('lucide-lock');
  });
});

describe('a room with a light that is not responding', () => {
  const rooms = (available: boolean) =>
    renderToStaticMarkup(
      <RoomsSection
        view={{ rooms: [{ id: 'r1', name: 'Hall', icon: '', open: [], lightsOn: 0, lightsTotal: 1, temperature: null, humidity: null }], lights: [{ roomId: 'r1', kind: 'light', available }] } as unknown as SmartHomeView}
        onRoom={() => undefined}
      />,
    );
  it('is not said to have its lights off', () => {
    expect(rooms(true)).toContain('Lights off');
    expect(rooms(false)).not.toContain('Lights off');
    expect(rooms(false)).toContain('A light is not responding');
  });
});

describe('who is home', () => {
  const headline = (...home: (boolean | null)[]) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <PresenceSection view={{ presence: home.map((h, i) => ({ id: `p${i}`, name: `P${i}`, home: h, place: null, memberId: null })), me: null } as unknown as SmartHomeView} />
      </QueryClientProvider>,
    );
  it('says “Nobody is home” only when each of them is known to be out', () => {
    expect(headline(false, false)).toContain('Nobody is home');
    expect(headline(false, null)).not.toContain('Nobody is home');
    expect(headline(false, null)).toContain('Not sure who is home');
    expect(headline(true, null)).toContain('P0 is home');
  });
});
