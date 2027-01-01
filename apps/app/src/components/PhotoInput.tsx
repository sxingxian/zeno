import type { Ref } from 'react';

/** What a receipt picture may be. The bytes are checked again on the server. */
export const PHOTO_TYPES = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

/** The phone's own photo picker, opened by a button elsewhere. */
export function PhotoInput({
  ref,
  onPick,
  many = true,
}: {
  ref: Ref<HTMLInputElement>;
  onPick: (files: File[]) => void;
  many?: boolean;
}) {
  return (
    <input
      ref={ref}
      type="file"
      accept={PHOTO_TYPES}
      multiple={many}
      className="z-sr"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = '';
        if (files.length) onPick(files);
      }}
    />
  );
}
