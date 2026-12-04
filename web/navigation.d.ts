export type TabConfig = [string, string, string?];

export function selectedTab(page: string, allowed: TabConfig[], requested?: string): string;
export function pageHash(page: string, tab?: string): string;
export function tabFromHash(hash: string): string;
export function parsePageHash(hash: string, knownPages: string[], tabsForPage: (page: string) => TabConfig[]): { page: string; tab: string };
export function reconcilePageHash(page: string, tab: string, knownPages: string[], tabsForPage: (page: string) => TabConfig[]): { page: string; tab: string } | null;
export function detailMatches(kind: 'task' | 'exam', expected: Record<string, unknown>, requestedId: number, detail: Record<string, unknown>, aliases?: number[]): boolean;
export function tabsForPage(page: string): TabConfig[];
