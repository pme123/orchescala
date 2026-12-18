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
  const body = new Map([['body', 'body'], ['in', 'in']] as const);
  assert.equal(scalaToFeel('body.results', body), 'body.results');
  assert.equal(scalaToFeel('out.outputBody.results'), 'body.results');
  assert.equal(scalaToFeel('body.results.nonEmpty', body), 'count(body.results) > 0');
  assert.equal(scalaToFeel('body.results.isEmpty', body), 'count(body.results) = 0');
  assert.equal(scalaToFeel('body.results.size == 1', body), 'count(body.results) = 1');
  assert.equal(scalaToFeel('body.results.length >= 2', body), 'count(body.results) >= 2');
  assert.equal(scalaToFeel('body.address.flatMap(_.city)', body), 'body.address.city');
  assert.equal(scalaToFeel('in.limit != None'), 'limit != null');
  assert.equal(scalaToFeel('in.a == in.b == in.c'), null); // `(a == b) == c` in Scala
  assert.equal(scalaToFeel('in.a -> in.b'), null);
  assert.equal(scalaToFeel('body.results.nonEmpty && !body.closed', body), 'count(body.results) > 0 and not(body.closed)');
  assert.equal(scalaToFeel('(body.a == "X") || body.b', body), '(body.a = "X") or body.b');
  assert.equal(scalaToFeel('3000000000L'), '3000000000');
  assert.equal(scalaToFeel('Some(in.searchText)'), 'searchText');
  // code written by hand: not read
  assert.equal(scalaToFeel('body.results.map(_.label).mkString(", ")', body), null);
  assert.equal(scalaToFeel('helper(body.results)', body), null);
  assert.equal(scalaToFeel('other.results', body), null);
});

test('FEEL binds `and` tighter than `or`: a part that is an `or`, `and` or comparison stays in parentheses', () => {
  const body = new Map([['body', 'body'], ['in', 'in']] as const);
  assert.equal(scalaToFeel('(body.a || body.b) && body.c', body), '(body.a or body.b) and body.c');
  assert.equal(scalaToFeel('body.a || body.b && body.c', body), 'body.a or (body.b and body.c)');
  assert.equal(scalaToFeel('(body.a || body.b) == body.c', body), '(body.a or body.b) = body.c');
  assert.equal(scalaToFeel('body.a == 1 && body.b', body), '(body.a = 1) and body.b');
  // `!a == b` is `(!a) == b` in Scala
  assert.equal(scalaToFeel('!body.a == body.b', body), 'not(body.a) = body.b');
});

test('`body` only as the method binds it - another value of that name is not the response', () => {
  assert.equal(scalaToFeel('body.results'), null);
  assert.equal(scalaToFeel('out.outputBody.results'), 'body.results');
  assert.equal(scalaToFeel('r.outputBody.results', new Map([['r', 'out']] as const)), 'body.results');
  const other = worker(`    val body = helper(out)
    Right(
      Out(
        results = body.results,
        hasAddresses = out.outputBody.results.nonEmpty,
        hasOneAddress = false,
        text = in.searchText,
        special = ""
      )
    )`);
  assert.deepEqual(workerOutMappings(other)?.mappings, {
    hasAddresses: '= count(body.results) > 0', hasOneAddress: '= false', text: '= searchText', special: '= ""',
  });
});

test('the method ends where the next member starts - also with braces or another indentation', () => {
  const layout = (code: string) => `package acme.geo.worker
import acme.geo.domain.addresses.v1.GetSearchAddress.*
class GetSearchAddressWorker extends CompanyServiceWorkerDsl[In, Out, ServiceIn, ServiceOut] {
${code}
}
`;
  const braces = layout(`    override def outputMapper(resp: ServiceResponse[ServiceOut], input: In): Either[ServiceMappingError, Out] = {
        val b = resp.outputBody
        Right(Out(results = b.results, hasAddresses = b.results.nonEmpty, hasOneAddress = false, text = input.searchText, special = ""))
    }

    def other(in: In) = Out(results = Seq.empty, hasAddresses = in.limit.isEmpty, hasOneAddress = true, text = "", special = "")`);
  assert.deepEqual(workerOutMappings(braces)?.mappings, {
    results: '= body.results', hasAddresses: '= count(body.results) > 0', hasOneAddress: '= false', text: '= searchText', special: '= ""',
  });
  // the Out of another method is not the one of the outputMapper
  const empty = layout(`    override def outputMapper(out: ServiceResponse[ServiceOut], in: In): Either[ServiceMappingError, Out] =
      Left(ServiceMappingError("no"))

    def other(in: In) = Out(results = Seq.empty, hasAddresses = true, hasOneAddress = true, text = "", special = "")`);
  assert.equal(workerOutMappings(empty), null);
});

test('the mappings of a ServiceWorker file - only the fields it can read', () => {
  assert.deepEqual(workerOutMappings(worker(MAPPER)), {
    owners: [{ pkg: 'acme.geo.domain.addresses.v1', owner: 'GetSearchAddress' }],
    byName: true,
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

test('another object imported whole (`CollectionConverters.*`) - the mappings still go to the service object', () => {
  const { types } = scanFiles([
    { path: 'GetSearchAddress.scala', text: domain },
    { path: 'GetSearchAddressWorker.scala', text: worker(MAPPER).replace('import WorkerError.*', 'import WorkerError.*\nimport scala.jdk.CollectionConverters.*') },
  ]);
  const model = {
    version: 1, domainTypes: types,
    services: [{ id: 'acme-geo-addressesV1.GetSearchAddress', name: 'GetSearchAddress', kind: 'service', topic: 'acme-geo-addressesV1.GetSearchAddress' }],
  } as never;
  const p = catalogProjects(model)[0];
  const s = collectionFromCatalog(p, p.apis, model).services[0];
  assert.equal(s.outMappings?.find(m => m.name === 'hasAddresses')?.expression, '= count(body.results) > 0');
});

test('a worker importing another service object whole: the mappings go to the object it is named after', () => {
  const other = `package acme.geo.domain
package addresses.v1

object GetOther extends AddressesV1:
  final val topicName = "acme-geo-addressesV1.GetOther"
  val path = "GET: /other"
  type ServiceIn = NoInput
  type ServiceOut = NoOutput
  case class In(searchText: String)
  case class Out(text: String)
end GetOther
`;
  const imports = 'import acme.geo.domain.addresses.v1.GetOther.*\nimport acme.geo.domain.addresses.v1.GetSearchAddress.*';
  const w = worker(MAPPER).replace('import acme.geo.domain.addresses.v1.GetSearchAddress.*', imports);
  assert.deepEqual(workerOutMappings(w)?.owners, [{ pkg: 'acme.geo.domain.addresses.v1', owner: 'GetSearchAddress' }]);
  const { types } = scanFiles([{ path: 'GetOther.scala', text: other }, { path: 'GetSearchAddress.scala', text: domain }, { path: 'W.scala', text: w }]);
  assert.equal(types.find(t => t.owner === 'GetOther' && t.ownerOutMappings), undefined);
  assert.ok(types.find(t => t.owner === 'GetSearchAddress')?.ownerOutMappings);
});

test('a worker only importing the object does not win over the one named after it - whatever the file order', () => {
  const helper = worker(MAPPER.replace('body.results.nonEmpty', 'body.results.isEmpty'))
    .replace(/GetSearchAddressWorker/g, 'HelperWorker');
  assert.equal(workerOutMappings(helper)?.byName, false);
  for (const files of [
    [{ path: 'A.scala', text: helper }, { path: 'B.scala', text: worker(MAPPER) }],
    [{ path: 'A.scala', text: worker(MAPPER) }, { path: 'B.scala', text: helper }],
  ]) {
    const { types } = scanFiles([{ path: 'GetSearchAddress.scala', text: domain }, ...files]);
    assert.equal(types.find(t => t.owner === 'GetSearchAddress')?.ownerOutMappings?.hasAddresses, '= count(body.results) > 0');
  }
});

test('a worker not named after its object: only with a single service object, two of them that differ claim none', () => {
  const other = `package acme.geo.domain
package addresses.v1

object GetOther extends AddressesV1:
  final val topicName = "acme-geo-addressesV1.GetOther"
  val path = "GET: /other"
  type ServiceIn = NoInput
  type ServiceOut = NoOutput
  case class In(searchText: String)
  case class Out(hasAddresses: Boolean)
end GetOther
`;
  const renamed = (mapper: string) => worker(mapper).replace(/GetSearchAddressWorker/g, 'RenamedWorker');
  const mapped = (files: Array<{ path: string; text: string }>) => {
    const { types } = scanFiles([{ path: 'GetOther.scala', text: other }, { path: 'GetSearchAddress.scala', text: domain }, ...files]);
    return Object.fromEntries(['GetSearchAddress', 'GetOther'].map(o => [o, types.find(t => t.owner === o && t.ownerOutMappings)?.ownerOutMappings?.hasAddresses]));
  };
  // a single service object (and an object that is none): it is that one
  const single = renamed(MAPPER).replace('import acme.geo.domain.addresses.v1.GetSearchAddress.*',
    'import scala.jdk.CollectionConverters.*\nimport acme.geo.domain.addresses.v1.GetSearchAddress.*');
  assert.deepEqual(mapped([{ path: 'W.scala', text: single }]), { GetSearchAddress: '= count(body.results) > 0', GetOther: undefined });
  // two service objects: not clear whose Out it builds - neither gets its mappings
  const both = renamed(MAPPER).replace('import acme.geo.domain.addresses.v1.GetSearchAddress.*',
    'import acme.geo.domain.addresses.v1.GetOther.*\nimport acme.geo.domain.addresses.v1.GetSearchAddress.*');
  assert.deepEqual(mapped([{ path: 'W.scala', text: both }]), { GetSearchAddress: undefined, GetOther: undefined });
  // two such workers of one object: the same mappings count, different ones in either file order not
  const differing = renamed(MAPPER.replace('body.results.nonEmpty', 'body.results.isEmpty')).replace(/RenamedWorker/g, 'OtherWorker');
  assert.deepEqual(mapped([{ path: 'A.scala', text: single }, { path: 'B.scala', text: single }]).GetSearchAddress, '= count(body.results) > 0');
  for (const files of [
    [{ path: 'A.scala', text: single }, { path: 'B.scala', text: differing }],
    [{ path: 'A.scala', text: differing }, { path: 'B.scala', text: single }],
  ]) assert.equal(mapped(files).GetSearchAddress, undefined);
});

test('CRLF line ends and a field named like a property of every object', () => {
  assert.equal(workerOutMappings(worker(MAPPER).replace(/\n/g, '\r\n'))?.mappings.hasAddresses, '= count(body.results) > 0');
  const { types } = scanFiles([
    { path: 'GetSearchAddress.scala', text: domain.replace('      special: String', '      special: String,\n      constructor: String') },
    { path: 'W.scala', text: worker(MAPPER) },
  ]);
  const model = {
    version: 1, domainTypes: types,
    services: [{ id: 'acme-geo-addressesV1.GetSearchAddress', name: 'GetSearchAddress', kind: 'service', topic: 'acme-geo-addressesV1.GetSearchAddress' }],
  } as never;
  const p = catalogProjects(model)[0];
  const s = collectionFromCatalog(p, p.apis, model).services[0];
  for (const m of s.outMappings ?? []) assert.equal(typeof m.expression, 'string', m.name);
  assert.equal(s.outMappings?.find(m => m.name === 'constructor'), undefined);
});

test('`count` only on a list that is always there - not on an Option, not `.length` of a text', () => {
  const domainWith = domain.replace('    results: Seq[AddressHit]\n)', '    results: Seq[AddressHit],\n    maybe: Option[Seq[AddressHit]],\n    name: String\n)');
  const { types } = scanFiles([
    { path: 'GetSearchAddress.scala', text: domainWith },
    { path: 'GetSearchAddressWorker.scala', text: worker(`    val body = out.outputBody
    Right(
      Out(
        results = body.results,
        hasAddresses = body.maybe.nonEmpty,
        hasOneAddress = body.name.length == 1,
        text = in.searchText,
        special = ""
      )
    )`) },
  ]);
  const model = {
    version: 1, domainTypes: types,
    services: [{ id: 'acme-geo-addressesV1.GetSearchAddress', name: 'GetSearchAddress', kind: 'service', topic: 'acme-geo-addressesV1.GetSearchAddress' }],
  } as never;
  const p = catalogProjects(model)[0];
  const s = collectionFromCatalog(p, p.apis, model).services[0];
  assert.deepEqual(Object.fromEntries((s.outMappings ?? []).map(m => [m.name, m.expression])), {
    results: '= body.results', text: '= searchText', special: '= ""',
  });
});

test('several `Out(…)` (branches of an `if` or `match`): no mappings - the first branch does not always hold', () => {
  const branches = `    val body = out.outputBody
    if body.results.isEmpty then Right(Out(results = Seq.empty, hasAddresses = false, hasOneAddress = false, text = "", special = ""))
    else Right(Out(results = body.results, hasAddresses = true, hasOneAddress = body.results.size == 1, text = in.searchText, special = ""))`;
  assert.equal(workerOutMappings(worker(branches)), null);
  const guarded = `    val body = out.outputBody
    if body.results.size > 100 then Left(ServiceMappingError("too many"))
    else Right(Out(results = body.results, hasAddresses = true, hasOneAddress = false, text = in.searchText, special = ""))`;
  assert.equal(workerOutMappings(worker(guarded))?.mappings.results, '= body.results');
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
