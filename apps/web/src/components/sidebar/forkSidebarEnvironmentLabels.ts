/** With one machine every row would name it, so rows leave it out, as mobile does. */
export const forkLabeledEnvironments = <T>(environments: readonly T[]): readonly T[] =>
  environments.length > 1 ? environments : [];
