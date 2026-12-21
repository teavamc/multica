"""Run from server/ in an isolated checkout at BASE with a migrated test DB."""
import json
from pathlib import Path
import subprocess
import tempfile

BASE = '78b27d78fe11afcb0cc9368ea0e542fb430a5e2a'
FIX = '02b270efcdd718fe9e095dc2c1511a18ba1b5424'
FIXED_TIME = '3f4be72bb0f44de3303da332b14ba4d2f8eb799d'
RECHECK = '73eaeacfcd54bd5f4d9ec2738ab4cfcc1d76f3cd'
HERE = Path(__file__).resolve().parent
CRON = 'internal/service/cron.go'
JOBS = 'internal/scheduler/jobs_autopilot.go'

def git(*args):
    return subprocess.check_output(['git', *args], text=True)

def source(ref, name):
    return git('show', ref + ':server/' + name)

def check(label, args, expected):
    run = subprocess.run(['go', 'test', *args], text=True, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT)
    print(label, 'exit',run.returncode)
    print('\n'.join(line for line in run.stdout.splitlines()
                    if 'mismatched series' in line or '--- FAIL:' in line))
    if run.returncode != expected or ('--- FAIL:' not in run.stdout and expected):
        raise RuntimeError(run.stdout[-1500:])
    return run.stdout

if git('rev-parse', 'HEAD').strip() != BASE:
    raise SystemExit('Use a disposable checkout at ' + BASE)
with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    original = source(BASE, CRON)
    fixed = source(FIX, CRON)
    other = source(FIXED_TIME, CRON)
    marker = 'func (s wallClockSchedule) nextWildcard'
    combined = other.replace('return s.spec.Next(t)', 'return s.nextWildcard(t)') + '\n' + marker + fixed.split(marker)[1]
    jobs = source(BASE, JOBS)
    patch = git('diff', BASE + '...' + RECHECK, '--', JOBS)
    (folder/'jobs').write_text(jobs)
    subprocess.run(['patch', '-s', '-o', str(folder/'recheck'), str(folder/'jobs')],
                   input=patch, text=True, check=True)
    (folder/'oracle_test.go').write_bytes((HERE/'oracle_test.go').read_bytes())
    for label, code in [('base',original),('287',other),('fix',fixed),('combined',combined)]:
        candidate = folder/(label+'.go')
        candidate.write_text(code)
        expected = int(label in ('base','287'))
        log = check(label,['-v',str(candidate),str(folder/'oracle_test.go')],expected)
        assert ('mismatched series %d/1152' % (278 if expected else 0)) in log
        for variant in ('jobs','recheck'):
            overlay = folder/'overlay.json'
            overlay.write_text(json.dumps({'Replace':{
                str(Path(CRON).resolve()):str(candidate),
                str(Path(JOBS).resolve()):str(folder/variant),
                str(Path('cmd/server/wildcard_dispatch_test.go').resolve()):str(HERE/'dispatch_test.go')}}))
            log = check(label+variant,['-race','-count=3','-overlay='+str(overlay),
                        './cmd/server','-run','^TestWildcardDispatchWindow$','-v'],expected)
            assert log.count('--- PASS: TestWildcardDispatchWindow/ordinary')==3
            assert log.count('--- FAIL: TestWildcardDispatchWindow/')==12*expected
            assert log.count('--- PASS: TestWildcardDispatchWindow/')==15-12*expected
