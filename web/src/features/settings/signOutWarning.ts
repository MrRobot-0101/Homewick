/** What signing out of this device would lose, for the question asked first. */
import { useOutbox, waitingText } from '../../lib/outbox';
import { useWaitingUploadCount } from '../attachments/uploads';
import { useWaitingPhotoCount } from '../photos/uploads';

export function useSignOutWarning(): string | undefined {
  const { waiting } = useOutbox();
  const files = useWaitingUploadCount() + useWaitingPhotoCount();
  // Changes made offline and files still uploading belong to whoever made them: signing out lets them go.
  const lost = [
    ...(waiting ? [`${waitingText(waiting)} from this device.`] : []),
    ...(files ? [`${files} ${files === 1 ? 'file' : 'files'} still to be uploaded.`] : []),
  ];
  return lost.length ? `${lost.join(' ')} Signing out loses ${waiting + files === 1 ? 'it' : 'them'}.` : undefined;
}
