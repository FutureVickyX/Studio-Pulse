import { figmaFileKey, readFigmaFile } from './figma';
import { ProviderError, inParallel, rpc } from './services';
import type { Services } from './services';
import { useConnection } from './tokens';
import type { TokenCall } from './tokens';

/**
 * Reads a linked file's name, type and last edit with one member's own Figma access, and saves
 * them. False when that member can't open the file, or the link changed meanwhile.
 */
export async function updateFigmaFile(
  services: Services,
  input: { resourceId: string; connectionId: string; url: string; call: TokenCall },
): Promise<boolean> {
  const key = figmaFileKey(input.url);
  if (!key) return false;
  try {
    const file = await input.call((accessToken) => readFigmaFile(services.fetch, accessToken, key, services.now()));
    return await rpc(services.client, 'save_figma_file', {
      p_resource: input.resourceId,
      p_connection: input.connectionId,
      p_url: input.url,
      p_key: key,
      p_name: file.name,
      p_editor: file.editorType,
      p_edited: file.lastEditedAt,
    });
  } catch (error) {
    const closed = error instanceof ProviderError && (error.reason === 'not_found' || error.reason === 'rejected');
    if (!closed) throw error;
    await rpc(services.client, 'mark_figma_file_unavailable', {
      p_resource: input.resourceId,
      p_connection: input.connectionId,
      p_url: input.url,
    });
    return false;
  }
}

export async function refreshFigmaFiles(services: Services, deadline: number): Promise<{ updated: number; failed: number }> {
  const counts = { updated: 0, failed: 0 };
  const rows = (await rpc(services.client, 'claim_figma_refreshes', {})) as unknown as {
    resourceId: string;
    connectionId: string;
    url: string;
  }[];
  const calls = new Map(rows.map((row) => [row.connectionId, useConnection(services, row.connectionId)]));
  await inParallel([...calls], 4, async ([connectionId, call]) => {
    // One person's files one after another: Figma allows only a few requests a minute.
    for (const row of rows.filter((candidate) => candidate.connectionId === connectionId)) {
      if (services.now() > deadline) return;
      try {
        if (await updateFigmaFile(services, { ...row, call })) counts.updated += 1;
      } catch {
        counts.failed += 1;
      }
    }
  });
  return counts;
}
