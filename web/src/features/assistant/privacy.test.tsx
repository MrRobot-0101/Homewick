import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
/** The newest props drawn for each of the message box's buttons. */
const drawn = vi.hoisted(() => new Map<string, Record<string, any>>());
vi.mock('../../ui', async (original) => {
  const real = await original<typeof import('../../ui')>();
  const { createElement } = await import('react');
  return { ...real, IconButton: (p: Parameters<typeof real.IconButton>[0]) => (drawn.set(p.label, p), createElement(real.IconButton, p)) };
});

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Composer } from './Composer';
import { AiNotice } from './index';

afterEach(() => vi.unstubAllGlobals());

const composer = (dictation: boolean) => {
  vi.stubGlobal('window', { SpeechRecognition: class {} });
  return renderToStaticMarkup(<Composer dictation={dictation} busy={false} onSend={() => undefined} onStop={() => undefined} />);
};

describe('dictation', () => {
  it('has no microphone where messages must stay at home', () => {
    expect(composer(true)).toContain('Dictate a message');
    expect(composer(false)).not.toContain('Dictate a message');
  });
  it('does not put a sent message back in the box when the last words arrive late', async () => {
    let recogniser!: Speech;
    class Speech {
      onresult: ((e: unknown) => void) | null = null;
      onerror = null;
      onend = null;
      start() {
        recogniser = this;
      }
      stop() {}
      abort() {}
    }
    (page.window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = Speech;
    const sent: string[] = [];
    await act(async () => createRoot(page.container()).render(<Composer dictation busy={false} onSend={(t) => sent.push(t)} onStop={() => undefined} />));
    const box = () => page.propsOf<{ value: string }>('textarea').value;
    const hear = () => act(async () => recogniser.onresult?.({ results: [[{ transcript: 'buy milk' }]] }));
    await act(async () => drawn.get('Dictate a message')!.onClick());
    await hear();
    expect(box()).toBe('buy milk');
    await act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
    await hear();
    expect(sent).toEqual(['buy milk']);
    expect(box()).toBe('');
  });
  it('is named where the notice says answers are made at home', () => {
    const at = (cloud: string | null, chat = true, dictation = true) => renderToStaticMarkup(<AiNotice chat={chat} cloud={cloud} child={false} dictation={dictation} />);
    expect(at(null)).toContain('Answered on your own network. Dictating uses your browser’s speech service.');
    expect(at(null, false)).toContain('speech service');
    expect(at(null, true, false)).not.toContain('speech service');
    expect(at('Claude')).not.toContain('speech service');
  });
});
