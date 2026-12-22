/** Injection token for the collector registry. Only the browser-journey fixture server binds anything but production's. */
export const COLLECTOR_REGISTRY = Symbol("COLLECTOR_REGISTRY");
/** Injection token for asking X whose login was saved; null while the operator has not opted in. */
export const X_IDENTITY = Symbol("X_IDENTITY");
