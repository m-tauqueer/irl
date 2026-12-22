import { ContractError } from "@ca/contracts";

/** Records a paid answer even when the database fails for a few seconds. The answer exists only in this process. */
export async function record<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try { return await work(); }
    catch (error) {
      if (error instanceof ContractError || attempt >= 7) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
}
