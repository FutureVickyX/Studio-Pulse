-- Operator-only diagnostics. Nothing here shows a token, a signing secret, an address or a title.
select jobname,schedule,active from cron.job where jobname='studio-pulse-integrations';
select r.status,r.start_time,r.end_time,r.return_message from cron.job_run_details r
join cron.job j using(jobid) where j.jobname='studio-pulse-integrations' order by r.start_time desc limit 10;
-- content is the worker's counts only: {webhooks,slack,calendar,figma,revoked,upkeep}. "failed" in
-- one of them, with status 503, means that part didn't run; the others did.
select status_code,timed_out,error_msg,content,created from net._http_response
where content like '%"webhooks"%' or status_code<>200 order by created desc limit 10;
select provider,status,error_code,count(*) from public.integration_connections group by 1,2,3 order by 1,2;
select case when endpoint_id is not null then 'webhook' when route_id is not null then 'slack channel' else 'slack person' end as destination,
 state,last_error,count(*) from private.integration_deliveries group by 1,2,3 order by 1,2;
select last_error,count(*),max(failures) as most_failures from private.calendar_syncs group by 1;
select provider,attempts,count(*) from private.integration_revocations group by 1,2;
