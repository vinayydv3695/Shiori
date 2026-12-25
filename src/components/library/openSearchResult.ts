import { createContext } from 'react'

export const OpenSearchResult = createContext<(id: number, location?: string, annotationId?: number) => void>(() => {})
