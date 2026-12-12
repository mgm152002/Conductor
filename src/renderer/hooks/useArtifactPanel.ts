import { useEffect, useId } from 'react';
import { create } from 'zustand';

// The window has one preview slot, shared by delivered and generated files.
// A late load or unmount must never dismiss a newer selection.
const useSelection = create<{ id: string | null }>(() => ({ id: null }));

export function useArtifactPanel(): [boolean, (open: boolean) => void] {
  const id = useId();
  const selected = useSelection((state) => state.id === id);
  useEffect(() => () => {
    if (useSelection.getState().id === id) useSelection.setState({ id: null });
  }, [id]);
  return [selected, (open) => {
    if (open || useSelection.getState().id === id) useSelection.setState({ id: open ? id : null });
  }];
}
