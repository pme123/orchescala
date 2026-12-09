// A restriction of the list itself: `Seq[T] :| MinLength[1]` - how many elements it has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exampleValue, fieldType, indexTypes, leastElements, renderType } from '../src/scala';
import { exampleOf, typeShape } from '../src/scalaTypes';
import { fieldFromScala } from '../src/interactions';
import type { Field, TypeDef } from '../src/types';

const person: TypeDef = { id: 't-person', name: 'Person', kind: 'case', fields: [{ id: 'f1', name: 'name', type: 'String' }] } as TypeDef;
const idx = indexTypes([person]);
const f = (patch: Partial<Field>): Field => ({ id: 'f', name: 'renters', type: 't-person', collection: true, ...patch });

test('the type: the refinement after the list, the one of an element inside', () => {
  assert.equal(fieldType(f({ listConstraint: 'MinLength[1]' }), idx), 'Seq[Person] :| MinLength[1]');
  assert.equal(fieldType(f({ listConstraint: 'MaxLength[3]', optional: true }), idx), 'Option[Seq[Person] :| MaxLength[3]]');
  assert.equal(fieldType(f({ type: 'String', constraint: 'ValidEmail', listConstraint: 'MinLength[2]' }), idx), 'Seq[String :| ValidEmail] :| MinLength[2]');
  // without «mehrfach» it is not written
  assert.equal(fieldType(f({ collection: undefined, listConstraint: 'MinLength[1]' }), idx), 'Person');
});

test('the derived example has the elements the list asks for', () => {
  assert.equal(exampleValue(f({ listConstraint: 'MinLength[2]' }), idx), 'Seq(Person.example, Person.example).refineUnsafe');
  assert.equal(exampleValue(f({ listConstraint: 'FixedLength[3]' }), idx), 'Seq(Person.example, Person.example, Person.example).refineUnsafe');
  assert.equal(exampleValue(f({ listConstraint: 'MaxLength[5]', optional: true }), idx), 'Some(Seq(Person.example).refineUnsafe)');
  assert.equal(exampleValue(f({}), idx), 'Seq(Person.example)');
  assert.equal(leastElements(f({ listConstraint: 'MinLength[1]' })), 1);
});

test('the class is written with it', () => {
  const t: TypeDef = { id: 't-in', name: 'In', kind: 'case', fields: [f({ listConstraint: 'MinLength[1]' })] } as TypeDef;
  const scala = renderType(t, indexTypes([person, t]));
  assert.match(scala, /renters: Seq\[Person\] :\| MinLength\[1\]/);
  assert.match(scala, /renters = Seq\(Person\.example\)\.refineUnsafe/);
  // the minimal example does not empty a refined list
  assert.doesNotMatch(scala, /Seq\.empty/);
});

test('read from the code: the refinement of the list and the one of an element are kept apart', () => {
  assert.deepEqual(typeShape('Seq[Person] :| MinLength[1]'), { base: 'Person', optional: false, collection: true, map: false, listConstraint: 'MinLength[1]' });
  assert.deepEqual(typeShape('Option[Seq[String :| ValidEmail] :| MinLength[2]]'),
    { base: 'String', optional: true, collection: true, map: false, constraint: 'ValidEmail', listConstraint: 'MinLength[2]' });
  assert.deepEqual(typeShape('Seq[String :| ValidEmail]'), { base: 'String', optional: false, collection: true, map: false, constraint: 'ValidEmail' });
  const field = fieldFromScala({ name: 'mails', type: 'Seq[String] :| MinLength[1]', example: 'Seq("a@b.ch").refineUnsafe' }, null);
  assert.equal(field.listConstraint, 'MinLength[1]');
  assert.equal(field.constraint, undefined);
  assert.equal(exampleOf({ type: 'Seq[String] :| MinLength[1]', example: 'Seq("a@b.ch").refineUnsafe' }), '"a@b.ch"');
});

test('a refined list of a case of an ADT: the class brings schema and codec of the case', () => {
  const party: TypeDef = { id: 't-party', name: 'Party', kind: 'enum', values: [
    { name: 'Landlord', fields: [{ id: 'l1', name: 'name', type: 'String' }] },
    { name: 'Renter', fields: [{ id: 'r1', name: 'name', type: 'String' }] },
  ] } as TypeDef;
  const holder = (patch: Partial<Field>): TypeDef => ({ id: 't-h', name: 'Holder', kind: 'case',
    fields: [{ id: 'h1', name: 'landlords', type: 't-party', enumCase: 'Landlord', collection: true, ...patch }] } as TypeDef);
  const scala = (t: TypeDef) => renderType(t, indexTypes([party, t]));
  const refined = scala(holder({ listConstraint: 'MinLength[1]' }));
  assert.match(refined, /landlords: Seq\[Party\.Landlord\] :\| MinLength\[1\]/);
  assert.match(refined, /given ApiSchema\[Party\.Landlord\]  = deriveApiSchema\n  given InOutCodec\[Party\.Landlord\] = deriveInOutCodec/);
  // a plain list needs none
  assert.doesNotMatch(scala(holder({})), /Party\.Landlord\] = derive/);
});
