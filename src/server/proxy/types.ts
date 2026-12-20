import type { NextRequest, NextResponse } from 'next/server';

/**
 * A single proxy step, run in order.
 * Returns a response to replace the running one, null to leave it untouched,
 * or throws a MiddlewareError carrying the response that ends the chain.
 */
export type ProxyStep = (request: NextRequest) => Promise<NextResponse | null>;
