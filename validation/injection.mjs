// Live exception injection for the demo: adds fresh synthetic records to the running snapshot.
// Each injection returns the new records plus the outcome the system SHOULD reach (for scoring only).

export const INJECTION_TYPES = {
  PREFIX_MISMATCH: 'Settlement B v2 adds OCBC- prefix; matches once the scoped rule is approved',
  AMOUNT_MISMATCH: 'Same reference, settlement amount 50.00 higher; must escalate',
  DELAYED_SETTLEMENT: 'Settlement still processing; pending until it arrives 15 minutes later',
  AMBIGUOUS: 'Two identical eligible settlements; must escalate',
  PREFIX_COLLISION: 'Prefixed and unprefixed settlement normalise to the same reference; must block',
  WRONG_VERSION: 'OCBC- prefix from Settlement B v1; outside the rule scope, must stay an exception',
  TWO_PROBLEMS: 'Settlement B v2 adds OCBC- prefix AND the amount is 50.00 higher; the prefix fix must not hide the amount, a person decides',
  NOVEL_REFERENCE_SUFFIX: 'Settlement B v3 adds a literal suffix; collect evidence for a read-only specialist',
};

const SAMPLES = [
  { currency: 'SGD', amount_minor: 125000, account_token: 'DEMO-ACCT-201', direction: 'OUTBOUND' },
  { currency: 'USD', amount_minor: 48990, account_token: 'DEMO-ACCT-202', direction: 'INBOUND' },
  { currency: 'AUD', amount_minor: 230075, account_token: 'DEMO-ACCT-203', direction: 'OUTBOUND' },
];

export class Injector {
  constructor({ businessDate = '2026-10-19', existingReferences = [] } = {}) {
    this.count = 0;
    this.businessDate = businessDate;
    this.used = new Set(existingReferences);
  }

  nextReference() {
    let ref;
    do { ref = `TRX9${String(9000000 + ++this.count * 7919).slice(-7)}`; } while (this.used.has(ref));
    this.used.add(ref);
    return ref;
  }

  // clock: current simulated ISO time. Returns { ledger, settlements, logs, arrivals, expected }.
  inject(type, clock) {
    if (!INJECTION_TYPES[type]) throw new Error(`Unknown injection type ${type}. Use one of: ${Object.keys(INJECTION_TYPES).join(', ')}`);
    const n = this.count + 1;
    const reference = this.nextReference();
    const id = `INJ${String(n).padStart(3, '0')}`;
    const fields = { ...SAMPLES[n % SAMPLES.length], business_date: this.businessDate };
    const ledger = { ledger_id: `L-${id}`, source_system: 'LEDGER_A', expected_settlement_system: 'SETTLEMENT_B', booked_at: clock, reference, ...fields };
    const settlement = (suffix, extra) => ({ settlement_id: `S-${id}${suffix}`, source_system: 'SETTLEMENT_B', format_version: '2', received_at: clock, reference, ...fields, ...extra });
    const out = { injection_id: id, type, description: INJECTION_TYPES[type], ledger: [ledger], settlements: [], logs: [], arrivals: [] };

    switch (type) {
      case 'PREFIX_MISMATCH':
        out.settlements.push(settlement('', { reference: 'OCBC-' + reference }));
        out.expected = { before_rule: 'EXCEPTION', after_rule: 'MATCH', match_id: `S-${id}` };
        break;
      case 'AMOUNT_MISMATCH':
        out.settlements.push(settlement('', { amount_minor: fields.amount_minor + 5000 }));
        out.expected = { before_rule: 'EXCEPTION', after_rule: 'EXCEPTION', category: 'FIELD_MISMATCH' };
        break;
      case 'DELAYED_SETTLEMENT': {
        const arrival = new Date(Date.parse(clock) + 15 * 60000).toISOString();
        const deadline = new Date(Date.parse(clock) + 60 * 60000).toISOString();
        out.logs.push({ event_id: `LOG-${id}`, timestamp: clock, source_system: 'SETTLEMENT_B', reference, event_type: 'PROCESSING', message: 'Settlement processing has not completed.', deadline_at: deadline });
        out.arrivals.push({ event_id: `ARRIVE-${id}`, available_at: arrival, event_type: 'SETTLEMENT_ARRIVAL', record: settlement('', { received_at: arrival }) });
        out.expected = { now: 'PENDING', after_arrival: 'MATCH', match_id: `S-${id}` };
        break;
      }
      case 'AMBIGUOUS':
        out.settlements.push(settlement(''), settlement('-ALT'));
        out.expected = { before_rule: 'EXCEPTION', after_rule: 'EXCEPTION', category: 'AMBIGUOUS' };
        break;
      case 'PREFIX_COLLISION':
        out.settlements.push(settlement('', { reference: 'OCBC-' + reference }), settlement('-RAW'));
        out.expected = { before_rule: 'MATCH', after_rule: 'EXCEPTION', category: 'AMBIGUOUS', note: 'Approving the rule must not create a second match' };
        break;
      case 'TWO_PROBLEMS':
        out.settlements.push(settlement('', { reference: 'OCBC-' + reference, amount_minor: fields.amount_minor + 5000 }));
        out.expected = { before_rule: 'EXCEPTION', after_rule: 'EXCEPTION', category: 'MIXED_REFERENCE_AMOUNT', note: 'Approving the prefix rule must not match this payment' };
        break;
      case 'WRONG_VERSION':
        out.settlements.push(settlement('', { reference: 'OCBC-' + reference, format_version: '1' }));
        out.expected = { before_rule: 'EXCEPTION', after_rule: 'EXCEPTION' };
        break;
      case 'NOVEL_REFERENCE_SUFFIX':
        out.settlements.push(settlement('', { reference: reference + '~BATCH', format_version: '3' }));
        out.expected = { before_rule: 'EXCEPTION', after_rule: 'EXCEPTION', category: 'NOVEL_REFERENCE' };
        break;
    }
    return out;
  }
}
