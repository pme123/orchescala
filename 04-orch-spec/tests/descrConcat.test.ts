// `val descr` as texts joined with `+` over several lines: the whole text is the description -
// not the first line with a dangling `+`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';

const source = (descr: string) => `package acme.demo.domain.print.v1

object CreatePrintlist extends CompanyBpmnCustomTaskDsl:
  val topicName = "acme-demo-createPrintlist"
${descr}

  case class In(clientKey: Long)
  object In:
    lazy val example = In(clientKey = 1L)
  lazy val example = customTask(In.example, NoOutput())
end CreatePrintlist
`;

const scan = (descr: string) => scanScala(source(descr), 'CreatePrintlist.scala').find(t => t.name === 'CreatePrintlist.In')!;

test('scan: a descr continued with + at the end of the line is one text - no expression', () => {
  const t = scan(`  val descr: String = "Creates the printlist for the client, " +
    "it creates a list of _ContractTypes_ (printing is done by CAM)." // done`);
  assert.equal(t.ownerDescr, 'Creates the printlist for the client, it creates a list of _ContractTypes_ (printing is done by CAM).');
  assert.equal(t.ownerDescrExpr, undefined);
  // the class after it is still read
  assert.deepEqual(t.fields?.map(f => f.name), ['clientKey']);
});

test('scan: the + at the start of the next line, three parts', () => {
  const t = scan(`  val descr: String = "One, "
    + "two, "
    + "three."`);
  assert.equal(t.ownerDescr, 'One, two, three.');
  assert.equal(t.ownerDescrExpr, undefined);
});

test('scan: a text on one line ends there - a + inside it does not continue it', () => {
  const t = scan(`  val descr: String = "a + b"
  val other = 1`);
  assert.equal(t.ownerDescr, 'a + b');
});
