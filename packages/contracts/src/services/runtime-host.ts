
export interface PtySpawnRequest {
  panelId: string;
  command?: string;
  args?: string[];
  cwd?: string | null;
  env?: Record<string, string>;
  cols?: number;
  rows?: number;
  attachOnly?: boolean;
}

export interface PtySpawnResult {
  attached: boolean;
  started: boolean;
  replay: string;
}

export interface PtyHostHandlers {
  onData: (panelId: string, data: string) => void;
  onExit: (panelId: string, exit: { exitCode: number; signal: number }) => void;
}
