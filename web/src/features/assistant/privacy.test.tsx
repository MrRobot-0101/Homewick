import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  it('is named where the notice says answers are made at home', () => {
    const at = (cloud: string | null, chat = true, dictation = true) => renderToStaticMarkup(<AiNotice chat={chat} cloud={cloud} child={false} dictation={dictation} />);
    expect(at(null)).toContain('Answered on your own network. Dictating uses your browser’s speech service.');
    expect(at(null, false)).toContain('speech service');
    expect(at(null, true, false)).not.toContain('speech service');
    expect(at('Claude')).not.toContain('speech service');
  });
});
