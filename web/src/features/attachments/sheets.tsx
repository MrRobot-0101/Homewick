import { useEffect, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { format } from 'date-fns';
import { Camera, ChevronLeft, ChevronRight, Download, ExternalLink, FolderOpen, Pencil, Trash2 } from 'lucide-react';
import type { Attachment, ID } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Button, Field, IconButton, Modal, Spinner, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useDeleteAttachment, useUpdateAttachment } from './api';
import { formatSize, isImage, isPaperwork, kindLabel, MAX_LABEL_LENGTH, splitName } from './format';
import { FileTile } from './parts';

/** Suggested labels as tappable chips. Tapping the chosen one again clears it. */
export function LabelChips({ labels, value, onChange }: { labels: string[]; value: string; onChange: (label: string) => void }) {
  const current = value.trim().toLowerCase();
  return (
    <div className="attachments-chips" role="group" aria-label="Label">
      {labels.map((l) => {
        const on = l.trim().toLowerCase() === current;
        return (
          <button key={l} type="button" aria-pressed={on} className={clsx('attachments-chip', on && 'is-selected')} onClick={() => onChange(on ? '' : l)}>
            {l}
          </button>
        );
      })}
    </div>
  );
}

/* ───────── Add ───────── */

export function AddSheet({
  open,
  labels,
  label,
  onLabel,
  camera,
  onCamera,
  onFiles,
  onClose,
}: {
  open: boolean;
  labels: string[];
  label: string;
  onLabel: (label: string) => void;
  /** Offer "Take a photo" (hidden when the record only takes documents). */
  camera: boolean;
  onCamera: () => void;
  onFiles: () => void;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Add files" size="sm">
      {labels.length > 0 && (
        <div className="attachments-add__labels">
          <span className="attachments-add__question">What is it? (optional)</span>
          <LabelChips labels={labels} value={label} onChange={onLabel} />
        </div>
      )}
      <div className="attachments-add__choices">
        {camera && (
          <button type="button" className="attachments-add__choice" onClick={onCamera}>
            <span className="attachments-add__icon">
              <Camera size={22} aria-hidden />
            </span>
            <span className="attachments-add__text">
              <strong>Take a photo</strong>
              <span>Snap a receipt or a letter with the camera</span>
            </span>
          </button>
        )}
        <button type="button" className="attachments-add__choice" onClick={onFiles}>
          <span className="attachments-add__icon">
            <FolderOpen size={22} aria-hidden />
          </span>
          <span className="attachments-add__text">
            <strong>Choose files</strong>
            <span>Photos, PDFs or documents already on this device</span>
          </span>
        </button>
      </div>
      <p className="attachments__note">Each file can be up to 40 MB.</p>
    </Modal>
  );
}

/* ───────── Delete (shared by the sheet and the preview) ───────── */

export function useConfirmDelete() {
  const remove = useDeleteAttachment();
  return async (file: Attachment, after?: () => void) => {
    const ok = await confirmDialog({
      title: 'Delete this file?',
      body: `“${file.name}” will be removed for everyone. You can put it back from Recently deleted for a while.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    after?.();
    remove.mutate(file, { onSuccess: () => toast('File deleted', 'success'), onError: toastError });
  };
}

/* ───────── Details: rename, label, open, download, delete ───────── */

export function FileSheet({ file, labels, onClose }: { file: Attachment; labels: string[]; onClose: () => void }) {
  const [base, ext] = splitName(file.name);
  const [name, setName] = useState(base);
  const [label, setLabel] = useState(file.label ?? '');
  const [error, setError] = useState<string | null>(null);
  const update = useUpdateAttachment();
  const confirmDelete = useConfirmDelete();
  const members = useMemberMap();
  const uploader = file.uploadedBy ? members.get(file.uploadedBy) : undefined;

  const save = (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Give the file a name');
      return;
    }
    const patch: { name?: string; label?: string | null } = {};
    if (trimmed !== base) patch.name = ext && !trimmed.toLowerCase().endsWith(ext.toLowerCase()) ? `${trimmed}${ext}` : trimmed;
    const nextLabel = label.trim() || null;
    if (nextLabel !== file.label) patch.label = nextLabel;
    if (!patch.name && patch.label === undefined) {
      onClose();
      return;
    }
    update.mutate(
      { attachment: file, patch },
      {
        onSuccess: () => {
          toast('Saved', 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  const formId = `attachments-edit-${file.id}`;
  return (
    <Modal
      open
      onClose={onClose}
      title="File details"
      footer={
        <>
          <Button variant="ghost" className="attachments-edit__delete" icon={<Trash2 size={18} />} onClick={() => void confirmDelete(file, onClose)}>
            Delete
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id={formId} className="attachments-edit" onSubmit={save}>
        <div className="attachments-edit__summary">
          <FileTile file={file} size="lg" />
          <span className="attachments-edit__facts">
            <span>
              {kindLabel(file.mime)} · {formatSize(file.size)}
            </span>
            <span>
              Added {format(new Date(file.createdAt), 'd MMM yyyy')}
              {uploader ? ` by ${uploader.name}` : ''}
            </span>
          </span>
        </div>
        <Field label="Name" error={error}>
          <span className="attachments-edit__name">
            <TextInput
              value={name}
              maxLength={110}
              autoComplete="off"
              enterKeyHint="done"
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
            />
            {ext && <span className="attachments-edit__ext">{ext}</span>}
          </span>
        </Field>
        <Field label="Label (optional)" hint={labels.length ? undefined : 'A word or two, like “Receipt” or “Manual”.'}>
          <TextInput value={label} maxLength={MAX_LABEL_LENGTH} autoComplete="off" placeholder="e.g. Receipt" enterKeyHint="done" onChange={(e) => setLabel(e.target.value)} />
        </Field>
        {labels.length > 0 && <LabelChips labels={labels} value={label} onChange={setLabel} />}
        <MoreOptions file={file} />
        <div className="attachments-edit__links">
          <a className="h-btn h-btn--secondary attachments-linkbtn" href={file.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={18} aria-hidden />
            <span>Open</span>
          </a>
          <a className="h-btn h-btn--secondary attachments-linkbtn" href={`${file.url}?download=1`} download={file.name}>
            <Download size={18} aria-hidden />
            <span>Download</span>
          </a>
        </div>
      </form>
    </Modal>
  );
}

/* ───────── More options: who sees it, and the picture's location ───────── */

/**
 * Two switches that save straight away: "Children can see this" on booking, vet and insurance paperwork
 * (grown-ups only, with a check first), and "Keep where it was taken" on a picture (only for whoever added it).
 * Hidden behind "More options" so the everyday sheet stays short; nothing shows when neither applies.
 */
function MoreOptions({ file }: { file: Attachment }) {
  const { me, isAdmin, isAdult } = useAuth();
  const update = useUpdateAttachment();
  const canShare = isAdult && isPaperwork(file.ownerType);
  const canKeep = file.mime.startsWith('image/') && (file.uploadedBy ? file.uploadedBy === me?.id : isAdmin);
  if (!canShare && !canKeep) return null;

  const save = (patch: { childrenCanSee?: boolean; keepLocation?: boolean }, done: string) =>
    update.mutate({ attachment: file, patch }, { onSuccess: () => toast(done, 'success'), onError: toastError });

  const share = async (on: boolean) => {
    if (on) {
      const ok = await confirmDialog({
        title: 'Let the children see this file?',
        body: `“${file.name}” will show for the children on this record. Check it has no prices or private details first.`,
        confirmLabel: 'Let them see it',
      });
      if (!ok) return;
    }
    save({ childrenCanSee: on }, on ? 'The children can see this file' : 'Grown-ups only again');
  };

  return (
    <details className="attachments-more" open={Boolean(file.childrenCanSee || file.keepLocation)}>
      <summary>More options</summary>
      <div className="attachments-more__body">
        {canShare && (
          <Switch
            checked={file.childrenCanSee === true}
            disabled={update.isPending}
            onChange={(on) => void share(on)}
            label="Children can see this"
            description="Booking, vet and insurance papers are for grown-ups. Turn this on for one safe file, like a boarding pass."
          />
        )}
        {canKeep && (
          <Switch
            checked={file.keepLocation === true}
            disabled={update.isPending}
            onChange={(on) => save({ keepLocation: on }, on ? 'Location kept for this picture' : 'Location removed when shared')}
            label="Keep where it was taken"
            description="Off: Homewick removes the location from this picture whenever it is opened or downloaded."
          />
        )}
      </div>
    </details>
  );
}

/* ───────── Picture preview ───────── */

export function PreviewModal({
  file,
  files,
  readOnly,
  onClose,
  onGo,
  onEdit,
}: {
  file: Attachment;
  /** Every file on the record, so the arrows can step through the pictures. */
  files: Attachment[];
  readOnly: boolean;
  onClose: () => void;
  onGo: (id: ID) => void;
  onEdit: () => void;
}) {
  const images = files.filter(isImage);
  const at = images.findIndex((a) => a.id === file.id);
  const prev = at > 0 ? images[at - 1] : null;
  const next = at >= 0 && at < images.length - 1 ? images[at + 1] : null;
  const [loadedId, setLoadedId] = useState<ID | null>(null);
  const [failedId, setFailedId] = useState<ID | null>(null);
  const confirmDelete = useConfirmDelete();

  const prevId = prev?.id;
  const nextId = next?.id;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Leave the arrows alone while a dialog sits on top (the delete confirmation).
      if (document.querySelectorAll('.h-modal').length > 1) return;
      if (e.key === 'ArrowLeft' && prevId) onGo(prevId);
      if (e.key === 'ArrowRight' && nextId) onGo(nextId);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [prevId, nextId, onGo]);

  const loaded = loadedId === file.id;
  const failed = failedId === file.id;
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={<span className="attachments-preview__title">{file.name}</span>}
      footer={
        <>
          {images.length > 1 && (
            <span className="attachments-preview__nav">
              <IconButton label="Previous picture" variant="solid" disabled={!prev} onClick={() => prev && onGo(prev.id)}>
                <ChevronLeft size={20} />
              </IconButton>
              <span className="attachments-preview__pos tabular">
                {at + 1} of {images.length}
              </span>
              <IconButton label="Next picture" variant="solid" disabled={!next} onClick={() => next && onGo(next.id)}>
                <ChevronRight size={20} />
              </IconButton>
            </span>
          )}
          <a className="h-iconbtn h-iconbtn--ghost h-iconbtn--md attachments-preview__download" href={`${file.url}?download=1`} download={file.name} aria-label="Download" title="Download">
            <Download size={20} />
          </a>
          {!readOnly && (
            <>
              <IconButton label="Delete" onClick={() => void confirmDelete(file, onClose)}>
                <Trash2 size={20} />
              </IconButton>
              <Button icon={<Pencil size={18} />} onClick={onEdit}>
                Edit
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="attachments-preview">
        {failed ? (
          <p className="attachments__note">This picture could not be shown. Try downloading it instead.</p>
        ) : (
          <>
            {!loaded && (
              <span className="attachments-preview__wait">
                <Spinner />
              </span>
            )}
            <img
              key={file.id}
              className={clsx('attachments-preview__img', loaded && 'is-loaded')}
              src={file.url}
              alt={file.name}
              onLoad={() => setLoadedId(file.id)}
              onError={() => setFailedId(file.id)}
            />
          </>
        )}
      </div>
      <p className="attachments-preview__meta">
        {file.label && <span className="attachments-pill">{file.label}</span>}
        <span>
          {formatSize(file.size)} · added {format(new Date(file.createdAt), 'd MMM yyyy')}
        </span>
      </p>
    </Modal>
  );
}
