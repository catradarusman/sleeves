import { useQuery } from "@tanstack/react-query";
import { sleeveMeta, type SleeveMeta } from "./sleeveIndex";
import { fetchSleeveMeta } from "./sleeveMetaFallback";

/** Sleeve metadata from the checked-in index, or from the chain for sleeves
 *  minted after the last index build. Null until known. Never guesses the
 *  second from the token id. */
export function useSleeveMeta(tokenId: number): SleeveMeta | null {
  const indexed = sleeveMeta(tokenId);
  const { data } = useQuery({
    queryKey: ["sleeveMeta", tokenId],
    queryFn: async () => (await fetchSleeveMeta([tokenId])).get(tokenId) ?? null,
    enabled: indexed === null,
    staleTime: Infinity,
  });
  return indexed ?? data ?? null;
}
