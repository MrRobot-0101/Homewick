import { useState, type CSSProperties } from "react";
import clsx from "clsx";
import { ChevronDown, X } from "lucide-react";
import type { Category, Member } from "@homewick/shared";
import { Avatar } from "../../ui";
import type { BillsLayer } from "./bills";
import type { LocalEventsLayer } from "../discover/local/calendarLayer";
import type { CalendarFilters } from "./hooks";

/** How many category chips sit in the bar itself; the rest are behind "Filters". */
export const INLINE_CATEGORIES = 3;

/**
 * Who and what to show: member avatars and category chips, both multi-select. Scrolls sideways on phones.
 * Optional layers (Bills, and any added later) come first, together, so they are never lost at the far end
 * of a long row of people and categories.
 */
export function FilterBar({
  members,
  categories,
  filters,
  bills,
  localEvents,
}: {
  members: Member[];
  categories: Category[];
  filters: CalendarFilters;
  bills?: BillsLayer;
  localEvents?: LocalEventsLayer;
}) {
  const [open, setOpen] = useState(false);
  const showMembers = members.length > 1;
  const inline = categories.slice(0, INLINE_CATEGORIES);
  const overflow = categories.slice(INLINE_CATEGORIES);
  const activeCategories = filters.categories.length;
  const categoryChip = (c: Category) => {
    const on = filters.categories.includes(c.id);
    return (
      <button key={c.id} type="button" className={clsx("cal-filter__cat", on && "is-on")} style={{ "--chip-color": c.color } as CSSProperties} aria-pressed={on} onClick={() => filters.toggleCategory(c.id)}>
        <span className="cal-filter__pill">
          <span className="cal-filter__dot" aria-hidden="true" />
          {c.name}
        </span>
      </button>
    );
  };
  const showBills = Boolean(bills?.allowed);
  const showLocal = Boolean(localEvents?.allowed);
  const showLayers = showBills || showLocal;
  if (!showMembers && !categories.length && !showLayers)
    return <div className="cal-filter" />;
  return (
    <div className="cal-filter" role="group" aria-label="Filter events">
      <div className="cal-filter__scroll">
        {showLayers && (
          <>
            <span
              className="cal-filter__layers"
              role="group"
              aria-label="Layers"
            >
              {showBills && (
                <button
                  type="button"
                  className={clsx("cal-filter__cat", bills!.on && "is-on")}
                  style={{ "--chip-color": "var(--success)" } as CSSProperties}
                  aria-pressed={bills!.on}
                  title="Show payments from Money (grown-ups only)"
                  onClick={bills!.toggle}
                >
                  <span className="cal-filter__pill">
                    <span aria-hidden="true">💷</span>
                    Bills
                  </span>
                </button>
              )}
              {showLocal && (
                <button
                  type="button"
                  className={clsx(
                    "cal-filter__cat",
                    localEvents!.on && "is-on",
                  )}
                  style={{ "--chip-color": "var(--info)" } as CSSProperties}
                  aria-pressed={localEvents!.on}
                  title="Show local events from Discover (not added to the calendar)"
                  onClick={localEvents!.toggle}
                >
                  <span className="cal-filter__pill">
                    <span aria-hidden="true">✦</span>
                    Local events
                  </span>
                </button>
              )}
            </span>
            {(showMembers || categories.length > 0) && (
              <span className="cal-filter__sep" aria-hidden="true" />
            )}
          </>
        )}
        {showMembers &&
          members.map((m) => {
            const on = filters.members.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                className={clsx(
                  "cal-filter__member",
                  on && "is-on",
                  filters.members.length > 0 && !on && "is-dim",
                )}
                style={{ "--member-color": m.color } as CSSProperties}
                aria-pressed={on}
                aria-label={`Show ${m.name}'s events`}
                title={m.name}
                onClick={() => filters.toggleMember(m.id)}
              >
                <Avatar member={m} size={32} />
              </button>
            );
          })}
        {showMembers && categories.length > 0 && (
          <span className="cal-filter__sep" aria-hidden="true" />
        )}
        {inline.map(categoryChip)}
        {overflow.length > 0 && (
          <button type="button" className={clsx("cal-filter__more", activeCategories > 0 && "is-on")} aria-expanded={open} aria-controls="cal-filter-more" onClick={() => setOpen((v) => !v)}>
            Filters{activeCategories > 0 ? ` (${activeCategories})` : ""}
            <ChevronDown size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {filters.active && (
        <button type="button" className="cal-filter__clear" onClick={filters.clear} aria-label="Reset filters" title="Reset filters">
          <X size={16} aria-hidden="true" />
          <span>Reset</span>
        </button>
      )}
      {open && overflow.length > 0 && (
        <div className="cal-filter__panel" id="cal-filter-more" role="group" aria-label="More categories">
          {overflow.map(categoryChip)}
        </div>
      )}
    </div>
  );
}
