import { NextResponse, type NextRequest } from 'next/server';
import { MiddlewareError } from '@/server/error';
import {
    LEGACY_DISPLAY_ID_REGEX,
    RECIPE_DISPLAY_ID_REGEX
} from '@/common/constants/recipe';
import type { ProxyStep } from '@/server/proxy/types';

//~=============================================================================================~//
//$                                       HELPER FUNCTIONS                                      $//
//~=============================================================================================~//

// Rewrite target that matches no app route
const NOT_FOUND_REWRITE_PATH = '/__proxy-404__';
const RECIPE_SEGMENT = 'recept';

function rejectAsNotFound(request: NextRequest): never {
    const url = request.nextUrl.clone();

    url.pathname = NOT_FOUND_REWRITE_PATH;
    url.search = '';

    throw new MiddlewareError(
        'Malformed recipe path',
        NextResponse.rewrite(url)
    );
}

//~=============================================================================================~//
//$                                     PROXY STEP FUNCTION                                     $//
//~=============================================================================================~//

/**
 * Rejects wrong /recept/<param> paths with a real 404 before any rendering starts.
 *
 * The recipe route is ISR with dynamicParams, so without this step every bullshit
 * param would be rendered and cached as its own ISR entry before 404ing.
 * Rejecting malformed paths here skips both the render and the cache entry.
 * Well-formed ids that don't exist still reach the page, whose notFound() yields a real 404.
 *
 *!This is a middleware function. It should not be called from any other context.
 *
 * @param request - The request object.
 *
 * @throws MiddlewareError (404 rewrite) if the recipe path is malformed.
 * @returns null if the path is not a recipe path or is fine.
 */
export const verifyRecipePathFormat: ProxyStep = async (request) => {
    const segments = request.nextUrl.pathname.split('/').filter(Boolean);
    const [root, param] = segments;

    if (root !== RECIPE_SEGMENT) {
        return null;
    }

    // bare /recept matches no route, next answers with a "native" 404.
    if (param === undefined) {
        return null;
    }

    // the proxy sees the raw path before routing, so the static sibling
    // /recept/create must be allowed explicitly; /recept/create/<anything>
    // would land in [displayId]='create' and must 404 instead.
    if (param === 'create') {
        return segments.length === 2 ? null : rejectAsNotFound(request);
    }

    // a malformed percent-escape can never name a recipe, 404 it too.
    let displayId: string;

    try {
        displayId = decodeURIComponent(param);
    } catch {
        rejectAsNotFound(request);
    }

    if (RECIPE_DISPLAY_ID_REGEX.test(displayId)) {
        return null;
    }

    if (LEGACY_DISPLAY_ID_REGEX.test(displayId)) {
        return null;
    }

    rejectAsNotFound(request);
};
