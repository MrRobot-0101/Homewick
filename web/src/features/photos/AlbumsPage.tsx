import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Camera, ChevronRight, ImageIcon, Images, Lock, Mountain, Plus, Sun, UploadCloud } from 'lucide-react';
import type { Album, ID, Photo } from '@homewick/shared';
import { onSessionOwner, sameSession } from '../../lib/sessionOwner';
import { takeSharedFiles } from '../../pwa';
import { Button, LoadingBlock, Page, SectionTitle, confirmDialog, toast } from '../../ui';
import { AlbumForm } from './AlbumForm';
import { AlbumPicker } from './AlbumPicker';
import { useAlbums, useMemories } from './data';
import { albumDateShort, albumYear, aspectOf, photoCountLabel, plural, yearsAgoLabel } from './format';
import { enqueueUploads, isImageFile, useActiveUploads } from './uploads';

/* ───────── Memories ("On this day") ───────── */

function Memories({ albums }: { albums: Album[] }) {
  const q = useMemories();
  const navigate = useNavigate();
  const titles = useMemo(() => new Map(albums.map((a) => [a.id, a.title])), [albums]);
  const photos = q.data ?? [];
  // One tile per album and year, not eight look-alike tiles from the same day out: the first photo, and how many more.
  const groups = useMemo(() => {
    const out = new Map<string, Photo[]>();
    for (const p of photos) {
      const key = `${p.albumId}|${yearsAgoLabel(p)}`;
      out.set(key, [...(out.get(key) ?? []), p]);
    }
    return [...out.values()];
  }, [photos]);
  if (!photos.length) return null;

  return (
    <section className="ph-memories" aria-label="On this day">
      <SectionTitle>On this day</SectionTitle>
      <div className="ph-memories__strip">
        {groups.map((group) => {
          const p = group[0];
          const label = yearsAgoLabel(p);
          const album = titles.get(p.albumId);
          const count = group.length > 1 ? `${group.length} photos` : '';
          return (
            <button
              key={p.id}
              type="button"
              className="ph-memory"
              style={{ aspectRatio: String(Math.min(1.5, Math.max(0.7, aspectOf(p)))) }}
              aria-label={[label, album, count || p.caption].filter(Boolean).join(' — ')}
              onClick={() => navigate(`/photos/${p.albumId}/p/${p.id}`, { state: { lightbox: true } })}
            >
              <img src={p.thumbUrl} alt="" loading="lazy" decoding="async" draggable={false} />
              <span className="ph-memory__label">
                <strong>{label}</strong>{' '}
                {album && <span>{album}</span>}
                {count && <span> · {count}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ───────── Uploads still running (started here or from the share sheet) ───────── */

function UploadsInFlight({ albums }: { albums: Album[] }) {
  const active = useActiveUploads();
  if (!active.length) return null;
  const titles = new Map(albums.map((a) => [a.id, a.title]));
  return (
    <div className="ph-inflight">
      {active.map(({ albumId, summary }) => {
        const uploading = summary.active > 0;
        const name = titles.get(albumId) ?? 'an album';
        return (
          <Link key={albumId} to={`/photos/${albumId}`} className="ph-inflight__row">
            <span className={`ph-upload__icon${uploading ? '' : ' is-warn'}`}>{uploading ? <UploadCloud size={20} /> : <AlertTriangle size={20} />}</span>
            <span className="ph-inflight__text">
              <strong>
                {uploading
                  ? `Uploading ${Math.min(summary.total, summary.done + summary.failed.length + 1)} of ${summary.total} to ${name}`
                  : `${plural(summary.failed.length, 'photo')} didn't upload to ${name}`}
              </strong>
              {uploading ? (
                <span className="ph-upload__bar is-active" aria-hidden>
                  <span style={{ width: `${Math.max(4, Math.round(summary.progress * 100))}%` }} />
                </span>
              ) : (
                <span className="muted">Open the album to try again</span>
              )}
            </span>
            <ChevronRight size={18} className="ph-picker__chev" />
          </Link>
        );
      })}
    </div>
  );
}

/* ───────── Album cards ───────── */

function AlbumCard({ album }: { album: Album }) {
  const date = albumDateShort(album);
  return (
    <Link to={`/photos/${album.id}`} className="ph-card">
      <span className="ph-card__cover">
        {album.coverUrl ? <img src={album.coverUrl} alt="" loading="lazy" decoding="async" draggable={false} /> : <ImageIcon size={30} aria-hidden />}
      </span>
      <span className="ph-card__body">
        <strong>
          {album.private && <Lock size={14} className="ph-lock" aria-label="Private album" />}
          {album.title}
        </strong>
        <span className="muted">{[date, photoCountLabel(album.photoCount)].filter(Boolean).join(' · ')}</span>
      </span>
    </Link>
  );
}

function FirstAlbum({ onNew }: { onNew: () => void }) {
  return (
    <div className="ph-first">
      <div className="ph-first__art" aria-hidden>
        <span className="ph-first__print ph-first__print--a">
          <Mountain size={30} />
        </span>
        <span className="ph-first__print ph-first__print--b">
          <Sun size={34} />
        </span>
        <span className="ph-first__print ph-first__print--c">
          <Camera size={30} />
        </span>
      </div>
      <h2>Start the family album</h2>
      <Button variant="primary" size="lg" icon={<Plus size={20} />} onClick={onNew}>
        Create your first album
      </Button>
    </div>
  );
}

/* ───────── Android share sheet intake (/photos?shared=1) ───────── */

// Shared files can only be taken once, so remember the request across React's double-invoked effects.
let sharedRequest: Promise<File[]> | null = null;
// They belong to whoever was signed in: nothing read for one person is kept for the next.
onSessionOwner(() => (sharedRequest = null));

function SharedPreview({ files }: { files: File[] }) {
  const shown = useMemo(() => files.slice(0, 5), [files]);
  const [urls, setUrls] = useState<string[]>([]);
  const [broken, setBroken] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const made = shown.map((f) => URL.createObjectURL(f));
    setUrls(made);
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, [shown]);
  return (
    <div className="ph-shared" aria-hidden>
      {urls.map((u, i) => (
        <span key={u} className="ph-shared__thumb">
          {broken.has(i) ? <ImageIcon size={20} /> : <img src={u} alt="" draggable={false} onError={() => setBroken((b) => new Set(b).add(i))} />}
        </span>
      ))}
      {files.length > shown.length && <span className="ph-shared__thumb ph-shared__thumb--more">+{files.length - shown.length}</span>}
    </div>
  );
}

function SharedIntake({ files, onFinished }: { files: File[]; onFinished: () => void }) {
  const navigate = useNavigate();
  const [step, setStep] = useState<'pick' | 'new' | 'confirm'>('pick');
  const n = files.length;

  const sendTo = (albumId: ID) => {
    enqueueUploads(albumId, files);
    onFinished();
    navigate(`/photos/${albumId}`);
  };

  const askToDiscard = async () => {
    setStep('confirm');
    const discard = await confirmDialog({
      title: n === 1 ? 'Leave this photo out?' : `Leave these ${n} photos out?`,
      body: n === 1 ? "It won't be added to any album." : "They won't be added to any album.",
      confirmLabel: 'Leave out',
      cancelLabel: 'Choose an album',
    });
    if (discard) onFinished();
    else setStep('pick');
  };

  return (
    <>
      <AlbumPicker
        open={step === 'pick'}
        onClose={askToDiscard}
        title={`Add ${plural(n, 'photo')} to…`}
        intro={
          <>
            <SharedPreview files={files} />
            <p className="muted">Only add these if you shared them yourself.</p>
          </>
        }
        onPick={(album) => sendTo(album.id)}
        onNew={() => setStep('new')}
      />
      <AlbumForm open={step === 'new'} onClose={() => setStep('pick')} onSaved={(album) => sendTo(album.id)} />
    </>
  );
}

export function useSharedFiles(): [File[], () => void] {
  const [params, setParams] = useSearchParams();
  const requested = params.get('shared') === '1';
  const [files, setFiles] = useState<File[]>([]);

  useEffect(() => onSessionOwner(() => setFiles([])), []);

  useEffect(() => {
    if (!requested) return;
    let live = true;
    const still = sameSession();
    sharedRequest ??= takeSharedFiles().catch(() => []);
    void sharedRequest.then((taken) => {
      if (!live || !still()) return;
      sharedRequest = null;
      const images = taken.filter(isImageFile);
      if (images.length) setFiles(images);
      else if (taken.length) toast('Only photos can be added to albums', 'error');
      // Drop the flag so a refresh or the back button doesn't ask again.
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete('shared');
          return next;
        },
        { replace: true },
      );
    });
    return () => {
      live = false;
    };
  }, [requested, setParams]);

  return [files, () => setFiles([])];
}

/* ───────── Page ───────── */

export function AlbumsPage() {
  const navigate = useNavigate();
  const q = useAlbums();
  const [creating, setCreating] = useState(false);
  const [sharedFiles, clearShared] = useSharedFiles();

  const albums = useMemo(() => q.data ?? [], [q.data]);
  const groups = useMemo(() => {
    const byYear = new Map<number, Album[]>();
    for (const a of albums) byYear.set(albumYear(a), [...(byYear.get(albumYear(a)) ?? []), a]);
    const sortKey = (a: Album) => a.date ?? a.createdAt.slice(0, 10);
    return [...byYear.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([year, list]) => ({ year, albums: [...list].sort((a, b) => sortKey(b).localeCompare(sortKey(a)) || b.createdAt.localeCompare(a.createdAt)) }));
  }, [albums]);

  const totalPhotos = albums.reduce((sum, a) => sum + a.photoCount, 0);
  const subtitle = albums.length ? `${plural(albums.length, 'album')} · ${plural(totalPhotos, 'photo')}` : undefined;

  return (
    <Page
      title="Photos"
      subtitle={subtitle}
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setCreating(true)}>
          New album
        </Button>
      }
    >
      <UploadsInFlight albums={albums} />

      {q.isLoading && <LoadingBlock label="Fetching your albums…" />}

      {q.isError && !q.data && (
        <div className="ph-first">
          <span className="ph-first__icon">
            <Images size={40} />
          </span>
          <h2>Couldn't load your albums</h2>
          <p className="muted">{q.error instanceof Error ? q.error.message : 'Something went wrong.'}</p>
          <Button onClick={() => q.refetch()}>Try again</Button>
        </div>
      )}

      {q.data && albums.length === 0 && <FirstAlbum onNew={() => setCreating(true)} />}

      {albums.length > 0 && (
        <>
          <Memories albums={albums} />
          {groups.map((g) => (
            <section key={g.year} className="ph-year" aria-label={String(g.year)}>
              <SectionTitle>{g.year}</SectionTitle>
              <div className="ph-cards">
                {g.albums.map((a) => (
                  <AlbumCard key={a.id} album={a} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}

      <AlbumForm open={creating} onClose={() => setCreating(false)} onSaved={(album) => navigate(`/photos/${album.id}`)} />
      {sharedFiles.length > 0 && <SharedIntake files={sharedFiles} onFinished={clearShared} />}
    </Page>
  );
}
