import type { Metadata } from 'next';
import { type ReactNode, Suspense } from 'react';
import { text } from '../lib/text';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = { title: text.site.name };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es">
      <body>
        <div className="flex h-dvh flex-col">
          <Providers>
            <Suspense>{children}</Suspense>
          </Providers>
        </div>
      </body>
    </html>
  );
}
