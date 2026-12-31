import { type NextRequest, NextResponse } from 'next/server';

export const config = { matcher: '/api/:path*' };

/**
 * Web and API share the origin (ADR-002, point 4), so the browser only knows this server. Here and
 * not in `rewrites`, which fixes the address when building. With a reverse proxy in front that sends
 * /api straight to the API, this is never reached.
 */
export function proxy({ nextUrl }: NextRequest) {
  const api = process.env.API_URL || 'http://127.0.0.1:3001';
  return NextResponse.rewrite(new URL(`${nextUrl.pathname}${nextUrl.search}`, api));
}
