// Hourly sweep of relay entries that were never picked up
// (for example, the computer's tab was closed right after the scan).
// Runs at minute 23 of every hour, UTC.
import { getStore } from "@netlify/blobs";

const MAX_AGE_MS = 10 * 60 * 1000;

export default async () => {
  const store = getStore({ name: "relay", consistency: "strong" });
  const { blobs } = await store.list();
  let removed = 0;
  for (const { key } of blobs) {
    const entry = (await store.get(key, { type: "json" })) as { t?: number } | null;
    if (!entry || !entry.t || Date.now() - entry.t > MAX_AGE_MS) {
      await store.delete(key);
      removed++;
    }
  }
  console.log(`relay cleanup: removed ${removed} of ${blobs.length}`);
};

export const config = {
  schedule: "23 * * * *",
};
