import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SITE_NAME } from '../lib/site';

export const metadata: Metadata = { title: SITE_NAME };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
