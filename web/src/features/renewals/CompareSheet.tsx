import { Link } from 'react-router-dom';
import { Zap } from 'lucide-react';
import type { RenewalView } from '@hearth/shared';
import { Button, Modal } from '../../ui';
import { isOfficialKind, kindMeta } from './kinds';
import { LinkList } from './parts';

/** Where to go to compare prices for a renewal. Hearth cannot fetch quotes itself, and says so. */
export function CompareSheet({ renewal, onClose, onRenewed }: { renewal: RenewalView | null; onClose: () => void; onRenewed?: (r: RenewalView) => void }) {
  if (!renewal) return null;
  const meta = kindMeta(renewal.kind);
  const official = isOfficialKind(renewal.kind);
  return (
    <Modal
      open
      onClose={onClose}
      title={official ? `Sort out your ${meta.noun}` : `Compare ${meta.noun}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {onRenewed && (
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                onRenewed(renewal);
              }}
            >
              I've renewed it
            </Button>
          )}
        </>
      }
    >
      <p className="rnw-tip">{renewal.tip}</p>
      {renewal.kind === 'energy' && (
        <Link to="/renewals/energy" className="rnw-inline-link" onClick={onClose}>
          <Zap size={18} aria-hidden />
          <span>
            <strong>Energy check</strong>
            <span>See how your tariff compares with the price cap first</span>
          </span>
        </Link>
      )}
      <LinkList links={renewal.compareLinks} />
      <p className="rnw-footnote">
        {official
          ? 'These are the official services. They open in a new tab.'
          : 'Homewick can’t fetch quotes for you — these open the comparison sites in a new tab. Have your renewal letter to hand, and come back to record what you end up paying.'}
      </p>
    </Modal>
  );
}
