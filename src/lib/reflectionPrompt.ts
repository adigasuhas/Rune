/**
 * Whether finishing a task asks for a reflection. A project's own choice
 * wins (true: always ask, false: never ask); a project with none (null)
 * follows the person's account-wide setting, which is on by default.
 */
export type ProjectReflectionChoice = boolean | null | undefined;

export function shouldAskReflection(project: ProjectReflectionChoice, account: boolean | null | undefined): boolean {
  if (project === true || project === false) return project;
  return account !== false;
}

/** The three choices a project offers, for its settings form. */
export const PROJECT_REFLECTION_OPTIONS = [
  { value: 'default', label: 'Follow my setting' },
  { value: 'ask', label: 'Always ask' },
  { value: 'skip', label: 'Don’t ask' },
] as const;
export type ProjectReflectionOption = (typeof PROJECT_REFLECTION_OPTIONS)[number]['value'];

export const toReflectionOption = (v: ProjectReflectionChoice): ProjectReflectionOption => (v === true ? 'ask' : v === false ? 'skip' : 'default');
export const fromReflectionOption = (o: ProjectReflectionOption): boolean | null => (o === 'ask' ? true : o === 'skip' ? false : null);
