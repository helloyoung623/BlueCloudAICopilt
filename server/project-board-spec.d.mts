export type ProjectBoardChart = {
  title: string;
  kind: string;
  labels: string[];
  values: number[];
  unit?: string;
};

export type ProjectBoardTreeNode = {
  component: string;
  props?: Record<string, unknown>;
  children?: ProjectBoardTreeNode[];
};

export const PROJECT_BOARD_TITLE: string;
export const PROJECT_BOARD_PURPOSE: string;
export const PROJECT_BOARD_INTENT: string;
export const PROJECT_BOARD_CHARTS: ProjectBoardChart[];
export function isProjectBoardRequest(text: unknown): boolean;
export function buildProjectBoardTree(step?: number): {
  title: string;
  purpose: string;
  intent: string;
  tree: ProjectBoardTreeNode;
};
export function buildProjectBoardSpec(step?: number): unknown;
