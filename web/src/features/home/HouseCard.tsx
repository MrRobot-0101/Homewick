import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { useHouseSummary } from './areas';
import { HomeCard } from './parts';

const MAX_ITEMS = 3;

/**
 * What needs attention at home, for adults who have switched it on: overdue maintenance,
 * a mortgage fix coming to an end, meter readings due. Nothing pressing = no card.
 */
export function HouseCard() {
  const s = useHouseSummary();
  const attention = Array.isArray(s?.attention) ? s.attention : [];
  if (attention.length === 0) return null;

  const shown = attention.slice(0, MAX_ITEMS);
  const more = attention.length - shown.length;
  return (
    <HomeCard title="Around the house" meta={more > 0 ? `and ${more} more` : undefined} link={{ to: '/house', label: 'Our home' }} className="home-house">
      <ul className="home-attn-list">
        {shown.map((a) => (
          <li key={a.id}>
            <Link to={a.url} className={clsx('home-attn', `home-attn--${a.severity}`)}>
              <span className="home-attn__icon" aria-hidden>
                {a.icon}
              </span>
              <span className="home-attn__text">
                <strong>{a.title}</strong>
                {a.detail && <span>{a.detail}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </HomeCard>
  );
}
