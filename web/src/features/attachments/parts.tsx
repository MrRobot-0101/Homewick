import clsx from 'clsx';
import { FileSpreadsheet, FileText, ImageIcon, Presentation } from 'lucide-react';
import type { Attachment } from '@homewick/shared';
import { familyOf, formatSize, kindLabel, type FileFamily } from './format';

const ICONS: Record<FileFamily, typeof FileText> = { image: ImageIcon, pdf: FileText, sheet: FileSpreadsheet, slides: Presentation, text: FileText, doc: FileText };

/** The square at the start of a row or in the compact strip: the picture itself, or an icon for what the file is. */
export function FileTile({ file, size = 'md', tag }: { file: Pick<Attachment, 'mime' | 'thumbUrl'>; size?: 'md' | 'lg'; tag?: string }) {
  if (file.thumbUrl) {
    return (
      <span className={clsx('attachments-tile', `attachments-tile--${size}`)}>
        <img src={file.thumbUrl} alt="" loading="lazy" decoding="async" draggable={false} />
      </span>
    );
  }
  const family = familyOf(file.mime);
  const Icon = ICONS[family];
  return (
    <span className={clsx('attachments-tile', `attachments-tile--${size}`, `attachments-tile--${family}`)}>
      <Icon size={size === 'lg' ? 24 : 22} aria-hidden />
      {tag && <span className="attachments-tile__tag">{tag}</span>}
    </span>
  );
}

/** "Receipt · PDF · 1.2 MB" under a file's name. */
export function FileMeta({ file }: { file: Pick<Attachment, 'mime' | 'size' | 'label' | 'childrenCanSee'> }) {
  return (
    <span className="attachments__meta">
      {file.label && <span className="attachments-pill">{file.label}</span>}
      {file.childrenCanSee && <span className="attachments-pill attachments-pill--shared">Children can see</span>}
      <span>
        {kindLabel(file.mime)} · {formatSize(file.size)}
      </span>
    </span>
  );
}

/** A thin bar showing how much of a file has been sent. */
export function ProgressBar({ value }: { value: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span className="attachments-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}
