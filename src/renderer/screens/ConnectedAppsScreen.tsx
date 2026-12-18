import { useState } from 'react';
import { CliCatalog } from '../components/connected-apps';
import { FolderConnectors } from '../components/connected-apps/FolderConnectors';
import { McpServers } from '../components/connected-apps/McpServers';
import { CliMcpServers } from '../components/connected-apps/CliMcpServers';
import { RemoteHosts } from '../components/connected-apps/RemoteHosts';
import { ScreenScaffold, ScreenTabs } from './ScreenScaffold';
import { PlugIcon } from '../components/ui/icons';

type ConnectionsTab = 'connections' | 'mcp';

export function ConnectedAppsScreen(): React.JSX.Element {
  const [tab, setTab] = useState<ConnectionsTab>('connections');
  return (
    <ScreenScaffold
      title="Connections"
      screen="connected-apps"
      layout="wide"
      icon={<PlugIcon size={16} />}
      actions={<ScreenTabs screen="connections" label="Connections sections" value={tab}
        options={[['connections', 'Agents & sources'], ['mcp', 'MCP servers']]} onChange={setTab} />}
    >
      {tab === 'connections' ? (
        // Single stacked column: panels have very different heights, so a
        // two-column grid leaves a dead empty half under the shorter one.
        <div className="flex flex-col gap-10" role="tabpanel" id="connections-section-connections" aria-labelledby="connections-tab-connections">
          <CliCatalog />
          <FolderConnectors />
          <RemoteHosts />
        </div>
      ) : (
        <div role="tabpanel" id="connections-section-mcp" aria-labelledby="connections-tab-mcp" className="flex flex-col gap-10">
          <CliMcpServers />
          <McpServers legacy />
        </div>
      )}
    </ScreenScaffold>
  );
}
