SET TIME ZONE 'UTC';
INSERT INTO workspace(name,slug) values('experiment','experiment') returning id as ws \gset
INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,device_info,metadata,last_seen_at) values(:'ws','local','cloud','p','online','{}','{}',now()) returning id as rt \gset
INSERT INTO agent(workspace_id,name,description,runtime_mode,runtime_config,runtime_id,visibility,max_concurrent_tasks) values(:'ws','local','','cloud','{}',:'rt','workspace',1) returning id as ag \gset
INSERT INTO agent_task_queue(agent_id,runtime_id) values(:'ag',:'rt') returning id as task \gset
WITH tasks AS (
 INSERT INTO agent_task_queue(agent_id,runtime_id)
 SELECT :'ag',:'rt' FROM generate_series(1,44640) RETURNING id
), numbered AS (
 SELECT id, row_number() OVER () - 1 AS n FROM tasks
)
INSERT INTO task_usage(task_id,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd_ticks,created_at,updated_at)
SELECT id,'Mix','dayprobe',100,2,3,4,CASE WHEN n%2=0 THEN 7 END,
       date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '31 days' + interval '1 minute'*n,now()-interval '1 hour'
FROM numbered;
ANALYZE task_usage;
ANALYZE agent_task_queue;
ANALYZE agent;
SELECT rollup_task_usage_hourly_window(now()-interval '2 hours',now());
ANALYZE task_usage;
ANALYZE task_usage_hourly;
ANALYZE agent_task_queue;
ANALYZE agent;
