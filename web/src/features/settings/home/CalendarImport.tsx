import { useDemo } from '../../demo';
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

/** "Import a calendar file (.ics)": a one-off copy of the events in an .ics file. */
export function CalendarImport() {
  const demo = useDemo();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file, file.name);
      return api.upload<{ imported: number; added?: number; updated?: number }>('/api/calendar/import', form);
    },
    onSuccess: ({ imported, added = imported }) => {
      qc.invalidateQueries({ queryKey: ['events'] });
      if (imported > 0 && added === 0) toast('Already imported. Nothing new.', 'info');
      else if (imported > added) toast(`Added ${plural(added, 'new event')}. The rest were already here.`, 'success');
      else if (imported > 0) toast(`Imported ${plural(imported, 'event')} into the family calendar`, 'success');
      else toast('No events found in that file', 'info');
    },
    onError: toastError,
    onSettled: () => setFileName(null),
  });

  const take = (file: File | undefined) => {
    if (demo || !file || upload.isPending) return;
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
          if (!demo) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <span className="hs-drop__icon" aria-hidden="true">
          <FileUp size={26} strokeWidth={1.75} />
        </span>
        <div className="hs-drop__text">
          <strong>{upload.isPending ? `Importing ${fileName ?? 'file'}…` : 'Choose an .ics file'}</strong>
          <span className="muted">{demo ? 'File imports are disabled in the demo.' : 'Or drop it here.'}</span>
        </div>
        <Button disabled={demo} icon={<FileUp size={18} />} onClick={() => inputRef.current?.click()} loading={upload.isPending}>
          Choose file
        </Button>
        <input
          ref={inputRef}
          className="sr-only"
          type="file"
          disabled={demo}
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
