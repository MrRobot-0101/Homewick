import { BookOpen, ExternalLink, MessageCircle, type LucideIcon } from 'lucide-react';
import { Panel } from './components';

export const HELP_GUIDES_URL = 'https://homewick.app/docs/';
export const SUPPORT_URL = 'https://support.homewick.app/';

const LINKS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: HELP_GUIDES_URL, label: 'Help guides', icon: BookOpen },
  { href: SUPPORT_URL, label: 'Contact support', icon: MessageCircle },
];

/** Settings → Help and support: the guides and a way to reach us, each opening in a new tab. */
export function HelpSection() {
  return (
    <Panel flush>
      {LINKS.map(({ href, label, icon: Icon }) => (
        <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="set-linkrow set-helplink">
          <span className="set-linkrow__icon">
            <Icon size={20} />
          </span>
          <span className="set-linkrow__text">
            <strong>{label}</strong>
            <span className="sr-only">(opens in a new tab)</span>
          </span>
          <ExternalLink size={18} aria-hidden />
        </a>
      ))}
    </Panel>
  );
}
