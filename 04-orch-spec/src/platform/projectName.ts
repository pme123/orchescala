// The name of a project in the studio and in the spec: the studio asks for lower case (a folder, a release tag),
// the spec keeps how the company writes it (`acme-accountsNeo`) - the same project. Compared without case
// everywhere the two meet: the open project, the lock of a run, the files of a run.

/** Are `a` and `b` the same project - without case, around spaces. Nothing is no project. */
export const sameProject = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a?.trim() && !!b?.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();

/** How the spec writes `project`: the first of `names` that is the same project - otherwise as it is. */
export const spellingIn = (project: string, names: (string | null | undefined)[]): string =>
  names.find((n): n is string => sameProject(n, project))?.trim() ?? project;
