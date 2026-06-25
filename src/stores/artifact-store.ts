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
    path?: string;
  }) => GeneratedArtifact;
  setActiveArtifact: (artifactId: string | null) => void;
  getArtifacts: (scopeId: string) => GeneratedArtifact[];
  removeArtifact: (artifactId: string) => void;
  clearArtifacts: (scopeId: string) => void;
}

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
          ...input,
        };
        set((state) => ({
          artifacts: [artifact, ...state.artifacts].slice(0, 80),
          activeArtifactId: artifact.id,
          lastCreatedAt: createdAt
        }));
        return artifact;
      },
      setActiveArtifact: (artifactId) => set({ activeArtifactId: artifactId }),
      getArtifacts: (scopeId) => get().artifacts.filter((artifact) => artifact.scopeId === scopeId),
      removeArtifact: (artifactId) =>
        set((state) => ({
          artifacts: state.artifacts.filter((a) => a.id !== artifactId),
          activeArtifactId: state.activeArtifactId === artifactId ? null : state.activeArtifactId,
        })),
      clearArtifacts: (scopeId) =>
        set((state) => ({
          artifacts: state.artifacts.filter((a) => a.scopeId !== scopeId),
          activeArtifactId:
            state.activeArtifactId && state.artifacts.find((a) => a.id === state.activeArtifactId)
              ? state.activeArtifactId
              : null,
        })),
    }),
    {
      name: 'voucher-ai-artifacts',
      version: 2,
      partialize: (state) => ({
        artifacts: state.artifacts,
        activeArtifactId: state.activeArtifactId,
      }),
      merge: (persisted: unknown, current: ArtifactState): ArtifactState => {
        const p = persisted as Partial<ArtifactState> | null;
        return {
          ...current,
          artifacts: p?.artifacts ?? current.artifacts,
          activeArtifactId: p?.activeArtifactId ?? current.activeArtifactId,
          // lastCreatedAt 不持久化，永远用初始 null
        };
      },
    }
  )
);
