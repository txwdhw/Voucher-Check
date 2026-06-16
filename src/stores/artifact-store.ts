import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ArtifactType, GeneratedArtifact } from '../types/api';

interface ArtifactState {
  artifacts: GeneratedArtifact[];
  activeArtifactId: string | null;
  lastCreatedAt: string | null;
  addArtifact: (input: {
    scopeId: string;
    type: ArtifactType;
    title: string;
    content: string;
    sourcePrompt: string;
  }) => GeneratedArtifact;
  setActiveArtifact: (artifactId: string) => void;
  getArtifacts: (scopeId: string) => GeneratedArtifact[];
}

export const generalArtifactScope = 'general';

export const useArtifactStore = create<ArtifactState>()(
  persist(
    (set, get) => ({
      artifacts: [],
      activeArtifactId: null,
      lastCreatedAt: null,
      addArtifact: (input) => {
        const createdAt = new Date().toISOString();
        const artifact: GeneratedArtifact = {
          id: `artifact-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          createdAt,
          ...input
        };
        set((state) => ({
          artifacts: [artifact, ...state.artifacts].slice(0, 80),
          activeArtifactId: artifact.id,
          lastCreatedAt: createdAt
        }));
        return artifact;
      },
      setActiveArtifact: (artifactId) => set({ activeArtifactId: artifactId }),
      getArtifacts: (scopeId) => get().artifacts.filter((artifact) => artifact.scopeId === scopeId)
    }),
    {
      name: 'voucher-ai-artifacts',
      version: 1
    }
  )
);
