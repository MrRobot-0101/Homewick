import type { CSSProperties } from 'react';
import type { PublisherCredit } from '@homewick/shared';
import { safeHref } from '../../lib/safeLink';

/**
 * Credit lines that a provider's terms require next to its data.
 *
 * Data Thistle (api.datathistle.com/terms): "clearly attribute the content ... by including Data Thistle's logo and an
 * associated link and ... direct users through links to our Update an Event and Add an Event pages" (one page,
 * datathistle.com/update/event-listing/, handles both). The logo is Data Thistle's own wordmark from datathistle.com,
 * drawn in the current text colour so it reads in light and dark themes.
 */
export const DATA_THISTLE = {
  home: 'https://www.datathistle.com/',
  addOrUpdate: 'https://www.datathistle.com/update/event-listing/',
};

const LOGO_PATHS = [
  'm 42.534272,9.2812192 -5.86143,5.8614298 a 21.785847,21.785847 0 0 0 -30.8114118,0 L 0,9.2812192 a 30.059281,30.059281 0 0 1 42.534272,0 z',
  'M 35.220452,16.595039 A 19.73694,19.73694 0 0 1 24.3794,49.999999 v -8.48092 a 11.411634,11.411634 0 0 0 4.953686,-19.03668 z',
  'm 18.154872,41.519079 v 8.48092 A 19.73694,19.73694 0 0 1 7.3138199,16.595039 l 5.8873661,5.88736 a 11.411634,11.411634 0 0 0 4.953686,19.03668 z',
  'M 55.502038,25.361249 V 8.7625092 h 4.383105 c 1.945165,0 3.475361,0.62245 4.64246,1.8673498 1.167099,1.24491 1.73768,2.90478 1.763616,5.05743 v 2.67136 c 0,2.17859 -0.596517,3.89033 -1.737681,5.13524 -1.141163,1.2449 -2.749166,1.86736 -4.746202,1.86736 z m 3.345683,-13.79771 v 11.0226 h 1.011486 c 1.115228,0 1.893294,-0.28529 2.360133,-0.8818 0.46684,-0.59652 0.70026,-1.60801 0.70026,-3.0604 v -2.87884 c 0,-1.55613 -0.207484,-2.61949 -0.648388,-3.24194 -0.440904,-0.62245 -1.167099,-0.93368 -2.204521,-0.95962 z',
  'm 77.650982,21.963689 h -4.564654 l -0.881808,3.39756 H 68.651352 L 73.838459,8.7625092 h 3.060392 L 82.111893,25.361249 H 78.53279 Z m -3.838459,-2.7751 h 3.112264 l -1.556132,-5.9133 z',
  'm 94.327529,11.563539 h -4.097814 v 13.79771 H 86.884031 V 11.563539 H 82.838088 V 8.7625092 h 11.489441 z',
  'm 104.10522,21.963689 h -4.564649 l -0.881808,3.39756 H 95.105595 L 100.2927,8.7625092 h 3.06039 l 5.21305,16.5987398 h -3.57911 z m -3.83845,-2.7751 h 3.08632 l -1.53019,-5.9133 z',
  'm 65.253798,31.300479 h -4.35717 v 14.80919 h -2.074842 v -14.80919 h -4.357169 v -1.78955 h 10.789181 z',
  'm 79.855502,46.109669 h -2.100778 v -7.67692 h -6.665432 v 7.67692 H 69.01445 v -16.59874 h 2.074842 v 7.13227 h 6.665432 v -7.13227 h 2.100778 z',
  'M 86.935902,46.109669 H 84.86106 v -16.59874 h 2.074842 z',
  'm 99.125602,41.934049 c 0,-0.82994 -0.207484,-1.47833 -0.674324,-1.91923 -0.466839,-0.4409 -1.244905,-0.85587 -2.412004,-1.29678 a 11.385698,11.385698 0 0 1 -2.697295,-1.29677 4.927751,4.927751 0 0 1 -1.374584,-1.58207 4.6165246,4.6165246 0 0 1 0.855873,-5.26491 c 0.881808,-0.85588 2.022971,-1.27084 3.449426,-1.27084 a 5.0574287,5.0574287 0 0 1 2.593553,0.64838 4.4090404,4.4090404 0 0 1 1.763613,1.81549 5.4723972,5.4723972 0 0 1 0.59652,2.54168 h -2.100778 c 0,-1.03742 -0.23342,-1.81548 -0.726195,-2.38607 -0.492775,-0.57058 -1.21897,-0.82993 -2.126713,-0.82993 -0.907744,0 -1.504261,0.23342 -1.971101,0.70026 -0.466839,0.46684 -0.700259,1.14116 -0.700259,1.99703 a 2.3341979,2.3341979 0 0 0 0.75213,1.73768 6.6654316,6.6654316 0 0 0 2.334198,1.27084 c 1.633939,0.54465 2.801038,1.21897 3.501298,1.99704 0.70026,0.77807 1.06336,1.81549 1.06336,3.11226 0,1.29678 -0.44091,2.41201 -1.322716,3.21601 -0.881809,0.804 -2.048907,1.21897 -3.553168,1.21897 a 5.705817,5.705817 0 0 1 -2.67136,-0.62245 4.9796221,4.9796221 0 0 1 -1.945165,-1.78955 4.87588,4.87588 0 0 1 -0.700259,-2.61949 h 2.100778 c 0,1.01148 0.285291,1.81548 0.855872,2.38607 0.570582,0.57058 1.374584,0.85587 2.360134,0.85587 0.98555,0 1.608003,-0.23342 2.074842,-0.70026 a 2.6972953,2.6972953 0 0 0 0.674324,-1.91923 z',
  'm 114.97221,31.300479 h -4.3831 v 14.80919 h -2.07485 v -14.80919 h -4.35716 v -1.78955 h 10.81511 z',
  'm 120.80771,44.320119 h 6.50982 v 1.78955 h -8.6106 v -16.59874 h 2.10078 z',
  'm 139.04039,38.432749 h -5.88737 v 5.88737 H 140 v 1.78955 h -8.92182 v -16.59874 h 8.81808 v 1.78955 h -6.74324 v 5.34272 h 5.88737 z',
];

export function DataThistleLogo({ height = 18, style }: { height?: number; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 140 50" height={height} role="img" aria-label="Data Thistle" style={{ display: 'inline-block', verticalAlign: 'middle', ...style }}>
      <title>Data Thistle</title>
      <g fill="currentColor">{LOGO_PATHS.map((d, i) => <path key={i} d={d} />)}</g>
    </svg>
  );
}

/** The credit shown wherever Data Thistle listings appear (plans today; Discover when it lists catalogue events). */
export function DataThistleCredit() {
  return (
    <span className="provider-credit">
      <a href={DATA_THISTLE.home} target="_blank" rel="noopener noreferrer" aria-label="Event listings by Data Thistle (opens datathistle.com)">
        <DataThistleLogo />
      </a>{' '}
      <a href={DATA_THISTLE.addOrUpdate} target="_blank" rel="noopener noreferrer">Add or update an event</a>
    </span>
  );
}

/** The credit the postcode data asks for, where distances are worked out from venue postcodes (the provider registry's words). */
export function PostcodeCredit() {
  return (
    <span className="provider-credit">
      Distances from venue postcodes:{' '}
      <a href="https://www.ons.gov.uk/methodology/geography/licences" target="_blank" rel="noopener noreferrer">
        Contains OS data © Crown copyright and database right; contains Royal Mail data © Royal Mail copyright and database right; source: Office for National Statistics, Open Government Licence v3.0
      </a>
    </span>
  );
}

export function NorthernIrelandPostcodeCredit() {
  return (
    <span className="provider-credit">
      Distances from venue postcodes:{' '}
      <a href="https://www.finance-ni.gov.uk/land-property-services-lps" target="_blank" rel="noopener noreferrer">
        Contains LPS Intellectual Property © Crown copyright and database right
      </a>
    </span>
  );
}

/** Who published a class or session, under which licence: shown wherever it appears. */
export function PublisherCredits({ credits }: { credits: PublisherCredit[] | undefined }) {
  return (credits ?? []).map((c) => (
    <span key={c.name} className="provider-credit">
      Source:{' '}
      <a href={safeHref(c.url)} target="_blank" rel="noopener noreferrer">
        {c.name}
      </a>
      {' · '}
      <a href={safeHref(c.licenceUrl)} target="_blank" rel="noopener noreferrer">
        CC BY 4.0
      </a>
      , adapted by Homewick
    </span>
  ));
}

/** Providers whose terms require a visual credit, by provider id. */
export const PROVIDER_CREDITS: Record<string, () => JSX.Element> = {
  datathistle: DataThistleCredit,
  'postcodes-io': PostcodeCredit,
  'postcodes-io-ni': NorthernIrelandPostcodeCredit,
};
