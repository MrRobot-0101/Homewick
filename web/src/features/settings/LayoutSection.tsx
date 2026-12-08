import { ArrowDown, ArrowUp, RotateCcw, Star } from 'lucide-react';
import type { MemberPrefs, ModuleKey, WidgetSize } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { SWITCHABLE_AREAS, useMemberPrefs, useModuleEnabled, useUpdateMemberPrefs } from '../../shell/areas';
import { Button, IconButton, Switch, confirmDialog, toast, toastError } from '../../ui';
import { arrangeCards, availableCards, cardShown, cardSize, RESET_TODAY, todayCustomised, type TodayCardDef } from '../home/cards';
import { SettingsSection } from './SettingsSection';
import { Panel } from './components';
import { ReorderList, SizePicker } from './ReorderList';

const MAX_FAVOURITES = 4;

function move<T>(list: T[], index: number, by: number): T[] {
  const to = index + by;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item!);
  return next;
}

/** Shortcuts and Today: each person's own favourites and the cards on their Today page. */
export function LayoutSection() {
  const { isAdult, role } = useAuth();
  const settings = useSettings();
  const enabled = useModuleEnabled();
  const prefs = useMemberPrefs();
  const update = useUpdateMemberPrefs();
  const save = (patch: Partial<MemberPrefs>) => update.mutate(patch, { onError: toastError });

  const areas = SWITCHABLE_AREAS.filter((a) => enabled(a.module) && (!a.adultOnly || isAdult));
  const favourites = prefs.favourites.filter((k) => areas.some((a) => a.module === k));
  const starred = favourites.map((k) => areas.find((a) => a.module === k)!);
  const others = areas.filter((a) => !favourites.includes(a.module));

  const toggleFavourite = (module: ModuleKey) => {
    if (favourites.includes(module)) return save({ favourites: favourites.filter((k) => k !== module) });
    if (favourites.length >= MAX_FAVOURITES) return toast(`You can have up to ${MAX_FAVOURITES} shortcuts — remove one first`);
    save({ favourites: [...favourites, module] });
  };

  const cards = arrangeCards(availableCards({ role: role ?? 'child', disabledModules: settings?.disabledModules ?? [] }), prefs, true);
  return (
    <>
      <SettingsSection title="Your shortcuts" description="The first two sit in the bar at the bottom of your phone, next to Today and Calendar. All of them are starred in the menu.">
        <Panel>
          <div className="set-rows">
            {[...starred, ...others].map((a) => {
              const index = favourites.indexOf(a.module);
              const isFav = index >= 0;
              return (
                <div key={a.module} className="set-row">
                  <span className="set-row__icon">
                    <a.icon size={20} aria-hidden />
                  </span>
                  <div className="set-row__main">
                    <span className="set-row__title">
                      <span>{a.label}</span>
                    </span>
                    <span className="set-row__meta muted">{isFav ? (index < 2 ? 'In the bottom bar' : 'Starred in the menu') : isAdult ? a.description : (a.childDescription ?? a.description)}</span>
                  </div>
                  <div className="set-row__actions">
                    {isFav && (
                      <>
                        <IconButton label={`Move ${a.label} up`} disabled={index === 0} onClick={() => save({ favourites: move(favourites, index, -1) })}>
                          <ArrowUp size={18} />
                        </IconButton>
                        <IconButton label={`Move ${a.label} down`} disabled={index === favourites.length - 1} onClick={() => save({ favourites: move(favourites, index, 1) })}>
                          <ArrowDown size={18} />
                        </IconButton>
                      </>
                    )}
                    <IconButton label={isFav ? `Remove ${a.label} from shortcuts` : `Make ${a.label} a shortcut`} aria-pressed={isFav} onClick={() => toggleFavourite(a.module)}>
                      <Star size={20} fill={isFav ? 'currentColor' : 'none'} style={isFav ? { color: 'var(--accent)' } : undefined} />
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
      </SettingsSection>

      <TodayEditor cards={cards} />
    </>
  );
}

/** What each size means on Today. On a phone every card is full width, so sizes only show on wider screens. */
const TODAY_SIZE_LABELS: Record<WidgetSize, string> = { small: 'Narrow', medium: 'Wide', large: 'Full width' };

/** Your Today page: cards on or off, in order, at a size. Saved to this person's own preferences as they go. */
function TodayEditor({ cards }: { cards: TodayCardDef[] }) {
  const prefs = useMemberPrefs();
  const update = useUpdateMemberPrefs();
  const save = (patch: Partial<MemberPrefs>, done?: string) => update.mutate(patch, { onError: toastError, onSuccess: () => done && toast(done, 'success') });

  const showCard = (card: TodayCardDef, on: boolean) => {
    // Opt-in cards are remembered when switched on; the rest are remembered when switched off.
    const key = card.optIn ? 'todayShown' : 'todayHidden';
    const next = new Set(prefs[key]);
    if (on === Boolean(card.optIn)) next.add(card.id);
    else next.delete(card.id);
    save({ [key]: [...next] });
  };
  const sizeCard = (card: TodayCardDef, size: WidgetSize) => {
    const next = { ...prefs.todaySizes };
    if (size === card.defaultSize) delete next[card.id];
    else next[card.id] = size;
    save({ todaySizes: next });
  };
  const reset = async () => {
    const ok = await confirmDialog({
      title: 'Put your Today page back as it was?',
      body: 'Every card goes back to its usual place and size, and cards that start switched off are switched off again. Your shortcuts stay as they are.',
      confirmLabel: 'Reset',
    });
    if (ok) save(RESET_TODAY, 'Today is back to the default');
  };

  return (
    <SettingsSection
      title="Your Today page"
      description="Choose the cards you want, the order they come in and how much room each takes. Drag a card by its handle, or use the arrow keys or the up and down buttons. A card only appears when it has something to show."
    >
      <Panel>
        <ReorderList
          label="Cards on your Today page"
          items={cards}
          onReorder={(next) => save({ todayOrder: next.map((c) => c.id) })}
          renderItem={(c) => {
            const on = cardShown(c, prefs);
            return (
              <>
                <Switch checked={on} onChange={(v) => showCard(c, v)} label={c.label} description={c.description} />
                {on && c.sizes.length > 1 && (
                  <SizePicker<WidgetSize>
                    label={`Size of ${c.label}`}
                    value={cardSize(c, prefs)}
                    options={c.sizes.map((size) => ({ value: size, label: TODAY_SIZE_LABELS[size] }))}
                    onChange={(size) => sizeCard(c, size)}
                  />
                )}
              </>
            );
          }}
        />
        <p className="muted dash-row__note">Narrow cards sit in the right-hand column and wide ones in the left on a tablet or computer; full-width cards go across the top. On a phone, cards are one under another.</p>
        <div className="dash-actions">
          <Button icon={<RotateCcw size={18} />} disabled={!todayCustomised(prefs) || update.isPending} onClick={reset}>
            Reset to default
          </Button>
        </div>
      </Panel>
    </SettingsSection>
  );
}
