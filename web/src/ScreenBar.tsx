import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { native } from "./nativeHost";

// The React children describe each action once, including its label, handler and disabled state.
// The native adapter reads only these mounted controls. It never scans the conversation.
export function ScreenBar({ screen, heading, ...header }: ComponentPropsWithoutRef<"header"> & { screen: string; heading?: string }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => native?.bar(ref.current!, screen, heading), [screen, heading]);
  return <header ref={ref} {...header} />;
}
