import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import { ArrowUp, Mic, Square } from 'lucide-react';
import { IconButton, toast } from '../../ui';

/* The Web Speech API is not in TypeScript's DOM lib; this is the slice we use. */
interface SpeechResultList {
  readonly length: number;
  [index: number]: { readonly isFinal: boolean; readonly 0: { readonly transcript: string } };
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: SpeechResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechCtor = new () => SpeechRecognitionLike;

function speechCtor(): SpeechCtor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const MAX_HEIGHT = 168;

export interface ComposerHandle {
  focus(): void;
}

/** True where this browser can turn speech into text. */
export const canDictate = (): boolean => typeof window !== 'undefined' && speechCtor() !== null;

interface ComposerProps {
  /** False where nothing typed may leave the home network: the browser's speech service is outside it. */
  dictation: boolean;
  busy: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}

/** Auto-growing message box: Enter sends, Shift+Enter makes a new line, with optional dictation. */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer({ dictation, busy, onSend, onStop }, ref) {
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const [supported] = useState(canDictate);

  useImperativeHandle(ref, () => ({ focus: () => area.current?.focus() }), []);

  // Grow with the text, up to a point; then scroll inside.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  }, [text]);

  const stopDictation = useCallback(() => {
    recognition.current?.stop();
  }, []);
  useEffect(() => () => recognition.current?.abort(), []);
  useEffect(() => {
    if (!dictation) recognition.current?.abort();
  }, [dictation]);

  const submit = () => {
    const message = text.trim();
    if (!message || busy) return;
    // What was heard has been sent: a late last result must not put it back in the box.
    const rec = recognition.current;
    if (rec) {
      rec.onresult = null;
      rec.abort();
    }
    onSend(message);
    setText('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    submit();
  };

  const toggleDictation = () => {
    if (listening) return stopDictation();
    const Ctor = speechCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    const before = text.trimEnd();
    rec.lang = navigator.language || 'en-GB';
    rec.continuous = false;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let heard = '';
      for (let i = 0; i < e.results.length; i += 1) heard += e.results[i]?.[0].transcript ?? '';
      setText(before ? `${before} ${heard.trimStart()}` : heard.trimStart());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Microphone access is blocked', 'error');
    };
    rec.onend = () => {
      setListening(false);
      recognition.current = null;
      area.current?.focus();
    };
    try {
      rec.start();
      recognition.current = rec;
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  return (
    <form
      className="ember-composer"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className={clsx('ember-composer__box', listening && 'is-listening')}>
        <textarea
          ref={area}
          className="ember-composer__input"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={listening ? 'Listening…' : 'Ask Ember anything'}
          aria-label="Message Ember"
          enterKeyHint="send"
          autoComplete="off"
          maxLength={4000}
        />
        {dictation && supported && (
          <IconButton label={listening ? 'Stop dictating' : 'Dictate a message'} className={clsx('ember-composer__mic', listening && 'is-on')} aria-pressed={listening} onClick={toggleDictation}>
            <Mic size={20} />
          </IconButton>
        )}
        {busy ? (
          <IconButton label="Stop" variant="solid" className="ember-composer__stop" onClick={onStop}>
            <Square size={16} fill="currentColor" />
          </IconButton>
        ) : (
          <IconButton label="Send" variant="accent" type="submit" className="ember-composer__send" disabled={!text.trim()}>
            <ArrowUp size={22} strokeWidth={2.5} />
          </IconButton>
        )}
      </div>
    </form>
  );
});
