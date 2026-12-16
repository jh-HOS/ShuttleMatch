import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const src = new URL('../node_modules/@supabase/supabase-js/dist/umd/supabase.js', import.meta.url);
const dest = new URL('../public/vendor/supabase.js', import.meta.url);

if (!existsSync(src)) {
  console.error(`copy-vendor: UMD build not found: ${src.pathname}\nRun "npm install" first.`);
  process.exit(1);
}
mkdirSync(dirname(dest.pathname.replace(/^\/([A-Za-z]:)/, '$1')), { recursive: true });
copyFileSync(src, dest);
console.log('copy-vendor: public/vendor/supabase.js');
