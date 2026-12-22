import type { EcosystemView, PlanetView } from "./render/types";
import type { SimClient } from "./sim/protocol";

declare global {
  interface Window {
    /** For the browser gates in e2e/. */
    __supereon: { readonly client: SimClient; readonly planet: PlanetView | null; readonly ecosystem: EcosystemView | null };
  }
}
