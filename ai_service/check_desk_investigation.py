"""Check the live ROOTSHIFT case investigation through the desk's local backend.

Run from the repository root with the usual demo services running:
    python -m ai_service.check_desk_investigation

Only CASE-0001 in the synthetic demo is supported. No case decision,
transaction, clock or rule is changed. The backend saves the investigation.
"""
import argparse
import json
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

CASE_ID = 'CASE-0001'
ACTOR = 'ROOTSHIFT-AI (Qwen)'


def check(base, timeout):
    path = f'{base}/api/cases/{CASE_ID}'

    def request(suffix='', post=False):
        try:
            with urlopen(Request(path + suffix, data=b'{}' if post else None,
                                 headers={'Content-Type': 'application/json'}), timeout=15) as response:
                return json.load(response)
        except HTTPError as error:
            try:
                message = json.load(error).get('error', '')
            except (ValueError, TypeError):
                message = ''
            raise RuntimeError(f'Desk returned HTTP {error.code}. {message}') from error
        except (URLError, TimeoutError) as error:
            raise RuntimeError(f'Could not reach the local ROOTSHIFT desk. {error}') from error

    def evidence(case):
        ledger = case.get('ledger') or {}
        settlements = case.get('related_settlements') or []
        if (ledger.get('reference') != 'TRX38304646' or len(settlements) != 1
                or settlements[0].get('reference') != 'OCBC-TRX38304646'
                or ledger.get('amount_minor') != 465633 or settlements[0].get('amount_minor') != 470633):
            raise RuntimeError('CASE-0001 is not the expected synthetic mixed exception.')
        return case['status'], case['reviewer'], case['controls']

    def audit_count():
        return sum(e['event_type'] == 'AI_INVESTIGATION' and e['actor'] == ACTOR
                   for e in request('/audit')['audit_events'])

    before = evidence(request())
    if before[0] != 'New' or before[1].get('decision') or before[2].get('automatic_resolution_allowed'):
        raise RuntimeError('CASE-0001 must be open for human review before running this check.')
    audit_before = audit_count()
    state = request('/investigation')
    job = state.get('job') or {}
    started = job.get('status') != 'running'
    if started:
        job = request('/investigate/start?use_qwen=true', post=True)['job']
    job_id = job['job_id']
    clock = time.monotonic()
    print(f'Checking {CASE_ID}. Background investigation is running.', flush=True)
    while time.monotonic() - clock < timeout:
        state = request('/investigation')
        job = state.get('job') or {}
        if job.get('job_id') != job_id:
            raise RuntimeError('Investigation was interrupted or replaced. Check the desk.')
        if job['status'] == 'failed':
            raise RuntimeError(job.get('error') or 'Background investigation failed.')
        if job['status'] == 'done':
            break
        time.sleep(1.5)
    else:
        raise RuntimeError('The check stopped waiting. The job may still be running in the desk.')

    report = state.get('investigation') or {}
    ai = report.get('ai_report') or {}
    orchestration = report.get('orchestration') or {}
    if orchestration.get('mode') != 'qwen-agent' or ai.get('ai_enabled') is not True:
        raise RuntimeError(ai.get('limitations') or 'Qwen did not produce a full investigation.')
    specialists = {f.get('specialist') for f in orchestration.get('findings', [])
                   if f.get('status') == 'qwen-agent'}
    if specialists != {'reference', 'amount'}:
        raise RuntimeError('Expected completed Reference and Amount specialist findings.')
    if (report.get('requires_human_review') is not True
            or report.get('execution_authorized') is not False or evidence(request()) != before):
        raise RuntimeError('The case no longer matches its original review state.')
    audit_after = audit_count()
    if (started and audit_after != audit_before + 1) or not audit_after:
        raise RuntimeError('The expected advisory Qwen audit entry was not saved.')
    print(f'PASS in {time.monotonic()-clock:.1f}s. Live Qwen saved both specialist findings.')
    print('The audit entry is present. CASE-0001 is still open for human review.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', default='http://127.0.0.1:3000')
    parser.add_argument('--timeout', default=330, type=float)
    args = parser.parse_args()
    url = urlsplit(args.base)
    if (url.scheme != 'http' or url.hostname not in ('127.0.0.1', 'localhost')
            or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment
            or args.timeout <= 0):
        parser.error('Use a local HTTP backend URL and a positive timeout.')
    try:
        check(args.base.rstrip('/'), args.timeout)
    except (RuntimeError, ValueError, KeyError) as error:
        print(f'FAIL: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
