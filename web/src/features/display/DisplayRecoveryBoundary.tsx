import { Component, useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { displayServerHealthy, recoveryAllowed } from './recovery';

const RECOVERY_KEY = 'homewick:display-recovery';

/** A failed lazy import or panel render must not unmount the whole application. */
export class DisplayRecoveryBoundary extends Component<{ children: ReactNode; kiosk: boolean }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <RecoveryScreen kiosk={this.props.kiosk} /> : this.props.children;
  }
}

function RecoveryScreen({ kiosk }: { kiosk: boolean }) {
  useEffect(() => {
    if (!kiosk) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      try {
        const last = Number(sessionStorage.getItem(RECOVERY_KEY) || 0);
        if (recoveryAllowed(last, Date.now()) && await displayServerHealthy() && !disposed) {
          // Persist before reloading so a persistent rendering failure cannot spin.
          sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
          window.location.reload();
          return;
        }
      } catch {
        // Storage blocked: keep the manual recovery button available rather than loop.
      }
      if (!disposed) timer = setTimeout(() => void attempt(), 60_000);
    };
    timer = setTimeout(() => void attempt(), 30_000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [kiosk]);

  return (
    <main role="alert" style={{ minHeight: '100vh', display: 'grid', placeContent: 'center', textAlign: 'center', padding: '2rem', background: '#123D30', color: '#fff' }}>
      <h1>Homewick display interrupted</h1>
      <p>{kiosk ? 'The display will try to reconnect automatically.' : 'The preview could not be displayed.'}</p>
      <button type="button" onClick={() => window.location.reload()}>Reload display</button>
      {!kiosk && <Link to="/" style={{ color: 'inherit', marginTop: '1rem' }}>Return to Homewick</Link>}
    </main>
  );
}
