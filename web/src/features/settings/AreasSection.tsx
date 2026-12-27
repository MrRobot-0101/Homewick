import { useAuth } from '../../lib/auth';
import { useMembers, useSettings, useUpdateSettings } from '../../lib/hooks';
import { AREA_GROUPS, SWITCHABLE_AREAS } from '../../shell/areas';
import { LoadingBlock, Switch, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { AdminOnlyNotice, Notice, Panel } from './components';

/**
 * Areas of Homewick: the household switches off the parts it does not use, so the menu,
 * Today and the wall display only show what matters to this family. Nothing is deleted.
 */
export function AreasSection() {
  const { isAdmin } = useAuth();
  const members = useMembers();
  const settings = useSettings();
  const update = useUpdateSettings();

  if (!settings) return <LoadingBlock />;
  const off = new Set(settings.disabledModules);

  const toggle = (module: (typeof SWITCHABLE_AREAS)[number]['module'], on: boolean) => {
    const next = new Set(off);
    if (on) next.delete(module);
    else next.add(module);
    update.mutate({ disabledModules: [...next] }, { onError: toastError });
  };

  return (
    <>
      {!isAdmin && <AdminOnlyNotice admins={members.filter((m) => m.role === 'admin').map((m) => m.name)} what="switch areas on or off" />}
      {AREA_GROUPS.map((g) => {
        // Smart home needs Home Assistant, which isn't offered everywhere (useModuleEnabled).
        const areas = SWITCHABLE_AREAS.filter((a) => a.group === g.id && !(a.module === 'smarthome' && settings.integrationStatus?.homeAssistant === false));
        if (!areas.length) return null;
        return (
          <SettingsSection key={g.id} title={g.title}>
            <Panel>
              <div className="set-rows">
                {areas.map((a) => (
                  <div key={a.module} className="set-row">
                    <span className="set-row__icon">
                      <a.icon size={20} aria-hidden />
                    </span>
                    <div className="set-row__main">
                      <Switch
                        checked={!off.has(a.module)}
                        disabled={!isAdmin || update.isPending}
                        onChange={(on) => toggle(a.module, on)}
                        label={a.label}
                        description={a.adultOnly ? `${a.description} · adults only` : a.description}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          </SettingsSection>
        );
      })}
      <Notice tone="info" title="Switching an area off deletes nothing">
        Today, Calendar, Ember and Settings are always on.
      </Notice>
    </>
  );
}
