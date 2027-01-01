import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { DESKTOP_QUERY } from './format';
import { knownQuota } from './quota';
import { handOverPhoto } from './receipt-detect';

/** Pictures chosen together, waiting for the upload page. In memory only, like every receipt photo. */
let waiting: File[] = [];
export const takeUploads = (): File[] => {
  const w = waiting;
  waiting = [];
  return w;
};

/** How many pictures one upload may hold. Set in the admin portal; the server has the last word. */
export const MAX_UPLOAD = 4;
export const uploadMax = () => Math.max(1, knownQuota()?.uploadMax ?? MAX_UPLOAD);

/** Read chosen pictures: one goes straight to the camera page's reader, several are looked at together first. */
export function useUpload() {
  const navigate = useNavigate();
  return useCallback(
    (files: File[], replace = false) => {
      // A computer has no camera page, so everything is read from the upload page.
      if (files.length === 1 && !window.matchMedia(DESKTOP_QUERY).matches) {
        handOverPhoto(files[0]!);
        navigate('/scan', { replace });
      } else {
        waiting = files;
        navigate('/upload', { replace });
      }
    },
    [navigate],
  );
}
