// The labels of a process (`override val processLabels = ProcessLabels("…", "…")`) are read however
// the code is wrapped: with each argument on a line of its own the scan stopped after the first
// one, and the pattern «Prozess-Bezeichnung» was not recognized.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';

const labelsOf = (definition: string) => {
  const types = scanScala(`package acme.accounts.domain.bpmn.v1

object OpenAccount extends BpmnProcessDsl:
  val processName = "acme-accounts-openAccount"
  val descr = "Opens an account"

${definition}

  case class In(clientKey: Long = 42)
  case class Out(accountKey: Long = 4711)
end OpenAccount
`, 'OpenAccount.scala');
  assert.deepEqual(types.map(t => t.name), ['OpenAccount.In', 'OpenAccount.Out']);
  return types[0].processLabels;
};
const expected = { de: 'Konto (neu) eröffnen', fr: 'Ouvrir un compte' };

test('each argument on a line of its own', () => {
  assert.deepEqual(labelsOf(`  override val processLabels =
    ProcessLabels(
      "Konto (neu) eröffnen",
      "Ouvrir un compte"
    )`), expected);
});

test('on one line and on two', () => {
  assert.deepEqual(labelsOf('  override def processLabels: ProcessLabels = ProcessLabels("Konto (neu) eröffnen", "Ouvrir un compte")'), expected);
  assert.deepEqual(labelsOf(`  override lazy val processLabels: ProcessLabels =
    ProcessLabels("Konto (neu) eröffnen", "Ouvrir un compte")`), expected);
});

test('a trailing comma, comments and a closing bracket at the far left', () => {
  assert.deepEqual(labelsOf(`  override lazy val processLabels: ProcessLabels =
    // shown in the task list
    ProcessLabels(
      "Konto (neu) eröffnen", // German

      "Ouvrir un compte", // French
)`), expected);
});

test('a bracket left open: the labels are missing, the rest of the object is read', () => {
  assert.equal(labelsOf(`  override val processLabels =
    ProcessLabels(
      "Konto eröffnen", "Ouvrir un compte"`), undefined);
});

test('no labels: nothing is taken from what follows', () => {
  assert.equal(labelsOf(`  override lazy val processLabels: ProcessLabels = ProcessLabels.none

  lazy val others =
    ProcessLabels("Anderes", "Autre")`), undefined);
});
