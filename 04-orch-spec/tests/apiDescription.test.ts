// The description of an API is in its super trait file (`ClientV1.scala`): the import and the
// Abgleich read it - the text in the trait wins over the one of the object; the export writes it
// into the object and lets the trait refer to it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanApiDescription, scanFiles } from '../src/domainScan';
import { catalogProjects, collectionFromCatalog, syncWithCatalog, withProjectDomain } from '../src/services/catalogCollections';
import { collectionFiles } from '../src/services/scalaCollection';

const superTrait = (inObject: string, inTrait: string) => `package acme.crm.domain
package client.v1

object ClientV1:

  final val serviceVersion = "1.0"
  final val serviceLabel = "Client"

${inObject}
  val externalDoc = ""
  val externalUrl = "http://localhost/clients/api/v1"

trait ClientV1
  extends CompanyBpmnServiceTaskDsl:
  final val serviceLabel = ClientV1.serviceLabel
  val serviceVersion = ClientV1.serviceVersion
${inTrait}end ClientV1
`;

const inTrait = `  lazy val description   = Some(
    """**Product number:** X.1
      |
      |Clients can be read with this interface:
      |- Reading of a client
      |""".stripMargin
  )
`;
const fromTrait = '**Product number:** X.1\n\nClients can be read with this interface:\n- Reading of a client';

const service = `package acme.crm.domain
package client.v1

object GetClient extends ClientV1:

  final val topicName = "acme-crm-clientV1.GetClient"
  val descr: String = "Reads a client"
  val path = "GET: /clients/{clientKey}"

  type ServiceIn = NoInput
  type ServiceOut = NoOutput

  case class In(clientKey: Long)
  case class Out(name: String)
end GetClient
`;

test('the scan: the text of the trait wins over the one of the object', () => {
  assert.equal(scanApiDescription(superTrait('  val description: String = ""', inTrait))?.descr, fromTrait);
  assert.equal(scanApiDescription(superTrait('  val description: String = "From the object"', inTrait))?.descr, fromTrait);
  assert.equal(scanApiDescription(superTrait('  val description: String = ""', inTrait))?.pkg, 'acme.crm.domain.client.v1');
});

test('the scan: without a text in the trait the one of the object - a reference to the object is no text', () => {
  assert.equal(scanApiDescription(superTrait('  val description: String = "From the object"', ''))?.descr, 'From the object');
  assert.equal(scanApiDescription(superTrait('  val description: String = "From the object"', '  lazy val description = ClientV1.description\n'))?.descr, 'From the object');
  const multi = '  val description: String =\n    """First\n      |second\n      |""".stripMargin';
  assert.equal(scanApiDescription(superTrait(multi, '  lazy val description = ClientV1.description\n'))?.descr, 'First\nsecond');
  // the older generator: an Option in the object
  assert.equal(scanApiDescription(superTrait('  val description = Some("""An option""".stripMargin)', ''))?.descr, 'An option');
});

test('the scan: nothing where there is no text, and not in a ServiceTask object', () => {
  // no description - label and version of the super trait are still read
  assert.equal(scanApiDescription(superTrait('  val description: String = ""', ''))?.descr ?? '', '');
  assert.equal(scanApiDescription(superTrait('  val description = None', '  lazy val description = ClientV1.description\n'))?.descr ?? '', '');
  assert.equal(scanApiDescription(service), null);
});

const modelOf = (trait: string, task = service) => {
  const { types } = scanFiles([{ path: 'client/v1/ClientV1.scala', text: trait }, { path: 'client/v1/GetClient.scala', text: task }]);
  return withProjectDomain(null, types);
};

test('the import and the Abgleich: the descriptions of the code win - of the collection (super trait) and of a service (descr)', () => {
  const model = modelOf(superTrait('  val description: String = ""', inTrait));
  const project = catalogProjects(model)[0];
  const c = collectionFromCatalog(project, project.apis, model);
  assert.equal(c.description, fromTrait);
  // the export: the text in the object, the trait refers to it
  const trait = collectionFiles(c).find(f => f.path.endsWith('/ClientV1.scala'))!.content;
  assert.match(trait, /object ClientV1:[\s\S]*\n {2}val description: String =\n {4}"""\*\*Product number:\*\* X\.1\n[\s\S]*\ntrait ClientV1/);
  assert.match(trait, /\n {2}lazy val description = ClientV1\.description\nend ClientV1/);
  // the Abgleich: what the code says wins - the export would write the collection's text over it
  const { description: _, ...empty } = c;
  assert.equal(syncWithCatalog(empty, model)!.spec.description, fromTrait);
  // label and version of the super trait: read with it, written again by the export
  const info = scanApiDescription(superTrait('  val description: String = ""', inTrait))!;
  assert.equal(c.serviceLabel, info.label);
  assert.equal(c.source?.version, info.version);
  assert.ok(info.label && trait.includes(`final val serviceLabel = "${info.label}"`), trait);
  assert.ok(info.version && trait.includes(`final val serviceVersion = "${info.version}"`), trait);
  assert.equal(syncWithCatalog({ ...c, description: 'Own' }, model)!.spec.description, fromTrait);
  // so with the `descr` of a service - and it is listed as changed
  const own = { ...c, services: c.services.map(s => ({ ...s, description: 'From an OpenAPI\n\nwith more text' })) };
  const synced = syncWithCatalog(own, model)!;
  assert.equal(synced.spec.services[0].description, 'Reads a client');
  assert.deepEqual(synced.updated, ['GetClient']);
  // where the code says nothing, the collection's text stays
  const silent = modelOf(superTrait('  val description: String = ""', ''), service.replace('  val descr: String = "Reads a client"\n', ''));
  const kept = syncWithCatalog({ ...own, description: 'Own' }, silent)!.spec;
  assert.equal(kept.description, 'Own');
  assert.equal(kept.services[0].description, 'From an OpenAPI\n\nwith more text');
  // and back: what the export wrote reads the same
  assert.equal(scanApiDescription(trait)?.descr, fromTrait);
});
