export const fields = ['amount_minor','currency','account_token','business_date','direction'];
export function normalise(s, approved) {
 return approved && s.source_system === 'SETTLEMENT_B' && s.format_version === '2' && s.reference.startsWith('OCBC-') ? s.reference.slice(5) : s.reference;
}
export function candidates(l, settlements, approved) {
 return settlements.filter(s => normalise(s,approved) === l.reference && s.source_system === l.expected_settlement_system && fields.every(f => s[f] === l[f]));
}
export function classify(l, settlements) {
 const exact = candidates(l,settlements,false), scoped = candidates(l,settlements,true);
 if (scoped.length > 1) return 'Ambiguous match';
 if (exact.length === 1) return 'Exact match';
 if (scoped.length === 1) return 'Prefix mismatch';
 if (settlements.some(s => s.reference === l.reference)) return 'Amount mismatch';
 return 'Delayed settlement';
}
export function canLink(l, settlements, ledger, links, approved) {
 const found = candidates(l,settlements,approved);
 if(found.length !== 1 || links[l.ledger_id]) return false;
 const s = found[0];
 return !Object.values(links).includes(s.settlement_id) && ledger.filter(other => candidates(other,[s],approved).length).length === 1;
}
