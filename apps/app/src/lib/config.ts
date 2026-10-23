function required(name: string, value: string | undefined): string {
  if (!value) {
    // Fail loudly in development; in production the build variables must be set.
    console.error(`Missing build variable ${name}`);
    return '';
  }
  return value;
}

export const config = {
  supabaseUrl: required('VITE_SUPABASE_URL', import.meta.env.VITE_SUPABASE_URL),
  supabaseKey: required(
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    // Zyra-style projects name it VITE_SUPABASE_ANON_KEY; either works.
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY,
  ),
  apiUrl: required('VITE_API_URL', import.meta.env.VITE_API_URL) || 'https://zenoapi.midnightpoetry.studio',
  turnstileSiteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '',
  siteUrl: 'https://zeno.midnightpoetry.studio',
} as const;
