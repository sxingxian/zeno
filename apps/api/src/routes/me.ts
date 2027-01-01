import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { sha256Hex } from '../lib/crypto';
import { ApiError, forbidden, parseJson } from '../lib/http';
import { burst } from '../lib/limits';
import { modeForUser } from '../lib/pricing';
import { AVATAR_BUCKET, AVATAR_MAX_BYTES, newAvatarPath, removeAvatars, signAvatars } from '../lib/avatars';
import { sniffImage } from '../ocr/workers-ai';
import { findByUsername, isReserved, normaliseUsername } from '../lib/usernames';
import { serviceClient, userClient } from '../lib/supabase';
import { effectiveTier, loadEntitlement } from '../lib/tier';
import { cancelForDeletion, stopRenewal } from './billing';

export function meRoutes() {
  const app = new Hono<AppEnv>();

  /** Everything the app needs at start-up. Guests get their tier and limits only. */
  app.get('/', requireUser({ allowGuest: true }), async (c) => {
    const user = c.get('user');
    const svc = serviceClient(c.env);
    const { data: limits } = await svc.from('scan_limits').select('platform, tier, max_scans, period');
    if (user.isAnonymous) {
      return c.json({ id: user.id, guest: true, tier: 'guest', limits: limits ?? [] });
    }
    await assertMfa(c.env, user);
    const [profile, entitlement, legal] = await Promise.all([
      userClient(c.env, user.token)
        .from('profiles')
        .select('display_name, friend_code, currency, theme, app_icon, report_opt_in, avatar_path, username')
        .eq('id', user.id)
        .maybeSingle(),
      loadEntitlement(c.env, user.id),
      svc.rpc('legal_pending', { p_user: user.id }),
    ]);
    const { avatar_path: avatarPath, ...profileRow } = (profile.data ?? {}) as Record<string, unknown>;
    const avatarUrl =
      typeof avatarPath === 'string'
        ? ((await signAvatars(c.env, [avatarPath])).get(avatarPath) ?? null)
        : null;
    return c.json({
      id: user.id,
      guest: false,
      email: user.email,
      aal: user.aal,
      tier: effectiveTier(entitlement),
      entitlement: entitlement
        ? {
            source: entitlement.source,
            status: entitlement.status,
            currentPeriodEnd: entitlement.current_period_end,
            stripeMode: entitlement.stripe_mode ?? null,
            lifetime: !!entitlement.lifetime,
          }
        : null,
      // Which Stripe mode this person's checkout uses (test only while staff rehearse, or if chosen for everyone).
      billingMode: await modeForUser(c.env, user.id),
      profile: profile.data ? { ...profileRow, avatar_url: avatarUrl } : null,
      limits: limits ?? [],
      // Terms or privacy changes this person hasn't seen, and whether they must accept the terms now.
      legal: legal.error ? null : legal.data,
    });
  });

  app.patch('/', requireUser(), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const body = await parseJson(
      c,
      z
        .object({
          displayName: z.string().trim().min(1).max(60),
          currency: z.string().regex(/^[A-Z]{3}$/),
          theme: z.enum(['system', 'light', 'dark']),
          appIcon: z.string().regex(/^[a-zA-Z]{2,20}$/),
          reportOptIn: z.boolean(),
          username: z.string().max(40),
        })
        .partial(),
    );
    const patch: Record<string, unknown> = {};
    if (body.displayName !== undefined) patch.display_name = body.displayName;
    if (body.currency !== undefined) patch.currency = body.currency;
    if (body.theme !== undefined) patch.theme = body.theme;
    if (body.appIcon !== undefined) patch.app_icon = body.appIcon;
    if (body.reportOptIn !== undefined) patch.report_opt_in = body.reportOptIn;
    if (Object.keys(patch).length) {
      const { error } = await userClient(c.env, user.token).from('profiles').update(patch).eq('id', user.id);
      if (error) throw new ApiError(500, 'database_error');
    }
    if (body.username !== undefined) {
      // Not in the users' column grant: checked and written here.
      const username = normaliseUsername(body.username);
      if (!username) throw new ApiError(400, 'username_invalid');
      if (isReserved(username)) throw new ApiError(409, 'username_taken');
      const { error } = await serviceClient(c.env).from('profiles').update({ username }).eq('id', user.id);
      if (error) {
        if (error.code === '23505') throw new ApiError(409, 'username_taken');
        throw new ApiError(500, 'database_error');
      }
    }
    return c.json({ ok: true });
  });

  /** Is this username free? (while choosing your own) */
  app.get('/username/:u', requireUser(), burst('API_BURST'), async (c) => {
    const user = c.get('user');
    const username = normaliseUsername(c.req.param('u'));
    if (!username) return c.json({ available: false, reason: 'invalid' });
    if (isReserved(username)) return c.json({ available: false, reason: 'taken' });
    const found = await findByUsername(c.env, username);
    return c.json({
      available: !found || found.id === user.id,
      reason: found && found.id !== user.id ? 'taken' : null,
    });
  });

  /** PDPA access request, self-service: a JSON copy of everything Zeno holds about you. */
  app.get('/export', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const db = userClient(c.env, user.token);
    const [profile, entitlement, bills, items, participants, friends, reports, legal, links, kinds] =
      await Promise.all([
        db.from('profiles').select('*').eq('id', user.id).maybeSingle(),
        db
          .from('entitlements')
          .select('tier, source, status, current_period_end')
          .eq('user_id', user.id)
          .maybeSingle(),
        db.from('bills').select('*'),
        db.from('bill_items').select('*'),
        db.from('bill_participants').select('id, bill_id, display_name, invite_status, share_cents, paid_at'),
        db.from('friendships').select('*'),
        db.from('report_jobs').select('*'),
        db.from('legal_acknowledgements').select('version_id, action, platform, created_at'),
        // Claim links aren't readable by clients; these are the ones this person made.
        serviceClient(c.env)
          .from('bill_links')
          .select(
            'id, bill_id, state, receipt, expires_at, created_at, bill_link_people (name, done_at, said_paid_at)',
          )
          .eq('owner_id', user.id),
        serviceClient(c.env)
          .from('item_kinds')
          .select('bill_id, name, kind, updated_at')
          .eq('user_id', user.id),
      ]);
    c.header('Content-Disposition', 'attachment; filename="zeno-export.json"');
    c.header('Cache-Control', 'no-store');
    return c.json({
      exportedAt: new Date().toISOString(),
      account: { id: user.id, email: user.email },
      profile: profile.data,
      entitlement: entitlement.data,
      bills: bills.data,
      billItems: items.data,
      billParticipants: participants.data,
      friendships: friends.data,
      reports: reports.data,
      termsAndPrivacy: legal.data,
      claimLinks: links.data,
      itemsMovedInSpending: kinds.data,
      note: 'Receipt images are never stored by Zeno, so none are included.',
    });
  });

  /**
   * Profile picture. The app crops and re-encodes it (square, small JPEG or
   * WebP, no metadata) before upload; here it is checked by its bytes, stored
   * privately under a fresh name, and the old one removed.
   */
  app.put('/avatar', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length > AVATAR_MAX_BYTES) throw new ApiError(413, 'too_large');
    const mime = sniffImage(bytes);
    if (mime !== 'image/jpeg' && mime !== 'image/webp') throw new ApiError(415, 'unsupported_image');
    const svc = serviceClient(c.env);
    const path = newAvatarPath(user.id, mime === 'image/webp' ? 'webp' : 'jpg');
    const { error: upErr } = await svc.storage.from(AVATAR_BUCKET).upload(path, bytes, {
      contentType: mime,
      cacheControl: '86400',
      upsert: false,
    });
    if (upErr) {
      console.error('avatar upload failed', upErr.message);
      throw new ApiError(502, 'avatar_upload_failed');
    }
    const { error } = await svc.from('profiles').update({ avatar_path: path }).eq('id', user.id);
    if (error) {
      await svc.storage.from(AVATAR_BUCKET).remove([path]);
      throw new ApiError(500, 'database_error');
    }
    c.executionCtx.waitUntil(removeAvatars(c.env, user.id, path).catch(() => undefined));
    const url = (await signAvatars(c.env, [path])).get(path) ?? null;
    return c.json({ avatarUrl: url });
  });

  app.delete('/avatar', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const svc = serviceClient(c.env);
    const { error } = await svc.from('profiles').update({ avatar_path: null }).eq('id', user.id);
    if (error) throw new ApiError(500, 'database_error');
    await removeAvatars(c.env, user.id).catch(() => undefined);
    return c.body(null, 204);
  });

  /**
   * Delete account and all data (PDPA). Requires AAL2 when an authenticator is
   * set up, and a fresh confirmation string. Bills you were added to stay with
   * their owners, with you shown by name only.
   */
  app.delete('/', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { confirm } = await parseJson(c, z.object({ confirm: z.literal('DELETE') }));
    if (confirm !== 'DELETE') throw forbidden();
    const svc = serviceClient(c.env);
    // Any Plus subscription ends now; deletion stops if Stripe can't confirm it.
    const subscription = await cancelForDeletion(c.env, user.id);
    await svc.from('audit_log').insert({
      actor_id: user.id,
      actor_role: 'user',
      action: 'account.delete',
      target_type: 'user',
      reason: subscription === 'cancelled' ? 'Plus subscription cancelled with the account' : null,
      target_id: await sha256Hex(user.id),
      ip_hash: c.get('ipHash'),
    });
    await removeAvatars(c.env, user.id).catch((e) =>
      console.error('avatar cleanup failed', (e as Error).message),
    );
    const { error } = await svc.auth.admin.deleteUser(user.id);
    if (error) throw new ApiError(500, 'delete_failed');
    return c.body(null, 204);
  });

  /** Redeem a promo code. */
  app.post('/promo', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { code } = await parseJson(c, z.object({ code: z.string().trim().min(4).max(40) }));
    const { data, error } = await serviceClient(c.env).rpc('redeem_promo', {
      p_user: user.id,
      p_code_hash: await sha256Hex(code.toUpperCase()),
    });
    if (error) throw new ApiError(500, 'database_error');
    const out = data as { ok: boolean; reason?: string; kind?: string };
    if (!out.ok)
      throw new ApiError(
        400,
        out.reason === 'already_used'
          ? 'promo_already_used'
          : out.reason === 'already_lifetime'
            ? 'already_lifetime'
            : 'promo_invalid',
      );
    // A lifetime code replaces any subscription: stop it renewing.
    if (out.kind === 'lifetime') await stopRenewal(c.env, user.id);
    return c.json(out);
  });

  /** PDPA requests that need a human (correction, withdrawal of consent, questions). */
  app.post('/pdpa', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const body = await parseJson(
      c,
      z.object({
        kind: z.enum(['access', 'correction', 'deletion', 'withdrawal']),
        notes: z.string().trim().max(2000).optional(),
      }),
    );
    const { error } = await serviceClient(c.env)
      .from('pdpa_requests')
      .insert({ user_id: user.id, contact_email: user.email, kind: body.kind, notes: body.notes ?? null });
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ ok: true }, 201);
  });

  return app;
}
