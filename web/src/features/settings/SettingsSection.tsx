import { createContext, useContext, type ReactNode } from 'react';
import { HeadingLevel, useHeadingTag } from '../../ui';
import './settings.css';

export interface SettingsSectionProps {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Buttons shown level with the title (e.g. "Add"). */
  actions?: ReactNode;
}

/**
 * Title of the settings page currently on screen (set by the settings shell).
 * A section whose title merely repeats the page heading leaves its own out.
 */
export const SettingsPageTitleContext = createContext<string | null>(null);

/**
 * One titled block inside a settings page: heading, optional description,
 * optional actions on the right, then the content. Every settings section —
 * including the ones owned by other features — is built from these so they all
 * look alike.
 *
 * The block itself has no surface: put UI-kit `Card`s (and notes, footnotes…)
 * inside and it stacks them with even spacing under the heading.
 */
export function SettingsSection({ title, description, children, actions }: SettingsSectionProps) {
  const pageTitle = useContext(SettingsPageTitleContext);
  const repeatsPage = pageTitle !== null && title.trim().toLowerCase() === pageTitle.trim().toLowerCase();
  const showHead = !repeatsPage || Boolean(description) || Boolean(actions);
  return (
    <section className="set-section" aria-label={title}>
      {showHead && (
        <header className="set-section__head">
          <div className="set-section__titles">
            {!repeatsPage && <h2 className="set-section__title">{title}</h2>}
            {description && <p className="set-section__desc">{description}</p>}
          </div>
          {actions && <div className="set-section__actions">{actions}</div>}
        </header>
      )}
      {/* Headings inside sit one level below this section's title, or the page's when it has none of its own. */}
      <div className="set-section__body">
        <HeadingLevel level={repeatsPage ? 2 : 3}>{children}</HeadingLevel>
      </div>
    </section>
  );
}

/** A small heading inside a settings section, at the right level for where it sits. */
export function SectionSubhead({ className, children }: { className?: string; children: ReactNode }) {
  const Tag = useHeadingTag();
  return <Tag className={className}>{children}</Tag>;
}

export default SettingsSection;
