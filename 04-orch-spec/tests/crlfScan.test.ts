// A Scala file written on Windows (`\r\n`) reads like one with `\n`: its types, enum cases,
// example values and the description of its API (see unixLines in domainScan.ts). These scanners
// read `\r\n` also without it - the tests keep it so; the type mappers needed it (mapperScan.test.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanApiDescription, scanDefaults, scanFiles, scanScala, unixLines } from '../src/domainScan';

const crlf = (s: string) => s.replace(/\n/g, '\r\n');

const domain = `package acme.crm.domain
package client.v1.schema

import java.time.LocalDate

/** A client */
case class Client(
    /** its id */
    id: String,
    kind: ClientType = ClientType.privateIndividual,
    birthDate: Option[LocalDate] = None
)

enum ClientType:
  case privateIndividual, companiesAndOther

lazy val defaultClientId: String = "c-1"
val defaultAmount = BigDecimal("10.5")
`;

const mappers = `package acme.crm.domain
package client.v1.schema

object ClientV1TypeMappers:
  extension (x: ClientKind) def toClientType: ClientType =
    x match
      case ClientKind.Person => ClientType.privateIndividual
`;

const api = `package acme.crm.domain
package client.v1

object ClientV1:
  final val serviceLabel = "Client"
  lazy val description = """Reading of a client"""

trait ClientV1
  extends CompanyBpmnServiceTaskDsl:
  final val serviceLabel = ClientV1.serviceLabel
end ClientV1
`;

test('a file with \\r\\n: the same types and enum cases as with \\n', () => {
  const lf = scanScala(domain, 'Client.scala');
  assert.ok(lf.some(t => t.name === 'Client') && lf.some(t => t.name === 'ClientType'));
  assert.deepEqual(scanScala(crlf(domain), 'Client.scala'), lf);
});

test('a file with \\r\\n: the same example values as with \\n', () => {
  const lf = scanDefaults(domain);
  assert.deepEqual(lf.map(d => d.name), ['defaultClientId', 'defaultAmount']);
  assert.deepEqual(scanDefaults(crlf(domain)), lf);
});

test('a file with \\r\\n: the same description of its API as with \\n', () => {
  const lf = scanApiDescription(api);
  assert.equal(lf?.descr, 'Reading of a client');
  assert.deepEqual(scanApiDescription(crlf(api)), lf);
});

test('scanFiles reads a file with \\r\\n as with \\n - its types, example values and API description', () => {
  const lf = scanFiles([{ path: 'a/Client.scala', text: domain }, { path: 'a/ClientV1.scala', text: api }]);
  const cr = scanFiles([{ path: 'a/Client.scala', text: crlf(domain) }, { path: 'a/ClientV1.scala', text: crlf(api) }]);
  assert.ok(lf.types.length > 0 && lf.defaults.length > 0);
  assert.deepEqual(cr, lf);
});

test('unixLines: \\r\\n and a lone \\r (old Mac) become \\n, a text with \\n stays as it is', () => {
  assert.equal(unixLines('a\r\nb\rc\nd'), 'a\nb\nc\nd');
  assert.equal(unixLines(domain), domain);
  assert.deepEqual(scanDefaults(domain.replace(/\n/g, '\r')), scanDefaults(domain));
});

test('a file saved with a byte order mark (Windows) keeps its package - its types and mappers are found', () => {
  const bom = `\uFEFF${crlf(domain)}`;
  assert.equal(unixLines(bom), domain);
  const r = scanFiles([{ path: 'a/Client.scala', text: bom }, { path: 'a/ClientTypeMappers.scala', text: `\uFEFF${crlf(mappers)}` }]);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.types, scanFiles([{ path: 'a/Client.scala', text: domain }]).types);
  assert.deepEqual(r.mappers.map(m => `${m.pkg}.${m.object}.${m.method}`), ['acme.crm.domain.client.v1.schema.ClientV1TypeMappers.toClientType']);
});
