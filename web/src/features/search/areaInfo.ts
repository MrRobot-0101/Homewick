import { Paperclip, Settings, Trash2, type LucideIcon } from 'lucide-react';
import { AREAS } from '../../shell/areas';

export interface AreaInfo {
  label: string;
  icon: LucideIcon;
  /** Order in the menu, so grouped results follow the app's own order. */
  order: number;
}

/** Things that are not an area of their own but are worth naming: files attached to records anywhere, bin days. */
const OTHERS: Record<string, { label: string; icon: LucideIcon }> = {
  attachments: { label: 'Files', icon: Paperclip },
  bins: { label: 'Bin days', icon: Trash2 },
};

/**
 * Name and icon of the area a record belongs to ("lists" → Lists). Attached files read as Files; core things
 * (sign-ins, settings) read as Homewick.
 */
export function areaInfo(module: string): AreaInfo {
  const index = AREAS.findIndex((a) => a.module === module || a.to === `/${module}`);
  const area = index >= 0 ? AREAS[index] : undefined;
  if (area) return { label: area.label, icon: area.icon, order: index };
  const other = OTHERS[module];
  if (other) return { ...other, order: AREAS.length };
  return { label: 'Homewick', icon: Settings, order: AREAS.length + 1 };
}
