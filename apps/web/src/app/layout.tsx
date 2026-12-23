import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cinema Geo 3D",
  description: "Cinema & Real-World 3D Location Platform"
};

export default function RootLayout({
  children
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="flex min-h-screen flex-col bg-cinema-bg text-cinema-text antialiased">
        <header className="sticky top-0 z-40 border-b border-cinema-border bg-cinema-bg/85 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
            <Link
              href="/"
              className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm font-semibold tracking-wider text-cinema-text transition-colors hover:text-cinema-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinema-accent"
            >
              <span className="inline-block h-2 w-2 rounded-full bg-cinema-accent" aria-hidden="true" />
              <span>CINEMA GEO 3D</span>
            </Link>

            <nav aria-label="Primary navigation" className="flex items-center gap-1 sm:gap-2">
              <Link
                href="/"
                className="rounded-md px-3 py-1.5 text-sm font-medium text-cinema-muted transition-colors hover:bg-cinema-surface hover:text-cinema-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinema-accent"
              >
                Explore
              </Link>
              <Link
                href="/studio"
                className="rounded-md px-3 py-1.5 text-sm font-medium text-cinema-muted transition-colors hover:bg-cinema-surface hover:text-cinema-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinema-accent"
              >
                Studio
              </Link>
            </nav>
          </div>
        </header>

        <main className="relative flex-1">{children}</main>
      </body>
    </html>
  );
}
