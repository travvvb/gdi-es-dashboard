/**
 * Deprecated shim.
 *
 * Earlier deployments checked out `shireScraper.ts`. Dockhand stack syncs may
 * leave that deleted file behind in the build context, which would break the
 * TypeScript build. This shim keeps any such stale checkout compiling while
 * the actual work lives in `roadsScraper.ts` (Main Roads only).
 */
export { pollRoads as pollShireAndRoads } from './roadsScraper';
