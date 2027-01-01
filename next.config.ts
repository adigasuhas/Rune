import type { NextConfig } from "next";

// Content-Security-Policy. The notebook-XSS class is fixed at the source
// (output sanitisation in src/lib/sanitizeHtml.ts); this is the defence in
// depth. `unsafe-inline` for style is required by the app's heavy inline-style
// use and Tailwind; `unsafe-eval` is only needed by the dev overlay and is
// dropped in production.
const isDev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // Optional Pusher realtime transport for team chat.
  "connect-src 'self' https://*.pusher.com wss://*.pusher.com",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // microphone=(self): notebook dictation's local-Whisper fallback records
  // via getUserMedia when the browser has no built-in speech recognition.
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), browsing-topics=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  // HSTS only makes sense once served over HTTPS in production.
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  // Don't let `next dev` write an AGENTS.md into the repo.
  agentRules: false,
  // ...including its upgrade-reminder block, which is a separate setting.
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
  // Lean, self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
  // Notebook PDF export drives a real Chromium process - keep these out of the
  // webpack bundle so they run as plain Node modules on every host. `katex` is
  // external too so the export route can read `katex/dist/katex.min.css` off
  // disk by its real path (Turbopack otherwise rewrites `require.resolve` to a
  // bundler-internal `[project]/…` pseudo-path). `ffmpeg-static` and
  // `@huggingface/transformers` (local dictation) need the same treatment:
  // both resolve real on-disk paths (a binary, ONNX/WASM assets) via
  // `__dirname`, which Turbopack otherwise rewrites to a placeholder and
  // breaks with `ENOENT`.
  //
  // The HTML sanitiser (isomorphic-dompurify) and jsdom are the opposite: they
  // must be bundled, not loaded from node_modules at run time. jsdom
  // `require()`s parse5, and the only parse5 without a known vulnerability
  // (8.1.1+) is an ES module. Vercel's runtime can't `require()` an ES module,
  // so loading jsdom as a plain Node module fails with ERR_REQUIRE_ESM, and
  // with it every route that sanitises: PDF and Word export, backups, notes.
  // Bundled, parse5 is compiled in and nothing is required at run time. jsdom
  // is on Next's built-in external list, so `transpilePackages` is what opts it
  // back in. CI runs the e2e suite with require(esm) off to keep it this way
  // (playwright.config.ts).
  transpilePackages: ["jsdom"],
  serverExternalPackages: ["puppeteer-core", "@sparticuz/chromium", "katex", "ffmpeg-static", "@huggingface/transformers"],
  // Standalone output only copies what the tracer sees `import`ed - the PDF
  // route reads these files with `fs`, so name them explicitly. Local
  // dictation's ONNX Runtime backend `dlopen`s its shared libraries itself
  // (not a traceable `require()`), so the tracer misses them without this.
  outputFileTracingIncludes: {
    // Keys are globs: the brackets must be escaped, or "[id]" is a character
    // class and the rule never matches (katex.min.css was silently missing
    // from production PDF exports).
    // ...and @sparticuz/chromium's browser (bin/*.br), which it finds through
    // import.meta.url at run time - without this, Vercel deploys the package
    // without its browser and every export fails. The app's own font files
    // are read at run time too (the PDF's Thesis and Preview faces).
    "/api/notebooks/\\[id\\]/export-pdf": ["./node_modules/katex/dist/**", "./node_modules/@sparticuz/chromium/bin/**", "./src/app/fonts/*.woff2"],
    // The Word export embeds KaTeX's Computer Modern faces (Article style).
    "/api/notebooks/\\[id\\]/export-docx": ["./node_modules/katex/dist/fonts/KaTeX_Main-*.ttf", "./node_modules/katex/dist/fonts/KaTeX_Typewriter-Regular.ttf", "./node_modules/katex/dist/katex.min.css"],
    // The whole package: transformers.js loads it by name at runtime, so the
    // tracer sees neither its JS entry point nor the native libraries.
    "/api/dictation/status": ["./node_modules/onnxruntime-node/**", "./node_modules/onnxruntime-common/**"],
    "/api/dictation/transcribe": ["./node_modules/onnxruntime-node/**", "./node_modules/onnxruntime-common/**"],
  },
  // Keep local working folders out of server bundles. The ./data fallback
  // paths (uploads, logs, the dictation model cache) are marked
  // /*turbopackIgnore*/ where they're built, so they aren't traced at all.
  // These patterns match anywhere in a path - "data/**" or "src/**" also
  // stripped dependencies' own folders and broke PDF export - so only
  // names that can't collide with a package's files belong here.
  outputFileTracingExcludes: {
    "/**": [
      "./prisma/pglite-data/**",
      "./mcp-server/dist/**",
      "./src/app/api/**",
      "./playwright-report/**",
      "./test-results/**",
    ],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    return [
      {
        source: "/accomplishments",
        destination: "/analytics",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
