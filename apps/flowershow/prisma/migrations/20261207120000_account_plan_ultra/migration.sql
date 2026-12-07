-- Pricing v2: the PRO account plan becomes ULTRA (covers every site, higher
-- usage limits). No production rows use PRO.
ALTER TYPE "AccountPlan" RENAME VALUE 'PRO' TO 'ULTRA';
