// What the code of an enum with cases says in its cases comes out again: the description of a
// shared field given per case, a named example value, the value a parameter fixes named in the
// example, and a minimal example that is a call of its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanFiles } from '../src/domainScan';
import { catalogProjects, collectionFromCatalog } from '../src/services/catalogCollections';
import { collectionFiles } from '../src/services/scalaCollection';

const task = `package acme.crm.domain
package client.v1

import acme.crm.domain.client.v1.schema.*

object GetClient extends ClientV1:

  final val topicName = "acme-crm-clientV1.GetClient"
  val descr = "Gets a client"
  val path  = "GET: /clients"

  type ServiceIn  = NoInput
  type ServiceOut = NoOutput

  type In = NoInput

  enum Out:
    def kind: Kind
    def master: Master
    def etag: String

    case person(
        kind: Kind = Kind.person,
        master: Master,
        @description(etagDescr)
        etag: String
    )
    case company(
        kind: Kind = Kind.company,
        master: Master,
        @description("The version of the company.")
        etag: String
    )
  end Out

  object Out:
    given ApiSchema[Out] = deriveApiSchema
    given InOutCodec[Out] = deriveInOutCodec

    object person:
      lazy val example: Out.person = Out.person(
        kind = Kind.person,
        master = Master.example,
        etag = etagExample
      )
      lazy val exampleMinimal: Out.person = Out.person(
        kind = Kind.person,
        master = Master.exampleMinimal.copy(kind = Kind.person),
        etag = etagExample
      )
    end person

    object company:
      lazy val example: Out.company = Out.company(
        master = Master.example,
        etag = etagExample
      )
      lazy val exampleMinimal = example.copy(
        master = Master.exampleMinimal
      )
    end company
  end Out
end GetClient
`;
const schema = `package acme.crm.domain.client.v1.schema

enum Kind:
  case person, company

case class Master(kind: Kind, name: Option[String])

object Master:
  lazy val example = Master(kind = Kind.person, name = Some("Muster"))
  lazy val exampleMinimal = example.copy(name = None)
`;

test('an enum with cases comes out as the code has it', () => {
  const domainTypes = scanFiles([{ path: 'GetClient.scala', text: task }, { path: 'schema/Kind.scala', text: schema }]).types;
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-clientV1.GetClient', name: 'GetClient', kind: 'service', topic: 'acme-crm-clientV1.GetClient' }] } as never;
  const p = catalogProjects(model)[0];
  const c = collectionFromCatalog(p, p.apis, model);
  const out = collectionFiles(c, model).find(f => f.path.endsWith('/GetClient.scala'))!.content;
  // the description stays in the cases - each its own
  assert.match(out, /def etag: String\n/);
  assert.doesNotMatch(out, /@description\([^)]*\)\n\s+def etag/);
  assert.match(out, /case person\([\s\S]*?@description\(etagDescr\)\n\s+etag: String\n/);
  assert.match(out, /case company\([\s\S]*?@description\("The version of the company\."\)\n\s+etag: String\n/);
  // the example: the named value stays a value, the fixed value stays where the code names it
  assert.match(out, /lazy val example: Out\.person = Out\.person\(\n\s+kind = Kind\.person,\n\s+master = Master\.example,\n\s+etag = etagExample\n/);
  assert.match(out, /lazy val example: Out\.company = Out\.company\(\n\s+master = Master\.example,\n\s+etag = etagExample\n/);
  // the minimal example: a call of its own again, a copy stays a copy
  assert.match(out, /lazy val exampleMinimal: Out\.person = Out\.person\(\n\s+kind = Kind\.person,\n\s+master = Master\.exampleMinimal\.copy\(kind = Kind\.person\),\n\s+etag = etagExample\n/);
  assert.match(out, /lazy val exampleMinimal = example\.copy\(\n\s+master = Master\.exampleMinimal\n\s+\)/);
});
