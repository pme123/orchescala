// Sends the comment to development (P11, devComment.ts): one personal Teams message per recipient, by
// the sign-in of the RE (delegated, teams.ts) - the studio is not involved and needs no rights in Teams.
// Nothing is stored: what did not get through, the RE sees and sends again.
import { CONSENT, FORBIDDEN } from '../components/useTeamsNotify';
import { ensureOneOnOneChat, resolveTeamsUser, sendChatMessage, TEAMS_SCOPES, teamsFail, teamsMock } from '../teams';
import type { DirectoryUser } from '../types';

type TokenResult = { ok: true; token: string } | { ok: false; reason: 'noAccount' | 'interaction' | 'error'; message: string };

/** Who got the message (as Teams names them) and what went wrong; `consent`: the RE can give what is missing. */
export type Sent = { sent: string[]; failed: string[]; consent: boolean };

async function teamsToken(tryToken: (scopes: string[]) => Promise<TokenResult>): Promise<{ token: string } | { problem: string; consent: boolean }> {
  const fail = teamsFail();
  if (fail === 'consent') return { problem: CONSENT, consent: true };
  if (fail === 'forbidden') return { problem: FORBIDDEN, consent: false };
  if (teamsMock()) return { token: 'mock' };
  const t = await tryToken(TEAMS_SCOPES);
  if (t.ok) return { token: t.token };
  return t.reason === 'interaction' ? { problem: CONSENT, consent: true }
    : { problem: t.reason === 'noAccount' ? 'Ohne Microsoft-Anmeldung geht keine Teams-Nachricht.' : t.message, consent: false };
}

export async function sendComment(o: {
  me: { id?: string };
  recipients: DirectoryUser[];
  /** the message for one recipient, by the name Teams has for them */
  html: (recipientName: string) => string;
  tryToken: (scopes: string[]) => Promise<TokenResult>;
}): Promise<Sent> {
  const t = await teamsToken(o.tryToken);
  if ('problem' in t) return { sent: [], failed: [t.problem], consent: t.consent };
  const results = await Promise.all(o.recipients.map(async (r): Promise<{ sent: string } | { failed: string }> => {
    try {
      const user = await resolveTeamsUser(t.token, r.email);
      if (!user) return { failed: `${r.name} (${r.email}) wurde im Verzeichnis nicht gefunden.` };
      const chatId = await ensureOneOnOneChat(t.token, o.me.id ?? 'me', user.id);
      await sendChatMessage(t.token, chatId, o.html(user.displayName), user);
      return { sent: user.displayName };
    } catch (e) {
      return { failed: `${r.name}: ${e instanceof Error ? e.message : String(e)}` };
    }
  }));
  return {
    sent: results.flatMap(r => ('sent' in r ? [r.sent] : [])),
    failed: results.flatMap(r => ('failed' in r ? [r.failed] : [])),
    consent: false,
  };
}
