import type { CSSProperties } from "react";
import clsx from "clsx";
import { X } from "lucide-react";
import type { Category, Member } from "@hearth/shared";
import { Avatar } from "../../ui";
import type { BillsLayer } from "./bills";
import type { LocalEventsLayer } from "../discover/local/calendarLayer";
import type { CalendarFilters } from "./hooks";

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
  const showMembers = members.length > 1;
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
                  title="Show payments from Money on their days (only grown-ups see this)"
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
                  title="Show local events from Discover on their days (they are not added to the calendar)"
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
        {categories.map((c) => {
          const on = filters.categories.includes(c.id);
          return (
            <button
              key={c.id}
              type="button"
              className={clsx("cal-filter__cat", on && "is-on")}
              style={{ "--chip-color": c.color } as CSSProperties}
              aria-pressed={on}
              onClick={() => filters.toggleCategory(c.id)}
            >
              <span className="cal-filter__pill">
                <span className="cal-filter__dot" aria-hidden="true" />
                {c.name}
              </span>
            </button>
          );
        })}
      </div>
      {filters.active && (
        <button
          type="button"
          className="cal-filter__clear"
          onClick={filters.clear}
          aria-label="Clear filters"
          title="Clear filters"
        >
          <X size={16} aria-hidden="true" />
          <span>Clear</span>
        </button>
      )}
    </div>
  );
}
