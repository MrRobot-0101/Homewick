import { format } from 'date-fns';
import { Download, ExternalLink, FileQuestion, Lock } from 'lucide-react';
import { useParams } from 'react-router-dom';
import { ApiRequestError } from '../../lib/api';
import { useMemberMap } from '../../lib/hooks';
import { EmptyState, LoadingBlock, Page } from '../../ui';
import { useAttachment } from './api';
import { extTag, formatSize, isImage, kindLabel } from './format';
import { FileTile } from './parts';
import './attachments.css';

/**
 * One file on its own, at /files/:id — where search results and activity lines for a file lead.
 * The server decides who may see it: anyone else gets a plain explanation, never the file.
 */
export default function FilePage() {
  const { id = '' } = useParams();
  const q = useAttachment(id);
  const members = useMemberMap();

  if (q.isPending) {
    return (
      <Page title="File">
        <LoadingBlock label="Loading the file…" />
      </Page>
    );
  }
  if (q.isError) {
    const status = q.error instanceof ApiRequestError ? q.error.status : 0;
    return (
      <Page title="File">
        {status === 403 ? (
          <EmptyState icon={<Lock size={28} />} title="Only grown-ups can see this file" body="Ask a grown-up if you need it." />
        ) : status === 404 ? (
          <EmptyState icon={<FileQuestion size={28} />} title="This file isn’t here any more" body="It may have been deleted, or it belongs to something you can’t open." />
        ) : (
          <EmptyState icon={<FileQuestion size={28} />} title="The file couldn’t be loaded" body="Check your connection and try again." />
        )}
      </Page>
    );
  }

  const file = q.data;
  const uploader = file.uploadedBy ? members.get(file.uploadedBy) : undefined;
  return (
    <Page title="File">
      <div className="files-page">
        <div className="files-page__head">
          <FileTile file={file} size="lg" tag={extTag(file.name)} />
          <div>
            <h2 className="files-page__name">{file.name}</h2>
            <span className="files-page__facts">
              <span>
                {file.label ? `${file.label} · ` : ''}
                {kindLabel(file.mime)} · {formatSize(file.size)}
              </span>
              <span>
                Added {format(new Date(file.createdAt), 'EEE d MMM yyyy')}
                {uploader ? ` by ${uploader.name}` : ''}
              </span>
            </span>
          </div>
        </div>
        {isImage(file) && (
          <div className="files-page__picture">
            <img src={file.url} alt={file.name} />
          </div>
        )}
        <div className="files-page__actions">
          <a className="h-btn h-btn--secondary attachments-linkbtn" href={file.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={18} aria-hidden />
            <span>Open</span>
          </a>
          <a className="h-btn h-btn--secondary attachments-linkbtn" href={`${file.url}?download=1`} download={file.name}>
            <Download size={18} aria-hidden />
            <span>Download</span>
          </a>
        </div>
      </div>
    </Page>
  );
}
