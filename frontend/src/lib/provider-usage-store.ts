import { providerUsage } from "./git-client";
import { createUsageStore } from "./provider-usage";

/** Account limits for this window. Every view shares one store, so no provider is asked twice. */
export const usageStore = createUsageStore(providerUsage);
