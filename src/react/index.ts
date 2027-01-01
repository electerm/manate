import {
  type FunctionComponent,
  memo,
  useCallback,
  useEffect,
  useState,
} from "react";

import { capture } from "../events/read-emitter.js";
import writeEmitter from "../events/write-emitter.js";

export const auto = <P = {}>(Component: FunctionComponent<P>) => {
  return memo(function MyComponent(props: P) {
    const [, reRender] = useState(0);
    const listener = useCallback(() => reRender((n) => n + 1), []);
    const [r, reads] = capture(() => Component(props));
    // Keep the subscription across renders. Only a committed render can
    // replace its dependencies, and only unmount needs to detach it.
    useEffect(() => {
      writeEmitter.observe(listener, reads);
    }, [listener, reads]);
    useEffect(() => () => writeEmitter.off(listener), [listener]);
    return r;
  });
};
