// The open project (step 6.9) as the spec writes it - what is created is named so. The studio knows it in
// lower case only; the spelling may be anywhere in the spec: a process, a page, a collection, the catalog.
import { useMemo } from 'react';
import { useOpenProject } from '../platform/openProject';
import { spellingIn } from '../platform/projectName';
import { knownPrefixes } from '../stepIds';
import { useStore } from '../store';
import { useServices } from './store';

/** `project`: none without an open project. `loading`: the spec is still read - the spelling may change. */
export function useProjectInSpec(): { project: string | undefined; loading: boolean } {
  const open = useOpenProject();
  const { model, specs, pages, specsLoading } = useStore();
  const { services, servicesLoading } = useServices();
  const project = useMemo(() => open && spellingIn(open, [
    ...specs.map(s => s.data.project), ...services.map(s => s.data.project), ...pages.map(p => p.data.spec?.project), ...knownPrefixes(model, []),
  ]), [open, model, specs, services, pages]);
  return { project, loading: specsLoading || servicesLoading };
}
