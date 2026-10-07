import { PRODUCT_NAME } from "@ca/contracts";
import { requiresExplicitScope } from "@ca/domain";

const configuredScope = process.env.WORKER_SCOPE_ID;
if (configuredScope) {
  const scopeId = requiresExplicitScope(configuredScope);
  process.stdout.write(`${PRODUCT_NAME} worker ready for explicit scope ${scopeId}\n`);
} else {
  process.stdout.write(`${PRODUCT_NAME} worker ready. Jobs require an explicit scopeId.\n`);
}
