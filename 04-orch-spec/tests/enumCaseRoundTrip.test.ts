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
  assert.match(out, /lazy val exampleMinimal = example\.copy\(\n\s+master = Master\.exampleMinimal\n\s+\)/);  // the companion of the enum has no example of its own in the code: none here, the task names the first case
  assert.doesNotMatch(out, /lazy val example: Out = /);
  assert.match(out, /out = Out\.person\.example\.asInstanceOf\[Out\],/);
  assert.match(out, /out = Out\.person\.exampleMinimal\.asInstanceOf\[Out\],/);
});

test('a service comes out as the code has it: a body of its own, a named list, a class without fields, described cases', () => {
  const put = `package acme.crm.domain
package client.v1

import acme.crm.domain.client.v1.schema.*

object PutClient extends ClientV1:

  final val topicName = "acme-crm-clientV1.PutClient"
  val descr = "Puts a client"
  val path  = "PUT: /clients"

  case class In(change: Change)
  case class Out()

  enum ServiceIn:
    case create(name: String)
    case update(id: Long)
  end ServiceIn

  object ServiceIn:
    given InOutCodec[ServiceIn] = deriveInOutCodec
  end ServiceIn

  type ServiceOut = Clients
end PutClient
`;
  const more = `package acme.crm.domain.client.v1.schema

type Clients = Seq[Client]

case class Client(name: String, city: Option[String])

object Client:
  lazy val example = Client(
    "Muster",
    city = Some("Bern")
  )

enum Change:
  def note: Option[String]

  @description(
    "A new client. "
  ) case Create(
      name: String,
      note: Option[String]
  ) extends Change
  case Update(id: Long, note: Option[String])
end Change

object Change:
  object Create:
    lazy val example: Create = Create(
      name = "Muster",
      note = None
    )
    lazy val exampleMinimal = example
  end Create
end Change
`;
  const domainTypes = scanFiles([{ path: 'PutClient.scala', text: put }, { path: 'schema/Client.scala', text: more }]).types;
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-clientV1.PutClient', name: 'PutClient', kind: 'service', topic: 'acme-crm-clientV1.PutClient' }] } as never;
  const p = catalogProjects(model)[0];
  const c = collectionFromCatalog(p, p.apis, model);
  const files = collectionFiles(c, model);
  const out = files.find(f => f.path.endsWith('/PutClient.scala'))!.content;
  // the enum of the service object is the code's: neither a type nor a companion in the export
  assert.doesNotMatch(out, /type ServiceIn\b/);
  assert.doesNotMatch(out, /object ServiceIn:/);
  assert.match(out, /type ServiceOut = Clients\n/);
  assert.match(out, /case class Out\(\s*\)/);
  assert.doesNotMatch(out, /type Out = NoOutput/);
  // the argument the example does not name stays without its name
  assert.match(files.find(f => f.path.endsWith('/Client.scala'))?.content ?? '', /lazy val example = Client\(\n\s+"Muster",\n\s+city = Some\("Bern"\)\n/);
  // a class without fields: its minimal example is that class again
  assert.match(out, /lazy val exampleMinimal = Out\(\)/);
  const change = files.find(f => f.path.endsWith('/Change.scala'))?.content ?? '';
  assert.match(change, /@description\("A new client\."\)\n\s+case Create\(/);
  assert.match(change, /lazy val example: Create = Create\(\n\s+name = "Muster",\n\s+note = None\n/);
  assert.match(change, /object Create:[\s\S]*?lazy val exampleMinimal = example\n/);
});
