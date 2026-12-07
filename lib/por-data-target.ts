/** Which POR copy the running app should read. Defaults to live. */
export type PorDataTarget = "test" | "live";

export function porDataTarget(): PorDataTarget {
  return process.env.POR_DATA_TARGET?.trim().toLowerCase() === "test"
    ? "test"
    : "live";
}
