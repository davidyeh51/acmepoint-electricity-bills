/**
 * ACMEPOINT Energy Services (6692) — 太陽能電費單與 SPV 財模決策平台
 * Google 帳號單一登入（Google Identity Services + Supabase signInWithIdToken）
 * 管理者：davidyeh51@gmail.com / davidyeh@acmepointes.com；其餘 Google 帳號自動為「使用者」
 */
(function (root) {
  'use strict';

  const GOOGLE_CLIENT_ID = '383996846126-nnif0oek12u5iat0j61tst9hfsulv2t4.apps.googleusercontent.com';
  const ROLE_LABELS = {
    admin: 'ADMIN 管理者',
    user: 'USER 使用者',
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  const twFull = (v) => {
    if (!v) return '—';
    try {
      return new Date(v).toLocaleString('zh-TW', {
        timeZone: 'Asia/Taipei',
        hour12: false,
      });
    } catch {
      return String(v);
    }
  };

  const BillAuth = {
    profile: null,
    user: null,
    session: null,
    permissions: {
      role: 'user',
      is_owner: false,
      is_admin: false,
      can_export: true,
      can_edit: true,
    },
    portalConfig: {},
    adminLoaded: false,
    _syncing: false,
    _listenerBound: false,
    _gisInitialized: false,

    isGuest() {
      return !this.user || !this.profile || !this.profile.active;
    },

    isAdmin() {
      return Boolean(this.permissions && this.permissions.is_admin);
    },

    getDisplayName() {
      if (this.isGuest()) return '未登入';
      return `${this.profile.email || this.profile.display_name || 'Google 使用者'} · ${ROLE_LABELS[this.permissions.role] || this.permissions.role}`;
    },

    requireUser() {
      if (this.isGuest()) {
        this.showGateScreen('請先使用 Google 帳號登入系統。');
        throw new Error('請先使用 Google 帳號登入系統。');
      }
    },

    async apiCall(body) {
      const cfg = SupabaseBillService.getStoredConfig();
      const client = SupabaseBillService.getClient() || SupabaseBillService.init();
      const { data: sessData } = client ? await client.auth.getSession() : { data: null };
      const jwt = sessData?.session?.access_token || this.session?.access_token || '';
      if (!jwt) throw new Error('請先使用 Google 帳號登入系統。');

      const resp = await fetch(`${cfg.url}/functions/v1/bill-account-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.anonKey,
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify(body),
      });
      const data = await resp.json().catch(() => ({ error: '伺服器回應格式錯誤' }));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      return data;
    },

    initGoogleIdentityButton(attempt = 0) {
      const container = document.getElementById('googleSignInBtnContainer');
      const fallbackBtn = document.getElementById('googleLoginBtn');
      if (!container) return;

      if (!window.google || !window.google.accounts || !window.google.accounts.id) {
        if (attempt < 30) {
          setTimeout(() => this.initGoogleIdentityButton(attempt + 1), 200);
        }
        return;
      }

      if (!this._gisInitialized) {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (resp) => this.handleGoogleCredentialResponse(resp),
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        this._gisInitialized = true;
      }

      container.innerHTML = '';
      window.google.accounts.id.renderButton(container, {
        theme: 'outline',
        size: 'large',
        type: 'standard',
        shape: 'rectangular',
        text: 'signin_with',
        logo_alignment: 'left',
        width: 340,
        locale: 'zh_TW',
      });
      if (fallbackBtn) fallbackBtn.hidden = true;
    },

    async handleGoogleCredentialResponse(response) {
      const errEl = document.getElementById('gateErr');
      if (!response || !response.credential) {
        if (errEl) {
          errEl.className = 'mc-err';
          errEl.textContent = '未取得 Google 驗證憑證，請重新點擊登入。';
        }
        return;
      }

      if (errEl) {
        errEl.className = 'mc-err ok';
        errEl.textContent = 'Google 帳號驗證中，正在載入電費單管理系統…';
      }

      try {
        const client = SupabaseBillService.getClient() || SupabaseBillService.init();
        if (!client) throw new Error('Supabase 尚未就緒，請重新整理頁面。');

        const { data, error } = await client.auth.signInWithIdToken({
          provider: 'google',
          token: response.credential,
        });
        if (error) throw error;
        if (!data || !data.session) throw new Error('未能建立登入工作階段，請重試。');

        const ok = await this.syncSession(data.session, true);
        if (ok && typeof loadAllData === 'function') {
          await loadAllData();
        }
        if (ok && typeof showToast === 'function') {
          showToast(`歡迎回來，${this.profile?.email || 'Google 使用者'}（${this.isAdmin() ? '管理者' : '使用者'}）`);
        }
      } catch (err) {
        console.error('Google ID Token login error:', err);
        if (errEl) {
          errEl.className = 'mc-err';
          errEl.textContent = `Google 登入驗證失敗：${err.message || '請稍後再試'}`;
        }
      }
    },

    signInWithGoogle() {
      const errEl = document.getElementById('gateErr');
      if (window.google?.accounts?.id) {
        this.initGoogleIdentityButton();
        window.google.accounts.id.prompt();
      } else {
        if (errEl) {
          errEl.className = 'mc-err';
          errEl.textContent = 'Google 登入元件載入中，請稍候 1 秒再點擊…';
        }
        this.initGoogleIdentityButton(0);
      }
    },

    showGateScreen(errMsg = '') {
      this.user = null;
      this.profile = null;
      this.session = null;
      this.adminLoaded = false;
      document.documentElement.classList.remove('authenticated');
      const shell = document.getElementById('authShell');
      const app = document.getElementById('appView');
      if (shell) shell.hidden = false;
      if (app) app.hidden = true;
      const errEl = document.getElementById('gateErr');
      if (errEl) {
        errEl.className = 'mc-err';
        errEl.textContent = errMsg || '';
      }
      this.initGoogleIdentityButton(0);
    },

    applyPermissions(perms, config) {
      this.permissions = {
        role: 'user',
        is_owner: false,
        is_admin: false,
        can_export: true,
        can_edit: true,
        ...(perms || {}),
      };
      this.portalConfig = config || {};

      const badge = document.getElementById('roleBadge');
      if (badge) {
        badge.textContent = ROLE_LABELS[this.permissions.role] || String(this.permissions.role).toUpperCase();
        badge.className = 'role-pill ' + (this.permissions.is_admin ? 'owner' : 'member');
      }

      const idChip = document.getElementById('userIdentityText');
      if (idChip && this.profile) {
        idChip.textContent = this.profile.email || this.profile.display_name || 'Google 使用者';
      }

      const avatarEl = document.getElementById('userAvatarImg');
      if (avatarEl) {
        if (this.profile && this.profile.avatar_url) {
          avatarEl.src = this.profile.avatar_url;
          avatarEl.hidden = false;
        } else {
          avatarEl.hidden = true;
        }
      }

      const tabAdmin = document.getElementById('navTabAdmin');
      if (tabAdmin) tabAdmin.hidden = !this.permissions.is_admin;

      const noticeText = document.getElementById('noticeText');
      if (noticeText && this.portalConfig.portal_notice) {
        noticeText.textContent = this.portalConfig.portal_notice;
      }

      const authStatusText = document.getElementById('authStatusText');
      if (authStatusText && this.profile) {
        authStatusText.textContent = `Google 帳號驗證：${this.profile.email || ''}（${this.permissions.is_admin ? '系統管理者' : '一般使用者'}）`;
      }

      const driveLink = document.getElementById('driveFolderLink');
      if (driveLink) {
        if (this.portalConfig.drive_folder_url) {
          driveLink.href = this.portalConfig.drive_folder_url;
          driveLink.hidden = false;
        } else {
          driveLink.hidden = true;
        }
      }

      document.querySelectorAll('[data-admin-only]').forEach((el) => {
        el.hidden = !this.permissions.is_admin;
      });
    },

    async syncSession(session, logLogin = false) {
      if (!session || !session.user) {
        this.showGateScreen('');
        return false;
      }
      if (this._syncing) return !this.isGuest();
      this._syncing = true;
      try {
        this.session = session;
        const res = await this.apiCall({ action: 'sync_google_session', log_login: logLogin });
        this.user = session.user;
        this.profile = {
          ...res.profile,
          active: true,
        };
        this.applyPermissions(res.permissions, res.config);
        document.documentElement.classList.add('authenticated');
        const shell = document.getElementById('authShell');
        const app = document.getElementById('appView');
        if (shell) shell.hidden = true;
        if (app) app.hidden = false;
        return true;
      } catch (err) {
        console.warn('Google session sync failed:', err);
        try {
          const client = SupabaseBillService.getClient();
          if (client) await client.auth.signOut({ scope: 'local' });
        } catch {}
        this.showGateScreen(err.message || '無法驗證 Google 登入狀態，請重新登入。');
        return false;
      } finally {
        this._syncing = false;
      }
    },

    async init() {
      const client = SupabaseBillService.init();
      if (!client) {
        this.showGateScreen('Supabase 連線初始化失敗，請重新整理頁面。');
        return false;
      }

      if (!this._listenerBound) {
        this._listenerBound = true;
        client.auth.onAuthStateChange(async (event, session) => {
          if (event === 'SIGNED_OUT') {
            this.showGateScreen('');
            return;
          }
          if (event === 'TOKEN_REFRESHED' && session) {
            await this.syncSession(session, false);
          }
        });
      }

      try {
        const { data, error } = await client.auth.getSession();
        if (error || !data || !data.session) {
          this.showGateScreen('');
          return false;
        }
        return await this.syncSession(data.session, false);
      } catch (err) {
        console.warn('Auth init note:', err);
        this.showGateScreen('');
        return false;
      }
    },

    async logout() {
      try {
        if (window.google?.accounts?.id) {
          window.google.accounts.id.disableAutoSelect();
        }
        const client = SupabaseBillService.getClient();
        if (client) await client.auth.signOut({ scope: 'local' });
      } catch {}
      this.showGateScreen('');
      if (typeof showToast === 'function') {
        showToast('已安全登出 Google 帳號。');
      }
    },

    // ── Exhibit 06: Admin Console (Google Users, Portal Config, Audit Logs) ──
    async loadAdminConsole(force = false) {
      if (!this.isAdmin()) return;
      if (this.adminLoaded && !force) return;
      const usersTbody = document.getElementById('admUsersTbody');
      const logsTbody = document.getElementById('admLogsTbody');
      if (usersTbody) usersTbody.innerHTML = '<tr><td colspan="6" style="color:var(--mute)">載入 Google 使用者名錄中…</td></tr>';

      try {
        const res = await this.apiCall({ action: 'admin_overview' });
        this.adminLoaded = true;

        const driveInput = document.getElementById('admDriveUrl');
        const noticeInput = document.getElementById('admNoticeText');
        if (driveInput) driveInput.value = res.config?.drive_folder_url || '';
        if (noticeInput) noticeInput.value = res.config?.portal_notice || '';

        if (usersTbody) {
          const rows = res.users || [];
          if (!rows.length) {
            usersTbody.innerHTML = '<tr><td colspan="6" style="color:var(--mute)">尚無已登入之 Google 使用者</td></tr>';
          } else {
            usersTbody.innerHTML = rows
              .map((u) => {
                const roleBadge = u.role === 'admin'
                  ? '<span class="role-pill owner">ADMIN 管理者</span>'
                  : '<span class="role-pill member">USER 使用者</span>';
                const statusBadge = u.active
                  ? '<span class="status-badge on">啟用中</span>'
                  : '<span class="status-badge off">已停用</span>';
                const selfTag = u.is_self ? ' <span class="mono-code">目前登入</span>' : '';
                const fixedTag = u.is_fixed_admin ? ' <span class="mono-code">預設最高管理者</span>' : '';
                const actions = (u.is_fixed_admin || u.is_self)
                  ? '<span style="color:var(--mute);font-size:12px">受保護管理者</span>'
                  : `<button type="button" class="mc-link" onclick="BillAuth.updateUser('${esc(u.user_id)}', { role: '${u.role === 'admin' ? 'user' : 'admin'}' })">${u.role === 'admin' ? '改為使用者' : '升為管理者'}</button> · <button type="button" class="mc-link" style="color:${u.active ? 'var(--t-danger)' : 'var(--acme-emerald)'}" onclick="BillAuth.updateUser('${esc(u.user_id)}', { active: ${!u.active} })">${u.active ? '停用' : '啟用'}</button>`;

                return `<tr>
                  <td><strong>${esc(u.email)}</strong>${selfTag}${fixedTag}</td>
                  <td>${esc(u.display_name || '—')}</td>
                  <td>${roleBadge}</td>
                  <td>${statusBadge}</td>
                  <td style="white-space:nowrap;font-variant-numeric:tabular-nums">${u.last_sign_in_at ? esc(twFull(u.last_sign_in_at)) : '—'}</td>
                  <td>${actions}</td>
                </tr>`;
              })
              .join('');
          }
        }

        if (logsTbody) {
          const logs = res.audit_logs || [];
          if (!logs.length) {
            logsTbody.innerHTML = '<tr><td colspan="5" style="color:var(--mute)">尚無稽核紀錄</td></tr>';
          } else {
            logsTbody.innerHTML = logs
              .map((l) => `<tr>
                <td style="white-space:nowrap;font-variant-numeric:tabular-nums">${esc(twFull(l.created_at))}</td>
                <td>${esc(l.actor_email || 'anonymous')}</td>
                <td><span class="mono-code">${esc(l.action)}</span></td>
                <td>${esc(l.target || '—')}</td>
                <td style="font-size:12px;color:var(--mute)">${esc(JSON.stringify(l.detail || {}))}</td>
              </tr>`)
              .join('');
          }
        }
      } catch (e) {
        if (usersTbody) {
          usersTbody.innerHTML = `<tr><td colspan="6" style="color:var(--t-danger)">載入失敗：${esc(e.message)}</td></tr>`;
        }
      }
    },

    async updateUser(userId, patch) {
      try {
        await this.apiCall({ action: 'update_user', user_id: userId, ...patch });
        if (typeof showToast === 'function') showToast('已更新使用者權限設定。');
        await this.loadAdminConsole(true);
      } catch (e) {
        if (typeof showToast === 'function') showToast(e.message, true);
      }
    },

    async savePortalConfig(event) {
      if (event) event.preventDefault();
      const errEl = document.getElementById('admCfgErr');
      const btn = document.getElementById('admSaveCfgBtn');
      if (errEl) { errEl.className = 'mc-err'; errEl.textContent = ''; }
      if (btn) btn.disabled = true;

      try {
        const res = await this.apiCall({
          action: 'update_portal_config',
          drive_folder_url: document.getElementById('admDriveUrl')?.value || '',
          portal_notice: document.getElementById('admNoticeText')?.value || '',
        });
        this.applyPermissions(this.permissions, res.config);
        if (errEl) { errEl.className = 'mc-err ok'; errEl.textContent = '系統設定已儲存並立即生效。'; }
        await this.loadAdminConsole(true);
      } catch (e) {
        if (errEl) { errEl.className = 'mc-err'; errEl.textContent = e.message || '儲存失敗'; }
      } finally {
        if (btn) btn.disabled = false;
      }
    },
  };

  root.BillAuth = BillAuth;
})(window);
