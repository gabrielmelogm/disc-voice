import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Analytics } from "@vercel/analytics/next";
import { DETECT_PLATFORM_SCRIPT } from "@/lib/platform";
import "./globals.css";

const jakarta = localFont({
  src: "./fonts/PlusJakartaSans-latin.woff2",
  weight: "200 800",
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute links for the share image (opengraph-image.tsx).
  metadataBase: new URL("https://noxxie.io"),
  title: "noxxie — Seu espaço para amigos e comunidades",
  description: "Crie servidores, converse por voz com seus amigos e compartilhe a tela. Baixe o noxxie para Windows e Linux.",
  openGraph: {
    title: "noxxie",
    description: "Crie servidores, converse por voz com seus amigos e compartilhe a tela.",
    type: "website",
    locale: "pt_BR",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#1b1b1b" },
    { media: "(prefers-color-scheme: light)", color: "#f5f5f4" },
  ],
  colorScheme: "dark light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // data-os is set by the script below before React hydrates.
    <html lang="pt-BR" className={jakarta.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: DETECT_PLATFORM_SCRIPT }} />
        <noscript>
          <style>{".reveal{opacity:1!important;transform:none!important}"}</style>
        </noscript>
      </head>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
