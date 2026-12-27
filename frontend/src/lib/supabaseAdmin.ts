import { createClient } from '@supabase/supabase-js';
import { supabase } from './supabase';

/**
 * Server-only Supabase client using SUPABASE_SERVICE_ROLE_KEY when configured.
 * Falls back to the anon client in local dev if the service role key isn't set.
 * NEVER import this file from client-side React components.
 */
export function getServerAdminClient() {
  const url =
    import.meta.env.PUBLIC_SUPABASE_URL ??
    (typeof process !== 'undefined' ? process.env.PUBLIC_SUPABASE_URL : undefined);
  const serviceKey =
    import.meta.env.SUPABASE_SERVICE_ROLE_KEY ??
    (typeof process !== 'undefined' ? process.env.SUPABASE_SERVICE_ROLE_KEY : undefined);
  if (!serviceKey || !url) {
    return supabase;
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false },
  });
}
