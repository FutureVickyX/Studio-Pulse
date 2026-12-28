import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createSessionApi } from './api';

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

let ready: SupabaseClient | undefined;

function connect(): SupabaseClient | null {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  ready ??= createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return ready;
}

Deno.serve(createSessionApi(connect));
