// The Out mappings of a ServiceWorker come back with the collection imported from its project: what
// the code maps in a form FEEL has (`body.results.nonEmpty` → `count(body.results) > 0`), the rest
// stays a suggestion.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanFiles } from '../src/domainScan';
import { catalogProjects, collectionFromCatalog } from '../src/services/catalogCollections';
import { collectionFiles } from '../src/services/scalaCollection';
import { scalaToFeel, workerOutMappings } from '../src/services/workerOutMappings';

const domain = `package acme.geo.domain
package addresses.v1

object GetSearchAddress extends AddressesV1:

  final val topicName = "acme-geo-addressesV1.GetSearchAddress"
  val path = "GET: /search"

  type ServiceIn = NoInput
  type ServiceOut = AddressSearchResult

  case class In(
      searchText: String,
      limit: Option[Int]
  )
  case class Out(
      results: Seq[AddressHit],
      hasAddresses: Boolean,
      hasOneAddress: Boolean,
      text: String,
      special: String
  )
end GetSearchAddress

case class AddressSearchResult(
    results: Seq[AddressHit]
)
case class AddressHit(
    label: String
)
`;

const worker = (mapper: string) => `package acme.geo.worker
package addresses.v1

import WorkerError.*

import acme.geo.domain.addresses.v1.*
import acme.geo.domain.addresses.v1.GetSearchAddress.*

class GetSearchAddressWorker
  extends CompanyServiceWorkerDsl[In, Out, ServiceIn, ServiceOut]:

  lazy val serviceTask = example

  override lazy val method = Method.GET

  def apiUri(in: In) =
    uri"$serviceBasePath/search"

  override def outputMapper(
      out: ServiceResponse[ServiceOut],
      in: In
  ): Either[ServiceMappingError, Out] =
${mapper}
  end outputMapper

end GetSearchAddressWorker
`;

const MAPPER = `    val body = out.outputBody
    Right(
      Out(
        results = body.results,
        hasAddresses = body.results.nonEmpty,
        hasOneAddress = body.results.size == 1,
        text = in.searchText,
        special = body.results.map(_.label).mkString(", ")
      )
    )`;

test('Scala of an outputMapper as FEEL', () => {
  const body = new Map([['body', 'body']]);
  assert.equal(scalaToFeel('body.results', body), 'body.results');
  assert.equal(scalaToFeel('out.outputBody.results'), 'body.results');
  assert.equal(scalaToFeel('body.results.nonEmpty', body), 'count(body.results) > 0');
  assert.equal(scalaToFeel('body.results.isEmpty', body), 'count(body.results) = 0');
  assert.equal(scalaToFeel('body.results.size == 1', body), 'count(body.results) = 1');
  assert.equal(scalaToFeel('body.results.length >= 2', body), 'count(body.results) >= 2');
  assert.equal(scalaToFeel('body.address.flatMap(_.city)', body), 'body.address.city');
  assert.equal(scalaToFeel('in.limit != None'), 'limit != null');
  assert.equal(scalaToFeel('body.results.nonEmpty && !body.closed', body), 'count(body.results) > 0 and not(body.closed)');
  assert.equal(scalaToFeel('(body.a == "X") || body.b', body), 'body.a = "X" or body.b');
  assert.equal(scalaToFeel('3000000000L'), '3000000000');
  assert.equal(scalaToFeel('Some(in.searchText)'), 'searchText');
  // code written by hand: not read
  assert.equal(scalaToFeel('body.results.map(_.label).mkString(", ")', body), null);
  assert.equal(scalaToFeel('helper(body.results)', body), null);
  assert.equal(scalaToFeel('other.results', body), null);
});

test('the mappings of a ServiceWorker file - only the fields it can read', () => {
  assert.deepEqual(workerOutMappings(worker(MAPPER)), {
    pkg: 'acme.geo.domain.addresses.v1', owner: 'GetSearchAddress',
    mappings: {
      results: '= body.results',
      hasAddresses: '= count(body.results) > 0',
      hasOneAddress: '= count(body.results) = 1',
      text: '= searchText',
    },
  });
  // not a ServiceWorker, or no Out built
  assert.equal(workerOutMappings(domain), null);
  assert.equal(workerOutMappings(worker('    Left(ServiceMappingError("no"))')), null);
});

test('imported from the project: the mappings of the code, not only the suggestions', () => {
  const { types } = scanFiles([
    { path: 'acme-geo/01-domain/src/main/scala/acme/geo/domain/addresses/v1/GetSearchAddress.scala', text: domain },
    { path: 'acme-geo/03-worker/src/main/scala/acme/geo/worker/addresses/v1/GetSearchAddressWorker.scala', text: worker(MAPPER) },
  ]);
  const model = {
    version: 1, domainTypes: types,
    services: [{ id: 'acme-geo-addressesV1.GetSearchAddress', name: 'GetSearchAddress', kind: 'service', topic: 'acme-geo-addressesV1.GetSearchAddress' }],
  } as never;
  const p = catalogProjects(model)[0];
  const s = collectionFromCatalog(p, p.apis, model).services[0];
  assert.deepEqual(Object.fromEntries((s.outMappings ?? []).map(m => [m.name, m.expression])), {
    results: '= body.results',
    hasAddresses: '= count(body.results) > 0',
    hasOneAddress: '= count(body.results) = 1',
    text: '= searchText',
  });
  // exported again: the same outputMapper - what was hand-written stays for a human
  const spec = collectionFromCatalog(p, p.apis, model);
  const out = collectionFiles(spec, model).find(f => f.path.endsWith('/GetSearchAddressWorker.scala'))?.content ?? '';
  for (const line of ['results = body.results', 'hasAddresses = body.results.nonEmpty', 'hasOneAddress = body.results.size == 1', 'text = in.searchText'])
    assert.ok(out.includes(line), `${line} in\n${out}`);
});

test('without a worker in the project: the suggestions as before', () => {
  const { types } = scanFiles([{ path: 'GetSearchAddress.scala', text: domain }]);
  const model = {
    version: 1, domainTypes: types,
    services: [{ id: 'acme-geo-addressesV1.GetSearchAddress', name: 'GetSearchAddress', kind: 'service', topic: 'acme-geo-addressesV1.GetSearchAddress' }],
  } as never;
  const p = catalogProjects(model)[0];
  const s = collectionFromCatalog(p, p.apis, model).services[0];
  assert.deepEqual((s.outMappings ?? []).map(m => [m.name, m.expression]), [['results', '= body.results']]);
});
