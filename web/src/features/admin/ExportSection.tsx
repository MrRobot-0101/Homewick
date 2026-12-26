import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, EyeOff, FileSpreadsheet } from 'lucide-react';
import type { ExportSummary } from '@homewick/shared';
import { api, qs, isRefusal } from '../../lib/api';
import { Button, Checkbox, LoadingBlock, SegmentedControl, toastError } from '../../ui';
import { withParentPin } from '../auth/ParentPin';
import { SettingsSection } from '../settings/SettingsSection';
import { ErrorNote, Notice, Panel } from '../settings/components';
import { bytes } from './format';
import './admin.css';

type Photos = 'none' | 'display' | 'original';

/** Settings → Export: download everything the household has entered. Admins only. */
export function ExportSection() {
  const q = useQuery({ queryKey: ['settings', 'export-summary'], queryFn: () => api.get<ExportSummary>('/api/admin/export/summary') });
  const [photos, setPhotos] = useState<Photos>('none');
  const [documents, setDocuments] = useState(false);
  const [keepLocation, setKeepLocation] = useState(false);
  const [showTables, setShowTables] = useState(false);
  const download = useMutation({
    onError: toastError,
    mutationFn: async () => {
      // The server hands out a ticket for one download once the admin has confirmed with their PIN.
      const got = await withParentPin({ title: 'Download everything?', body: 'Confirm with your PIN. Keep the file somewhere safe.', confirmLabel: 'Download' }, (parentPin) =>
        api.post<{ ticket: string }>('/api/admin/export/ticket', { parentPin }),
      );
      if (!got) return;
      // A plain link: the browser streams the file to disk and shows its own progress.
      const withFiles = photos !== 'none' || documents;
      const a = document.createElement('a');
      a.href = `/api/admin/export${qs({ photos, documents: documents ? 1 : 0, keepLocation: withFiles && keepLocation ? 1 : 0, ticket: got.ticket })}`;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
  });

  if (q.isLoading) return <LoadingBlock />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const s = q.data;
  const records = s.tables.reduce((n, t) => n + t.rows, 0);
  const withFiles = photos !== 'none' || documents;

  return (
    <>
      <Notice tone="warning" icon={<EyeOff size={18} />} title="This contains the household's records">
        Including surprises and adults-only records. Not what belongs to one person (their Ember chats, medicines, private albums, private spending and unshared plans), and
        never passwords, PINs or service keys.
      </Notice>

      <SettingsSection title="What you'll get" description="A .tar.gz file, with a README.">
        <Panel>
          <ul className="set-rows">
            <li className="set-row">
              <span className="set-row__icon" aria-hidden>
                <FileSpreadsheet size={18} />
              </span>
              <div className="set-row__main">
                <div className="set-row__title">
                  <span>Every record, as JSON and spreadsheets</span>
                </div>
                <div className="set-row__meta">
                  <span className="set-meta">
                    {records.toLocaleString('en-GB')} {records === 1 ? 'record' : 'records'} in {s.tables.length} spreadsheets.
                  </span>
                </div>
              </div>
            </li>
          </ul>
          <div className="adm-more">
            <Button variant="ghost" size="sm" onClick={() => setShowTables((v) => !v)} aria-expanded={showTables}>
              {showTables ? 'Hide the list' : 'See the list'}
            </Button>
          </div>
          {showTables && (
            <ul className="adm-tables">
              {s.tables.map((t) => (
                <li key={t.file}>
                  <span>{t.label}</span>
                  <span className="muted">{t.rows.toLocaleString('en-GB')}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </SettingsSection>

      <SettingsSection title="Photos and documents">
        <Panel>
          <div className="set-form">
            <SegmentedControl<Photos>
              value={photos}
              onChange={setPhotos}
              options={[
                { value: 'none', label: 'No photos' },
                { value: 'display', label: 'Screen size' },
                { value: 'original', label: 'Originals' },
              ]}
            />
            <p className="adm-help">
              {photos === 'none'
                ? `${s.photos.count.toLocaleString('en-GB')} photos are left out.`
                : photos === 'display'
                  ? `${s.photos.count.toLocaleString('en-GB')} photos, about 1920 pixels across.`
                  : `${s.photos.count.toLocaleString('en-GB')} photos as they were uploaded, about ${bytes(s.photos.bytes)}.`}
            </p>
            <Checkbox checked={documents} onChange={setDocuments} label={`Attached documents (${s.documents.count.toLocaleString('en-GB')}, ${bytes(s.documents.bytes)})`} />
            {withFiles && <Checkbox checked={keepLocation} onChange={setKeepLocation} label="Keep where photos were taken" />}
          </div>
        </Panel>
      </SettingsSection>

      <div className="set-buttons set-buttons--end">
        <Button variant="primary" icon={<Download size={18} />} loading={download.isPending} onClick={() => download.mutate()}>
          Download export
        </Button>
      </div>
    </>
  );
}
