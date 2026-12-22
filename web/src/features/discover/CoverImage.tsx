import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { useSettings } from '../../lib/hooks';
import { safeUrl } from './format';

export type CoverTint = 'accent' | 'info' | 'success' | 'warning' | 'neutral';

/**
 * Fixed-aspect-ratio picture slot. Loads lazily and falls back to an emoji on a
 * tinted tile when there is no image, the URL is not http(s), or it fails to load.
 * These pictures come straight from outside websites, so none is asked for until the
 * household's settings say they may be shown.
 */
export function CoverImage({ src, emoji, tint = 'neutral', className, children }: { src: string | null | undefined; emoji: string; tint?: CoverTint; className?: string; children?: ReactNode }) {
  const settings = useSettings();
  const url = settings && !settings.hideOutsidePictures ? safeUrl(src) : null;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const showImage = url !== null && !failed;
  return (
    <div className={clsx('dsc-cover', `dsc-cover--${tint}`, !showImage && 'dsc-cover--fallback', className)}>
      {showImage ? (
        // `src` stays last: attributes are set in this order, and some browsers start the download as soon as they see it.
        <img alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} src={url} />
      ) : (
        <span className="dsc-cover__emoji" aria-hidden="true">
          {emoji}
        </span>
      )}
      {children}
    </div>
  );
}
