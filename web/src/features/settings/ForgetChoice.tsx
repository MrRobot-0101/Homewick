import { useState } from 'react';
import { Checkbox } from '../../ui';

/**
 * "Forget this device too", inside a sign-out confirmation: the device stops being trusted, for a phone that is lost,
 * sold or handed on. `choice.forget` starts the box and holds the answer once the dialog is confirmed.
 */
export function ForgetChoice({ choice, label = 'Forget this device too', hint = 'For a phone that is lost, sold or handed on. It will need approving again. If you don’t tick this, it stays trusted and a child with no PIN can still sign in on it.' }: { choice: { forget: boolean }; label?: string; hint?: string }) {
  const [on, setOn] = useState(choice.forget);
  return (
    <span style={{ display: 'block' }}>
      <Checkbox
        checked={on}
        onChange={(v) => {
          choice.forget = v;
          setOn(v);
        }}
        label={label}
      />
      <span style={{ display: 'block' }}>{hint}</span>
    </span>
  );
}
