// The comment to development (P11) - its text: what orch-spec prepares of a run, who gets it, the message for Teams.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProjectStatus, RunStatus } from '../src/platform/config';
import { commentHtml, commentText, logEnd, recipientsOf, runFacts } from '../src/platform/devComment';

const ESC = '\u001b';
const project = { name: 'democompany-customer', testUrl: 'http://localhost:8889/app/democompany-customer/', handOver: true };
const specUrl = 'http://localhost:8880/site/spec/';

const run = (over: Partial<RunStatus>): RunStatus => ({
  runId: '20261202-1210', kind: 'test', project: project.name, state: 'ok', startedBy: 're@example.org',
  step: null, steps: [], work: 'termin-filiale', workBranch: 'orch-spec/democompany-customer/termin-filiale',
  version: null, testUrl: project.testUrl, pullRequest: null, tests: null, simulations: null, merge: null,
  waitingFor: null, error: null, ...over,
});

test('a waiting run - the step, the error, the conflicts, the counts and the links; the end of the log apart', () => {
  const value: ProjectStatus = {
    status: run({
      state: 'waiting', waitingFor: 'developer', version: '0.1.0-20261202-1210',
      tests: { passed: 2, failed: 0 }, simulations: { passed: 1, failed: 1 },
      error: { step: 'Simulationen, Import prüfen', message: 'Eine Simulation ist fehlgeschlagen.', conflicts: ['a/B.scala'], log: `first\n${ESC}[31mFAILED${ESC}[0m\n\n` },
    }),
    work: null,
  };
  assert.deepEqual(runFacts({ project, value, specUrl }), {
    facts: [
      'Der Lauf 20261202-1210 auf die Test-Umgebung wartet auf die Entwicklung.',
      '',
      'Projekt: democompany-customer',
      'Arbeit: termin-filiale – Branch orch-spec/democompany-customer/termin-filiale',
      'Version: 0.1.0-20261202-1210',
      'Schritt: Simulationen, Import prüfen',
      'Fehler: Eine Simulation ist fehlgeschlagen.',
      'Konflikt: a/B.scala',
      'Tests: 2 ok',
      'Simulationen: 1 ok, 1 fehlgeschlagen',
      '',
      'Test-Umgebung: http://localhost:8889/app/democompany-customer/',
      'orch-spec: http://localhost:8880/site/spec/',
    ].join('\n'),
    log: 'first\nFAILED',
  });
});

test('without a run - the project, the open work with its pull request; nothing of a log', () => {
  const pullRequest = { url: 'https://github.com/o/r/pull/7', number: 7, merged: true };
  assert.deepEqual(runFacts({ project, value: { status: null, work: { work: 'termin-filiale', branch: 'orch-spec/x/termin-filiale', rounds: [], pullRequest } }, specUrl }), {
    facts: [
      'Projekt: democompany-customer',
      'Arbeit: termin-filiale – Branch orch-spec/x/termin-filiale',
      '',
      'Test-Umgebung: http://localhost:8889/app/democompany-customer/',
      'Pull Request: https://github.com/o/r/pull/7 (gemergt)',
      'orch-spec: http://localhost:8880/site/spec/',
    ].join('\n'),
    log: '',
  });
  // no work, no test environment: the project and where the spec is
  assert.equal(runFacts({ project: { name: 'p', handOver: false }, value: { status: null, work: null }, specUrl }).facts, 'Projekt: p\n\norch-spec: http://localhost:8880/site/spec/');
  // a run that ended says so
  assert.match(runFacts({ project, value: { status: run({ state: 'ok' }), work: null }, specUrl }).facts, /^Der Lauf 20261202-1210 ist auf der Test-Umgebung\.\n/);
  assert.match(runFacts({ project, value: { status: run({ state: 'error' }), work: null }, specUrl }).facts, /ist abgebrochen\.\n/);
});

test('the end of a log - the last lines, without colours and without the empty lines around', () => {
  const log = `\n\n${Array.from({ length: 30 }, (_, i) => `line ${i + 1}  `).join('\n')}\n${ESC}[0m\n`;
  assert.equal(logEnd(log, 3), 'line 28\nline 29\nline 30');
  assert.equal(logEnd(log).split('\n').length, 20);
  assert.equal(logEnd(' \n\n'), '');
});

test('the comment as text - what the RE wrote first, the log only when it goes along', () => {
  assert.equal(commentText({ own: '  @Dev kannst du schauen?\n', facts: 'Projekt: p', log: 'FAILED' }), '@Dev kannst du schauen?\n\nProjekt: p\n\nDas Ende des Logs:\nFAILED');
  assert.equal(commentText({ own: '', facts: 'Projekt: p', log: '' }), 'Projekt: p');
});

test('who gets it - who is still mentioned in the text, once, not the RE', () => {
  const dev = { name: 'Dev One', email: 'dev@example.org', lastSeen: '2026-12-01' };
  const picked = [dev, { name: 'Dev One', email: 'DEV@example.org' }, { name: 'Gone', email: 'gone@example.org' }, { name: 'Me', email: 'me@example.org' }];
  assert.deepEqual(recipientsOf('@Dev One und @Me: bitte', picked, 'ME@example.org'), [{ name: 'Dev One', email: 'dev@example.org' }]);
  assert.deepEqual(recipientsOf('niemand', picked), []);
});

test('the message for Teams - the recipient as mention, the addresses as links, nothing of the text as HTML', () => {
  assert.equal(
    commentHtml({ recipientName: 'Dev <One>', senderName: 'R & E', project: 'p', text: 'schau <b> hier\nTest-Umgebung: http://localhost:8889/app/p/?a=1&b=2.' }),
    '<at id="0">Dev &lt;One&gt;</at> — R &amp; E schreibt der Entwicklung zum Projekt «p»:<br><br>'
    + 'schau &lt;b&gt; hier<br>Test-Umgebung: <a href="http://localhost:8889/app/p/?a=1&amp;b=2">http://localhost:8889/app/p/?a=1&amp;b=2</a>.',
  );
});
