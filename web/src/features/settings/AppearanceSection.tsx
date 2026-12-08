import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Monitor, Moon, Sun } from 'lucide-react';
import { PALETTES, resolveAppearance, type AppearanceChoice, type HouseholdAppearance, type MemberPrefs, type PaletteId, type SchemeChoice } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useUpdateSettings } from '../../lib/hooks';
import { INSTALL_DEFAULT, prefsQueryKey, setDeviceChoice, setServerAppearance, useAppearance, type AppearanceLevel } from '../../lib/theme';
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
    onMutate: (appearance) => setServerAppearance({ member: appearance }),
    onSuccess: (prefs) => qc.setQueryData(prefsQueryKey(me?.id ?? null), prefs),
    onError: (err) => {
      toastError(err);
      qc.invalidateQueries({ queryKey: prefsQueryKey(me?.id ?? null) });
    },
  });

  function announce(next: { palette: PaletteId; scheme: SchemeChoice }) {
    const where = scope === 'device' ? 'this device' : scope === 'member' ? 'your account' : 'the household';
    setSaid(`Saved for ${where}: ${PALETTES[next.palette].label}, ${SCHEME_WORD[next.scheme]}.`);
  }

  function choose(patch: { palette: PaletteId } | { scheme: SchemeChoice }) {
    const next = { ...shown, ...patch } as { palette: PaletteId; scheme: SchemeChoice };
    announce(next);
    if (scope === 'device') setDeviceChoice(patch);
    else if (scope === 'member') saveMember.mutate({ ...member, ...patch });
    else {
      setServerAppearance({ household: { ...household, ...patch } });
      updateSettings.mutate({ appearance: patch }, { onError: toastError });
    }
  }

  const scopes = [
    { value: 'device' as const, label: 'Device' },
    { value: 'member' as const, label: 'My account' },
    ...(isAdmin ? [{ value: 'household' as const, label: 'Household' }] : []),
  ];

  const scopeHint =
    scope === 'device'
      ? 'Just this phone, tablet or browser. Handy for a shared tablet or a dim bedside phone.'
      : scope === 'member'
        ? 'Follows you to every device you sign in on.'
        : 'Everyone who hasn’t chosen their own look gets this. Wall displays have their own setting.';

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
            <FormGroup label="Light or dark" hint={shown.scheme === 'system' ? 'Follows this device’s own light or dark setting.' : undefined}>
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
            {scope === 'member' && hasDevice && <p className="muted apr-note">This device has its own look, which wins over your account’s here. Choose “Device” to change or clear it.</p>}
          </div>
        </Panel>
      </SettingsSection>
    </>
  );
}
