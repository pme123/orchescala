// The comment to development (P11): the RE writes to the developers - from a waiting run or at any time,
// also who may only read. It goes as a personal Teams message of the RE to everyone the text mentions
// with «@» (teams.ts, sendComment.ts) - not through the studio. This file is the text: what orch-spec
// prepares of the run (the failed step, the links, the end of the log) and the message as HTML.
// Pure, without React and without the network.
import { escapeHtml } from '../teams';
import type { DirectoryUser } from '../types';
import type { Counts, PlatformProject, ProjectStatus, RunStatus } from './config';
import { ansiParts, logParts } from './logText';

/** How much of the log of a failed step goes along - its end, where the error is. */
export const LOG_LINES = 20;

const runLine = (s: RunStatus): string =>
  s.kind === 'release'
    ? (s.state === 'running' ? `Das Freigeben ${s.runId} läuft.` : s.state === 'ok' ? `Die Arbeit ist freigegeben (${s.runId}).` : `Das Freigeben ${s.runId} ist gescheitert.`)
    : s.state === 'waiting' ? `Der Lauf ${s.runId} auf die Test-Umgebung wartet auf die Entwicklung.`
    : s.state === 'running' ? `Der Lauf ${s.runId} auf die Test-Umgebung läuft.`
    : s.state === 'ok' ? `Der Lauf ${s.runId} ist auf der Test-Umgebung.`
    : `Der Lauf ${s.runId} auf die Test-Umgebung ist abgebrochen.`;

const counted = (what: string, n: Counts | null): string[] =>
  n ? [`${what}: ${n.passed} ok${n.failed ? `, ${n.failed} fehlgeschlagen` : ''}`] : [];

/** The end of a log as text: without the colours of the terminal, without empty lines around it. */
export function logEnd(log: string, lines: number = LOG_LINES): string {
  const text = ansiParts(log).map(p => p.text).join('').split('\n').map(l => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
  return text ? text.split('\n').slice(-lines).join('\n') : '';
}

/** What orch-spec knows and the developer needs: the run or the open work, the error, the links.
  * `log` is the end of the log of the failed step - apart, the RE may leave it away. */
export function runFacts(o: { project: PlatformProject; value: ProjectStatus; specUrl: string }): { facts: string; log: string } {
  const { status, work } = o.value;
  const name = status?.work ?? work?.work;
  const branch = status?.workBranch ?? work?.branch;
  const testUrl = status?.testUrl ?? o.project.testUrl;
  const pullRequest = status?.pullRequest ?? work?.pullRequest;
  const error = status?.error ?? null;
  const facts = [
    ...(status ? [runLine(status), ''] : []),
    `Projekt: ${o.project.name}`,
    ...(name ? [`Arbeit: ${name}${branch ? ` – Branch ${branch}` : ''}`] : []),
    ...(status?.version ? [`Version: ${status.version}${status.tag ? ` (Tag ${status.tag})` : ''}`] : []),
    ...(error ? [`Schritt: ${error.step}`, `Fehler: ${error.message}`, ...error.conflicts.map(f => `Konflikt: ${f}`)] : []),
    ...counted('Tests', status?.tests ?? null),
    ...counted('Simulationen', status?.simulations ?? null),
    ...(status?.warnings ?? []).map(w => `Warnung: ${w}`),
    '',
    ...(testUrl ? [`Test-Umgebung: ${testUrl}`] : []),
    ...(pullRequest ? [`Pull Request: ${pullRequest.url}${pullRequest.merged ? ' (gemergt)' : ''}`] : []),
    `orch-spec: ${o.specUrl}`,
  ].join('\n');
  return { facts, log: error?.log ? logEnd(error.log) : '' };
}

/** The whole comment as text: what the RE wrote, what orch-spec prepared, the end of the log. */
export const commentText = (o: { own: string; facts: string; log: string }): string =>
  [o.own.trim(), o.facts, ...(o.log ? [`Das Ende des Logs:\n${o.log}`] : [])].filter(Boolean).join('\n\n');

/** Who gets the comment: the picked people whose «@Name» is still in the text - once each, not the RE. */
export function recipientsOf(text: string, picked: DirectoryUser[], myEmail?: string): DirectoryUser[] {
  const me = (myEmail ?? '').toLowerCase();
  return picked
    .filter(m => !!m.email && text.includes(`@${m.name}`) && m.email.toLowerCase() !== me)
    .filter((m, i, all) => all.findIndex(x => x.email.toLowerCase() === m.email.toLowerCase()) === i)
    .map(({ name, email }) => ({ name, email }));
}

/** The message for one recipient as HTML of Teams: the recipient as a real @-mention (`<at id="0">`),
  * the addresses in the text as links, everything else as the text it is. */
export function commentHtml(o: { recipientName: string; senderName: string; project: string; text: string }): string {
  const body = logParts(o.text)
    .map(p => (p.href ? `<a href="${escapeHtml(p.href)}">${escapeHtml(p.text)}</a>` : escapeHtml(p.text)))
    .join('')
    .replace(/\n/g, '<br>');
  return `<at id="0">${escapeHtml(o.recipientName)}</at> — ${escapeHtml(o.senderName)} schreibt der Entwicklung zum Projekt «${escapeHtml(o.project)}»:<br><br>${body}`;
}
