import { expect, it } from 'vitest';
import { importMessage } from './CalendarImport';

it('says what a second import of a calendar file did', () => {
  expect(importMessage({ imported: 6, added: 0 }).text).toBe('Already imported. Nothing new.');
  expect(importMessage({ imported: 6, added: 0, changed: 2 }).text).toBe('2 events updated');
  expect(importMessage({ imported: 6, added: 1, changed: 1 }).text).toBe('Added 1 new event. 1 event updated.');
  expect(importMessage({ imported: 6, added: 1 }).text).toBe('Added 1 new event. The rest were already here.');
  expect(importMessage({ imported: 6, added: 6 }).text).toBe('Imported 6 events into the family calendar');
  expect(importMessage({ imported: 0, added: 0 }).text).toBe('No events found in that file');
});
