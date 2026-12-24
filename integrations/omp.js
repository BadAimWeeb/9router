import registerUsage from "./9router-usage/omp.js";
import registerProcessing from "./9router-processing/omp.mjs";

export function createNineRouterOmpExtension({ provider = "9router" } = {}) {
  if (typeof provider !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(provider)) {
    throw new Error("Set provider to the 9Router provider ID from omp's models.yml.");
  }
  return function nineRouterOmpExtension(pi) {
    registerUsage(pi, provider);
    return registerProcessing(pi, provider);
  };
}

export default createNineRouterOmpExtension();
