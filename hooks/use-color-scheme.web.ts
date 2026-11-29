import { useSyncExternalStore } from "react";
import { useColorScheme as useRNColorScheme } from "react-native";

const noSubscription = () => () => {};

/**
 * To support static rendering, this value needs to be re-calculated on the client side for web.
 * The server snapshot (false) is used for the static render and hydration; the client then
 * re-renders with true, without a setState in an effect.
 */
export function useColorScheme() {
  const hasHydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

  const colorScheme = useRNColorScheme();

  if (hasHydrated) {
    return colorScheme;
  }

  return "light";
}
