// Sign-in via Microsoft Entra ID (MSAL, Authorization Code Flow + PKCE).
//
// The app is a pure client app. With the local folder the sign-in is
// an access gate for the UI (who may enter, who is a reviewer,
// which level); with the SharePoint folder it additionally provides the token for
// Microsoft Graph — there SharePoint enforces the permissions on the server
// side.
//
// Configuration:
// - Tenant/client ID (public values): `auth` in the model.json (Admin)
//   and remembered locally in the browser (localStorage). So that the SharePoint mode
//   can sign in even BEFORE the folder, the IDs can be stored once
//   per browser: via a setup link
//   (?tenant=…&client=…), a configuration file or manually — the admin
//   creates both in the app. None of it is in the repo/deployment.
// - Roles (Admin/Reviewer/Viewer) and enabled (sign-in required for the local
//   folder): `auth` in the model.json.
// The locally remembered IDs are kept, even when a model.json without
// IDs is loaded. MSAL is only loaded when a sign-in is due.
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AccountInfo, PublicClientApplication } from '@azure/msal-browser';
import { lockedBy, useLockedProject } from './platform/lock';
import { withStudio } from './platform/session';
import { useStudioSession } from './platform/useStudioSession';
import type { AuthSettings } from './types';

export type AuthConfig = AuthSettings;

export const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AccessLevel = 'admin' | 'reviewer' | 'viewer' | 'none';

export interface AuthUser {
  /** Object ID in Entra — for Graph (Teams chat) */
  id?: string;
  name: string;
  email: string;
  roles: string[];
  level: AccessLevel;
  isAdmin: boolean;
}

export const LEVEL_LABELS: Record<AccessLevel, string> = {
  admin: 'Admin', reviewer: 'Reviewer', viewer: 'Viewer (nur lesen)', none: 'keine Berechtigung',
};

type AuthStatus = 'loading' | 'disabled' | 'signedOut' | 'signedIn' | 'error';

interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  error: string | null;
  config: AuthConfig | null;
  /** tenant/client ID known → login possible */
  loginAvailable: boolean;
  /** effective IDs */
  ids: { tenantId: string; clientId: string } | null;
  /** store IDs for this browser (setup) */
  setLocalIds: (tenantId: string, clientId: string) => void;
  login: () => Promise<void>;
  /** Sign-in for the SharePoint mode (with Graph permission), even without enabled.
   *  'ready' = signed in with Graph token; 'redirect' = sign-in in progress; 'setup' = IDs missing */
  loginForSharePoint: () => Promise<'ready' | 'redirect' | 'setup'>;
  logout: () => Promise<void>;
  /** access token for the given scopes (silently, otherwise redirect) */
  getToken: (scopes: string[]) => Promise<string>;
  /**
   * Access token only silently — never a redirect. For additional permissions
   * (directory search, Teams) that may be missing: 'interaction' means
   * the consent is still missing (requestConsent obtains it).
   */
  tryToken: (scopes: string[]) => Promise<{ ok: true; token: string } | { ok: false; reason: 'noAccount' | 'interaction' | 'error'; message: string }>;
  /** obtain consent to further permissions (redirect) */
  requestConsent: (scopes: string[]) => Promise<void>;
  /** take over the configuration from the model.json (on load and after admin changes) */
  applyConfig: (cfg: AuthSettings | null | undefined) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const LOGIN_SCOPES = ['openid', 'profile', 'email'];
const GRAPH_LOGIN_SCOPES = ['openid', 'profile', 'email', 'Files.ReadWrite.All'];

/**
 * Where the app lives — resolved against the document URL, not the origin: in
 * the docs site it is built with a relative base (`./`), `origin + BASE_URL`
 * would give `https://host./` there. Locally `…/orch-spec/`, in the site `…/site/spec/`.
 */
export const appUrl = () => new URL(import.meta.env.BASE_URL, document.baseURI);

// Redirect URI = the address of the app (without query) — register it like this in Entra
const redirectUri = () => appUrl().href;

const CACHE_KEY = 'orch-spec.auth';
const MODE_KEY = 'orch-spec.mode';

function normalize(raw: unknown): AuthConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    tenantId: String(r.tenantId ?? '').trim(),
    clientId: String(r.clientId ?? '').trim(),
    ...(r.adminRole ? { adminRole: String(r.adminRole).trim() } : {}),
    ...(r.reviewerRole ? { reviewerRole: String(r.reviewerRole).trim() } : {}),
    ...(r.viewerRole ? { viewerRole: String(r.viewerRole).trim() } : {}),
  };
}

// Access level from the app roles in the ID token
export function levelOf(roles: string[], cfg: AuthConfig | null): AccessLevel {
  const adminRole = cfg?.adminRole, reviewerRole = cfg?.reviewerRole, viewerRole = cfg?.viewerRole;
  if (!adminRole && !reviewerRole && !viewerRole) return 'admin';
  if (adminRole && roles.includes(adminRole)) return 'admin';
  if (reviewerRole && roles.includes(reviewerRole)) return 'reviewer';
  if (viewerRole && roles.includes(viewerRole)) return 'viewer';
  // no matching role: without a configured reviewer role «angemeldet = Reviewer» applies
  return reviewerRole ? 'none' : 'reviewer';
}

function readCache(): AuthConfig | null {
  try { return normalize(JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')); } catch { return null; }
}
function writeCache(cfg: AuthConfig | null) {
  try {
    if (cfg) localStorage.setItem(CACHE_KEY, JSON.stringify(cfg));
    else localStorage.removeItem(CACHE_KEY);
  } catch { /* ignore */ }
}

export const PENDING_FOLDER_KEY = 'orch-spec.pendingFolder';

// Setup link: take over ?tenant=…&client=…[&folder=…] once and remove it from
// the URL. The SharePoint folder is connected after the sign-in.
function takeIdsFromUrl(): { tenantId: string; clientId: string } | null {
  try {
    const u = new URL(window.location.href);
    const tenantId = (u.searchParams.get('tenant') ?? '').trim();
    const clientId = (u.searchParams.get('client') ?? '').trim();
    const folder = (u.searchParams.get('folder') ?? '').trim();
    if (!GUID_RE.test(tenantId) || !GUID_RE.test(clientId)) return null;
    if (/^https:\/\//i.test(folder)) {
      try { localStorage.setItem(PENDING_FOLDER_KEY, folder); localStorage.setItem(MODE_KEY, 'sharepoint'); } catch { /* ignore */ }
    }
    u.searchParams.delete('tenant'); u.searchParams.delete('client'); u.searchParams.delete('folder');
    window.history.replaceState(null, '', u.toString());
    return { tenantId, clientId };
  } catch {
    return null;
  }
}

// Setup link for passing on (admin): IDs + SharePoint folder
export function setupLink(tenantId: string, clientId: string, folderUrl?: string): string {
  const u = appUrl();
  u.searchParams.set('tenant', tenantId);
  u.searchParams.set('client', clientId);
  if (folderUrl) u.searchParams.set('folder', folderUrl);
  return u.toString();
}

// No bypassing the sign-in via URL — not even in the dev server. Whoever has
// locked themselves out sets `auth.enabled` to false in the config/model.json.
const isValidIds = (cfg: { tenantId: string; clientId: string } | null | undefined): cfg is { tenantId: string; clientId: string } =>
  !!cfg && GUID_RE.test(cfg.tenantId) && GUID_RE.test(cfg.clientId);
const sharePointMode = () => { try { return localStorage.getItem(MODE_KEY) === 'sharepoint'; } catch { return false; } };

function toUser(account: AccountInfo, cfg: AuthConfig | null): AuthUser {
  const claims = (account.idTokenClaims ?? {}) as Record<string, unknown>;
  const name = String(claims.name ?? account.name ?? account.username);
  const email = String(claims.preferred_username ?? claims.email ?? account.username);
  const roles = Array.isArray(claims.roles) ? (claims.roles as unknown[]).map(String) : [];
  const level = levelOf(roles, cfg);
  return { id: account.localAccountId || undefined, name, email, roles, level, isAdmin: level === 'admin' };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const pcaRef = useRef<PublicClientApplication | null>(null);
  const accountRef = useRef<AccountInfo | null>(null);
  const configRef = useRef<AuthConfig | null>(null);
  const runningKeyRef = useRef<string>(''); // IDs MSAL runs with

  const effectiveIds = (cfg: AuthConfig | null) =>
    isValidIds(cfg) ? { tenantId: cfg.tenantId, clientId: cfg.clientId } : null;

  // start MSAL: process the return from the login, otherwise use the existing account
  const startMsal = useCallback(async (ids: { tenantId: string; clientId: string }) => {
    const key = `${ids.tenantId}|${ids.clientId}`;
    if (runningKeyRef.current === key && pcaRef.current) return pcaRef.current;
    runningKeyRef.current = key;
    setStatus('loading');
    setError(null);
    try {
      const { PublicClientApplication } = await import('@azure/msal-browser');
      const pca = new PublicClientApplication({
        auth: {
          clientId: ids.clientId,
          authority: `https://login.microsoftonline.com/${ids.tenantId}`,
          redirectUri: redirectUri(),
          postLogoutRedirectUri: redirectUri(),
        },
        cache: { cacheLocation: 'localStorage' },
      });
      await pca.initialize();
      pcaRef.current = pca;
      const result = await pca.handleRedirectPromise();
      // prefer the account of the configured tenant (the browser may know several)
      const all = pca.getAllAccounts();
      const account = result?.account ?? all.find(a => a.tenantId === ids.tenantId) ?? all[0] ?? null;
      if (runningKeyRef.current !== key) return pca; // different IDs in the meantime
      if (account) {
        pca.setActiveAccount(account);
        accountRef.current = account;
        setUser(toUser(account, configRef.current));
        setStatus('signedIn');
      } else {
        accountRef.current = null;
        setUser(null);
        setStatus('signedOut');
      }
      return pca;
    } catch (e) {
      console.error('[orch-spec] auth:', e);
      if (runningKeyRef.current === key) {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      }
      return null;
    }
  }, []);

  const applyConfig = useCallback((raw: AuthSettings | null | undefined) => {
    let cfg = normalize(raw);
    // keep locally known IDs if the model.json provides no (valid) ones
    const prev = readCache();
    if (!isValidIds(cfg) && isValidIds(prev)) {
      cfg = { ...(cfg ?? { enabled: false, tenantId: '', clientId: '' }), tenantId: prev.tenantId, clientId: prev.clientId };
    }
    writeCache(cfg);
    setConfig(cfg);
    configRef.current = cfg;
    // recompute the level with the new roles
    if (accountRef.current) setUser(toUser(accountRef.current, cfg));
    const needLogin = cfg?.enabled === true || sharePointMode();
    if (!needLogin) { setStatus('disabled'); return; }
    const ids = effectiveIds(cfg);
    if (!ids) {
      if (cfg?.enabled) {
        setError('Anmeldung ist aktiviert, aber Tenant-ID/Client-ID sind keine gültigen IDs (Admin → Anmeldung).');
        setStatus('error');
      } else {
        setStatus('disabled');
      }
      return;
    }
    void startMsal(ids);
  }, [startMsal]);

  // store IDs for this browser (setup dialog / link / file)
  const setLocalIds = useCallback((tenantId: string, clientId: string) => {
    const prev = readCache();
    const cfg: AuthConfig = { ...(prev ?? { enabled: false, tenantId: '', clientId: '' }), tenantId: tenantId.trim(), clientId: clientId.trim() };
    applyConfig(cfg);
  }, [applyConfig]);

  // Start: evaluate the setup link, then apply the last known configuration
  // (e.g. return from the Microsoft login); the model.json of the folder
  // then updates it via applyConfig
  const appliedRef = useRef(false);
  useEffect(() => {
    if (appliedRef.current) return;
    appliedRef.current = true;
    const fromUrl = takeIdsFromUrl();
    if (fromUrl) setLocalIds(fromUrl.tenantId, fromUrl.clientId);
    else applyConfig(readCache());
  }, [applyConfig, setLocalIds]);

  const login = async () => {
    const pca = pcaRef.current;
    if (!pca) return;
    try {
      await pca.loginRedirect({ scopes: sharePointMode() ? GRAPH_LOGIN_SCOPES : LOGIN_SCOPES, prompt: 'select_account' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('error');
    }
  };

  const loginForSharePoint = async (): Promise<'ready' | 'redirect' | 'setup'> => {
    const ids = effectiveIds(configRef.current ?? readCache());
    if (!ids) return 'setup';
    try { localStorage.setItem(MODE_KEY, 'sharepoint'); } catch { /* ignore */ }
    const pca = await startMsal(ids);
    if (!pca) return 'redirect';
    const account = pca.getActiveAccount();
    try {
      if (account) {
        // Already signed in: get the Graph token silently; if that does not work (e.g.
        // missing consent or a foreign browser session), catch up interactively
        try {
          await pca.acquireTokenSilent({ scopes: GRAPH_LOGIN_SCOPES, account });
          return 'ready';
        } catch {
          await pca.acquireTokenRedirect({ scopes: GRAPH_LOGIN_SCOPES, account, loginHint: account.username });
          return 'redirect';
        }
      }
      await pca.loginRedirect({ scopes: GRAPH_LOGIN_SCOPES, prompt: 'select_account' });
      return 'redirect';
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('error');
      return 'redirect';
    }
  };

  const logout = async () => {
    const pca = pcaRef.current;
    if (!pca) return;
    await pca.logoutRedirect({ account: pca.getActiveAccount() ?? undefined });
  };

  const getToken = useCallback(async (scopes: string[]): Promise<string> => {
    const pca = pcaRef.current;
    const account = pca?.getActiveAccount() ?? accountRef.current;
    if (!pca || !account) throw new Error('Nicht angemeldet.');
    try {
      const res = await pca.acquireTokenSilent({ scopes, account });
      return res.accessToken;
    } catch (e) {
      const code = (e as { errorCode?: string })?.errorCode ?? (e instanceof Error ? e.name : 'unbekannt');
      console.warn('[orch-spec] acquireTokenSilent:', code, e);
      // Silent renewal failed (missing consent, expired or
      // foreign browser session) → once interactively; loop protection per session
      const guardKey = `orch-spec.tokenRedirect:${scopes.join(' ')}`;
      const last = Number(sessionStorage.getItem(guardKey) ?? 0);
      if (Date.now() - last > 20_000) {
        sessionStorage.setItem(guardKey, String(Date.now()));
        try {
          await pca.acquireTokenRedirect({ scopes, account, loginHint: account.username });
          throw new Error('Anmeldung wird erneuert …');
        } catch (e2) {
          const code2 = (e2 as { errorCode?: string })?.errorCode;
          if (code2 === 'interaction_in_progress') {
            throw new Error('Eine Anmeldung ist noch in Arbeit — bitte Seite neu laden.');
          }
          throw e2;
        }
      }
      throw new Error(`Token-Erneuerung fehlgeschlagen (${code}) — bitte Seite neu laden und erneut anmelden.`);
    }
  }, []);

  const tryToken = useCallback(async (scopes: string[]) => {
    const pca = pcaRef.current;
    const account = pca?.getActiveAccount() ?? accountRef.current;
    if (!pca || !account) return { ok: false as const, reason: 'noAccount' as const, message: 'Nicht angemeldet.' };
    try {
      const res = await pca.acquireTokenSilent({ scopes, account });
      return { ok: true as const, token: res.accessToken };
    } catch (e) {
      const code = (e as { errorCode?: string })?.errorCode ?? '';
      const name = e instanceof Error ? e.name : '';
      const interaction = name === 'InteractionRequiredAuthError' || /interaction_required|consent_required|invalid_grant/i.test(code);
      return { ok: false as const, reason: interaction ? 'interaction' as const : 'error' as const, message: e instanceof Error ? e.message : String(e) };
    }
  }, []);

  const requestConsent = useCallback(async (scopes: string[]) => {
    const pca = pcaRef.current;
    const account = pca?.getActiveAccount() ?? accountRef.current;
    if (!pca || !account) return;
    await pca.acquireTokenRedirect({ scopes, account, loginHint: account.username });
  }, []);

  const ids = effectiveIds(config);
  const loginAvailable = !!ids;

  return (
    <AuthContext.Provider value={{ status, user, error, config, loginAvailable, ids, setLocalIds, login, loginForSharePoint, logout, getToken, tryToken, requestConsent, applyConfig }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth ausserhalb von AuthProvider');
  return ctx;
}

// What may the current person do? Without active sign-in: everything.
/**
 * Who is writing right now? For comments. Without sign-in (development, local
 * folder without Entra) there is no name — then «Ich» is shown, which
 * is more honest than an invented one.
 */
export function useAuthorName(): string {
  return useAuthor().name;
}

/** Name and — with sign-in, here or at the studio — e-mail of the person writing. */
export function useAuthor(): { name: string; email?: string } {
  const { user } = useAuth();
  const studio = useStudioSession();
  const who = user ?? (studio.enabled ? studio.user : null);
  const name = who?.name?.trim() || 'Ich';
  return who?.email ? { name, email: who.email } : { name };
}

/** What the person may do - what orch-spec itself allows, and of that what the studio does: with its login
  * `spec.view` only reads (platform/session.ts). With `project` - the project of the process, page or service at hand - the lock
  * of a run counts: while the studio runs for that project, its spec is read only for everybody (E25).
  * Without one (a list, the settings of the folder) nothing is locked; a list asks `lockedFor` per entry. */
export function usePermissions(project?: string | null): {
  level: AccessLevel; canAdmin: boolean; canEdit: boolean; mayEdit: boolean; canView: boolean; canDelete: boolean;
  lockedFor: (project: string | null | undefined) => boolean;
} {
  const { status, user } = useAuth();
  const level: AccessLevel = withStudio(status === 'disabled' ? 'admin' : (user?.level ?? 'none'), useStudioSession());
  const lockedProject = useLockedProject();
  const locked = lockedBy(lockedProject, project);
  const mayEdit = level === 'admin' || level === 'reviewer';
  return {
    level,
    canAdmin: level === 'admin',
    canEdit: mayEdit && !locked,
    // the role alone, without the lock of a run - who may start and end runs
    mayEdit,
    canView: level !== 'none',
    // Deleting whole specifications: only with the admin role — or without
    // mandatory sign-in, because then «everything allowed» applies anyway (level admin).
    canDelete: level === 'admin' && !locked,
    lockedFor: (p) => lockedBy(lockedProject, p),
  };
}
