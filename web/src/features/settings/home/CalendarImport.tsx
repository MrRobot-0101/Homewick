import { useRef, useState, type DragEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { FileUp } from 'lucide-react';
import { api } from '../../../lib/api';
import { Button, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { plural } from './util';

const MAX_BYTES = 10 * 1024 * 1024;

const looksLikeIcs = (file: File): boolean => /\.(ics|ical|ifb|icalendar)$/i.test(file.name) || file.type === 'text/calendar';

/** What to say after an import. A server from before `changed` sends none. */
export function importMessage({ imported, added = imported, changed = 0 }: { imported: number; added?: number; changed?: number }): { text: string; kind: 'success' | 'info' } {
  if (imported === 0) return { text: 'No events found in that file', kind: 'info' };
  const updated = changed > 0 ? `${plural(changed, 'event')} updated` : null;
  if (added === 0) return updated ? { text: updated, kind: 'success' } : { text: 'Already imported. Nothing new.', kind: 'info' };
  if (imported === added) return { text: `Imported ${plural(imported, 'event')} into the family calendar`, kind: 'success' };
  return { text: `Added ${plural(added, 'new event')}. ${updated ? `${updated}.` : 'The rest were already here.'}`, kind: 'success' };
}

/** "Import a calendar file (.ics)": a one-off copy of the events in an .ics file. */
export function CalendarImport() {
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file, file.name);
      return api.upload<{ imported: number; added?: number; updated?: number; changed?: number }>('/api/calendar/import', form);
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['events'] });
      const { text, kind } = importMessage(result);
      toast(text, kind);
    },
    onError: toastError,
    onSettled: () => setFileName(null),
  });

  const take = (file: File | undefined) => {
    if (!file || upload.isPending) return;
    if (!looksLikeIcs(file)) {
      toast("That doesn't look like a calendar file — it should end in .ics", 'error');
      return;
    }
    if (file.size > MAX_BYTES) {
      toast('That file is too big to import (10 MB at most)', 'error');
      return;
    }
    setFileName(file.name);
    upload.mutate(file);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    take(e.dataTransfer.files?.[0]);
  };

  return (
    <SettingsSection title="Import a calendar file (.ics)" description="A one-off copy.">
      <div
        className={clsx('hs-drop', dragging && 'is-dragging')}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <span className="hs-drop__icon" aria-hidden="true">
          <FileUp size={26} strokeWidth={1.75} />
        </span>
        <div className="hs-drop__text">
          <strong>{upload.isPending ? `Importing ${fileName ?? 'file'}…` : 'Choose an .ics file'}</strong>
          <span className="muted">Or drop it here.</span>
        </div>
        <Button icon={<FileUp size={18} />} onClick={() => inputRef.current?.click()} loading={upload.isPending}>
          Choose file
        </Button>
        <input
          ref={inputRef}
          className="sr-only"
          type="file"
          accept=".ics,.ical,text/calendar"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
    </SettingsSection>
  );
}
