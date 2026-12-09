/* ============================================================
   BLACK MARKET GAME — Supabase Client Configuration
   Public configuration only (Project URL + Public Anon / Publishable key).
   NEVER expose or place the service_role key in frontend code.
   ============================================================ */

var SUPABASE_CONFIG = {
  url: 'https://thajoiahtfpsuxzbcvgd.supabase.co',
  anonKey: 'sb_publishable_A8uLcGu7C_ECxqJdPiK-Sg_G_UOODH0',
  publishableKey: 'sb_publishable_A8uLcGu7C_ECxqJdPiK-Sg_G_UOODH0',
};

var supabaseClient = null;

function _resolveSupabaseKey(cfg) {
  if (!cfg) return '';
  return (cfg.anonKey || cfg.publishableKey || '').trim();
}

function getSupabaseClient() {
  if (window.supabaseClient) {
    supabaseClient = window.supabaseClient;
    return window.supabaseClient;
  }
  if (supabaseClient) {
    window.supabaseClient = supabaseClient;
    return supabaseClient;
  }

  var url = (SUPABASE_CONFIG && SUPABASE_CONFIG.url ? SUPABASE_CONFIG.url : '').trim();
  var publicKey = _resolveSupabaseKey(SUPABASE_CONFIG);

  if (!url || !publicKey || url.includes('YOUR_PROJECT_REF') || publicKey.includes('YOUR_SUPABASE_PUBLIC')) {
    console.error('Supabase configuration is missing or still uses placeholder values.');
    return null;
  }

  try {
    if (window.supabase && window.supabase.createClient) {
      supabaseClient = window.supabase.createClient(url, publicKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
      });
      window.supabaseClient = supabaseClient;
      return supabaseClient;
    } else {
      console.warn('Supabase SDK not loaded yet. Waiting for script...');
    }
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
  }
  return null;
}

getSupabaseClient();
window.SUPABASE_CONFIG = SUPABASE_CONFIG;
window.getSupabaseClient = getSupabaseClient;
