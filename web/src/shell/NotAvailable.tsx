import { useNavigate } from 'react-router-dom';
import { Home, LockKeyhole } from 'lucide-react';
import { Button, EmptyState, Page } from '../ui';

/**
 * Shown when someone follows a link to a part of Homewick they can't use: an area for grown-ups when a child
 * is signed in, or one the household has switched off or can't have here. Nothing of the area itself is loaded.
 */
export function NotAvailable({ reason = 'restricted', what }: { reason?: 'restricted' | 'off' | 'not-here'; what?: string }) {
  const navigate = useNavigate();
  return (
    <Page>
      <EmptyState
        level={1}
        icon={<LockKeyhole size={32} />}
        title="This isn't available to you"
        body={
          reason === 'off'
            ? `${what ?? 'This part of Homewick'} is switched off. A family admin can turn it on in Settings → Areas of Homewick.`
            : reason === 'not-here'
              ? `${what ?? 'This part of Homewick'} isn’t available on this Homewick.`
              : `${what ?? 'This part of Homewick'} is just for grown-ups.`
        }
        action={
          <Button variant="primary" icon={<Home size={18} />} onClick={() => navigate('/')}>
            Back to Today
          </Button>
        }
      />
    </Page>
  );
}
