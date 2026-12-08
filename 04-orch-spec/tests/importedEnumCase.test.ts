// `import MasterData.*` — a field typed with a case of an ADT enum named without the enum
// (`master: Create`) points to the enum and names the case.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanFiles } from '../src/domainScan';
import { catalogProjects, collectionFromCatalog } from '../src/services/catalogCollections';

test('a case of an enum named through `import Enum.*` stays that case', () => {
  const task = `package acme.crm.domain
package rule.v1

import acme.crm.domain.rule.v1.schema.*
import MasterData.*

object CreateRule extends RuleV1:

  final val topicName = "acme-crm-ruleV1.CreateRule"
  val descr = "Creates a rule"
  val path  = "POST: /rules"

  type ServiceIn  = NoInput
  type ServiceOut = NoOutput

  case class In(
      master: Create
  )
  type Out = NoOutput
end CreateRule
`;
  const schema = `package acme.crm.domain.rule.v1.schema

enum MasterData:
  case Create(name: String)
  case Update(id: Long)
`;
  const domainTypes = scanFiles([{ path: 'CreateRule.scala', text: task }, { path: 'schema/MasterData.scala', text: schema }]).types;
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-ruleV1.CreateRule', name: 'CreateRule', kind: 'service', topic: 'acme-crm-ruleV1.CreateRule' }] } as never;
  const p = catalogProjects(model)[0];
  const c = collectionFromCatalog(p, p.apis, model);
  const field = c.types.find(t => t.id === c.services[0].inTypeId)!.fields![0];
  assert.equal(field.enumCase, 'Create');
  assert.equal(c.types.find(t => t.id === field.type)?.name, 'MasterData');
});

test('a case narrows a shared field, fixes values, has its example on the next line; the codec keeps its name', async () => {
  const { collectionFiles } = await import('../src/services/scalaCollection');
  const task = `package acme.crm.domain
package rule.v1

import acme.crm.domain.rule.v1.schema.*
import MasterData.*

object PutRule extends RuleV1:

  final val topicName = "acme-crm-ruleV1.PutRule"
  val descr = "Puts a rule"
  val path  = "PUT: /rules"

  type ServiceIn  = NoInput
  type ServiceOut = NoOutput

  enum In:
    def master: MasterData
    def kind: Option[String]

    case CreateIt(
        key: Long,
        master: Create,
        kind: Option[String] = None
    )
    case UpdateIt(
        id: Long,
        master: Update,
        kind: Option[String] = None
    )
  end In

  object In:
    given ApiSchema[In] = deriveApiSchema
    given InOutCodec[In] = CirceCodec.from(decoder, deriveInOutEncoder("useCase"))

    object CreateIt:
      lazy val example: In.CreateIt =
        In.CreateIt(
          key = 1L,
          master = Create.example
        )
    end CreateIt

    object UpdateIt:
      lazy val example: In.UpdateIt = In.UpdateIt(
        id = 2L,
        master = Update.example
      )
    end UpdateIt
  end In
  type Out = NoOutput
end PutRule
`;
  const schema = `package acme.crm.domain.rule.v1.schema

enum MasterData:
  case Create(name: String)
  case Update(id: Long)

case class Created(key: Option[Long])

object Created:
  given ApiSchema[Created]  = deriveApiSchema
  given InOutCodec[Created] = deriveInOutCodec("useCase")
`;
  const domainTypes = scanFiles([{ path: 'PutRule.scala', text: task }, { path: 'schema/MasterData.scala', text: schema }]).types;
  assert.equal(domainTypes.find(t => t.name === 'Created')?.codecArg, 'useCase');
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-ruleV1.PutRule', name: 'PutRule', kind: 'service', topic: 'acme-crm-ruleV1.PutRule' }] } as never;
  const p = catalogProjects(model)[0];
  const c = collectionFromCatalog(p, p.apis, model);
  const out = collectionFiles(c, model).find(f => f.path.endsWith('/PutRule.scala'))!.content;
  assert.match(out, /case CreateIt\(\n\s+key: Long,\n\s+master: Create,\n\s+kind: Option\[String\] = None\n/);
  assert.match(out, /case UpdateIt\(\n\s+id: Long,\n\s+master: Update,\n\s+kind: Option\[String\] = None\n/);
  assert.match(out, /def master: MasterData\n/);
  assert.match(out, /\nimport MasterData\.\*\n/);
  assert.match(out, /given InOutCodec\[In\] = CirceCodec\.from\(decoder, deriveInOutEncoder\("useCase"\)\)/);
});

test('exampleMinimal: what the example of the code leaves out already gets no line', async () => {
  const { collectionFiles } = await import('../src/services/scalaCollection');
  const task = `package acme.crm.domain
package rule.v1

import acme.crm.domain.rule.v1.schema.*

object GetEntry extends RuleV1:

  final val topicName = "acme-crm-ruleV1.GetEntry"
  val descr = "Reads an entry"
  val path  = "GET: /entries"

  type ServiceIn  = NoInput
  type ServiceOut = Entry

  type In = NoInput
  case class Out(entry: Entry)
end GetEntry
`;
  const schema = `package acme.crm.domain.rule.v1.schema

case class Entry(
    value: Option[String],
    comment: Option[String]
)

object Entry:
  given ApiSchema[Entry]  = deriveApiSchema
  given InOutCodec[Entry] = deriveInOutCodec

  lazy val example = Entry(
    value = Some("a"),
    comment = None
  )

  lazy val exampleMinimal = example.copy(
    value = None
  )
end Entry
`;
  const domainTypes = scanFiles([{ path: 'GetEntry.scala', text: task }, { path: 'schema/Entry.scala', text: schema }]).types;
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-ruleV1.GetEntry', name: 'GetEntry', kind: 'service', topic: 'acme-crm-ruleV1.GetEntry' }] } as never;
  const p = catalogProjects(model)[0];
  const out = collectionFiles(collectionFromCatalog(p, p.apis, model), model).find(f => f.path.endsWith('/schema/Entry.scala'))!.content;
  assert.match(out, /lazy val exampleMinimal = example\.copy\(\n\s+value = None\n\s+\)/);
});
