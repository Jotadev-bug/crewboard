import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { text } from '../lib/text';
import './globals.css';

export const metadata: Metadata = { title: text.site.name };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
