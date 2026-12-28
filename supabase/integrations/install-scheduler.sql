-- Run as the trusted database operator AFTER migration 17 and the deployment of the
-- integration-worker function, on a project where supabase/automation/install-scheduler.sql has
-- run: it uses the same Vault secrets (the project address and the limited invocation key).
-- Re-running replaces the same named job.
begin;

do $$
begin
 if not exists(select 1 from vault.decrypted_secrets where name='studio_pulse_automation_url') or
    not exists(select 1 from vault.decrypted_secrets where name='studio_pulse_automation_key') then
   raise exception 'Run supabase/automation/install-scheduler.sql first';
 end if;
end; $$;

-- A job of its own, so a slow provider can't hold up reminders and summaries. The worker starts
-- nothing new after 25 seconds; 45 leaves room for the requests it is still waiting for.
select cron.schedule('studio-pulse-integrations','* * * * *',$schedule$
 select net.http_post(
   url:=(select decrypted_secret from vault.decrypted_secrets where name='studio_pulse_automation_url')||'/functions/v1/integration-worker',
   headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||
     (select decrypted_secret from vault.decrypted_secrets where name='studio_pulse_automation_key')),
   body:='{}'::jsonb,timeout_milliseconds:=45000
 );
$schedule$);
commit;

-- To stop every integration without touching reminders:
-- select cron.unschedule('studio-pulse-integrations');
