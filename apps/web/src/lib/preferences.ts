/** Where this browser keeps what the user chose about the app itself. */
export const APPEARANCE_KEY = 'studio-pulse:appearance:web';
export const SIDEBAR_KEY = 'studio-pulse:sidebar:web';

const WORKSPACE_KEY = 'studio-pulse:workspace:';

/** The workspace this person had open. */
export function rememberedWorkspace(userId: string): string | null {
  try {
    return window.localStorage.getItem(`${WORKSPACE_KEY}${userId}`);
  } catch {
    return null;
  }
}

export function rememberWorkspace(userId: string, workspaceId: string): void {
  try {
    window.localStorage.setItem(`${WORKSPACE_KEY}${userId}`, workspaceId);
  } catch {
    // Private mode: the choice lasts for this tab only.
  }
}
