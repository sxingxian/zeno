/**
 * Google rewarded ads on the web (Google Publisher Tag, Ad Manager).
 * https://developers.google.com/publisher-tag/samples/display-rewarded-ad
 *
 * The person chooses to watch; Google shows the ad full screen and says when
 * it has been watched long enough ("granted"). Only then does the app ask the
 * API for the scans. GPT loads only when someone taps "Watch", and only while
 * the rewarded switch is on (the app's Worker then allows Google's scripts).
 */

type Slot = object;
interface RewardedReadyEvent {
  slot: Slot;
  makeRewardedVisible(): void;
}
interface SlotEvent {
  slot: Slot;
  isEmpty?: boolean;
}
interface PubAds {
  addEventListener(type: string, fn: (e: never) => void): void;
  removeEventListener?(type: string, fn: (e: never) => void): void;
  setPrivacySettings(s: Record<string, boolean>): void;
}
interface GoogleTag {
  cmd: (() => void)[] | { push(fn: () => void): void };
  enums: { OutOfPageFormat: { REWARDED: number } };
  defineOutOfPageSlot(path: string, format: number): (Slot & { addService(s: PubAds): Slot }) | null;
  pubads(): PubAds;
  enableServices(): void;
  display(slot: Slot): void;
  destroySlots(slots: Slot[]): boolean;
}
declare global {
  interface Window {
    googletag?: GoogleTag;
  }
}

const SRC = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js';
let loading: Promise<GoogleTag> | null = null;

function loadGpt(): Promise<GoogleTag> {
  if (loading) return loading;
  loading = new Promise<GoogleTag>((resolve, reject) => {
    window.googletag = window.googletag ?? ({ cmd: [] } as unknown as GoogleTag);
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onload = () => (window.googletag ? resolve(window.googletag) : reject(new Error('gpt_missing')));
    s.onerror = () => {
      loading = null;
      reject(new Error('gpt_blocked'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export type RewardedOutcome = 'granted' | 'closed' | 'unavailable';

/**
 * Show one rewarded ad. Resolves once it's over:
 * - 'granted': watched long enough (the app then claims the scans);
 * - 'closed': closed before that;
 * - 'unavailable': no ad to show, blocked, or this browser can't show one.
 */
export async function showRewardedAd(adUnit: string, personalised: boolean): Promise<RewardedOutcome> {
  let gt: GoogleTag;
  try {
    gt = await loadGpt();
  } catch {
    return 'unavailable';
  }
  return new Promise<RewardedOutcome>((resolve) => {
    let granted = false;
    let done = false;
    let slot: (Slot & { addService(s: PubAds): Slot }) | null = null;
    const finish = (o: RewardedOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(noFill);
      try {
        if (slot) gt.destroySlots([slot]);
      } catch {
        /* ignore */
      }
      resolve(o);
    };
    // No ad within 15 seconds: give up rather than leave the person waiting.
    const noFill = setTimeout(() => finish('unavailable'), 15_000);

    gt.cmd.push(() => {
      slot = gt.defineOutOfPageSlot(adUnit, gt.enums.OutOfPageFormat.REWARDED);
      // Not supported here (for example a page that isn't mobile-friendly, or a desktop browser).
      if (!slot) return finish('unavailable');
      const pub = gt.pubads();
      slot.addService(pub);
      pub.setPrivacySettings({ nonPersonalizedAds: !personalised });
      pub.addEventListener('rewardedSlotReady', ((e: RewardedReadyEvent) => {
        if (e.slot !== slot) return;
        clearTimeout(noFill);
        e.makeRewardedVisible();
      }) as (e: never) => void);
      pub.addEventListener('rewardedSlotGranted', ((e: SlotEvent) => {
        if (e.slot === slot) granted = true;
      }) as (e: never) => void);
      pub.addEventListener('rewardedSlotClosed', ((e: SlotEvent) => {
        if (e.slot === slot) finish(granted ? 'granted' : 'closed');
      }) as (e: never) => void);
      pub.addEventListener('slotRenderEnded', ((e: SlotEvent) => {
        if (e.slot === slot && e.isEmpty) finish('unavailable');
      }) as (e: never) => void);
      gt.enableServices();
      gt.display(slot);
    });
  });
}
