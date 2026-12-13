import { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, RotateCw, UploadCloud, X } from 'lucide-react';
import type { ID } from '@homewick/shared';
import { Button, IconButton } from '../../ui';
import { plural } from './format';
import { clearFinished, dismissUpload, retryFailed, retryUpload, useAlbumUploads } from './uploads';

/** Progress, errors and retry for the uploads going into one album. */
export function UploadPanel({ albumId }: { albumId: ID }) {
  const up = useAlbumUploads(albumId);
  const { total, done, failed, active } = up;
  const finishedCleanly = total > 0 && active === 0 && failed.length === 0;

  // A clean finish tidies itself away after a moment.
  useEffect(() => {
    if (!finishedCleanly) return;
    const t = window.setTimeout(() => clearFinished(albumId), 3500);
    return () => window.clearTimeout(t);
  }, [finishedCleanly, albumId]);

  if (total === 0) return null;

  const uploading = active > 0;
  const current = Math.min(total, done + failed.length + 1);
  const title = uploading
    ? up.preparingOnly
      ? `Getting ${plural(total, 'photo')} ready…`
      : `Uploading ${current} of ${total}…`
    : failed.length
      ? done > 0
        ? `${plural(done, 'photo')} added, ${failed.length} didn't upload`
        : `${plural(failed.length, 'photo')} didn't upload`
      : `${plural(done, 'photo')} added`;

  return (
    <section className="ph-upload" aria-live="polite">
      <div className="ph-upload__head">
        <span className={`ph-upload__icon${uploading ? '' : failed.length ? ' is-warn' : ' is-ok'}`}>
          {uploading ? <UploadCloud size={20} /> : failed.length ? <AlertTriangle size={20} /> : <CheckCircle2 size={20} />}
        </span>
        <div className="ph-upload__titles">
          <strong>{title}</strong>
          {uploading && <span className="muted">Keep Homewick open until this finishes.</span>}
        </div>
        {!uploading && (
          <IconButton label="Dismiss" onClick={() => clearFinished(albumId)}>
            <X size={20} />
          </IconButton>
        )}
      </div>

      {uploading && (
        <div
          className="ph-upload__bar is-active"
          role="progressbar"
          aria-label="Upload progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done + failed.length}
        >
          <span style={{ width: `${Math.max(4, Math.round(up.progress * 100))}%` }} />
        </div>
      )}

      {failed.length > 0 && (
        <>
          <ul className="ph-upload__errors">
            {failed.map((item) => (
              <li key={item.id}>
                <div className="ph-upload__file">
                  <strong title={item.name}>{item.name}</strong>
                  <span>{item.error ?? 'Upload failed'}</span>
                </div>
                <IconButton label={`Retry ${item.name}`} onClick={() => retryUpload(item.id)}>
                  <RotateCw size={18} />
                </IconButton>
                <IconButton label={`Skip ${item.name}`} onClick={() => dismissUpload(item.id)}>
                  <X size={18} />
                </IconButton>
              </li>
            ))}
          </ul>
          {failed.length > 1 && (
            <div className="ph-upload__foot">
              <Button size="sm" icon={<RotateCw size={15} />} onClick={() => retryFailed(albumId)}>
                Retry all {failed.length}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
