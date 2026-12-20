import { NextResponse } from 'next/server';
import { Status, type UserRole } from '@/common/types';
import { MiddlewareError } from '@/server/error';
import { type ServerSession } from '@/server/utils/session/manager';
import { verifySessionFromCookie } from '@/server/utils/session/verify-server';
import { PROTECTED_ROUTES, type RouteConfig } from '@/server/proxy/routes';
import {
    redirectToBanned,
    redirectToProfile,
    redirectToRestricted,
    redirectToRestrictedWithLogin,
    redirectToRoot
} from '@/server/proxy/redirects';
import type { ProxyStep } from '@/server/proxy/types';

//~=============================================================================================~//
//$                                       HELPER FUNCTIONS                                      $//
//~=============================================================================================~//

/**
 * Resolves the protection policy for a pathname.
 * Matching is on segment boundaries, a simple startsWith is not sufficient.
 */
function getRouteConfig(pathname: string) {
    for (const route of PROTECTED_ROUTES) {
        const isExactMatch = pathname === route.path;
        const isChildMatch = pathname.startsWith(`${route.path}/`);

        if (isExactMatch || isChildMatch) {
            return route;
        }
    }
    return null;
}

function assertValidRouteConfig(
    route: RouteConfig
): asserts route is RouteConfig {
    if (!route.path) {
        throw new MiddlewareError(
            'RouteConfig.path is missing',
            NextResponse.next()
        );
    }
    if (route.roles !== null && !Array.isArray(route.roles)) {
        throw new MiddlewareError(
            'RouteConfig.roles must be an array or null',
            NextResponse.next()
        );
    }
}

//~=============================================================================================~//
//$                                     PROXY STEP FUNCTION                                     $//
//~=============================================================================================~//

/**
 * Verifies the user's access to the requested route.
 *
 *!This is a middleware function. It should not be called from any other context.
 *
 * @param request - The request object.
 *
 * @throws MiddlewareError (redirect) if any of the access checks fail.
 * @returns null if the checks pass.
 */
export const verifyRouteAccess: ProxyStep = async (request) => {
    const { pathname } = request.nextUrl;

    /**
     * If the route config object is not found for this route, then it is not protected.
     * Nothing else to see here.
     */
    const routeConfig = getRouteConfig(pathname);
    if (!routeConfig) return null;

    assertValidRouteConfig(routeConfig);

    const requiresAuth = routeConfig.roles !== null;
    const requiresRoleTest =
        requiresAuth && routeConfig.roles && routeConfig.roles.length > 0;

    //?------------------------------------
    // From now on, the route is protected.
    //?------------------------------------

    let isLoggedIn: boolean;
    let session: ServerSession | null;

    try {
        const result = await verifySessionFromCookie();

        isLoggedIn = result.isLoggedIn;
        session = result.session;
    } catch (error: unknown) {
        return redirectToRestrictedWithLogin(pathname);
    }

    // User is trying to access a protected route without a session.
    // If the route is for bros only, kick them out.
    if ((!isLoggedIn || !session) && requiresAuth) {
        return redirectToRestrictedWithLogin(pathname);
    }

    // If the route is for guests only, let them in.
    if ((!isLoggedIn || !session) && !requiresAuth) {
        return null;
    }

    //?--------------------------------------------------------------------------------
    // From now on, the route is protected and the user is logged in and authenticated.
    //?--------------------------------------------------------------------------------

    // If the user is banned, end it right here
    if (session && session.status === Status.Banned) {
        return redirectToBanned();
    }

    /**
     * Users pending deletion are confined to their profile until the request resolves.
     *
     * The commented code is an exception for the profile page and for /api/*, but
     * neither can ever be reached as the policies are currently set: /profil/[id]
     * carries no policy, so it returns above, and the proxy matcher never forwards
     * api routes here at all.
     *
     *? Should /profil ever gain a policy, uncomment the code. Without it,
     *? a user already sitting on their profile would be redirected to it forever.
     */
    if (session && session.status === Status.PendingDeletion) {
        // Allow access to profile page and API routes
        // const isProfilePage = pathname.startsWith(
        //     ROUTES.user.detail(session.userId)
        // );

        // const isApiRoute = pathname.startsWith('/api/');

        // if (!isProfilePage && !isApiRoute) {
        //     Redirect to profile page for all other routes
        //     return redirectToProfile(session.userId);
        // }

        return redirectToProfile(session.userId);
    }

    if (!requiresAuth) {
        /**
         * Null value here means that the route is for guests only. the user is authenticated here
         * so they are sent to root.
         */
        return redirectToRoot();
    }

    if (
        session &&
        requiresRoleTest &&
        !routeConfig.roles?.includes(session.userRole as UserRole)
    ) {
        /**
         * The route IS protected AND the role permissions are set.
         * However, the user is not cool enough to continue...
         */
        return redirectToRestricted();
    }

    // Getting here means the user passed all the checks. Congratulations!
    return null;
};
