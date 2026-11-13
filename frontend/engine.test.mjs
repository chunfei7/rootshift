import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {candidates,canLink,classify} from './engine.mjs';
const read=p=>JSON.parse(readFileSync(new URL('../rootshift-data/'+p,import.meta.url)));
const ledger=read('input/internal_ledger.json'),settlements=read('input/settlement_records.json');
assert.equal(ledger.filter(l=>candidates(l,settlements,false).length===1).length,119);
assert.equal(ledger.filter(l=>candidates(l,settlements,true).length===1).length,159);
const mixed=ledger.find(l=>l.ledger_id==='L0120');
assert.ok(mixed);
assert.equal(canLink(mixed,settlements,ledger,{},true),false);
const prefix=ledger.find(l=>classify(l,settlements)==='Prefix mismatch');
assert.equal(canLink(prefix,settlements,ledger,{},false),false);
assert.equal(canLink(prefix,settlements,ledger,{},true),true);
const target=candidates(prefix,settlements,true)[0].settlement_id;
assert.equal(canLink(prefix,settlements,ledger,{[prefix.ledger_id]:target},true),false);
assert.equal(canLink(prefix,settlements,ledger,{OTHER:target},true),false);
assert.equal(canLink(prefix,settlements,[...ledger,{...prefix,ledger_id:'DUP'}],{},true),false);
for(const c of read('simulation/challenges.json')) {
 const links=Object.fromEntries(c.existing_links.map(x=>[x.ledger_id,x.settlement_id]));
 assert.equal(canLink(c.ledger[0],c.settlements,c.ledger,links,true),c.challenge_id==='valid_scoped_prefix',c.challenge_id);
}
const after=[...settlements,...read('simulation/arrival_events.json').map(e=>e.record)];
assert.equal(ledger.filter(l=>candidates(l,after,true).length===1).length,175);
console.log('PASS: baseline, scoped matching, delayed arrivals, nine challenges, duplicate links and reverse uniqueness.');
