import { Check, KeyRound } from 'lucide-react';
import { Card } from '../../ui';
import { useDvlaStatus } from './api';

/**
 * The optional DVLA look-up, where this Homewick has it: it fills in a car's make, colour, tax date and MOT date from
 * its registration, and keeps those dates up to date each week. Without it everything is typed in, and nothing here
 * says so. Whoever runs the server switches it on (DVLA_API_KEY).
 */
export function DvlaCard() {
  if (!useDvlaStatus().data?.configured) return null;
  return (
    <Card className="veh-dvla">
      <div className="veh-dvla__head">
        <span className="veh-dvla__icon">
          <KeyRound size={20} aria-hidden />
        </span>
        <div className="veh-dvla__titles">
          <strong>DVLA look-up</strong>
          <span>
            <Check size={14} aria-hidden /> Tax and MOT dates are checked every week.
          </span>
        </div>
      </div>
    </Card>
  );
}
