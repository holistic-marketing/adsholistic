import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";
import createNextIntlPlugin from "next-intl/plugin";
import { clerkCspHosts } from "./lib/auth/clerk";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const isProduction = process.env.NODE_ENV === "production";
const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const contentSecurityPolicy = [
  "default-src 'self'",
  [
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://public.whaticket.com",
    ...clerkCspHosts.scripts,
  ].join(" "),
  [
    "style-src 'self' 'unsafe-inline'",
    ...clerkCspHosts.styles,
  ].join(" "),
  [
    "img-src 'self' data: blob: https://cdn.simpleicons.org https://images.unsplash.com https://*.supabase.co https://*.tiktokcdn.com https://*.tiktok.com https://*.ibyteimg.com https://*.byteimg.com https://*.whaticket.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
    ...clerkCspHosts.images,
  ].join(" "),
  [
    "media-src 'self' blob: https://*.tiktokcdn.com https://*.tiktok.com https://*.ibyteimg.com https://*.byteimg.com https://*.supabase.co",
  ].join(" "),
  ["font-src 'self' data:", ...clerkCspHosts.fonts].join(" "),
  [
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.whaticket.com wss://*.whaticket.com https://*.wtk.chat wss://*.wtk.chat https://cdn.jsdelivr.net",
    ...clerkCspHosts.connect,
  ].join(" "),
  [
    // tiktok.com: reproductor oficial del Radar en Profit (tiktok.com/player/v1).
    "frame-src 'self' https://www.loom.com https://loom.com https://drive.google.com https://docs.google.com https://accounts.google.com https://www.tiktok.com https://*.whaticket.com https://*.wtk.chat",
    ...clerkCspHosts.frames,
  ].join(" "),
  // Workers blob: de Clerk Protect / Turnstile.
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Content-Security-Policy",
    value: contentSecurityPolicy,
  },
  ...(isProduction
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=31536000; includeSubDomains",
        },
      ]
    : []),
];

const nextConfig: NextConfig = {
  turbopack: {
    root: projectRoot,
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "12mb",
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  async redirects() {
    // La tienda (comprar / carrito) se retiró: los links viejos van al inicio.
    return [
      { source: "/comprar", destination: "/", permanent: false },
      { source: "/carrito", destination: "/", permanent: false },
      // Profit vive en su propia web: el menú y los links viejos llevan allá.
      { source: "/profit", destination: "https://realprofitcod.com", permanent: false },
      { source: "/profit/:path*", destination: "https://realprofitcod.com", permanent: false },
    ];
  },
};

export default withNextIntl(nextConfig);
