import { Card, Page, SectionTitle } from '../../ui';
import { AttachmentCount, Attachments } from './Attachments';

const RECORDS = [
  { id: 'demo-1', name: 'Boiler' },
  { id: 'demo-2', name: 'Washing machine' },
  { id: 'demo-3', name: 'Lawnmower (nothing attached)' },
];

/** Development-only page (/dev/attachments) for trying the attachments component. Not linked from anywhere. */
export default function AttachmentsDemo() {
  return (
    <Page title="Attachments demo" subtitle="Every way the files component can be used. Development builds only.">
      <Card>
        <Attachments ownerType="demo.thing" ownerId="demo-1" labels={['Receipt', 'Warranty', 'Manual']} />
      </Card>

      <SectionTitle>Compact, inside a card</SectionTitle>
      <Card>
        <Attachments ownerType="demo.thing" ownerId="demo-2" title="Paperwork" labels={['Receipt', 'Warranty']} compact />
      </Card>
      <Card>
        <Attachments ownerType="demo.thing" ownerId="demo-3" compact emptyHint="Add the receipt so it is easy to find later." />
      </Card>

      <SectionTitle>Counts in a list</SectionTitle>
      <Card>
        <ul style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {RECORDS.map((r) => (
            <li key={r.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)', minHeight: 'var(--tap)' }}>
              <span>{r.name}</span>
              <AttachmentCount ownerType="demo.thing" ownerId={r.id} />
            </li>
          ))}
        </ul>
      </Card>

      <SectionTitle>Read-only</SectionTitle>
      <Card>
        <Attachments ownerType="demo.thing" ownerId="demo-1" title="Boiler paperwork" readOnly />
      </Card>
      <Card>
        <Attachments ownerType="demo.thing" ownerId="demo-2" compact readOnly />
      </Card>

      <SectionTitle>Not saved yet</SectionTitle>
      <Card>
        <Attachments ownerType="demo.thing" ownerId={null} />
      </Card>

      <SectionTitle>PDFs only, with its own empty hint</SectionTitle>
      <Card>
        <Attachments ownerType="demo.policy" ownerId="demo-1" title="Policy documents" accept="application/pdf,.pdf" emptyHint="Keep the policy schedule here." />
      </Card>

      <SectionTitle>Grown-ups only (house.item)</SectionTitle>
      <Card>
        <Attachments ownerType="house.item" ownerId="demo-1" labels={['Receipt']} />
      </Card>
    </Page>
  );
}
