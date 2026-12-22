import test from 'node:test';
import assert from 'node:assert/strict';
import { queueAlerts } from '../playlist/queue-alerts.mjs';

const waiting = { id: '1', studio: 'studio-a', status: 'waiting', age: 601, sent_age: null, local_time: '2026-12-22 07:15' };
const sent = { ...waiting, id: '2', status: 'sent', sent_age: 301, observed_in_queue: false };

test('one stalled incident per studio, with operational fields only', () => {
  const a = { ...sent, athlete_id: 'private', uri: 'private' };
  const b = { ...waiting, id: '3', studio: 'studio-b' };
  assert.deepEqual(queueAlerts([waiting, a, b]), [
    { key: 'stalled-2', studio: 'studio-a', reason: 'stalled', local_time: sent.local_time, waiting: 1 },
    { key: 'idle-3', studio: 'studio-b', reason: 'idle', local_time: b.local_time, waiting: 1 },
  ]);
});

test('normal progress, recent dispatches and visible tracks do not trigger false warnings', () => {
  assert.deepEqual(queueAlerts([]), []);
  assert.deepEqual(queueAlerts([{ ...waiting, age: 599 }]), []);
  assert.deepEqual(queueAlerts([waiting, { ...sent, status: 'sending', sent_age: 299 }]), []);
  assert.deepEqual(queueAlerts([waiting, { ...sent, status: 'played' }]), []);
  assert.deepEqual(queueAlerts([waiting, { ...sent, observed_in_queue: true, sent_age: 899 }]), []);
  assert.equal(queueAlerts([{ ...sent, observed_in_queue: true, sent_age: 900 }])[0].reason, 'stalled');
});

test('a recovered timeout remains visible with a stable key, distinct from a new blockage', () => {
  const recovered = { ...sent, status: 'expired' };
  assert.equal(queueAlerts([recovered])[0].key, 'unconfirmed-2');
  assert.deepEqual(queueAlerts([waiting, { ...recovered, sent_age: 800 }]).map(a => a.key),
    ['unconfirmed-2', 'idle-1']);
});
