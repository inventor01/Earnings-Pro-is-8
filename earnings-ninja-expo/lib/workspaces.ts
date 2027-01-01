export const templateNames = ['Gig Work', 'Personal', 'Business', 'Custom'] as const;
export type TemplateName = typeof templateNames[number];
export type Metric = 'revenue' | 'expenses' | 'profit' | 'miles' | 'orders' | 'perMile' | 'goals' | 'budgets';
const defaults: Record<TemplateName, readonly Metric[]> = {
  'Gig Work': ['revenue','expenses','profit','miles','orders','perMile','goals','budgets'],
  Personal: ['expenses','budgets','revenue','goals'],
  Business: ['revenue','expenses','profit','budgets','goals'],
  Custom: ['revenue','expenses'],
};
export interface Workspace {
  id: string;
  name: string;
  template: TemplateName;
  metrics: Metric[];
}
// All Accounts is a view only. Never store an entry against it.
export type Scope = {kind:'all'} | {kind:'single'; id:string};
export function createWorkspace(id:string, name:string, template:TemplateName): Workspace {
  if (!id.trim() || !name.trim()) throw new Error('Workspace ID and name are required');
  return {id:id.trim(), name:name.trim(), template, metrics:[...defaults[template]]};
}
export function selectEntries<T extends {workspaceId:string}>(entries:readonly T[], scope:Scope): T[] {
  return entries.filter(e => scope.kind === 'all' || scope.id === e.workspaceId);
}
