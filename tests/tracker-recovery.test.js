'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {createTracker} = require('./tracker-writes.cjs');
const fixture = () => createTracker(path.resolve(__dirname, '../apps-script'));
const batch = {ids:['100001','100002'], destination:'DEPLOYED', project:'SUS', batchId:'admin-1'};
const move = {data:'100002', sheet:'W/Proj', moveId:'single', actorId:'902', project:'SUS'};
const ledger = f => f.sheets.IDEMPOTENCY_LOG.rows;
const events = f => f.sheets.ACTIVITY_LOG.rows.slice(1);
const revision = f => f.snapshot().properties.TRACKER_REVISION;

for (const [op, n] of [['flush',1], ['DEPLOYED.setValue',2], ['ACTIVITY_LOG.appendRow',2],
  ['flush',2], ['IDEMPOTENCY_LOG.setValue',1], ['flush',3], ['IDEMPOTENCY_LOG.setValue',2], ['flush',4]]) {
  test('batch retry after '+op+' #'+n, () => {
    const f = fixture();
    const formula = f.sheets.DEPLOYED.rows[0][1];
    f.failOnce(op,n);
    assert.equal(f.request('batchMove',batch).ok,false);
    const originalIds = events(f).map(e => e[0]);
    const retry = f.request('batchMove',batch);
    assert.equal(retry.accepted,true);
    assert.deepEqual(retry.results.map(r => r.result),['applied','applied']);
    assert.deepEqual(retry.events.map(e => [e.actionType,e.targetId,e.previousState]),
      batch.ids.map(id => ['BATCH_MOVE',id,'INVENTORY']));
    const uuids = retry.events.map(e => e.eventId);
    assert.equal(new Set(uuids).size,2);
    assert.deepEqual(uuids.slice(0,originalIds.length),originalIds);
    assert.deepEqual(events(f).map(e => e[0]),uuids);
    assert.deepEqual(f.sheets.DEPLOYED.rows.map(r => r[0]),batch.ids);
    assert.equal(f.sheets.DEPLOYED.rows[0][1],formula);
    assert.equal(revision(f),'1');
    assert.equal(ledger(f).length,2);
    const after = f.snapshot();
    assert.deepEqual(f.request('batchMove',batch),retry);
    assert.deepEqual(f.snapshot(),after);
  });
}

test('overlapping single move finishes the whole interrupted batch before moving', () => {
  const f = fixture();
  f.failOnce('DEPLOYED.setValue');
  assert.equal(f.request('batchMove',batch).ok,false);
  const next = f.request('tracker',move);
  assert.equal(next.results[0].previousState,'DEPLOYED');
  assert.equal(next.revision,'2');
  assert.deepEqual(events(f).map(e => e[5]),[...batch.ids,move.data]);
  const after = f.snapshot();
  assert.equal(f.request('batchMove',batch).revision,'1');
  assert.deepEqual(f.snapshot(),after);
});

test('unrelated writer publishes an interrupted revision before choosing its own', () => {
  for (const fault of [['flush',3],['IDEMPOTENCY_LOG.setValue',2]]) {
    const f = fixture();
    f.failOnce(...fault);
    assert.equal(f.request('batchMove',batch).ok,false);
    assert.equal(f.request('tracker',{...move,data:'100003'}).revision,'2');
    const after = f.snapshot();
    assert.equal(f.request('batchMove',batch).revision,'1');
    assert.deepEqual(f.snapshot(),after);
  }
});

test('a mixed batch retains its original no-op and cannot supply the event UUID', () => {
  const f = fixture();
  f.request('batchMove',{...batch,batchId:'seed',ids:['100001']});
  f.failOnce('ACTIVITY_LOG.appendRow');
  assert.equal(f.request('batchMove',{...batch,moveEventId:'client-value'}).ok,false);
  const result = f.request('batchMove',batch);
  assert.deepEqual(result.results.map(r => r.result),['noop','applied']);
  assert.equal(result.events.length,1);
  assert.notEqual(result.events[0].eventId,'client-value');
  assert.equal(result.events[0].actionType,'BATCH_MOVE');
  assert.equal(events(f).length,2);
  assert.equal(result.revision,'2');
});

test('same-key racing retry cannot enter the locked writer or overwrite its intent', () => {
  const f = fixture();
  const sheet = f.sheets.ACTIVITY_LOG;
  const append = sheet.appendRow;
  let nested;
  sheet.appendRow = values => {
    sheet.appendRow = append;
    // Fixture lock rejects reentry. Its outer request helper also checks lock release.
    assert.throws(() => { nested = f.request('batchMove',batch); }, /Script lock should be released/);
    return append(values);
  };
  const result = f.request('batchMove',batch);
  assert.equal(result.accepted,true);
  assert.equal(nested,undefined);
  assert.deepEqual(f.request('batchMove',batch),result);
  assert.equal(events(f).length,2);
  assert.equal(ledger(f).length,2);
  assert.equal(revision(f),'1');
});

test('pending conflicts, unauthorized retries and tracker namespace collisions cannot apply changes', () => {
  const f = fixture();
  f.failOnce('ACTIVITY_LOG.appendRow',2);
  assert.equal(f.request('batchMove',batch).ok,false);
  const snapshot = f.snapshot();
  for (const override of [{actorId:'902'},{project:'CBAB'},{idempotencyKey:'tracker:single'}]) {
    assert.equal(f.request('batchMove',{...batch,...override}).ok,false);
    assert.deepEqual(f.snapshot(),snapshot);
  }
  const next = f.request('batchMove',{...batch,batchId:'another',ids:['100002','100003']});
  assert.deepEqual(next.results.map(r => r.result),['noop','applied']);
  assert.equal(events(f).length,3);
  assert.equal(next.revision,'2');
});

test('legacy completed and rejected ledger rows replay without rewriting any state', () => {
  const f = fixture();
  for (const args of [batch,{...batch,batchId:'bad',ids:['unknown']}]) {
    const accepted = f.request('batchMove',args);
    const legacy = {...accepted,legacy:true};
    ledger(f).at(-1)[5] = JSON.stringify(legacy);
    const after = f.snapshot();
    assert.deepEqual(f.request('batchMove',args),legacy);
    assert.deepEqual(f.snapshot(),after);
  }
});

test('duplicate activity IDs advance over page boundaries, blank rows and a reserved-looking real ID', () => {
  const f = fixture(), rows = f.sheets.ACTIVITY_LOG.rows;
  for (let i=0;i<501;i++) rows.push([' dup ',new Date(1700000000000+i*1000).toISOString()]);
  rows.push(['~mea-row-251','2025-02-01T00:01:00Z']);
  rows.splice(251,0,[]);
  const poll = cursor => f.request('activity',{actorId:'903',cursor},'GET');
  let cursor='', keys=[];
  for (const count of [250,250,2,0]) {
    const page=poll(cursor);
    assert.equal(page.events.length,count);
    assert.deepEqual(poll(cursor),page);
    if (count) assert.notEqual(page.nextCursor,cursor);
    cursor=page.nextCursor;
    keys=keys.concat(page.events.map(e=>e.eventId));
  }
  assert.equal(new Set(keys).size,502);
  assert.equal(keys[0],'dup');
  assert.equal(keys.at(-1),'~mea-row-251');
  rows.push(['dup','2025-02-02T02:00:00Z']);
  const latest=poll(cursor);
  assert.equal(latest.events.length,1);
  assert.ok(!keys.includes(latest.nextCursor));
  assert.equal(rows[250][0],' dup ');
});
