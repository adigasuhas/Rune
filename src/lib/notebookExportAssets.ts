import fs from 'fs';
import path from 'path';

/**
 * Locates the on-disk `katex/dist` directory, for the notebook exports that
 * read KaTeX's CSS and font files (PDF: inlined CSS and faces; Word: the
 * Computer Modern faces it embeds). `require.resolve` is preferred (it scopes
 * the serverless file trace), but under Turbopack it can return a
 * bundler-internal `[project]/…` pseudo-path that isn't real, so the result
 * is checked and the app's own `node_modules` is the fallback.
 */
export function resolveKatexDistDir(): string | null {
  const candidates: string[] = [];
  try {
    const pkg = require.resolve('katex/package.json');
    if (pkg && path.isAbsolute(pkg) && !pkg.startsWith('[')) {
      candidates.push(path.join(path.dirname(pkg), 'dist'));
    }
  } catch {
    /* fall through to cwd-based lookup */
  }
  // Runtime-only fallback. `outputFileTracingIncludes` in next.config.ts is
  // what actually ships katex/dist into the standalone build; keep this path
  // out of the file trace so it doesn't drag the whole project in.
  candidates.push(path.join(/*turbopackIgnore: true*/ process.cwd(), 'node_modules', 'katex', 'dist'));
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'katex.min.css'))) return dir;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}
