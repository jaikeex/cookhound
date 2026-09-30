import type { Status, UserVisibilityGroup } from '@/common/types';
import { UserDTO, UserRole } from '@/common/types';
import type {
    CookieConsent as CookieConsentFromDB,
    User as UserFromDB
} from '@/server/db/generated/prisma/client';
import type {
    ConsentCategory,
    CookieConsent
} from '@/common/types/cookie-consent';
import { serializeToPlain } from '@/server/utils/serialization';
import { RequestContext } from '@/server/utils/reqwest/context';

/**
 * Determines the permission groups for the caller to access the user data.
 *
 * @param id - The ID of the user that the caller wants to see.
 * @returns The permission groups.
 */
export function getUserDataPermissionGroups(id: number): UserVisibilityGroup[] {
    const viewerId = RequestContext.getUserId();
    const viewerRole = RequestContext.getUserRole();

    return viewerRole === UserRole.Admin
        ? ['admin']
        : viewerId === id
          ? ['self']
          : [];
}

export function createUserDTO(user: UserFromDB): UserDTO {
    const groups = getUserDataPermissionGroups(user.id);

    const rawPreferences: unknown = (
        user as UserFromDB & { preferences?: unknown }
    ).preferences;

    const flattenedPreferences =
        rawPreferences &&
        typeof rawPreferences === 'object' &&
        'settings' in rawPreferences
            ? ((rawPreferences as { settings: unknown }).settings ?? {})
            : (rawPreferences ?? {});

    const normalized = {
        ...user,
        preferences: flattenedPreferences,
        role: user.role as UserRole,
        status: user.status as Status,
        createdAt: user.createdAt?.toISOString() ?? '',
        lastLogin: user.lastLogin?.toISOString() ?? null,
        lastVisitedAt: user.lastVisitedAt?.toISOString() ?? null
    };

    return serializeToPlain(UserDTO, normalized, groups) as UserDTO;
}

export function createCookieConsentDTO(
    consent: CookieConsentFromDB
): CookieConsent {
    return {
        id: consent.id.toString(),
        userId: consent.userId.toString(),
        consent: consent.consent,
        accepted: consent.accepted as ConsentCategory[],
        version: consent.version,
        userIpAddress: consent.userIpAddress ?? '',
        userAgent: consent.userAgent ?? '',
        proofHash: consent.proofHash,
        createdAt: consent.createdAt,
        revokedAt: consent.revokedAt ?? null,
        updatedAt: consent.updatedAt
    };
}
