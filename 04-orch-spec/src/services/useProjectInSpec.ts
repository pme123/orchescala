// The project the lists are filtered by (step 6.9) as the spec writes it - what is created is suggested for it. The studio knows it in
// lower case only; the spelling may be anywhere in the spec: a process, a page, a collection, the catalog.
import { useMemo } from 'react';
import { useProjectFilter } from '../platform/projectFilter';
import { spellingIn } from '../platform/projectName';
import { knownPrefixes } from '../stepIds';
import { useStore } from '../store';
import { useServices } from './store';

/** None without a filter. */
export function useProjectInSpec(): string | undefined {
  const filter = useProjectFilter();
  const { model, specs, pages } = useStore();
  const { services } = useServices();
  return useMemo(() => filter && spellingIn(filter, [
    ...specs.map(s => s.data.project), ...services.map(s => s.data.project), ...pages.map(p => p.data.spec?.project), ...knownPrefixes(model, []),
  ]), [filter, model, specs, services, pages]);
}
