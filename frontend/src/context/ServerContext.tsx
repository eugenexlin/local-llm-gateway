import { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { ServerConfigItem, ServerHealthInfo } from '../types/metrics';

interface ServerContextType {
  serverConfig: ServerConfigItem[];
  healthMap: Record<string, ServerHealthInfo>;
  refresh: () => Promise<void>;
}

const ServerContext = createContext<ServerContextType | null>(null);

interface ServerProviderProps {
  children: ReactNode;
}

export function ServerProvider({ children }: ServerProviderProps) {
  const [serverConfig, setServerConfig] = useState<ServerConfigItem[]>([]);
  const [healthMap, setHealthMap] = useState<Record<string, ServerHealthInfo>>({});

  const refresh = useCallback(async () => {
    try {
      const [cfgRes, healthRes] = await Promise.all([
        fetch("/api/server-stats/config", { credentials: "include" }),
        fetch("/api/server-stats/health", { credentials: "include" }),
      ]);
      if (cfgRes.ok) setServerConfig(await cfgRes.json());
      if (healthRes.ok) {
        const data: ServerHealthInfo[] = await healthRes.json();
        const map: Record<string, ServerHealthInfo> = {};
        data.forEach((h) => {
          map[h.name] = h;
        });
        setHealthMap(map);
      }
    } catch (error) {
      console.error("Error refreshing server config:", error);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <ServerContext.Provider value={{ serverConfig, healthMap, refresh }}>
      {children}
    </ServerContext.Provider>
  );
}

export function useServerContext() {
  const context = useContext(ServerContext);
  if (!context) {
    throw new Error('useServerContext must be used within a ServerProvider');
  }
  return context;
}