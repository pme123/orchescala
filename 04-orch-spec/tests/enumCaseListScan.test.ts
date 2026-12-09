// What the scan reads of an enum: a list of cases that goes on in the next lines, and the example
// of a case whose name is in backticks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';

test('a list of cases over several lines: all of them', () => {
  const types = scanScala(`package acme.crm.domain.schema

enum Owner:
  case main, mainAndOthers, // the usual ones
    others,
    none

enum Kind:
  case a, b
  case c
  case a
`, 'schema/Owner.scala');
  assert.deepEqual(types.find(t => t.name === 'Owner')?.values, ['main', 'mainAndOthers', 'others', 'none']);
  assert.deepEqual(types.find(t => t.name === 'Kind')?.values, ['a', 'b', 'c']);
});

test('a case named in backticks: its example in its companion is read', () => {
  const types = scanScala(`package acme.crm.domain.schema

enum Doc:
  case \`Letter-A\`(
      title: String,
      amount: BigDecimal
  )
  case Plain(name: String)
end Doc

object Doc:
  object \`Letter-A\`:
    lazy val example: Doc.\`Letter-A\` =
      Doc.\`Letter-A\`(
        title = "Dear",
        amount = BigDecimal("4530.00")
      )

    lazy val exampleMinimal: Doc.\`Letter-A\` = example.copy(amount = BigDecimal(0))
  end \`Letter-A\`

  object Plain:
    lazy val example: Doc.Plain = Doc.Plain(name = "x")
  end Plain
end Doc
`, 'schema/Doc.scala');
  const doc = types.find(t => t.name === 'Doc')!;
  assert.deepEqual(doc.cases?.map(c => c.name), ['`Letter-A`', 'Plain']);
  assert.deepEqual(doc.cases?.[0].fields?.map(f => f.example), ['"Dear"', 'BigDecimal("4530.00")']);
  assert.deepEqual(doc.cases?.[1].fields?.map(f => f.example), ['"x"']);
  // the minimal example after a blank line: what it sets
  assert.deepEqual(doc.cases?.[0].minimals, { amount: 'BigDecimal(0)' });
});

test('an enum with its own encoder and decoder: the export writes the codecs of the cases as the code names them - no codec, no decoder of the enum', async () => {
  const { scanFiles } = await import('../src/domainScan');
  const { catalogProjects, collectionFromCatalog } = await import('../src/services/catalogCollections');
  const { collectionFiles } = await import('../src/services/scalaCollection');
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

  case class Out(doc: Doc)
  object Out:
    lazy val example = Out(doc = Doc.Plain.example)
end GetClient
`;
  const doc = `package acme.crm.domain.client.v1.schema

enum Doc:
  case \`Letter-A\`(
      title: String,
      amount: BigDecimal
  )
  case Plain(name: String)
  case Nothing(
  )
end Doc

object Doc:
  given ApiSchema[Doc] = deriveApiSchema

  given InOutCodec[\`Letter-A\`] = deriveInOutCodec
  given InOutCodec[Plain]      = deriveInOutCodec
  given InOutCodec[Nothing]    = deriveInOutCodec

  given encoder: InOutEncoder[Doc] = Encoder.instance:
    case doc: \`Letter-A\` => doc.asJson
    case doc: Plain      => doc.asJson
    case doc: Nothing    => doc.asJson

  object \`Letter-A\`:
    lazy val example: Doc.\`Letter-A\` =
      Doc.\`Letter-A\`(
        amount = BigDecimal("4530.00"),
        title = "Dear"
      )
  end \`Letter-A\`

  object Plain:
    lazy val example: Doc.Plain = Doc.Plain(name = "x")
  end Plain

  def decoder(kind: String): InOutDecoder[Doc] =
    new Decoder[Doc]:
      final def apply(c: HCursor): Decoder.Result[Doc] = c.as[Plain]
end Doc
`;
  const domainTypes = scanFiles([{ path: 'GetClient.scala', text: task }, { path: 'schema/Doc.scala', text: doc }]).types;
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-clientV1.GetClient', name: 'GetClient', kind: 'service', topic: 'acme-crm-clientV1.GetClient' }] } as never;
  const p = catalogProjects(model)[0];
  const out = collectionFiles(collectionFromCatalog(p, p.apis, model), model).find(f => f.path.endsWith('/Doc.scala'))!.content;
  assert.match(out, /given InOutCodec\[`Letter-A`\] = deriveInOutCodec\n/);
  assert.match(out, /given InOutCodec\[Plain\] = deriveInOutCodec\n/);
  assert.match(out, /given InOutCodec\[Nothing\] = deriveInOutCodec\n/);
  assert.doesNotMatch(out, /given InOutCodec\[Doc[\].]/);
  assert.doesNotMatch(out, /CirceCodec|decoder/);
  // a case with brackets and no parameter stays one; the example in the order of the code
  assert.match(out, /\n  case Nothing\(\)\n/);
  assert.match(out, /Doc\.`Letter-A`\(\n\s+amount = BigDecimal\("4530\.00"\),\n\s+title = "Dear"\n/);
});

test('a codec of the enum in a form of the code\'s own, an example with an unnamed argument and no minimal example: read as they are', () => {
  const types = scanScala(`package acme.crm.domain.schema

enum Doc:
  case Plain(master: Doc.Plain.Master)
  case Other(name: String)
end Doc

object Doc:
  given ApiSchema[Doc]  = deriveApiSchema
  given InOutCodec[Doc] = CirceCodec.from(deriveInOutDecoder, encoder)

  given InOutCodec[Plain] = deriveInOutCodec
  given InOutCodec[Other] = deriveInOutCodec

  object Plain:
    lazy val example = Plain(
      Master.example
    )
  end Plain

  object Other:
    lazy val example        = Other(name = "x")
    lazy val exampleMinimal = example
  end Other
end Doc
`, 'schema/Doc.scala');
  const doc = types.find(t => t.name === 'Doc')!;
  assert.equal(doc.codecCode, 'CirceCodec.from(deriveInOutDecoder, encoder)');
  assert.equal(doc.ownCodec, undefined);
  const [plain, other] = doc.cases!;
  assert.deepEqual([plain.codec, plain.examplePositional, plain.noMinimal], ['Plain', 1, true]);
  assert.deepEqual([other.codec, other.examplePositional, other.noMinimal], ['Other', undefined, undefined]);
});
