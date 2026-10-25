import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { knownQuota } from '../lib/quota';
import { handOverPhoto } from '../lib/receipt-detect';
import type { Quota } from '../lib/types';
import { OutOfScansSheet } from './EarnScans';
import { Icon } from './Icon';

/**
 * Top of the home screen: pick a receipt photo from the phone and go straight
 * to reading and itemising it. With no scans left, offers the usual choices.
 */
export function PhotoScanButton() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [outOf, setOutOf] = useState<Quota | null>(null);

  return (
    <>
      <button
        type="button"
        className="photo-scan-btn"
        aria-label="Scan a receipt from your photos"
        title="Scan from photos"
        onClick={() => {
          const q = knownQuota();
          if (q?.remaining === 0) setOutOf(q);
          else input.current?.click();
        }}
      >
        <Icon name="gallery" size={22} />
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        className="z-sr"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          handOverPhoto(file);
          navigate('/scan');
        }}
      />
      <OutOfScansSheet open={!!outOf} onClose={() => setOutOf(null)} quota={outOf} />
    </>
  );
}
