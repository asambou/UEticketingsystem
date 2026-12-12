import '@fontsource-variable/archivo/standard.css';
import './styles.css';
import { startApp } from './app';
import { liveBackend } from './backend/supabase';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, IS_TEST_PROJECT } from './config';

// Invitation and reset links arrive with #access_token=...&type=invite|recovery,
// or #error=...&error_description=... when the link has expired. Read them before
// the Supabase client consumes the hash.
const hash = new URLSearchParams(location.hash.slice(1));
const authType = hash.get('access_token') ? hash.get('type') : null;
const authError = hash.get('error_description')
  ? `That link did not work: ${hash.get('error_description')}. Ask an administrator for a new one.`
  : null;
if (authError) history.replaceState(null, '', location.pathname + location.search);

// Make it impossible to mistake a test-project run for the real desk.
if (IS_TEST_PROJECT) document.title = 'TEST PROJECT - ' + document.title;

startApp(document.getElementById('app')!, liveBackend(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY), { demo: null, authType, authError });
