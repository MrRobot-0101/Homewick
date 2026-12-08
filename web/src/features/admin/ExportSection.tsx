import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, EyeOff, FileSpreadsheet } from 'lucide-react';
import type { ExportSummary } from '@hearth/shared';
import { api, qs } from '../../lib/api';
import { Button, Checkbox, LoadingBlock, SegmentedControl, confirmDialog } from '../../ui';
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

  if (q.isLoading) return <LoadingBlock />;
  if (q.isError || !q.data) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const s = q.data;
  const records = s.tables.reduce((n, t) => n + t.rows, 0);
  const withFiles = photos !== 'none' || documents;

  async function download() {
    const ok = await confirmDialog({
      title: 'Download everything?',
      body: 'The export holds all of your household’s information, including surprise presents, private notes and adults-only records. Keep the file somewhere safe.',
      confirmLabel: 'Download',
    });
    if (!ok) return;
    // A plain link: the browser streams the file to disk and shows its own progress.
    const a = document.createElement('a');
    a.href = `/api/admin/export${qs({ photos, documents: documents ? 1 : 0, keepLocation: withFiles && keepLocation ? 1 : 0 })}`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return (
    <>
      <Notice tone="warning" icon={<EyeOff size={18} />} title="This contains everything">
        Including surprise presents, private notes and adults-only records. Passwords, PINs and service keys are never included.
      </Notice>

      <SettingsSection title="What you'll get" description="A .tar.gz file that opens on any computer, with a README explaining each file.">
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
                    {records.toLocaleString('en-GB')} records in {s.tables.length} spreadsheets, with ids kept so links between them survive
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
                  ? `${s.photos.count.toLocaleString('en-GB')} photos, about 1920 pixels across. Smaller and quicker.`
                  : `${s.photos.count.toLocaleString('en-GB')} photos as they were uploaded, about ${bytes(s.photos.bytes)}.`}
            </p>
            <Checkbox checked={documents} onChange={setDocuments} label={`Attached documents (${s.documents.count.toLocaleString('en-GB')}, ${bytes(s.documents.bytes)})`} />
            {withFiles && <Checkbox checked={keepLocation} onChange={setKeepLocation} label="Keep where photos were taken" />}
          </div>
        </Panel>
      </SettingsSection>

      <div className="set-buttons set-buttons--end">
        <Button variant="primary" icon={<Download size={18} />} onClick={() => void download()}>
          Download export
        </Button>
      </div>
    </>
  );
}
