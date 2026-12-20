//! Must stay side-effect free. Import by deep path, never through the
//! @/server/utils/api-docs barrel: it re-exports the collector, which
//! imports every route (and, through them, pretty much everything else).

/** Route dirs under src/app/api that are intentionally left out of the api docs. */
export const UNDOCUMENTED_ROUTES: ReadonlySet<string> = new Set(['health']);
