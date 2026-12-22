import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBlob } from '../hosted.mjs';

test('catalog reads retain the strong tag for conditional updates while snapshots can compress', async () => {
  const value = { text: 'x'.repeat(2048) };
  const fetchBlob = async (path, options) => {
    assert.equal(options.access, 'private');
    assert.equal(options.useCache, false);
    assert.match(path, /^(production|preview)\/(plans\.json|plans\/id\/2\.json)$/);
    const identity = new Headers(options.headers).get('accept-encoding') === 'identity';
    const etag = identity ? '"original"' : 'W/"compressed"';
    return { statusCode: 200, blob: { etag }, stream: JSON.stringify(value) };
  };
  assert.deepEqual(await readBlob('plans.json', fetchBlob), { tag: '"original"', value });
  assert.deepEqual(await readBlob('plans/id/2.json', fetchBlob), { tag: 'W/"compressed"', value });
});
