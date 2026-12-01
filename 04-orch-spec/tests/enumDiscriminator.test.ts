// An enum with fields whose companion derives the codec (`given InOutCodec[Party] =
// deriveInOutCodec`): the JSON names the case (`type`). The scan reads that, the export writes the
// derived codec again - not a decoder of its own that chooses the case by its fields.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { indexTypes, renderType } from '../src/scala';
import type { TypeDef } from '../src/types';

const source = (codec: string) => `package acme.demo.domain.openAccount.v1.schema

enum Party:
  case person(name: String)
  case company(name: String, uid: String)
end Party

object Party:
  given ApiSchema[Party]  = deriveApiSchema
  given InOutCodec[Party] = ${codec}

  object person:
    given InOutCodec[person] = deriveInOutCodec
    lazy val example = person(name = "Muster")
end Party
`;
const discriminatorOf = (codec: string) => scanScala(source(codec), 'Party.scala').find(t => t.name === 'Party')?.discriminator;

test('the scan: the derived codec of the enum names its discriminator - that of a case does not', () => {
  assert.equal(discriminatorOf('deriveInOutCodec'), 'type');
  assert.equal(discriminatorOf('deriveInOutCodec("kind")'), 'kind');
  assert.equal(discriminatorOf('deriveInOutCodec(discriminator = "kind")'), 'kind');
  assert.equal(discriminatorOf('CirceCodec.from(decoder, deriveInOutEncoder)'), undefined);
});

const party = (discriminator?: string): TypeDef => ({
  id: 't-party', name: 'Party', kind: 'enum', ...(discriminator ? { discriminator } : {}),
  values: [
    { name: 'person', fields: [{ id: 'f1', name: 'name', type: 'String' }] },
    { name: 'company', fields: [{ id: 'f2', name: 'name', type: 'String' }, { id: 'f3', name: 'uid', type: 'String' }] },
  ],
});
const render = (t: TypeDef) => renderType(t, indexTypes([t], null));

test('the export: with a discriminator the codec is derived - no decoder of its own', () => {
  const scala = render(party('type'));
  assert.match(scala, /  given InOutCodec\[Party\] = deriveInOutCodec\n/);
  assert.doesNotMatch(scala, /decoder|InOutDecoder|TODO/);
  assert.match(render(party('kind')), /  given InOutCodec\[Party\] = deriveInOutCodec\(discriminator = "kind"\)\n/);
});

test('the export: without one the JSON names no case - the decoder chooses it, as before', () => {
  const scala = render(party());
  assert.match(scala, /given InOutCodec\[Party\] = CirceCodec\.from\(decoder, deriveInOutEncoder\)/);
  assert.match(scala, /private lazy val decoder: InOutDecoder\[Party\]/);
});
