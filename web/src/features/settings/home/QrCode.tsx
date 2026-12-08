import { useMemo } from 'react';
import { create as createQr } from 'qrcode';

/**
 * A QR code drawn as crisp SVG. Colours come from the surrounding CSS
 * (`.hs-qr` keeps it dark-on-light in both themes so cameras can read it).
 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const qr = useMemo(() => {
    try {
      const { modules } = createQr(value, { errorCorrectionLevel: 'M' });
      const n = modules.size;
      let path = '';
      for (let y = 0; y < n; y++) {
        let run = 0;
        for (let x = 0; x <= n; x++) {
          const dark = x < n && Boolean(modules.data[y * n + x]);
          if (dark) run++;
          else if (run) {
            path += `M${x - run} ${y}h${run}v1h-${run}z`;
            run = 0;
          }
        }
      }
      return { n, path };
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return null;
  const quiet = 2;
  const box = qr.n + quiet * 2;
  return (
    <svg className="hs-qr" viewBox={`${-quiet} ${-quiet} ${box} ${box}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={qr.path} fill="currentColor" />
    </svg>
  );
}
