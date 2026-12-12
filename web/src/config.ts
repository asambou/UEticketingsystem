// Public browser configuration. The publishable key is safe to ship; never put a secret or service_role key here.
// A web/.env.local file (never committed) can point a local run at a test project:
//   VITE_SUPABASE_URL=https://<test-project>.supabase.co
//   VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
const env = import.meta.env;
export const SUPABASE_URL: string = env.VITE_SUPABASE_URL || 'https://hfslkctntrimjtqqzzof.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY: string = env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_NEH1YB8YkXGE91EMWoBivA_zMK9w7-r';
export const IS_TEST_PROJECT = !!env.VITE_SUPABASE_URL && env.VITE_SUPABASE_URL !== 'https://hfslkctntrimjtqqzzof.supabase.co';
