import type {
  ArithmeticResult,
  Credit,
  ParsedReceipt,
  Platform,
  ReceiptPart,
  Translation,
  Treat,
} from '@zeno/core';
import type { LegalPending } from './legal';

export type Tier = 'guest' | 'free' | 'paid';

export interface ScanLimitRow {
  platform: Platform;
  tier: Tier;
  max_scans: number | null;
  period: 'day' | 'week' | 'month';
}

export interface Me {
  id: string;
  guest: boolean;
  email?: string | null;
  aal?: 'aal1' | 'aal2';
  tier: Tier;
  entitlement?: {
    source: string | null;
    status: string;
    currentPeriodEnd: string | null;
    stripeMode?: 'live' | 'test' | null;
    /** Lifetime Plus: never renews or ends. */
    lifetime?: boolean;
  } | null;
  /** Stripe mode this person's checkout uses. */
  billingMode?: 'live' | 'test';
  profile?: {
    display_name: string | null;
    friend_code: string;
    currency: string;
    theme: 'system' | 'light' | 'dark';
    app_icon: string;
    report_opt_in: boolean;
    /** Lower-case; chosen once after the first sign-in. */
    username?: string | null;
    /** Short-lived signed link to the profile picture, if one is set. */
    avatar_url?: string | null;
  } | null;
  limits: ScanLimitRow[];
  /** Terms or privacy changes not yet seen, and terms that must be accepted now. */
  legal?: LegalPending | null;
}

export interface Quota {
  used: number;
  max: number | null;
  remaining: number | null;
  period: 'day' | 'week' | 'month';
  resetsOn: string;
  /** Extra scans from watching ads this period (included in `max`). */
  bonus?: number;
  /** How many pictures one upload may hold (admin setting). */
  uploadMax?: number;
}

export interface ScanResponse {
  receipt: ParsedReceipt;
  check: ArithmeticResult;
  quota: Quota;
  tier: Tier;
  part?: undefined;
}
/** The receipt runs past the photo: what this one shows, and how many more the scan can take. */
export interface PartResponse {
  part: ReceiptPart;
  scanId: string | null;
  photosLeft: number;
  quota: Quota;
  tier: Tier;
  receipt?: undefined;
}

export interface Person {
  /** Saved participant id (editing a saved bill). */
  participantId?: string;
  name: string;
  colourIndex: number;
  isOwner: boolean;
  paid: boolean;
  /** Zeno friend's user id, to request linking after saving. */
  friendId?: string;
  /** Zeno username to send a request to after saving. */
  username?: string;
  /** Email to invite after saving. */
  email?: string;
  /** Profile picture (Zeno friends and linked accounts). Display only, never saved. */
  avatarUrl?: string | null;
  /** Already linked to (or invited as) a Zeno account on the saved bill. */
  linked?: boolean;
}

export interface MyBill {
  bill_id: string;
  merchant: string | null;
  receipt_date: string | null;
  created_at: string;
  currency: string;
  total_cents: number;
  status: 'open' | 'settled';
  owner_id: string;
  is_owner: boolean;
  my_participant_id: string | null;
  my_invite_status: 'none' | 'pending' | 'accepted' | 'declined' | 'left' | null;
  my_share_cents: number | null;
  my_paid_at: string | null;
  people: number;
  category?: string | null;
  /** People (other than whoever paid) who haven't settled yet. */
  to_settle?: number;
  /** Who added you (their name on the bill). */
  owner_name?: string | null;
  /** The sender's username (bills shared with you). */
  owner_username?: string | null;
  /** Settled in another currency: the converted total and your converted share. */
  fx_currency?: string | null;
  fx_total_cents?: number | null;
  my_fx_share_cents?: number | null;
}

export interface BillDetail {
  bill: {
    id: string;
    owner_id: string;
    merchant: string | null;
    receipt_date: string | null;
    receipt_time: string | null;
    currency: string;
    subtotal_cents: number | null;
    total_cents: number;
    adjustments: {
      kind: string;
      label: string;
      ratePercent?: number | null;
      amountCents: number;
      counted?: boolean;
      inPrices?: boolean;
      afterCharges?: boolean;
      credit?: Credit | null;
    }[];
    /** Someone's treat (absent on bills saved before treats). */
    treat?: Treat | null;
    /** Set while the names are translations (absent on bills saved before them). */
    translation?: Translation | null;
    category: string | null;
    split_mode: 'items' | 'even';
    status: 'open' | 'settled';
    payer_participant_id: string | null;
    created_at: string;
    fx_currency?: string | null;
    fx_rate?: number | string | null;
    fx_date?: string | null;
    fx_source?: 'reference' | 'market' | 'manual' | null;
    fx_total_cents?: number | null;
  };
  isOwner: boolean;
  items: {
    id: string;
    position: number;
    name: string;
    /** The name on the receipt, when `name` is a translation of it. */
    printed_name?: string | null;
    qty: number;
    total_cents: number;
    unit_price_cents: number | null;
    /** Promo taken off this item; absent on bills saved before item promos. */
    discount_cents?: number | null;
  }[];
  participants: {
    id: string;
    position: number;
    display_name: string;
    colour_index: number;
    invite_status: 'none' | 'pending' | 'accepted' | 'declined' | 'left';
    share_cents: number;
    items_cents: number;
    adjustments_cents: number;
    paid_at: string | null;
    fx_share_cents?: number | null;
    isMe: boolean;
    isLinked: boolean;
    /** Profile picture of the Zeno account on this line, if any. */
    avatarUrl?: string | null;
  }[];
  allocations: {
    bill_item_id: string;
    participant_id: string;
    /** A fixed part of the item; absent or null = shares the rest equally. */
    portion_num?: number | null;
    portion_den?: number | null;
  }[];
  /** The claim link this bill came from (owner only). */
  link?: {
    id: string;
    state: 'open' | 'locked';
    expiresAt: string;
    /** Lines of people who said they've paid; the payer ticks them off. */
    saidPaid: string[];
  } | null;
}

/** A Zeno friend (someone who accepted a bill from you, or whose bill you accepted). */
export interface Friend {
  id: string;
  name: string;
  username?: string | null;
  avatarUrl?: string | null;
}
