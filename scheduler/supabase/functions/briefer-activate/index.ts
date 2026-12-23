import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { activate } from './activate.mjs';

const key =
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
  JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default;
const client = createClient(Deno.env.get('SUPABASE_URL')!, key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

// A new member has no JWT. Authorization is a single-use administrator invitation
// checked by briefer_claim_setup. No grant or Auth identity is accepted from the browser.
Deno.serve((request) => activate(request, client));
