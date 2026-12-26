import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Monitor, Moon, Sun } from 'lucide-react';
import { PALETTES, resolveAppearance, type AppearanceChoice, type HouseholdAppearance, type HouseholdSettings, type MemberPrefs, type PaletteId, type SchemeChoice } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useUpdateSettings } from '../../lib/hooks';
import { getAppearance, INSTALL_DEFAULT, prefsQueryKey, setDeviceChoice, setServerAppearance, useAppearance, type AppearanceLevel } from '../../lib/theme';
import { Button, SegmentedControl, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { FormGroup, Panel } from './components';
import { PalettePicker } from './PalettePicker';

type Scope = 'device' | 'member' | 'household';

const SCHEME_OPTIONS = [
  { value: 'system' as const, label: <span className="set-seg"><Monitor size={16} aria-hidden="true" /> System</span> },
  { value: 'light' as const, label: <span className="set-seg"><Sun size={16} aria-hidden="true" /> Light</span> },
  { value: 'dark' as const, label: <span className="set-seg"><Moon size={16} aria-hidden="true" /> Dark</span> },
];

const SCHEME_WORD: Record<SchemeChoice, string> = { system: 'following this device’s light or dark setting', light: 'light', dark: 'dark' };

const sameLook = (a: AppearanceChoice | null, b: AppearanceChoice) => a?.palette === b.palette && a?.scheme === b.scheme;

const FROM: Record<AppearanceLevel, string> = {
  device: 'chosen on this device',
  member: 'your choice',
  household: 'the household’s choice',
  install: 'Homewick’s default',
};

/**
 * Settings → Appearance: palette and light/dark, saved for this device only, for me on every device,
 * or (admins) as the household default. Every change shows at once.
 */
export function AppearanceSection() {
  const { me, isAdmin } = useAuth();
  const look = useAppearance();
  const qc = useQueryClient();
  const updateSettings = useUpdateSettings();
  const hasDevice = look.device.palette !== null || look.device.scheme !== null;
  const [scope, setScope] = useState<Scope>(hasDevice ? 'device' : 'member');
  const [said, setSaid] = useState('');

  const household: HouseholdAppearance = look.household ?? INSTALL_DEFAULT;
  const member: AppearanceChoice = look.member ?? { palette: null, scheme: null };

  // What each scope shows: its own choice, else whatever it would fall back to.
  const shown =
    scope === 'device'
      ? resolveAppearance([look.device, member, household])
      : scope === 'member'
        ? resolveAppearance([member, household])
        : household;

  const saveMember = useMutation({
    mutationFn: (appearance: AppearanceChoice) => api.put<MemberPrefs>('/api/me/prefs', { appearance }),
    onMutate: (appearance) => {
      const before = getAppearance().member;
      setServerAppearance({ member: appearance });
      return { before };
    },
    onSuccess: (prefs) => qc.setQueryData(prefsQueryKey(me?.id ?? null), prefs),
    onError: (err, tried, ctx) => {
      toastError(err);
      // Not saved, so not left on show: back to what the server last said, unless something else has been chosen since.
      const saved = qc.getQueryData<MemberPrefs>(prefsQueryKey(me?.id ?? null))?.appearance ?? ctx?.before ?? null;
      if (sameLook(getAppearance().member, tried)) setServerAppearance({ member: saved });
      qc.invalidateQueries({ queryKey: prefsQueryKey(me?.id ?? null) });
    },
  });

  function announce(next: { palette: PaletteId; scheme: SchemeChoice }) {
    const where = scope === 'device' ? 'this device' : scope === 'member' ? 'your account' : 'the household';
    setSaid(`Saved for ${where}: ${PALETTES[next.palette].label}, ${SCHEME_WORD[next.scheme]}.`);
  }

  function choose(patch: { palette: PaletteId } | { scheme: SchemeChoice }) {
    const next = { ...shown, ...patch } as { palette: PaletteId; scheme: SchemeChoice };
    // "Saved" is said only once it is: this device saves at once, the others when the server has answered.
    const saved = () => announce(next);
    setSaid('');
    if (scope === 'device') {
      setDeviceChoice(patch);
      saved();
    } else if (scope === 'member') saveMember.mutate({ ...member, ...patch }, { onSuccess: saved });
    else {
      const tried = { ...household, ...patch };
      setServerAppearance({ household: tried });
      updateSettings.mutate(
        { appearance: patch },
        {
          onSuccess: saved,
          onError: (err) => {
            toastError(err);
            if (sameLook(getAppearance().household, tried)) setServerAppearance({ household: qc.getQueryData<HouseholdSettings>(['settings'])?.appearance ?? household });
          },
        },
      );
    }
  }

  const scopes = [
    { value: 'device' as const, label: 'Device' },
    { value: 'member' as const, label: 'My account' },
    ...(isAdmin ? [{ value: 'household' as const, label: 'Household' }] : []),
  ];

  const scopeHint =
    scope === 'device'
      ? 'Just this phone, tablet or browser.'
      : scope === 'member'
        ? 'Every device you sign in on.'
        : 'Everyone who hasn’t chosen their own look.';

  return (
    <>
      <SettingsSection title="Appearance">
        <Panel>
          <div className="set-form">
            <p className="apr-now">
              <strong>Showing now:</strong> {PALETTES[look.palette].label} ({FROM[look.paletteFrom]}), {SCHEME_WORD[look.scheme]} ({FROM[look.schemeFrom]}).
            </p>
            <p className="sr-only" aria-live="polite">
              {said}
            </p>
            <FormGroup label="Save my choice for" hint={scopeHint}>
              <SegmentedControl<Scope> value={scope} onChange={setScope} options={scopes} />
            </FormGroup>
            <FormGroup label="Light or dark">
              <SegmentedControl<SchemeChoice> value={shown.scheme} onChange={(scheme) => choose({ scheme })} options={SCHEME_OPTIONS} />
            </FormGroup>
            <FormGroup label="Colours">
              <PalettePicker label="Colours" value={shown.palette} inUse={look.palette} onChange={(palette) => choose({ palette })} />
            </FormGroup>
            {scope === 'device' && hasDevice && (
              <div className="set-buttons">
                <Button variant="ghost" onClick={() => setDeviceChoice({ palette: null, scheme: null })}>
                  Use my account’s look on this device
                </Button>
              </div>
            )}
            {scope === 'member' && (member.palette !== null || member.scheme !== null) && (
              <div className="set-buttons">
                <Button variant="ghost" loading={saveMember.isPending} onClick={() => saveMember.mutate({ palette: null, scheme: null })}>
                  Use the household’s look
                </Button>
              </div>
            )}
            {scope === 'member' && hasDevice && <p className="muted apr-note">This device has its own look. Choose “Device” to change it.</p>}
          </div>
        </Panel>
      </SettingsSection>
    </>
  );
}
