export interface DemoStory {
  id: string;
  title: string;
  summary: string;
  kind: 'rejection-recovery' | 'elimination';
  caseMaterials: { id: string; title?: string; text: string }[];
  agentInitialAnswer: string;
  fixNotes: string[];
  finalAnswer: string;
  keyPremiseNote: string;
  storyBundle1: unknown;
  storyBundle4: unknown;
  manualPassBundle: unknown;
  manualRejectBundle: unknown;
}
