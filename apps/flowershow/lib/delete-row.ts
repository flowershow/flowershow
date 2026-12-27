const ATTEMPTS = 8;
const PAUSE_MS = 200;

/** Prisma's "record to delete does not exist". */
const isAlreadyGone = (error: unknown) =>
  (error as { code?: string } | null)?.code === 'P2025';

/**
 * Deletes a site's or an account's row, trying again when the database refuses.
 * The files are gone by this point, so giving up at the first error would leave
 * the site up without them. A publish running at the same time can cause such
 * an error: the two wait for each other and Postgres stops one of them.
 */
export async function deleteRow(remove: () => Promise<unknown>) {
  for (let attempt = 1; ; attempt++) {
    try {
      await remove();
      return;
    } catch (error) {
      // Also when an earlier try worked but its answer was lost
      if (isAlreadyGone(error)) return;
      if (attempt === ATTEMPTS) throw error;
      console.warn(`Deleting a row failed, try ${attempt}`, error);
      await new Promise((done) => setTimeout(done, PAUSE_MS * attempt));
    }
  }
}
