import path from "node:path";
import type { NextConfig } from "next";

// npm workspaces: dependencies are hoisted to the repository root.
const root = path.join(__dirname, "../..");

// Everything the site loads is its own (the font is local). Next's hydration
// and the platform detection script in layout.tsx are inline scripts, hence
// 'unsafe-inline'; `next dev` also needs eval for fast refresh. Vercel Analytics
// uses same-origin /_vercel/insights/* in production, but its development
// diagnostics load a script from va.vercel-scripts.com.
const dev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval' https://va.vercel-scripts.com" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server for the production image (infra/docker/website.Dockerfile).
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
