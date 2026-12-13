import { Link } from 'react-router-dom';
import { Zap } from 'lucide-react';
import type { RenewalView } from '@homewick/shared';
import { Button, Modal } from '../../ui';
import { isOfficialKind, kindMeta } from './kinds';
import { LinkList } from './parts';

/** Where to go to compare prices for a renewal. Homewick cannot fetch quotes itself, and says so. */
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
          </span>
        </Link>
      )}
      <LinkList links={renewal.compareLinks} />
      {official && <p className="rnw-footnote">Official services.</p>}
    </Modal>
  );
}
