// An ADT (`enum Out` with fields per case): the JSON names no case (no discriminator), so
// the codec is `CirceCodec.from(decoder, deriveInOutEncoder)` — with a decoder per case and
// an own decoder that chooses the case.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexTypes, renderType } from '../src/scala';
import type { TypeDef } from '../src/types';

const person: TypeDef = { id: 'p', name: 'MultipleNaturalPerson2', kind: 'case', fields: [{ id: 'pf', name: 'name', type: 'String' }] } as unknown as TypeDef;

test('without a field that names the case: the case by the required field only it has', () => {
  const out: TypeDef = { id: 'out', name: 'Out', kind: 'enum', values: [
    { name: 'Standard', fields: [{ id: 'f1', name: 'multipleNaturalPersons', type: 'p', collection: true }] },
    { name: 'ClientKey', fields: [{ id: 'f2', name: 'multipleNaturalPerson', type: 'p' }, { id: 'f3', name: 'clientKey', type: 'Long' }] },
    { name: 'Nothing', fields: [] },
  ] } as unknown as TypeDef;
  const scala = renderType(out, indexTypes([out, person]));
  assert.match(scala, /  given ApiSchema\[Out\]  = deriveApiSchema\n  given InOutCodec\[Out\] = CirceCodec\.from\(decoder, deriveInOutEncoder\)\n/);
  // a codec per case - the decoder reads a case with it, a refined list of the case writes it with it
  assert.match(scala, /  given InOutCodec\[Out\.Standard\] = deriveInOutCodec\n  given InOutCodec\[Out\.ClientKey\] = deriveInOutCodec\n\n/);
  // a case without fields has none of its own
  assert.doesNotMatch(scala, /InOut(Decoder|Codec)\[Out\.Nothing\]/);
  assert.ok(scala.includes([
    '  private lazy val decoder: InOutDecoder[Out] = (c: HCursor) =>',
    '    // the case by the field only it has (a null counts as missing)',
    '    def has(field: String) = c.downField(field).focus.exists(!_.isNull)',
    '    if has("multipleNaturalPersons") then customDecodeAccumulating[Out.Standard](c)',
    '    else if has("multipleNaturalPerson") then customDecodeAccumulating[Out.ClientKey](c)',
    '    else Right(Out.Nothing)',
  ].join('\n')), scala);
  // no decoder of a case next to its codec, no schema of a case
  assert.doesNotMatch(scala, /InOutDecoder\[Out\.|ApiSchema\[Out\./);
});

test('no field only one case has: the cases are tried — the one that needs more first', () => {
  const out: TypeDef = { id: 'out', name: 'Out', kind: 'enum', values: [
    { name: 'Short', fields: [{ id: 'f1', name: 'name', type: 'String' }] },
    { name: 'Long', fields: [{ id: 'f2', name: 'name', type: 'String' }, { id: 'f3', name: 'note', type: 'String', optional: true }] },
    { name: 'Other', fields: [{ id: 'f4', name: 'name', type: 'String' }, { id: 'f5', name: 'note', type: 'String' }] },
  ] } as unknown as TypeDef;
  const scala = renderType(out, indexTypes([out]));
  assert.ok(scala.includes([
    '    // TODO the JSON names no case: the first case that reads it wins — choose it by a field if one decides',
    '    customDecodeAccumulating[Out.Other](c)',
    '      .orElse(customDecodeAccumulating[Out.Short](c))',
    '      .orElse(customDecodeAccumulating[Out.Long](c))',
  ].join('\n')), scala);
});

test('two cases, one with a required field of its own: its presence decides, the other is the rest', () => {
  const t: TypeDef = { id: 'in', name: 'In', kind: 'enum', values: [
    { name: 'Full', fields: [{ id: 'f1', name: 'action', type: 'p' }] },
    { name: 'Simple', fields: [{ id: 'f2', name: 'fileId', type: 'String' }, { id: 'f3', name: 'action', type: 'String', optional: true }] },
  ] } as unknown as TypeDef;
  const scala = renderType(t, indexTypes([t, person]));
  assert.ok(scala.includes([
    '    if has("fileId") then customDecodeAccumulating[In.Simple](c)',
    '    else customDecodeAccumulating[In.Full](c)',
  ].join('\n')), scala);
});

const useCase: TypeDef = { id: 'uc', name: 'PutUseCaseType', kind: 'enum', values: [{ name: 'Create' }, { name: 'Update' }] } as unknown as TypeDef;
const switchCase = (name: string, value: string, extra: object[] = []) =>
  ({ name, fields: [{ id: `u-${name}`, name: 'useCase', type: 'uc', enumCase: value }, ...extra] });

test('a field fixed to its own case in every case: the decoder reads it', () => {
  const t: TypeDef = { id: 'in', name: 'In', kind: 'enum', values: [
    switchCase('CreatePerson', 'Create', [{ id: 'a', name: 'name', type: 'String' }]),
    switchCase('UpdatePerson', 'Update', [{ id: 'b', name: 'clientKey', type: 'Long' }]),
  ] } as unknown as TypeDef;
  const scala = renderType(t, indexTypes([t, useCase]));
  assert.ok(scala.includes([
    '  private lazy val decoder: InOutDecoder[In] = (c: HCursor) =>',
    '    c.downField("useCase").as[PutUseCaseType].flatMap:',
    '      case PutUseCaseType.Create => customDecodeAccumulating[In.CreatePerson](c)',
    '      case PutUseCaseType.Update => customDecodeAccumulating[In.UpdatePerson](c)',
    '',
  ].join('\n')), scala);
  // all values of the switch have a case: nothing else to try
  assert.doesNotMatch(scala, /case _ =>/);
});

test('a switch with values no case has: the rest tries the cases', () => {
  const more = { ...useCase, values: [...(useCase.values ?? []), { name: 'Delete' }] } as TypeDef;
  const t: TypeDef = { id: 'in', name: 'In', kind: 'enum', values: [
    switchCase('CreatePerson', 'Create'),
    switchCase('UpdatePerson', 'Update', [{ id: 'b', name: 'clientKey', type: 'Long' }]),
  ] } as unknown as TypeDef;
  const scala = renderType(t, indexTypes([t, more]));
  assert.ok(scala.includes([
    '      case PutUseCaseType.Update => customDecodeAccumulating[In.UpdatePerson](c)',
    '      case _ =>',
    '        customDecodeAccumulating[In.UpdatePerson](c)',
    '          .orElse(customDecodeAccumulating[In.CreatePerson](c))',
  ].join('\n')), scala);
});

test('every case with fields has a codec - one the code has under its name there, no decoder next to it', async () => {
  const { scanScala } = await import('../src/domainScan');
  const source = `package acme.demo.domain.open.v1

object Open extends CompanyBpmnProcessDsl:
  val processName = "acme-demo-openV1"
  val descr: String = ""

  enum In:
    case Standard(clientKey: Long)
    case FromOnboarding(clientKey: Long, pensionProduct: String)
    case Other(name: String)
  end In

  object In:
    given ApiSchema[In]                 = deriveApiSchema
    given InOutCodec[In]                = CirceCodec.from(decoder, encoder)
    given InOutCodec[In.Standard]       = deriveInOutCodec
    given c: InOutCodec[In.FromOnboarding] = deriveInOutCodec
    given InOutDecoder[In.Other]        = deriveInOutDecoder
  end In
end Open
`;
  const dom = scanScala(source, 'Open.scala').find(t => t.name === 'Open.In')!;
  assert.deepEqual(dom.cases?.map(c => [c.name, c.codec]), [['Standard', 'In.Standard'], ['FromOnboarding', 'In.FromOnboarding'], ['Other', undefined]]);
  // written with the object in front - the same case
  const qualified = scanScala(source.replace('InOutCodec[In.Standard] ', 'InOutCodec[Open.In.Standard]'), 'Open.scala').find(x => x.name === 'Open.In')!;
  assert.deepEqual(qualified.cases?.map(c => c.codec), ['Open.In.Standard', 'In.FromOnboarding', undefined]);
  // … and the export writes the type as the code names it: only then the helper finds the own given
  const q: TypeDef = { id: 'in', name: 'In', kind: 'enum', values: [{ name: 'Standard', codec: 'Open.In.Standard', fields: [{ id: 'f1', name: 'clientKey', type: 'Long' }] }] } as unknown as TypeDef;
  assert.match(renderType(q, indexTypes([q])), /  given InOutCodec\[Open\.In\.Standard\] = deriveInOutCodec\n/);
  const t: TypeDef = { id: 'in', name: 'In', kind: 'enum', values: [
    { name: 'Standard', codec: true, fields: [{ id: 'f1', name: 'clientKey', type: 'Long' }] },
    { name: 'FromOnboarding', codec: true, fields: [{ id: 'f2', name: 'clientKey', type: 'Long' }, { id: 'f3', name: 'pensionProduct', type: 'String' }] },
    { name: 'Other', fields: [{ id: 'f4', name: 'name', type: 'String' }] },
  ] } as unknown as TypeDef;
  const scala = renderType(t, indexTypes([t]));
  assert.match(scala, /  given InOutCodec\[In\.Standard\] = deriveInOutCodec\n  given InOutCodec\[In\.FromOnboarding\] = deriveInOutCodec\n  given InOutCodec\[In\.Other\] = deriveInOutCodec\n/, scala);
  assert.doesNotMatch(scala, /InOutDecoder\[In\.(Standard|FromOnboarding|Other)\]/);
});
