import { Component, useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { reloadToRecover } from './recovery';

/** A failed panel render must not unmount the whole application. */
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
      if (await reloadToRecover(() => !disposed)) return;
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
