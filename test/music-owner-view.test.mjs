import test from 'node:test';
import assert from 'node:assert/strict';
import { musicReply } from '../scripts/music-owner-view.mjs';

test('owner wording reflects confirmed rooms and withholds unverified values', () => {
  const choice = { status: 'confirmed', value: 'studio' };
  assert.equal(musicReply('play', choice), 'Jazz in the studio.');
  assert.equal(musicReply('temporary', choice, { status: 'confirmed', value: 'loft' }),
    'The studio for this conversation. The loft is still saved.');
  for (const result of [{ ...choice, verified: false }, { ...choice, reason: 'projection_unverified' },
    { ...choice, reason: 'delivery_pending' }, { status: 'withdrawn', value: null }]) {
    assert.doesNotMatch(musicReply('play', result), /studio/);
    assert.doesNotMatch(musicReply('save', result), /^Saved/);
  }
  assert.match(musicReply('save', { reason: 'delivery_pending' }), /^Not saved yet/);
});
