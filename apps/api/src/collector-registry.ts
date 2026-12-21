/** Injection token for the collector registry. Only the browser-journey fixture server binds anything but production's. */
export const COLLECTOR_REGISTRY = Symbol("COLLECTOR_REGISTRY");
