import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type HTMLAttributes, type ReactNode } from 'react';
import clsx from 'clsx';
import { format } from 'date-fns';
import { CircleAlert, MoreVertical, Paperclip, Plus, RotateCw, X } from 'lucide-react';
import type { Attachment, ID } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useDemo } from '../demo';
import { useAuth } from '../../lib/auth';
import { Button, IconButton, SectionTitle, Spinner, toast } from '../../ui';
import { useAttachmentCount, useAttachments } from './api';
import { canSeeFiles, DEFAULT_ACCEPT, extTag, formatSize, isImage, isPaperwork } from './format';
import { FileMeta, FileTile, ProgressBar } from './parts';
import { AddSheet, FileSheet, PreviewModal } from './sheets';
import { claimFailure, dismissUpload, enqueueUploads, retryUpload, useUploads, type UploadItem } from './uploads';
import './attachments.css';

export interface AttachmentsProps {
  /** Which kind of record the files belong to, e.g. "house.item" or "trips.booking". */
  ownerType: string;
  /** The record's id. Pass null while the record has not been saved yet: the component then explains that files can be added after saving. */
  ownerId: string | null;
  /** Heading shown above the list. Default "Files". */
  title?: string;
  /** Hide the add / rename / delete controls. Children always get them hidden unless `childrenMayChange` is set. */
  readOnly?: boolean;
  /**
   * Let a child add, rename and remove files here. Only for records the server also opens to
   * children (the owning module registers an attachments guard with `childrenMayChange`).
   */
  childrenMayChange?: boolean;
  /** Passed to the file input, e.g. "image/*,application/pdf". Default: images, PDFs and common documents. */
  accept?: string;
  /** Suggested labels offered when adding a file, e.g. ["Receipt", "Warranty", "Manual"]. */
  labels?: string[];
  /** Compact single-row layout for use inside cards. */
  compact?: boolean;
  /** Shown when there are no files yet. */
  emptyHint?: ReactNode;
}

/**
 * Files attached to a record: list, preview, add (camera / file picker), rename, delete.
 *
 * Pictures open in a full-height preview; PDFs and documents open in a new tab. The
 * "⋮" on a row (or a tap on a document in the compact strip) opens the file's details:
 * name, label, open, download, delete. In the compact layout the heading only shows
 * when `title` is given. Wall displays see nothing; children see a short note in
 * place of grown-up records' files (the server refuses both anyway), and on booking,
 * vet and insurance paperwork only the files a grown-up has shared with them.
 */
export function Attachments(props: AttachmentsProps) {
  const { role, status } = useAuth();
  const { ownerType, ownerId, compact = false } = props;
  // The server lets grown-ups change files; a child only where the area has opened a record to them.
  const readOnly = props.readOnly === true || (role === 'child' && !props.childrenMayChange);
  const heading = props.title ?? (compact ? null : 'Files');

  if (!role || role === 'display') return null;
  if (!canSeeFiles(role, ownerType)) {
    return (
      <Frame heading={heading} compact={compact}>
        <p className="attachments__note">Only grown-ups can see these files.</p>
      </Frame>
    );
  }
  if (ownerId === null) {
    if (readOnly || status.demo) return null;
    return (
      <Frame heading={heading} compact={compact}>
        <p className="attachments__note">Save first, then you can add files.</p>
      </Frame>
    );
  }
  // Keyed by owner so sheets and selections never carry over from one record to the next.
  return <Loaded key={`${ownerType}|${ownerId}`} {...props} readOnly={readOnly} ownerId={ownerId} heading={heading} />;
}

/** A small paperclip and number for list rows. Renders nothing when there are none. */
export function AttachmentCount({ ownerType, ownerId }: { ownerType: string; ownerId: string }) {
  const { role } = useAuth();
  const count = useAttachmentCount(ownerType, ownerId, canSeeFiles(role, ownerType));
  if (count < 1) return null;
  const words = `${count} ${count === 1 ? 'file' : 'files'} attached`;
  return (
    <span className="attachments-count" title={words}>
      <Paperclip size={14} aria-hidden />
      <span aria-hidden>{count}</span>
      <span className="sr-only">{words}</span>
    </span>
  );
}

/* ───────── Layout shell ───────── */

function Frame({
  heading,
  compact,
  count,
  action,
  dragging,
  drop,
  children,
}: {
  heading: string | null;
  compact: boolean;
  count?: number;
  action?: ReactNode;
  dragging?: boolean;
  drop?: Pick<HTMLAttributes<HTMLElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;
  children: ReactNode;
}) {
  return (
    <section className={clsx('attachments', compact && 'attachments--compact', dragging && 'is-dragging')} {...drop}>
      {compact
        ? heading && <span className="attachments__label">{heading}</span>
        : (heading || action) && (
            <SectionTitle action={action}>
              {heading}
              {count ? <span className="attachments__n tabular">{count}</span> : null}
            </SectionTitle>
          )}
      {children}
    </section>
  );
}

/* ───────── The real thing ───────── */

const CAMERA_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };

/** Phone cameras hand over names like "1733567890123.jpg"; give the photo one a person would recognise. */
function cameraName(file: File): string {
  const ext = /\.[A-Za-z0-9]{1,5}$/.exec(file.name)?.[0] ?? CAMERA_EXT[file.type] ?? '.jpg';
  return `Photo ${format(new Date(), 'd MMM yyyy HH.mm')}${ext}`;
}

function Loaded({
  ownerType,
  ownerId,
  heading,
  readOnly: originalReadOnly = false,
  accept = DEFAULT_ACCEPT,
  labels = [],
  compact = false,
  emptyHint,
}: Omit<AttachmentsProps, 'ownerId' | 'title'> & { ownerId: ID; heading: string | null }) {
  const { role } = useAuth();
  const demo = useDemo();
  const readOnly = originalReadOnly || demo;
  const q = useAttachments(ownerType, ownerId);
  const uploads = useUploads(ownerType, ownerId);
  const [adding, setAdding] = useState(false);
  const [addLabel, setAddLabel] = useState('');
  const [previewId, setPreviewId] = useState<ID | null>(null);
  const [detailsId, setDetailsId] = useState<ID | null>(null);
  const [dragging, setDragging] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  const files = q.data ?? [];
  const preview = files.find((a) => a.id === previewId && isImage(a)) ?? null;
  const details = files.find((a) => a.id === detailsId) ?? null;
  const showAdd = !originalReadOnly && !q.isError;
  const canAdd = showAdd && !demo;
  const offersCamera = /image/i.test(accept);

  const closeAdd = () => {
    setAdding(false);
    setAddLabel('');
  };
  const picked = (fromCamera: boolean) => (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = ''; // so the same file can be chosen again
    if (!chosen.length) return;
    enqueueUploads(
      ownerType,
      ownerId,
      chosen.map((file) => ({ file, name: fromCamera ? cameraName(file) : undefined })),
      addLabel.trim() || null,
    );
    closeAdd();
  };

  // In the compact strip there is no room for a failed row: say what went wrong and let it go.
  useEffect(() => {
    if (!compact || readOnly) return;
    for (const u of uploads) {
      if (u.status !== 'error') continue;
      if (claimFailure(u.id)) toast(`${u.name}: ${u.error ?? 'could not be added'}`, 'error');
      dismissUpload(u.id);
    }
  }, [compact, readOnly, uploads]);

  /* Dropping files from a computer's desktop. */
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const drop = canAdd
    ? {
        onDragEnter: (e: DragEvent<HTMLElement>) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDragging(true);
        },
        onDragOver: (e: DragEvent<HTMLElement>) => {
          if (hasFiles(e)) e.preventDefault();
        },
        onDragLeave: (e: DragEvent<HTMLElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent<HTMLElement>) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDragging(false);
          enqueueUploads(
            ownerType,
            ownerId,
            Array.from(e.dataTransfer.files).map((file) => ({ file })),
            null,
          );
        },
      }
    : undefined;

  const openFile = useCallback((a: Attachment) => (isImage(a) ? setPreviewId(a.id) : setDetailsId(a.id)), []);
  const empty = q.isSuccess && files.length === 0 && uploads.length === 0;
  // A child sees only the paperwork a grown-up has shared with them.
  const sharedOnly = role === 'child' && isPaperwork(ownerType);
  const hint = sharedOnly ? 'Only grown-ups can see these files.' : (emptyHint ?? (readOnly ? 'No files.' : 'No files yet.'));

  let body: ReactNode;
  if (q.isPending) {
    body = (
      <p className="attachments__note attachments__note--busy">
        <Spinner size={16} /> Loading files…
      </p>
    );
  } else if (q.isError) {
    const refused = q.error instanceof ApiRequestError && q.error.status === 403;
    body = (
      <p className="attachments__note">
        {refused ? q.error.message : "The files couldn't be loaded."}
        {!refused && (
          <button type="button" className="attachments__retry" onClick={() => void q.refetch()}>
            Try again
          </button>
        )}
      </p>
    );
  } else if (compact) {
    body = (
      <div className="attachments__strip">
        {showAdd && (
          <button disabled={demo} type="button" className="demo-locked attachments-tile attachments-tile--lg attachments-tile--add" aria-label="Add a file" title="Add a file" onClick={() => setAdding(true)}>
            <Plus size={24} aria-hidden />
          </button>
        )}
        {files.map((a) =>
          readOnly && !isImage(a) ? (
            <a key={a.id} className="attachments__tilebtn" href={a.url} target="_blank" rel="noopener noreferrer" title={a.name} aria-label={`Open ${a.name}`}>
              <FileTile file={a} size="lg" tag={extTag(a.name)} />
            </a>
          ) : (
            <button key={a.id} type="button" className="attachments__tilebtn" title={a.name} aria-label={a.name} onClick={() => openFile(a)}>
              <FileTile file={a} size="lg" tag={extTag(a.name)} />
            </button>
          ),
        )}
        {uploads
          .filter((u) => u.status !== 'error')
          .map((u) => (
            <span key={u.id} className="attachments-tile attachments-tile--lg attachments-tile--busy" title={`Adding ${u.name}`}>
              <Spinner size={18} />
              <ProgressBar value={u.progress} />
            </span>
          ))}
        {empty && <span className="attachments__note attachments__note--inline">{hint}</span>}
      </div>
    );
  } else {
    body = (
      <>
        {empty && <p className="attachments__note">{hint}</p>}
        {(files.length > 0 || uploads.length > 0) && (
          <ul className="attachments__list">
            {files.map((a) => (
              <li key={a.id} className="attachments__row">
                {isImage(a) ? (
                  <button type="button" className="attachments__open" onClick={() => setPreviewId(a.id)}>
                    <FileTile file={a} />
                    <RowText name={a.name}>
                      <FileMeta file={a} />
                    </RowText>
                  </button>
                ) : (
                  <a className="attachments__open" href={a.url} target="_blank" rel="noopener noreferrer">
                    <FileTile file={a} />
                    <RowText name={a.name}>
                      <FileMeta file={a} />
                    </RowText>
                  </a>
                )}
                {!readOnly && (
                  <IconButton label={`Rename or delete ${a.name}`} onClick={() => setDetailsId(a.id)}>
                    <MoreVertical size={20} />
                  </IconButton>
                )}
              </li>
            ))}
            {uploads.map((u) => (
              <UploadRow key={u.id} upload={u} />
            ))}
          </ul>
        )}
      </>
    );
  }

  return (
    <Frame
      heading={heading}
      compact={compact}
      count={files.length}
      dragging={dragging}
      drop={drop}
      action={
        showAdd && !compact ? (
          <Button disabled={demo} className="demo-locked" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
            Add
          </Button>
        ) : undefined
      }
    >
      {body}
      {demo && showAdd && <p className="attachments__note">File uploads are disabled in the demo.</p>}
      {dragging && <p className="attachments__dropnote">Drop to add</p>}

      {canAdd && (
        <>
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden data-attachments-input="camera" onChange={picked(true)} />
          <input ref={filesRef} type="file" accept={accept} multiple hidden data-attachments-input="files" onChange={picked(false)} />
          <AddSheet
            open={adding}
            labels={labels}
            label={addLabel}
            onLabel={setAddLabel}
            camera={offersCamera}
            onCamera={() => cameraRef.current?.click()}
            onFiles={() => filesRef.current?.click()}
            onClose={closeAdd}
          />
        </>
      )}
      {preview && (
        <PreviewModal
          file={preview}
          files={files}
          readOnly={readOnly}
          onClose={() => setPreviewId(null)}
          onGo={setPreviewId}
          onEdit={() => {
            setDetailsId(preview.id);
            setPreviewId(null);
          }}
        />
      )}
      {details && !readOnly && <FileSheet key={details.id} file={details} labels={labels} onClose={() => setDetailsId(null)} />}
    </Frame>
  );
}

function RowText({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span className="attachments__text">
      <span className="attachments__name">{name}</span>
      {children}
    </span>
  );
}

function UploadRow({ upload }: { upload: UploadItem }) {
  const failed = upload.status === 'error';
  return (
    <li className={clsx('attachments__row attachments__row--upload', failed && 'is-failed')}>
      <span className="attachments__open attachments__open--static">
        <span className={clsx('attachments-tile attachments-tile--md', failed ? 'attachments-tile--failed' : 'attachments-tile--busy')}>{failed ? <CircleAlert size={22} aria-hidden /> : <Spinner size={18} />}</span>
        <RowText name={upload.name}>
          {failed ? (
            <span className="attachments__error" role="alert">
              {upload.error}
            </span>
          ) : (
            <>
              <ProgressBar value={upload.status === 'uploading' ? upload.progress : 0} />
              <span className="attachments__meta">
                <span>
                  {upload.status === 'queued' ? 'Waiting…' : upload.progress >= 1 ? 'Finishing…' : `Adding… ${Math.round(upload.progress * 100)}%`} · {formatSize(upload.size)}
                </span>
              </span>
            </>
          )}
        </RowText>
      </span>
      {failed && upload.retryable && (
        <IconButton label={`Try ${upload.name} again`} onClick={() => retryUpload(upload.id)}>
          <RotateCw size={20} />
        </IconButton>
      )}
      <IconButton label={failed ? `Dismiss ${upload.name}` : `Cancel ${upload.name}`} onClick={() => dismissUpload(upload.id)}>
        <X size={20} />
      </IconButton>
    </li>
  );
}
