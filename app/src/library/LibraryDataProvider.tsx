import { createContext, ReactNode, useContext } from "react";

import { useLibraryState, type LibraryState } from "./useLibraryData";

const LibraryDataContext = createContext<LibraryState | null>(null);

/**
 * Reads the library once for all the tabs. A tab is first built when it is opened, so one that read the database itself
 * would draw an empty screen first; this has the rows ready from the tab the app opened on.
 */
export function LibraryDataProvider({ children }: { children: ReactNode }) {
  const state = useLibraryState();
  return <LibraryDataContext.Provider value={state}>{children}</LibraryDataContext.Provider>;
}

/** The tabs' shared library data; only for screens inside the tabs. */
export function useTabLibraryState(): LibraryState {
  const state = useContext(LibraryDataContext);
  if (state === null) throw new Error("useTabLibraryState needs a LibraryDataProvider above it");
  return state;
}
