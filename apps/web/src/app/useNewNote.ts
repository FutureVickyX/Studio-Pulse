import * as api from '../lib/api';
import { useAction, useDraftId } from '../components/common';
import { cacheCreatedNote, useRefresh, useWorkspace } from './workspace';

export function useNewNote() {
  const { client, workspace, user, nav } = useWorkspace();
  const refresh = useRefresh();
  const action = useAction();
  const draftId = useDraftId();

  async function create(visibility: 'workspace' | 'private' = 'private', projectId: string | null = null) {
    const note = await action.run(
      () =>
        api.createNote(
          client,
          {
            workspace_id: workspace.id,
            title: '',
            body: '',
            visibility,
            project_id: projectId,
          },
          user.id,
          draftId.id(),
        ),
      undefined,
      'Couldn’t create the note:',
    );
    if (!note) return;
    draftId.done();
    cacheCreatedNote(workspace.id, note);
    refresh('notes');
    nav.navigate({ name: 'notes', id: note.id });
  }

  return { create, pending: action.pending };
}
