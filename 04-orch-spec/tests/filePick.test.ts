import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickerTypes } from '../src/filePick';

test('pickerTypes: extensions get a neutral MIME type', () => {
  assert.deepEqual(pickerTypes('.bpmn,.xml'), [{ description: 'BPMN, XML', accept: { 'application/octet-stream': ['.bpmn', '.xml'] } }]);
});

test('pickerTypes: extensions go with the MIME type next to them, wildcards stay on their own', () => {
  assert.deepEqual(pickerTypes('application/json,.json'), [{ description: 'JSON', accept: { 'application/json': ['.json'] } }]);
  assert.deepEqual(pickerTypes('image/*'), [{ description: 'Dateien', accept: { 'image/*': [] } }]);
  assert.deepEqual(pickerTypes('image/png, image/svg+xml')[0].accept, { 'image/png': [], 'image/svg+xml': [] });
});

test('pickerTypes: nothing to accept - no types', () => {
  assert.deepEqual(pickerTypes(''), []);
});
