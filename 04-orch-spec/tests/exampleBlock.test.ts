// A `lazy val example` written as a block of own code (local `val`s, then the class) is kept as it
// is: read by the scan, written back by the export. And a class of the catalog whose companion has
// an `exampleMinimal` gives it to the minimal example of a required field.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { indexTypes, renderType } from '../src/scala';
import { domainRef } from '../src/serviceTypes';
import type { Model, TypeDef } from '../src/types';

const source = `package acme.demo.domain.openAccount.v1

object PrintDocuments extends CompanyCustomTaskDsl:
  val topicName = "acme-demo-print"
  val descr: String = ""

  case class In(clientKey: Long = 1L)
  object In:
    lazy val example = In()
    lazy val exampleMinimal = example

  case class Out(letters: Seq[String])
  object Out:
    given ApiSchema[Out] = deriveApiSchema

    private def letter(name: String) = s"Dear $name"

    // one letter per client
    lazy val example =
      val names = Seq("Muster", "Meier")
      Out(
        letters = names.map(letter)
      )
    end example

    lazy val exampleMinimal =
      Out(letters = Seq(letter("Muster")))
  end Out

  lazy val example = customTask(In.example, Out.example)
end PrintDocuments
`;

const types = scanScala(source, 'PrintDocuments.scala');
const out = types.find(t => t.name === 'PrintDocuments.Out');

test('the scan keeps a block example as code - with its comment and `end`, without its indent', () => {
  assert.equal(out?.exampleCode, [
    '// one letter per client',
    'lazy val example =',
    '  val names = Seq("Muster", "Meier")',
    '  Out(',
    '    letters = names.map(letter)',
    '  )',
    'end example',
  ].join('\n'));
  assert.equal(out?.exampleMinimalCode, 'lazy val exampleMinimal =\n  Out(letters = Seq(letter("Muster")))');
  // an example on one line is read by its fields, as before
  const input = types.find(t => t.name === 'PrintDocuments.In');
  assert.equal(input?.exampleCode, undefined);
  assert.equal(input?.hasMinimal, true);
  assert.equal(out?.hasMinimal, true);
});

test('the export writes the block back - not the example of the fields', () => {
  const t: TypeDef = {
    id: 't-out', name: 'Out', kind: 'case',
    fields: [{ id: 'f1', name: 'letters', type: 'String', collection: true }],
    exampleCode: out!.exampleCode, exampleMinimalCode: out!.exampleMinimalCode,
  };
  const scala = renderType(t, indexTypes([t], null));
  assert.ok(scala.includes('  // one letter per client\n  lazy val example =\n    val names = Seq("Muster", "Meier")\n    Out(\n      letters = names.map(letter)\n    )\n  end example\n'));
  assert.ok(scala.includes('  lazy val exampleMinimal =\n    Out(letters = Seq(letter("Muster")))\nend Out'));
  assert.doesNotMatch(scala, /Seq\.empty|example\.copy/);
});

test('a required class of the catalog: its exampleMinimal where its companion has one', () => {
  const dom = (name: string, hasMinimal?: boolean) =>
    ({ id: `acme.crm.domain.schema.${name}`, name, pkg: 'acme.crm.domain.schema', kind: 'case' as const, ...(hasMinimal ? { hasMinimal } : {}) });
  const model = { domainTypes: [dom('Person', true), dom('Legacy')] } as unknown as Model;
  const t: TypeDef = { id: 't-in', name: 'In', kind: 'case', fields: [
    { id: 'f1', name: 'person', type: domainRef('acme.crm.domain.schema.Person') },
    { id: 'f2', name: 'legacy', type: domainRef('acme.crm.domain.schema.Legacy') },
  ] };
  const scala = renderType(t, indexTypes([t], model));
  assert.match(scala, /exampleMinimal = example\.copy\(\n {4}person = Person\.exampleMinimal\n {2}\)/);
});
