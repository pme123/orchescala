// The restrictions with values: a range `Int :| (GreaterEqual[1] & LessEqual[12])`, a regex, a Swiss IBAN.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { constraintArgs, constraintFor, constraintOf, constraintStart, emptyRange, numberWithin, swissIbanBank, wrongBound } from '../src/constraints';
import { checkTypes, fieldType, indexTypes, renderType } from '../src/scala';
import { exampleOf, typeShape } from '../src/scalaTypes';
import { CONSTRAINTS, type Field, type Model, type TypeDef } from '../src/types';

const between = CONSTRAINTS.find(c => c.id === 'between')!;
const RANGE = '(GreaterEqual[1] & LessEqual[12])';
const holder = (patch: Partial<Field>): TypeDef => ({ id: 't-in', name: 'In', kind: 'case',
  fields: [{ id: 'f', name: 'rateCount', type: 'Int', optional: true, ...patch }] } as TypeDef);

test('every template: what it writes is read again, and only by itself', () => {
  for (const t of CONSTRAINTS) {
    const expr = constraintOf(t, constraintStart(t));
    assert.deepEqual(constraintArgs(t, expr), constraintStart(t), t.id);
    assert.deepEqual(CONSTRAINTS.filter(x => x.for === t.for && constraintArgs(x, expr)).map(x => x.id), [t.id]);
  }
});

test('the range: both values, an empty one is the start value', () => {
  assert.equal(constraintOf(between, ['1', '12']), RANGE);
  assert.equal(constraintOf(between, ['', '']), '(GreaterEqual[1] & LessEqual[10])');
  assert.deepEqual(constraintArgs(between, RANGE), ['1', '12']);
  assert.deepEqual(constraintArgs(between, '(GreaterEqual[1]&LessEqual[12])'), ['1', '12']);
});

test('a regex with the letters of the placeholders stays as entered', () => {
  const match = CONSTRAINTS.find(c => c.id === 'match')!;
  assert.equal(constraintOf(match, ['N M $& X']), 'Match["N M $& X"]');
});

test('a regex with a backslash compiles: written in three quotes, read in both forms', () => {
  const match = CONSTRAINTS.find(c => c.id === 'match')!;
  const scheme = '\\d{2}\\.\\d{3}\\.\\d{3}';
  const expr = constraintOf(match, [scheme]);
  assert.equal(expr, 'Match["""\\d{2}\\.\\d{3}\\.\\d{3}"""]');
  assert.deepEqual(constraintArgs(match, expr), [scheme]);
  assert.deepEqual(constraintArgs(match, 'Match["\\\\d{2}\\\\.\\\\d{3}\\\\.\\\\d{3}"]'), [scheme]);
  assert.equal(constraintArgs(match, 'Match[NumberPattern]'), null);
  const type = fieldType({ id: 'f', name: 'editNumber', type: 'String', constraint: expr }, indexTypes([]));
  assert.deepEqual(typeShape(type), { base: 'String', optional: false, collection: false, map: false, constraint: expr });
});

test('the bounds have the type of the field', () => {
  const range = '(GreaterEqual[1] & LessEqual[12.5])';
  assert.equal(constraintFor('Int', 'GreaterEqual[1]'), 'GreaterEqual[1]');
  assert.equal(constraintFor('Long', 'GreaterEqual[1]'), 'GreaterEqual[1L]');
  assert.equal(constraintFor('Double', range), '(GreaterEqual[1.0] & LessEqual[12.5])');
  assert.equal(constraintFor('BigDecimal', range), range);
  assert.equal(constraintFor('BigDecimal', 'LessEqual[3000000000]'), 'LessEqual[3000000000L]');
  // from one type to the other, and twice
  assert.equal(constraintFor('Int', 'GreaterEqual[1L]'), 'GreaterEqual[1]');
  assert.equal(constraintFor('Double', 'GreaterEqual[1L]'), 'GreaterEqual[1.0]');
  assert.equal(constraintFor('Long', 'GreaterEqual[1L]'), 'GreaterEqual[1L]');
  // what is no number, or no bound, stays
  assert.equal(constraintFor('Long', 'GreaterEqual[Least]'), 'GreaterEqual[Least]');
  assert.equal(constraintFor('Long', 'Positive'), 'Positive');
  assert.equal(constraintFor('String', 'MinLength[1]'), 'MinLength[1]');
});

test('a bound the type cannot have is reported', () => {
  assert.equal(wrongBound('Int', '(GreaterEqual[1] & LessEqual[1.5])'), '1.5');
  assert.equal(wrongBound('Long', 'GreaterEqual[1.5]'), '1.5');
  assert.equal(wrongBound('Int', 'LessEqual[3000000000]'), '3000000000');
  assert.equal(wrongBound('BigDecimal', 'LessEqual[9223372036854775808]'), '9223372036854775808');
  assert.equal(wrongBound('BigDecimal', 'LessEqual[9223372036854775807]'), null);
  assert.equal(wrongBound('BigDecimal', 'LessEqual[1.5]'), null);
  assert.equal(wrongBound('Int', RANGE), null);
  assert.equal(wrongBound('Int', 'GreaterEqual[Least]'), null);
  assert.equal(constraintFor('BigDecimal', 'GreaterEqual[-2147483648]'), 'GreaterEqual[-2147483648]');
  const t = holder({ type: 'Int', constraint: 'GreaterEqual[1.5]' });
  assert.ok(checkTypes([t]).some(i => i.message.includes('die Grenze 1.5 passt nicht zum Typ Int')));
});

test('the export writes them so, also from a specification that has them without', () => {
  const lines = (patch: Partial<Field>) => {
    const t = holder({ name: 'no', optional: undefined, ...patch });
    return renderType(t, indexTypes([t])).split('\n').filter(l => /\bno\b/.test(l)).slice(0, 2).map(l => l.trim());
  };
  assert.deepEqual(lines({ type: 'Long', constraint: 'GreaterEqual[1]' }), ['no: Long :| GreaterEqual[1L]', 'no = 1L']);
  assert.deepEqual(lines({ type: 'Double', constraint: '(GreaterEqual[2] & LessEqual[3])' }), ['no: Double :| (GreaterEqual[2.0] & LessEqual[3.0])', 'no = 2.0']);
  assert.deepEqual(lines({ type: 'BigDecimal', constraint: RANGE }), [`no: BigDecimal :| ${RANGE}`, 'no = BigDecimal(12)']);
  for (const example of ['3', 'BigDecimal(3)', 'BigDecimal("3")', '= 3']) {
    assert.equal(lines({ type: 'BigDecimal', constraint: 'GreaterEqual[1]', example })[1], 'no = BigDecimal(3)', example);
  }
  // an Int, a Long, neither of them
  const big = (example: string) => lines({ type: 'BigDecimal', constraint: 'GreaterEqual[1]', example })[1];
  assert.equal(big('2147483647'), 'no = BigDecimal(2147483647)');
  assert.equal(big('9223372036854775807'), 'no = BigDecimal(9223372036854775807L)');
  assert.equal(big('9223372036854775808'), 'no = BigDecimal("9223372036854775808").refineUnsafe');
  assert.equal(big('= 1000000000000000000000'), 'no = BigDecimal(1e+21)');
  assert.equal(lines({ type: 'BigDecimal', example: 'BigDecimal("3.50")' })[1], 'no = BigDecimal("3.50")');
});

test('a value of the domain is refined at runtime - Iron cannot check a name when compiling', () => {
  const domainDefaults = [
    { name: 'defaultEditNumber', pkg: 'acme.orchescala.domain', type: 'String' },
    { name: 'defaultRefined', pkg: 'acme.orchescala.domain', type: 'EditNumber' },
    { name: 'defaultRate', pkg: 'acme.orchescala.domain', type: 'BigDecimal' },
  ];
  const example = (patch: Partial<Field>) => {
    const t = holder({ name: 'no', optional: undefined, type: 'String', constraint: 'Match["[0-9.]+"]', ...patch });
    return /\bno = (.*)/.exec(renderType(t, indexTypes([t], { domainDefaults } as unknown as Model)))?.[1].replace(/,$/, '');
  };
  assert.equal(example({ example: 'defaultEditNumber' }), 'defaultEditNumber.refineUnsafe');
  assert.equal(example({ example: '= defaultEditNumber' }), 'defaultEditNumber.refineUnsafe');
  assert.equal(example({ example: 'defaultEditNumber', optional: true }), 'Some(defaultEditNumber.refineUnsafe)');
  assert.equal(example({ example: 'defaultEditNumber', collection: true }), 'Seq(defaultEditNumber.refineUnsafe)');
  assert.equal(example({ example: 'defaultRate', type: 'BigDecimal', constraint: 'GreaterEqual[1]' }), 'defaultRate.refineUnsafe');
  assert.equal(example({ example: 'defaultClientKey.toString' }), 'defaultClientKey.toString.refineUnsafe');
  // not known by the catalog; already refined; written so already
  assert.equal(example({ example: 'defaultOther' }), 'defaultOther.refineUnsafe');
  assert.equal(example({ example: 'defaultRefined' }), 'defaultRefined');
  assert.equal(example({ example: 'defaultEditNumber.refineUnsafe' }), 'defaultEditNumber.refineUnsafe');
  assert.equal(example({ example: 'defaultSwissIban', constraint: 'SwissIban["00230"]' }), 'defaultSwissIban');
  // a literal is checked when compiling, a field without a restriction needs nothing
  assert.equal(example({ example: '12.345' }), '"12.345"');
  assert.equal(example({ example: 'defaultEditNumber', constraint: undefined }), 'defaultEditNumber');
  // read from the code again
  assert.equal(exampleOf({ type: 'Option[String :| Match["[0-9.]+"]]', example: 'Some(defaultEditNumber.refineUnsafe)' }), 'defaultEditNumber');
});

test('the derived number is one the restriction allows', () => {
  assert.equal(numberWithin(RANGE, 1), 1);
  assert.equal(numberWithin(RANGE, 100), 12);
  assert.equal(numberWithin('GreaterEqual[5L]', 1), 5);
  assert.equal(numberWithin('LessEqual[-1]', 1), -1);
  assert.equal(numberWithin('Positive', 1), 1);
  assert.equal(numberWithin('GreaterEqual[Least]', 1), 1);
});

test('a Swiss IBAN: with the clearing number of the bank, empty until it is entered', () => {
  const t = CONSTRAINTS.find(c => c.id === 'swissIban')!;
  assert.equal(constraintOf(t, ['00230']), 'SwissIban["00230"]');
  assert.equal(constraintOf(t, ['']), 'SwissIban[""]');
  assert.equal(swissIbanBank('SwissIban["00230"]'), '00230');
  assert.equal(swissIbanBank('SwissIban[""]'), '');
  assert.equal(swissIbanBank('ValidEmail'), null);
});

test('a Swiss IBAN: the derived example is the default of orchescala, an entered one stays', () => {
  const scala = (patch: Partial<Field>) => {
    const t = holder({ type: 'String', constraint: 'SwissIban["00230"]', ...patch });
    return renderType(t, indexTypes([t]));
  };
  assert.ok(scala({}).includes('rateCount = Some(defaultSwissIban)'));
  assert.ok(scala({ optional: undefined }).includes('rateCount = defaultSwissIban'));
  assert.ok(scala({ example: 'defaultSwissIban' }).includes('Some(defaultSwissIban)'));
  assert.ok(scala({ example: 'CH0800230011623852957' }).includes('Some("CH0800230011623852957")'));
});

test('an alias of a simple type from the catalog: an example of what it stands for, an entered one as a text', () => {
  const alias = (name: string, target: string) => ({ id: `acme.orchescala.domain.${name}`, name, pkg: 'acme.orchescala.domain',
    kind: 'alias', importPath: `acme.orchescala.domain.${name}`, target });
  const domainTypes = [alias('Rating', 'Int :| Positive'),
    alias('OrderNumber', 'String :| DescribedAs[Match["""[0-9]{2}\\.[0-9]{3}"""], "like `12.345`"]')];
  const example = (type: string, patch: Partial<Field> = {}, extra: Partial<Model> = {}) => {
    const t = holder({ name: 'no', optional: undefined, type: `dom:acme.orchescala.domain.${type}`, ...patch });
    const scala = renderType(t, indexTypes([t], { domainTypes, ...extra } as unknown as Model));
    assert.ok(scala.includes(`no: ${type}`));
    return /\bno = (.*)/.exec(scala)?.[1];
  };
  assert.equal(example('Rating'), '1');
  assert.equal(example('OrderNumber', { example: '99.888' }), '"99.888"');
  assert.equal(example('OrderNumber', { example: '"99.888"' }), '"99.888"');
  // the default of the domain with this type
  const domainDefaults = [{ name: 'defaultNo', pkg: 'acme.orchescala.domain', type: 'OrderNumber' }];
  assert.equal(example('OrderNumber', {}, { domainDefaults }), 'defaultNo');
  // written by hand: its type is known, or it is taken as the one of the alias
  assert.equal(example('OrderNumber', { example: 'defaultNo' }, { domainDefaults }), 'defaultNo');
  assert.equal(example('OrderNumber', { example: 'defaultText' }, { domainDefaults: [{ ...domainDefaults[0], name: 'defaultText', type: 'String' }] }), 'defaultText.refineUnsafe');
  assert.equal(example('OrderNumber', { example: 'defaultOther' }), 'defaultOther');
  assert.equal(example('OrderNumber', { example: 'defaultKey.toString' }), 'defaultKey.toString.refineUnsafe');
});

test('a Swiss IBAN: a clearing number without five digits, and a restriction on Iban, are reported', () => {
  const messages = (type: string, constraint: string) => checkTypes([holder({ type, constraint })])
    .filter(i => /Clearing-Nummer|selbst schon/.test(i.message)).length;
  assert.equal(messages('String', 'SwissIban["762"]'), 1);
  assert.equal(messages('String', 'SwissIban["00230"]'), 0);
  assert.equal(messages('String', 'SwissIban[""]'), 1);
  assert.equal(messages('Iban', 'MaxLength[30]'), 1);
});

test('in the type and the class, and read from the code again', () => {
  const t = holder({ constraint: RANGE });
  const type = fieldType(t.fields![0], indexTypes([t]));
  assert.equal(type, `Option[Int :| ${RANGE}]`);
  assert.ok(renderType(t, indexTypes([t])).includes(`rateCount: ${type}`));
  assert.deepEqual(typeShape(type), { base: 'Int', optional: true, collection: false, map: false, constraint: RANGE });
});

test('a range nothing fits into is reported', () => {
  assert.deepEqual(emptyRange('(GreaterEqual[12] & LessEqual[1])'), ['12', '1']);
  assert.equal(emptyRange('(GreaterEqual[1] & LessEqual[1])'), null);
  assert.equal(emptyRange('GreaterEqual[1]'), null);
  const messages = (constraint: string) => checkTypes([holder({ constraint })]).filter(i => /kein Wert liegt/.test(i.message));
  assert.equal(messages('(GreaterEqual[12] & LessEqual[1])').length, 1);
  assert.equal(messages(RANGE).length, 0);
});
