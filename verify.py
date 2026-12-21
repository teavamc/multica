"""Run from server/ on the proposed branch after seed.sql. Requires the base commit."""
import json,os,re,statistics,subprocess as sp
from pathlib import Path

BASE='415561545282fee90df0cf46a3dcaa2c39dd54a7'
def psql(sql):
    return sp.check_output(['psql',os.environ['DATABASE_URL'],'-XqAt','-v','ON_ERROR_STOP=1'],input=sql,text=True).strip()

ws,rt=psql("SELECT w.id,r.id FROM workspace w JOIN agent_runtime r ON r.workspace_id=w.id WHERE w.slug='experiment';").split('|')
def query(kind,rev,zone,start):
    f='pkg/db/generated/'+('task_usage' if kind=='ws' else 'runtime_usage')+'.sql.go'
    src=sp.check_output(['git','show',BASE+':server/'+f],text=True) if rev=='before' else Path(f).read_text()
    name='listDashboardUsageDaily' if kind=='ws' else 'listRuntimeUsage'
    sql=src.split('const '+name+' = `')[1].split('`')[0].strip().rstrip(';')
    key="'"+(ws if kind=='ws' else rt)+"'"
    args=[key,"'"+zone+"'",start]
    if rev=='after': args=args[1:]+args[:1]
    args+=['NULL',"''",'NULL']
    return re.sub(r'\$(\d+)',lambda m:args[int(m[1])-1],sql)

def report(kind,zone,start):
    return [query(kind,rev,zone,start) for rev in ('before','after')]

zones=['UTC','Asia/Shanghai','America/New_York','Asia/Kolkata','Asia/Kathmandu','Australia/Eucla','America/St_Johns']
for zone in zones:
    start=psql(f"select ((min(created_at) at time zone '{zone}')::date+1)::timestamp at time zone '{zone}' from task_usage where model='dayprobe';")
    start="'"+start+"'::timestamptz"
    truth=f"""SELECT (created_at AT TIME ZONE '{zone}')::date AS date,sum(input_tokens) AS input_tokens,
    sum(cost_usd_ticks) AS cost_usd_ticks,coalesce(sum(input_tokens) filter(where cost_usd_ticks is null),0) as uncosted_input_tokens
    FROM task_usage WHERE created_at>={start} AND model='dayprobe' GROUP BY 1"""
    for kind in ['ws','rt']:
        for version,statement in zip(['before','after'],report(kind,zone,start)):
            sql=f"""WITH expected AS ({truth}), measured AS ({statement})
            SELECT count(*) FILTER (WHERE (e.input_tokens,e.cost_usd_ticks,e.uncosted_input_tokens)
            IS DISTINCT FROM (m.input_tokens,m.cost_usd_ticks,m.uncosted_input_tokens)),
            sum(e.input_tokens),sum(m.input_tokens),count(*)
            FROM expected e FULL JOIN (SELECT * FROM measured WHERE model='dayprobe') m USING(date);"""
            result=psql(sql).split('|')
            if version=='after': assert result[0]=='0' and result[1]==result[2],result
            print(zone,kind,version,*result,flush=True)
            if zone in ['UTC','Asia/Kathmandu']:
                sample='EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+statement+';\n'
                data=psql(sample*9)
                decoder=json.JSONDecoder()
                plans=[]
                while data:
                    obj,end=decoder.raw_decode(data)
                    plans.append(obj[0]);data=data[end:].strip()
                ms=[p['Execution Time'] for p in plans[2:]]
                print('execution_ms',ms,'median',statistics.median(ms),flush=True)
    # Give each minute its own model so otherwise uniform traffic cannot
    # hide an incorrect assignment on either side of midnight.
    probes=f"""
    BEGIN;
    INSERT INTO task_usage(task_id,provider,model,input_tokens,created_at,updated_at)
    SELECT (SELECT id FROM agent_task_queue WHERE runtime_id='{rt}' LIMIT 1),
        'Mix','probe-'||n,100,{start}+n*interval '1 minute',{start}
    FROM generate_series(-60,59) AS t(n);
    SELECT rollup_task_usage_hourly_window({start},{start}+interval '1 second');
    """
    for kind in ['ws','rt']:
        for version,statement in zip(['before','after'],report(kind,zone,start)):
            sql=probes+f"""
            SELECT count(*),sum(input_tokens),count(*) filter(where model like 'probe--%')
            FROM ({statement}) m WHERE model like 'probe-%';
            ROLLBACK;"""
            result=psql(sql).splitlines()[-1]
            print('cutoff',zone,kind,version,result,flush=True)
            if version=='after': assert result=='60|6000|0',result
