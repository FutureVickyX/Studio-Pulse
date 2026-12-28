# supabase/

Versioned Postgres migrations (`migrations/`), the automation scheduler's operator SQL
(`automation/`), the integration scheduler's (`integrations/`) and the Edge function configuration
(`config.toml`) for the shared workspace. The functions' source is `server/automation` and
`server/integrations`; `npm run build:automation` writes the deployable, gitignored
`functions/<name>/index.ts` of all three.

- Setup, migration order, RLS and sync: [docs/supabase.md](../docs/supabase.md)
- Analytics function: [docs/analytics.md](../docs/analytics.md)
- Notifications, scheduler deployment and verification: [docs/automation.md](../docs/automation.md)
- Webhooks, Slack, Google Calendar and Figma: [docs/integrations.md](../docs/integrations.md)

Never edit an applied migration; add a new one. No service-role or secret key belongs in this
folder, the apps or any bundle.
