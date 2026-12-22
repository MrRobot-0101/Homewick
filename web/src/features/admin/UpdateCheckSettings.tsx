import { format, parseISO } from 'date-fns';
import type { UpdateCheckStatus } from '@homewick/shared';
import { Switch } from '../../ui';
import { Panel } from '../settings/components';
import { SettingsSection } from '../settings/SettingsSection';
import { UpdateDetails } from './AvailableUpdateCard';
import { UPDATE_CHECK_PRIVACY, useSetUpdateCheck, useUpdateCheck } from './updateCheck';
import './admin.css';

/** Where things stand. Never "you are up to date": the website's file can be a little behind a release. */
export function checkedWords(s: UpdateCheckStatus): string {
  const when = s.checkedAt ? format(parseISO(s.checkedAt), 'EEE d MMM, HH:mm') : null;
  if (s.failed) return `The last check got no usable answer. Homewick tries again within about a day.${when ? ` Last checked ${when}.` : ''}`;
  if (!when) return 'The next check is within about a day.';
  return s.update ? `Last checked ${when}.` : `Nothing newer than ${s.running} was found. Last checked ${when}.`;
}

/** Settings → About Homewick → Updates: admins only, and not on Homewick Cloud or in the demo. */
export function UpdateCheckSettings() {
  const s = useUpdateCheck(true).data;
  const set = useSetUpdateCheck();
  if (!s?.available) return null;
  return (
    <SettingsSection title="Updates">
      <Panel>
        <Switch checked={s.enabled} disabled={set.isPending} onChange={(on) => set.mutate(on)} label="Tell admins about new versions" description={UPDATE_CHECK_PRIVACY} />
        {s.enabled && <p className="adm-help">{checkedWords(s)}</p>}
        {s.update && (
          <div className="adm-more">
            <strong>Homewick {s.update.version} is available</strong>
            <UpdateDetails update={s.update} running={s.running} />
          </div>
        )}
      </Panel>
    </SettingsSection>
  );
}
