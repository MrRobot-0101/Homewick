import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { parseISO } from 'date-fns';
import { ChevronRight, History } from 'lucide-react';
import { labelInName, type Photo } from '@homewick/shared';
import { api } from '../../lib/api';
import { Card } from '../../ui';
import { Skeleton } from './parts';

export function describe(photo: Photo, now: Date): { title: string; ago: string } {
  const taken = parseISO(photo.memoryDate ?? photo.takenAt ?? photo.createdAt);
  if (Number.isNaN(taken.getTime())) return { title: 'A memory', ago: '' };
  const year = taken.getFullYear();
  const years = now.getFullYear() - (photo.memoryYear ?? year);
  const sameDay = taken.getMonth() === now.getMonth() && taken.getDate() === now.getDate();
  if (years <= 0) return { title: sameDay ? 'Earlier today' : 'Earlier this year', ago: '' };
  return {
    title: sameDay ? `On this day, ${year}` : `This week in ${year}`,
    ago: years === 1 ? 'A year ago' : `${years} years ago`,
  };
}

/** One photo from this day (or week) in an earlier year, opening its album. */
export function PhotoMemory({ now }: { now: Date }) {
  const [broken, setBroken] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['albums', 'home', 'memories'],
    queryFn: () => api.get<Photo[]>('/api/photos/memories'),
    staleTime: 30 * 60_000,
  });

  if (q.isPending) {
    return (
      <Card className="home-memory" padded={false}>
        <Skeleton height={180} radius={0} className="home-memory__skel" />
        <div className="home-memory__caption" role="status" aria-label="Loading">
          <Skeleton width="50%" height={16} />
        </div>
      </Card>
    );
  }

  const photo = Array.isArray(q.data) ? q.data[0] : undefined;
  if (!photo || broken === photo.id) return null;

  const { title, ago } = describe(photo, now);
  const more = (q.data?.length ?? 1) - 1;
  const ratio = photo.width > 0 && photo.height > 0 ? Math.min(1.6, Math.max(1, photo.width / photo.height)) : 4 / 3;
  const detail = [ago, photo.caption].filter(Boolean).join(' · ');
  const line = detail || (more > 0 ? `${more} more ${more === 1 ? 'memory' : 'memories'} from this week` : '');

  return (
    <Link to={`/photos/${encodeURIComponent(photo.albumId)}`} className="h-card home-memory" aria-label={labelInName([title, line], 'open the album')}>
      <img
        className="home-memory__img"
        src={photo.displayUrl}
        srcSet={`${photo.thumbUrl} 400w, ${photo.displayUrl} 1920w`}
        sizes="(min-width: 900px) 420px, 100vw"
        alt={photo.caption || 'A family photo'}
        loading="lazy"
        decoding="async"
        style={{ aspectRatio: ratio }}
        onError={() => setBroken(photo.id)}
      />
      <div className="home-memory__caption">
        <span className="home-memory__icon">
          <History size={18} aria-hidden />
        </span>
        <span className="home-memory__text">
          <strong>{title}</strong>{' '}
          {line && <span>{line}</span>}
        </span>
        <ChevronRight size={18} className="home-memory__go" aria-hidden />
      </div>
    </Link>
  );
}
