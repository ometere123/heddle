'use client';
import { createContext, useContext, type ReactNode } from 'react';

/** Whether the evidence on screen is a development fixture (never real execution). */
const DevContext = createContext(false);
export const useDevFixture = (): boolean => useContext(DevContext);
export function EvidenceMetaProvider({ dev, children }: { dev: boolean; children: ReactNode }) {
  return <DevContext.Provider value={dev}>{children}</DevContext.Provider>;
}
