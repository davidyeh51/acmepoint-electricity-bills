import { createClient } from 'npm:@supabase/supabase-js@2.57.4';

// =============================================================================
// ACMEPOINT Energy Services (6692) — Electricity Bills Portal Backend
// Edge Function: bill-account-admin (v4 — Google OAuth SSO + Role Governance)
// Rules:
//   - Designated Admin Emails (davidyeh51@gmail.com, davidyeh@acmepointes.com) -> 'admin'
//   - All other Google accounts -> auto-provisioned as 'user' (active = true)
//   - Admin can view users, adjust roles/active status, update portal config & view audit logs
// =============================================================================

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const service = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const DEFAULT_ORIGIN = 'https://davidyeh51.github.io';
const STATIC_ALLOWED_ORIGINS = new Set([
  DEFAULT_ORIGIN,
  'http://127.0.0.1:4180',
  'http://localhost:4180',
  'http://127.0.0.1:8080',
  'http://localhost:8080',
  'http://127.0.0.1:8501',
  'http://localhost:8501',
  'http://127.0.0.1:8765',
  'http://localhost:8765',
]);

const ADMIN_EMAILS = new Set([
  'davidyeh51@gmail.com',
  'davidyeh@acmepointes.com',
]);

function resolveAllowedOrigin(requestOrigin: string | null): string {
  if (!requestOrigin) return DEFAULT_ORIGIN;
  if (STATIC_ALLOWED_ORIGINS.has(requestOrigin)) return requestOrigin;
  try {
    const parsed = new URL(requestOrigin);
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
      return requestOrigin;
    }
  } catch {}
  return DEFAULT_ORIGIN;
}

async function getConfigMap(): Promise<Record<string, unknown>> {
  const { data, error } = await service.from('bill_portal_config').select('key,value');
  if (error) throw error;
  const out: Record<string, unknown> = {};
  for (const row of data || []) out[row.key] = row.value;
  return out;
}

async function writeAudit(
  actor: string,
  action: string,
  target: string | null,
  detail: Record<string, unknown> = {},
) {
  try {
    await service.from('bill_audit_logs').insert({
      actor_email: actor,
      action,
      target,
      detail,
    });
  } catch (e) {
    console.warn('Bill audit log write skipped:', e);
  }
}

async function listAllAuthUsers() {
  const out: Array<{ id: string; email?: string; last_sign_in_at?: string | null; user_metadata?: Record<string, unknown> }> = [];
  for (let page = 1; ; page++) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    out.push(...(data.users || []));
    if ((data.users || []).length < 1000) return out;
  }
}

Deno.serve(async (req) => {
  const requestOrigin = req.headers.get('origin');
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': resolveAllowedOrigin(requestOrigin),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });

  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

  try {
    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) {
      return reply({ error: '請先使用 Google 帳號登入系統。' }, 401);
    }

    const { data: userRes, error: authErr } = await service.auth.getUser(jwt);
    if (authErr || !userRes?.user) {
      return reply({ error: 'Google 登入憑證已過期或無效，請重新登入。' }, 401);
    }

    const authUser = userRes.user;
    const email = String(authUser.email || '').trim().toLowerCase();
    const isFixedAdmin = ADMIN_EMAILS.has(email);
    const fullName = String(authUser.user_metadata?.full_name || authUser.user_metadata?.name || email.split('@')[0] || 'Google 使用者');
    const avatarUrl = String(authUser.user_metadata?.avatar_url || authUser.user_metadata?.picture || '');

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '');

    // ── Ensure current Google user is provisioned in public.bill_app_users ──
    const { data: existingProfile, error: profErr } = await service
      .from('bill_app_users')
      .select('user_id,username,email,role,active,created_at')
      .eq('user_id', authUser.id)
      .maybeSingle();
    if (profErr) throw profErr;

    let profile = existingProfile;
    if (!profile) {
      const assignedRole = isFixedAdmin ? 'admin' : 'user';
      const { data: inserted, error: insErr } = await service
        .from('bill_app_users')
        .insert({
          user_id: authUser.id,
          username: email || authUser.id,
          email,
          role: assignedRole,
          active: true,
        })
        .select('user_id,username,email,role,active,created_at')
        .single();
      if (insErr) throw insErr;
      profile = inserted;
      await writeAudit(email, 'google_user_provisioned', email, { role: assignedRole });
    } else if (isFixedAdmin && (profile.role !== 'admin' || !profile.active)) {
      const { data: promoted, error: promErr } = await service
        .from('bill_app_users')
        .update({ role: 'admin', active: true, email })
        .eq('user_id', authUser.id)
        .select('user_id,username,email,role,active,created_at')
        .single();
      if (promErr) throw promErr;
      profile = promoted;
    }

    if (!profile.active) {
      return reply({ error: '此 Google 帳號已被系統管理者停用，請聯繫管理者開通權限。' }, 403);
    }

    const isAdmin = profile.role === 'admin' || isFixedAdmin;
    const permissions = {
      role: isAdmin ? 'admin' : 'user',
      is_owner: isFixedAdmin,
      is_admin: isAdmin,
      can_export: true,
      can_edit: true,
    };

    // ── 1. Sync Google Session & Return Profile + Portal Config ──
    if (action === 'sync_google_session') {
      const cfg = await getConfigMap();
      if (body.log_login) {
        await writeAudit(email, 'google_login', email, { role: permissions.role });
      }
      return reply({
        ok: true,
        profile: {
          ...profile,
          display_name: fullName,
          avatar_url: avatarUrl,
        },
        permissions,
        config: {
          portal_notice: String(cfg.portal_notice || ''),
          drive_folder_url: String(cfg.drive_folder_url || ''),
        },
      });
    }

    // ── 2. Log Export Event ──
    if (action === 'log_export') {
      await writeAudit(email, 'data_exported', String(body.target || 'excel').slice(0, 120), {
        rows: Number(body.rows || 0),
        role: permissions.role,
      });
      return reply({ ok: true });
    }

    // ── Admin-Only Actions Below ──
    if (!isAdmin) {
      return reply({ error: '此功能僅限系統管理者使用。' }, 403);
    }

    // ── 3. Admin Overview (Users, Portal Config, Audit Logs) ──
    if (action === 'admin_overview') {
      const [usersRes, logsRes, cfg, authUsers] = await Promise.all([
        service
          .from('bill_app_users')
          .select('user_id,username,email,role,active,created_at')
          .order('created_at', { ascending: false }),
        service
          .from('bill_audit_logs')
          .select('id,actor_email,action,target,detail,created_at')
          .order('created_at', { ascending: false })
          .limit(80),
        getConfigMap(),
        listAllAuthUsers(),
      ]);

      if (usersRes.error) throw usersRes.error;
      if (logsRes.error) throw logsRes.error;

      const byId = new Map(authUsers.map((u) => [u.id, u]));
      const users = (usersRes.data || [])
        .filter((u: any) => !String(u.email || '').endsWith('.internal'))
        .map((u: any) => {
          const au = byId.get(u.user_id);
          const uEmail = String(u.email || au?.email || u.username || '').toLowerCase();
          return {
            ...u,
            email: uEmail,
            display_name: String(au?.user_metadata?.full_name || au?.user_metadata?.name || u.username || ''),
            last_sign_in_at: au?.last_sign_in_at || null,
            is_fixed_admin: ADMIN_EMAILS.has(uEmail),
            is_self: u.user_id === authUser.id,
          };
        });

      return reply({
        ok: true,
        users,
        config: {
          portal_notice: String(cfg.portal_notice || ''),
          drive_folder_url: String(cfg.drive_folder_url || ''),
        },
        audit_logs: logsRes.data || [],
      });
    }

    // ── 4. Update User Role / Active Status ──
    if (action === 'update_user') {
      const targetUserId = String(body.user_id || '').trim();
      if (!targetUserId) return reply({ error: '缺少使用者 ID。' }, 400);

      const { data: target, error: findErr } = await service
        .from('bill_app_users')
        .select('user_id,email,username,role,active')
        .eq('user_id', targetUserId)
        .maybeSingle();
      if (findErr) throw findErr;
      if (!target) return reply({ error: '找不到指定的使用者。' }, 404);

      const targetEmail = String(target.email || '').toLowerCase();
      if (ADMIN_EMAILS.has(targetEmail)) {
        return reply({ error: '系統最高管理者帳號不可降權或停用。' }, 400);
      }
      if (target.user_id === authUser.id) {
        return reply({ error: '不可修改目前登入中自己的權限或狀態。' }, 400);
      }

      const patch: Record<string, unknown> = {};
      if (body.role === 'admin' || body.role === 'user') patch.role = body.role;
      if (typeof body.active === 'boolean') patch.active = body.active;
      if (!Object.keys(patch).length) return reply({ error: '未指定變更項目。' }, 400);

      const { data: updated, error: updErr } = await service
        .from('bill_app_users')
        .update(patch)
        .eq('user_id', targetUserId)
        .select('user_id,username,email,role,active,created_at')
        .single();
      if (updErr) throw updErr;

      await writeAudit(email, 'user_updated', targetEmail || targetUserId, patch);
      return reply({ ok: true, user: updated });
    }

    // ── 5. Update Portal Configuration (Drive URL & Notice) ──
    if (action === 'update_portal_config') {
      const driveUrl = String(body.drive_folder_url || '').trim();
      const notice = String(body.portal_notice || '').trim().slice(0, 300);

      if (driveUrl && !/^https:\/\/[a-zA-Z0-9.-]+/.test(driveUrl)) {
        return reply({ error: '雲端資料夾網址必須為 https:// 開頭之安全網址。' }, 400);
      }

      const nowIso = new Date().toISOString();
      const rows = [
        { key: 'drive_folder_url', value: driveUrl, updated_by: email, updated_at: nowIso },
        { key: 'portal_notice', value: notice, updated_by: email, updated_at: nowIso },
      ];
      const { error } = await service.from('bill_portal_config').upsert(rows, { onConflict: 'key' });
      if (error) throw error;

      await writeAudit(email, 'portal_config_updated', 'bill_portal_config', {
        has_drive_url: Boolean(driveUrl),
        notice_length: notice.length,
      });

      return reply({
        ok: true,
        config: { drive_folder_url: driveUrl, portal_notice: notice },
      });
    }

    return reply({ error: '不支援的操作指令。' }, 400);
  } catch (error) {
    console.error('Bill Auth Error:', error);
    return reply({ error: '系統驗證服務異常，請稍後再試。' }, 500);
  }
});
